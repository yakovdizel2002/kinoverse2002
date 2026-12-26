import { resilientFetch } from "../doh";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const API = "https://kodik-api.com";
const PLAYER_HOSTS = new Set(["kodikplayer.com", "kodik.info", "kodik.cc"]);
const QUALITY_ORDER = ["1080", "720", "480", "360"];

// Obfuscated public API tokens (split + reversed base64) used by the Kodik
// client libraries; the decoder is applied at runtime.
const TOKEN_KEYS = [
  "==QO0ADM3kTZmRTNiRDNjFDM==QOxkDMzQjZ4ADZ4YzNhZTN",
  "==QNyE2NzIjM4ETM3MmNklDM==gY5EzNxIzY0gjZ1kDZkFDN",
  "==wMjhDN5QzYkNjZyQmM2ETO==QYjZjYkRjNxMWZ3YTNidzN",
];

function decodeToken(key: string) {
  const half = Math.floor(key.length / 2);
  const first = Buffer.from(key.slice(0, half).split("").reverse().join(""), "base64").toString("utf8");
  const second = Buffer.from(key.slice(half).split("").reverse().join(""), "base64").toString("utf8");
  return second + first;
}

const TOKENS = TOKEN_KEYS.map(decodeToken);

type KodikHit = {
  id: string;
  type?: string;
  link?: string;
  title?: string;
  title_orig?: string;
  other_title?: string;
  year?: number | string;
  episodes_count?: number;
  last_season?: number;
  last_episode?: number;
  translation?: { id?: number; title?: string; type?: string };
};

type KodikSearchResponse = {
  results?: KodikHit[];
  total?: number;
  error?: string;
};

function normalize(value: string) {
  return value.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();
}

function baseTitle(value: string) {
  return value
    .replace(/\s*[\[(][^\])]*[\])]\s*/g, " ")
    .replace(/\s+\d+\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function editDistanceAtMostOne(a: string, b: string) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}

function tokenScore(query: string, candidate: string) {
  const q = normalize(query);
  const c = normalize(candidate);
  if (!q || !c) return 0;
  if (q === c) return 1;
  const qTokens = q.split(" ").filter(Boolean);
  const cTokens = c.split(" ").filter(Boolean);
  if (!qTokens.length || !cTokens.length) return 0;
  let matched = 0;
  for (const token of qTokens) {
    if (cTokens.some(other => (token.length >= 4 ? editDistanceAtMostOne(token, other) : token === other))) matched++;
  }
  return matched / Math.max(qTokens.length, cTokens.length);
}

async function searchKodik(title: string, signal: AbortSignal, strict = false): Promise<KodikHit[]> {
  let lastError = "";
  for (const token of TOKENS) {
    const body = new URLSearchParams({ token, title, limit: "50" });
    if (strict) body.set("strict", "1");
    try {
      const response = await resilientFetch(API + "/search", {
        method: "POST",
        headers: {
          "User-Agent": UA,
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          Origin: API,
          Referer: API + "/",
        },
        body: body.toString(),
        signal,
        cache: "no-store",
      });
      if (!response.ok) {
        lastError = "kodik search HTTP " + response.status;
        continue;
      }
      const payload = (await response.json()) as KodikSearchResponse;
      if (payload.error) {
        lastError = "kodik search: " + payload.error;
        continue;
      }
      return Array.isArray(payload.results) ? payload.results : [];
    } catch (error) {
      lastError = error instanceof Error ? error.message : "kodik search failed";
    }
  }
  throw new Error(lastError || "kodik search failed");
}

function pickHit(
  hits: KodikHit[],
  title: string,
  original: string,
  year: string,
  serial: boolean,
  strictMatch = false,
): KodikHit | null {
  const wanted = normalize(baseTitle(title));
  const wantedOriginal = original ? normalize(baseTitle(original)) : "";
  const targetYear = Number(year) || 0;
  let best: { hit: KodikHit; score: number } | null = null;
  const seen = new Set<string>();
  for (const hit of hits) {
    if (!hit.link || !hit.id) continue;
    const key = hit.id + "|" + hit.link;
    if (seen.has(key)) continue;
    seen.add(key);
    const hitYear = Number(hit.year) || 0;
    // Same-name remakes are common; never cross more than a year boundary.
    if (hitYear && targetYear && Math.abs(hitYear - targetYear) > 1) continue;
    const isSerialHit = hit.id.startsWith("serial-");
    const titleVariants = [hit.title || "", hit.title_orig || "", hit.other_title || ""].filter(Boolean);
    const bases = titleVariants.map(baseTitle).filter(Boolean);
    const normalizedBases = bases.map(normalize);
    const exact =
      (!!wanted && normalizedBases.includes(wanted)) ||
      (!!wantedOriginal && normalizedBases.includes(wantedOriginal));
    let titleScore = exact ? 1 : 0;
    if (!exact) {
      for (const candidate of bases) titleScore = Math.max(titleScore, tokenScore(title, candidate));
      if (original) {
        for (const candidate of bases) titleScore = Math.max(titleScore, tokenScore(original, candidate));
      }
    }
    // Reject fuzzy word-overlap hits like "Игра" for "Игра престолов": only an
    // exact base title or a near-complete token match is trustworthy. Kodik's
    // strict search may also resolve localized alternative titles, so those
    // hits are trusted when the year and type line up.
    if (!exact && titleScore < 0.8) {
      if (!strictMatch) continue;
      titleScore = 0.7;
    }
    let score = titleScore * 30;
    if (hitYear && targetYear) score += hitYear === targetYear ? 10 : 4;
    score += isSerialHit === serial ? 6 : -30;
    if (!exact && hitYear && targetYear && hitYear !== targetYear) score -= 8;
    const translation = hit.translation || {};
    const translationLabel = String(translation.type || "") + " " + String(translation.title || "");
    const isSubtitles = /subtitles|субтитр/i.test(translationLabel);
    const isForeign = /укр|ukr|англ|english|eng\.|original|оригинал|多语|中文|日本語|한국/i.test(String(translation.title || ""));
    // The site must play Russian voice-over: skip subtitles and foreign dubs.
    if (isSubtitles || isForeign) continue;
    score += 2;
    if (/автоперевод/i.test(String(translation.title || ""))) score -= 4;
    if (isSerialHit && hit.episodes_count) score += Math.min(hit.episodes_count, 24) * 0.12;
    if (!best || score > best.score) best = { hit, score };
  }
  return best && best.score >= 24 ? best.hit : null;
}

function varString(html: string, name: string) {
  const match = html.match(new RegExp("var\\s+" + name + "\\s*=\\s*([^;\\n]+);"));
  if (!match) return "";
  const raw = match[1].trim();
  try {
    return JSON.parse(raw) as string;
  } catch {
    return raw.replace(/^['"]|['"]$/g, "");
  }
}

function vInfoField(html: string, name: string) {
  const match = html.match(new RegExp("vInfo\\." + name + "\\s*=\\s*'([^']*)'"));
  return match ? match[1] : "";
}

function normalizeStreamUrl(value: string) {
  const trimmed = value.trim();
  if (trimmed.startsWith("//")) return "https:" + trimmed;
  return trimmed;
}

function decodeKodikSrc(src: string) {
  if (/^(?:https?:)?\/\//.test(src) || !/[a-zA-Z]/.test(src)) return normalizeStreamUrl(src);
  const shifted = src.replace(/[a-zA-Z]/g, ch => {
    const code = ch.charCodeAt(0) + 18;
    const bound = ch <= "Z" ? 90 : 122;
    return String.fromCharCode(bound >= code ? code : code - 26);
  });
  // Encrypted src is base64; plain src can still contain "//" after decoding.
  const decoded = Buffer.from(shifted, "base64").toString("utf8");
  return /^(?:https?:)?\/\//.test(decoded) ? normalizeStreamUrl(decoded) : normalizeStreamUrl(src);
}

type EmbedPage = { html: string; cookie: string; origin: string; url: string };

async function fetchEmbed(embedUrl: string, signal: AbortSignal): Promise<EmbedPage> {
  const url = new URL(embedUrl);
  if (url.protocol !== "https:" || !PLAYER_HOSTS.has(url.hostname)) throw new Error("Unsupported Kodik embed");
  const response = await resilientFetch(url.href, {
    headers: {
      "User-Agent": UA,
      "Accept-Language": "ru-RU,ru;q=0.9",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
    signal,
    cache: "no-store",
  });
  if (!response.ok) throw new Error("kodik embed HTTP " + response.status);
  const html = await response.text();
  const setCookie = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const cookie = setCookie.map(item => item.split(";")[0]).join("; ");
  return { html, cookie, origin: url.origin, url: url.href };
}

async function resolveEmbed(page: EmbedPage, signal: AbortSignal) {
  const { html, cookie, origin, url } = page;
  const body = new URLSearchParams({
    d: varString(html, "domain") || new URL(url).hostname,
    d_sign: varString(html, "d_sign"),
    pd: varString(html, "pd") || varString(html, "domain") || new URL(url).hostname,
    pd_sign: varString(html, "pd_sign"),
    ref: varString(html, "ref"),
    ref_sign: varString(html, "ref_sign"),
    bad_user: "false",
    cdn_is_working: "true",
    type: vInfoField(html, "type"),
    hash: vInfoField(html, "hash"),
    id: vInfoField(html, "id"),
  });
  for (const field of ["link", "secret", "uid"]) {
    const value = vInfoField(html, field);
    if (value) body.set(field, value);
  }
  if (!body.get("type") || !body.get("hash") || !body.get("id")) throw new Error("kodik: embed variables missing");
  const response = await resilientFetch(origin + "/ftor", {
    method: "POST",
    headers: {
      "User-Agent": UA,
      "Accept-Language": "ru-RU,ru;q=0.9",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Origin: origin,
      Referer: url,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body.toString(),
    signal,
    cache: "no-store",
  });
  if (!response.ok) throw new Error("kodik ftor HTTP " + response.status);
  const payload = (await response.json()) as {
    links?: Record<string, { src?: string; type?: string }[]>;
    link?: string;
    default?: number;
  };
  const links = payload.links || {};
  const qualities = Object.keys(links).filter(q => links[q]?.some(item => item.src));
  if (!qualities.length && payload.link) return { url: decodeKodikSrc(payload.link), quality: "auto" };
  if (!qualities.length) throw new Error("kodik: no links");
  let picked = "";
  for (const quality of QUALITY_ORDER) {
    if (qualities.includes(quality)) {
      picked = quality;
      break;
    }
  }
  if (!picked) picked = qualities.sort((a, b) => Number(b) - Number(a))[0];
  const item = links[picked].find(entry => entry.src);
  if (!item?.src) throw new Error("kodik: empty link");
  return { url: decodeKodikSrc(item.src), quality: picked };
}

type KodikEpisode = { episode: number; title: string; url: string };
type KodikSeason = { season: number; episodes: KodikEpisode[] };

function attr(tag: string, name: string) {
  const match = tag.match(new RegExp(name + '="([^"]*)"'));
  return match ? match[1] : "";
}

function parseSeasons(html: string): KodikSeason[] {
  const start = html.indexOf('class="series-options"');
  if (start < 0) return [];
  const block = html.slice(start);
  const parts = block.split(/<div class="season-(\d+)">/);
  const seasons: KodikSeason[] = [];
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const season = Number(parts[i]);
    if (!Number.isFinite(season)) continue;
    const content = parts[i + 1].split("</div>")[0];
    const episodes: KodikEpisode[] = [];
    for (const option of content.matchAll(/<option\b[^>]*>/g)) {
      const tag = option[0];
      const episode = Number(attr(tag, "value"));
      const id = attr(tag, "data-id");
      const hash = attr(tag, "data-hash");
      if (!Number.isFinite(episode) || !id || !hash) continue;
      episodes.push({
        episode,
        title: attr(tag, "data-title").replace(/&quot;/g, '"').replace(/&amp;/g, "&").trim(),
        url: "",
      });
    }
    if (episodes.length) {
      episodes.sort((a, b) => a.episode - b.episode);
      seasons.push({ season, episodes });
    }
  }
  return seasons.sort((a, b) => a.season - b.season);
}

function withEpisode(embedUrl: string, season: number, episode: number) {
  const url = new URL(embedUrl);
  url.searchParams.set("season", String(season));
  url.searchParams.set("episode", String(episode));
  return url.href;
}

const cache = new Map<string, { expires: number; value: unknown }>();

function cacheGet(key: string) {
  const item = cache.get(key);
  if (!item || item.expires <= Date.now()) return undefined;
  return item.value;
}

function cacheSet(key: string, value: unknown, ttl: number) {
  if (cache.size > 300) {
    for (const [k, item] of cache) if (item.expires <= Date.now()) cache.delete(k);
    while (cache.size > 300) cache.delete(cache.keys().next().value as string);
  }
  cache.set(key, { expires: Date.now() + ttl, value });
}

function normalizeEmbedUrl(raw: string) {
  const value = raw.trim();
  if (!value) return "";
  const url = new URL(value.startsWith("//") ? "https:" + value : value);
  if (url.protocol !== "https:" || !PLAYER_HOSTS.has(url.hostname)) return "";
  return url.href;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 24000);
  const signal = controller.signal;
  try {
    const seasonParam = params.get("season");
    const episodeParam = params.get("episode");
    const embedParam = params.get("embed");
    if (embedParam && seasonParam !== null && episodeParam !== null) {
      const embed = normalizeEmbedUrl(embedParam);
      const season = Number(seasonParam);
      const episode = Number(episodeParam);
      if (!embed) return Response.json({ error: "Unsupported embed" }, { status: 400 });
      if (!Number.isFinite(season) || !Number.isFinite(episode) || season < 1 || episode < 1) {
        return Response.json({ error: "Invalid episode" }, { status: 400 });
      }
      const key = `ep|${embed}|${season}|${episode}`;
      const cached = cacheGet(key);
      if (cached) return Response.json(cached, { headers: { "Cache-Control": "no-store" } });
      const page = await fetchEmbed(withEpisode(embed, season, episode), signal);
      const stream = await resolveEmbed(page, signal);
      const value = { url: stream.url, quality: stream.quality };
      cacheSet(key, value, 180000);
      return Response.json(value, { headers: { "Cache-Control": "no-store" } });
    }

    const title = (params.get("title") || "").trim();
    const original = (params.get("original") || "").trim();
    const year = (params.get("year") || "").trim();
    const serial = params.get("serial") === "1" || params.get("serial") === "true";
    const page = normalizeEmbedUrl(params.get("page") || "");
    if (!page && !title && !original) return Response.json({ error: "Missing title" }, { status: 400 });
    const key = `title|${page || `${title}|${original}|${year}|${serial}`}`;
    const cached = cacheGet(key);
    if (cached) return Response.json(cached, { headers: { "Cache-Control": "no-store" } });

    let embed = page;
    if (!embed) {
      const queries = [...new Set([title, baseTitle(title), original].filter(q => q.length >= 2))];
      let hit: KodikHit | null = null;
      for (const query of queries) {
        const strictHits = await searchKodik(query, signal, true).catch(() => [] as KodikHit[]);
        hit = pickHit(strictHits, title || original, original, year, serial, true);
        if (hit) break;
        const hits = await searchKodik(query, signal).catch(() => [] as KodikHit[]);
        hit = pickHit(hits, title || original, original, year, serial);
        if (hit) break;
      }
      if (!hit?.link) return Response.json({ error: "Not found on Kodik" }, { status: 404 });
      embed = normalizeEmbedUrl(hit.link);
      if (!embed) return Response.json({ error: "Not found on Kodik" }, { status: 404 });
    }

    const basePage = await fetchEmbed(embed, signal);
    const seasons = parseSeasons(basePage.html);
    const isSerialPage = seasons.length > 0 || vInfoField(basePage.html, "type") === "seria";
    if (serial && isSerialPage) {
      if (!seasons.length) {
        // Single-episode page without a season selector: resolve the current page.
        const stream = await resolveEmbed(basePage, signal);
        const value = {
          url: stream.url,
          quality: stream.quality,
          page: embed,
          meta: embed,
          seasons: [{ season: 1, episodes: [{ episode: 1, title: "1 серия", url: stream.url }] }],
        };
        cacheSet(key, value, 240000);
        return Response.json(value, { headers: { "Cache-Control": "no-store" } });
      }
      const firstSeason = seasons[0];
      const firstEpisode = firstSeason.episodes[0];
      const epPage = await fetchEmbed(withEpisode(embed, firstSeason.season, firstEpisode.episode), signal);
      const stream = await resolveEmbed(epPage, signal);
      const resultSeasons: KodikSeason[] = seasons.map(item => ({
        season: item.season,
        episodes: item.episodes.map(entry => ({
          episode: entry.episode,
          title: entry.title || `${entry.episode} серия`,
          url: item.season === firstSeason.season && entry.episode === firstEpisode.episode ? stream.url : "",
        })),
      }));
      const value = { url: stream.url, quality: stream.quality, page: embed, meta: embed, seasons: resultSeasons };
      cacheSet(key, value, 240000);
      return Response.json(value, { headers: { "Cache-Control": "no-store" } });
    }

    const stream = await resolveEmbed(basePage, signal);
    const value = { url: stream.url, quality: stream.quality, page: embed };
    cacheSet(key, value, 240000);
    return Response.json(value, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "kodik resolve failed" },
      { status: 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
