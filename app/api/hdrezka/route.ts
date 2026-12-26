import { Agent, ProxyAgent, fetch as undiciFetch } from "undici";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const origin = new URL(process.env.REZKA_ORIGIN || "https://hdrezka.me");
const BASE = origin.origin;
if (origin.protocol !== "https:") throw new Error("REZKA_ORIGIN must use HTTPS");
const proxy = process.env.REZKA_PROXY_URL
  ? new ProxyAgent(process.env.REZKA_PROXY_URL)
  : undefined;
const direct = new Agent({ connect: { timeout: 3500 } });
let retryAt = 0;
class SourceOffline extends Error {}

type RezkaOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  ip?: string;
  signal?: AbortSignal;
};

const dohCache = new Map<string, { ip: string; expires: number }>();
const agentCache = new Map<string, Agent>();

async function resolveDoh(host: string) {
  const cached = dohCache.get(host);
  if (cached && cached.expires > Date.now()) return cached.ip;
  const response = await fetch("https://dns.google/resolve?name=" + encodeURIComponent(host) + "&type=A", {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("DoH HTTP " + response.status);
  const data = (await response.json()) as { Answer?: { type?: number; data?: string }[] };
  const ip = data.Answer?.find(item => item.type === 1)?.data;
  if (!ip) throw new Error("DoH returned no address for " + host);
  dohCache.set(host, { ip, expires: Date.now() + 600000 });
  return ip;
}

function dohAgent(host: string, ip: string) {
  const key = host + "|" + ip;
  let agent = agentCache.get(key);
  if (!agent) {
    agent = new Agent({
      connect: {
        lookup: (_hostname, options, callback) => {
          if ((options as { all?: boolean })?.all) {
            (callback as unknown as (err: null, addresses: { address: string; family: number }[]) => void)(null, [
              { address: ip, family: 4 },
            ]);
            return;
          }
          callback(null, ip, 4);
        },
      },
    });
    agentCache.set(key, agent);
  }
  return agent;
}

// hdrezka signs CDN URLs for the requester IP. Forward the visitor's IP through
// CF-Connecting-IP so the signed link belongs to the visitor, not to this server.
async function rezkaFetch(pathOrUrl: string, options: RezkaOptions = {}) {
  const url = pathOrUrl.startsWith("http") ? pathOrUrl : BASE + pathOrUrl;
  const headers: Record<string, string> = {
    "User-Agent": UA,
    "Accept-Language": "ru-RU,ru;q=0.9",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    Referer: BASE + "/",
    ...(options.ip ? { "CF-Connecting-IP": options.ip } : {}),
    ...(options.headers || {}),
  };
  const init: RequestInit = {
    method: options.method || "GET",
    headers,
    body: options.body,
    redirect: "follow",
    cache: "no-store",
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
  };
  if (Date.now() < retryAt) throw new SourceOffline();
  try {
    return await send();
  } catch (error) {
    if (init.signal?.aborted) throw error;
    retryAt = Date.now() + 30000;
    throw new SourceOffline();
  }

  async function send() {
    const target = new URL(url);
    try {
      return await undiciFetch(url, { ...init, dispatcher: proxy || direct } as Parameters<typeof undiciFetch>[1]);
    } catch (error) {
      const message = String((error as { cause?: unknown })?.cause || error);
      if (proxy || !/ENOTFOUND|EAI_AGAIN/i.test(message)) throw error;
      const ip = await resolveDoh(target.hostname);
      return undiciFetch(url, { ...init, dispatcher: dohAgent(target.hostname, ip) } as Parameters<typeof undiciFetch>[1]);
    }
  }
}

function decodeEntities(value: string) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

function normalize(value: string) {
  return value.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();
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
  const qTokens = q.split(" ");
  const cTokens = c.split(" ");
  let matched = 0;
  for (const token of qTokens) {
    if (token.length >= 4 ? cTokens.some(other => editDistanceAtMostOne(token, other)) : cTokens.includes(token)) matched++;
  }
  const coverage = matched / Math.max(qTokens.length, cTokens.length);
  if (qTokens.every(token => token.length >= 4 ? cTokens.some(other => editDistanceAtMostOne(token, other)) : cTokens.includes(token))) {
    return Math.max(coverage, 0.85);
  }
  if (c.includes(q) || q.includes(c)) return Math.max(coverage, 0.65);
  return coverage;
}

type SearchHit = { url: string; title: string; info: string; serial: boolean };

function parseSearch(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const re = /<a href="(https:\/\/[^/"\s]+\/(?:films|series|animation|cartoons|show|documovie|docuseries|standup)\/[^"]+\.html)"><span class="enty">([\s\S]*?)<\/span>([^<]*)(?:<span class="rating">[\s\S]*?<\/span>)?<\/a>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    if (!match[1].startsWith(BASE + "/")) continue;
    const info = decodeEntities(match[3]).replace(/\s+/g, " ").trim();
    hits.push({
      url: match[1],
      title: decodeEntities(match[2].replace(/<[^>]+>/g, "")).trim(),
      info,
      serial: /сериал/i.test(info) || match[1].includes("/series/"),
    });
    if (hits.length >= 40) break;
  }
  return hits;
}

async function searchRezka(query: string, ip: string, signal: AbortSignal) {
  if (!query.trim()) return [];
  const response = await rezkaFetch("/engine/ajax/search.php?q=" + encodeURIComponent(query), {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Referer: BASE + "/",
    },
    body: "q=" + encodeURIComponent(query),
    ip, signal,
  });
  if (!response.ok) throw new SourceOffline();
  const html = await response.text();
  if (/Проверяем, что вы не бот|<title>Just a moment/i.test(html)) throw new SourceOffline();
  return parseSearch(html);
}

function pickStreams(raw: string | undefined) {
  if (!raw) return [] as { quality: string; url: string }[];
  const value = raw.replace(/\\\//g, "/");
  const found: { quality: string; url: string }[] = [];
  const re = /\[([^\]]+)\](https?:\/\/[^,\s]+?\.mp4):hls:manifest\.m3u8/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(value))) {
    const quality = match[1].replace(/<[^>]+>/g, "").trim();
    found.push({ quality, url: match[2] + ":hls:manifest.m3u8" });
  }
  if (found.length) return found;
  const plain = /\[([^\]]+)\](https?:\/\/[^,\s]+?\.mp4)/g;
  while ((match = plain.exec(value))) {
    const quality = match[1].replace(/<[^>]+>/g, "").trim();
    found.push({ quality, url: match[2] });
  }
  return found;
}

const QUALITY_ORDER = ["1080p", "720p", "480p", "360p"];

function bestStream(raw: string | undefined) {
  const streams = pickStreams(raw).filter(item => !/ultra|premium/i.test(item.quality));
  if (!streams.length) return null;
  for (const quality of QUALITY_ORDER) {
    const exact = streams.find(item => new RegExp("(^|\\b)" + quality + "(\\b|$)").test(item.quality));
    if (exact) return exact;
  }
  return streams[0];
}

function jsonStringField(html: string, field: string) {
  const match = html.match(new RegExp('"' + field + '":"((?:[^"\\\\]|\\\\.)*)"'));
  if (!match) return undefined;
  try {
    return JSON.parse('"' + match[1] + '"') as string;
  } catch {
    return match[1].replace(/\\\//g, "/");
  }
}

function parseInitArgs(html: string) {
  const match = html.match(/sof\.tv\.initCDN(?:Series|Movies)Events\(([^)]*)\)/);
  if (!match) return null;
  const args = match[1].split(",").map(item => item.trim());
  return {
    id: args[0]?.replace(/['"]/g, "") || "",
    translator: args[1]?.replace(/['"]/g, "") || "",
  };
}

async function filmPage(page: string, ip: string, signal: AbortSignal) {
  const pageUrl = new URL(page);
  if (pageUrl.origin !== BASE) throw new Error("Unsupported page");
  const response = await rezkaFetch(pageUrl.href, { ip, signal });
  if (!response.ok) throw new Error("hdrezka page HTTP " + response.status);
  const html = await response.text();
  const streams = jsonStringField(html, "streams");
  const init = parseInitArgs(html);
  return { html, streams, init };
}

async function ajaxEpisodes(id: string, translator: string, ip: string, pageUrl: string, signal: AbortSignal) {
  const t = Date.now();
  const body = `id=${encodeURIComponent(id)}&translator_id=${encodeURIComponent(translator)}&favs=&action=get_episodes&t=${t}`;
  const response = await rezkaFetch("/ajax/get_cdn_series/?t=" + t, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Referer: pageUrl,
    },
    body,
    ip,
    signal,
  });
  if (!response.ok) throw new Error("hdrezka episodes HTTP " + response.status);
  const text = await response.text();
  let payload: { success?: boolean; seasons?: string; episodes?: string };
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error("hdrezka episodes: bad JSON");
  }
  if (!payload.success) throw new Error("hdrezka episodes: " + text.slice(0, 120));
  const seasons: number[] = [];
  for (const m of (payload.seasons || "").matchAll(/data-tab_id="(\d+)"/g)) {
    seasons.push(Number(m[1]));
  }
  const grouped = new Map<number, number[]>();
  for (const m of (payload.episodes || "").matchAll(/data-id="\d+"\s+data-season_id="(\d+)"\s+data-episode_id="(\d+)"/g)) {
    const season = Number(m[1]);
    const episode = Number(m[2]);
    if (!grouped.has(season)) grouped.set(season, []);
    if (!grouped.get(season)!.includes(episode)) grouped.get(season)!.push(episode);
  }
  for (const season of seasons) if (!grouped.has(season)) grouped.set(season, []);
  const list = [...grouped.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([season, episodes]) => ({ season, episodes: episodes.sort((a, b) => a - b) }))
    .filter(item => item.episodes.length);
  return list;
}

async function ajaxStream(id: string, translator: string, season: number, episode: number, ip: string, pageUrl: string, signal: AbortSignal) {
  const t = Date.now();
  const body = `id=${encodeURIComponent(id)}&translator_id=${encodeURIComponent(translator)}&season=${season}&episode=${episode}&favs=&action=get_stream&t=${t}`;
  const response = await rezkaFetch("/ajax/get_cdn_series/?t=" + t, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Referer: pageUrl,
    },
    body,
    ip,
    signal,
  });
  if (!response.ok) throw new Error("hdrezka stream HTTP " + response.status);
  const text = await response.text();
  let payload: { success?: boolean; url?: string; message?: string };
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error("hdrezka stream: bad JSON");
  }
  if (!payload.success || !payload.url) throw new Error("hdrezka stream: " + (payload.message || "no url"));
  const stream = bestStream(payload.url);
  if (!stream) throw new Error("No HLS URL in hdrezka stream");
  return stream.url;
}

function visitorIp(request: Request) {
  const headers = request.headers;
  const raw =
    headers.get("cf-connecting-ip") ||
    (headers.get("x-forwarded-for") || "").split(",")[0] ||
    headers.get("x-real-ip") ||
    "";
  const ip = raw.trim();
  if (!/^[0-9a-fA-F:.]{3,45}$/.test(ip)) return "";
  if (/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|::ffff:127\.)/i.test(ip)) return "";
  return ip;
}

const cache = new Map<string, { expires: number; value: unknown }>();

function cacheGet(key: string) {
  const item = cache.get(key);
  if (!item || item.expires <= Date.now()) return undefined;
  return item.value;
}

function cacheSet(key: string, value: unknown, ttl: number) {
  if (cache.size > 300) {
    for (const [k, item] of cache) {
      if (item.expires <= Date.now()) cache.delete(k);
    }
    while (cache.size > 300) cache.delete(cache.keys().next().value as string);
  }
  cache.set(key, { expires: Date.now() + ttl, value });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const ip = visitorIp(request);
  const page = (params.get("page") || "").trim();
  const title = (params.get("title") || "").trim();
  const original = (params.get("original") || "").trim();
  const year = (params.get("year") || "").trim();
  const serial = params.get("serial") === "1" || params.get("serial") === "true";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 24000);
  const signal = controller.signal;
  try {
    // Episode lookup for an already resolved series page.
    const episodeParam = params.get("episode");
    const seasonParam = params.get("season");
    const id = (params.get("id") || "").trim();
    const translator = (params.get("translator") || "").trim();
    if (episodeParam !== null && seasonParam !== null && id && translator) {
      if (!/^\d+$/.test(id) || !/^\d+$/.test(translator)) {
        return Response.json({ error: "Unsupported series id" }, { status: 400 });
      }
      const season = Number(seasonParam);
      const episode = Number(episodeParam);
      if (!Number.isFinite(season) || !Number.isFinite(episode) || season < 1 || episode < 1) {
        return Response.json({ error: "Invalid episode" }, { status: 400 });
      }
      const key = `ep|${ip}|${id}|${translator}|${season}|${episode}`;
      const cached = cacheGet(key);
      if (cached) return Response.json(cached, { headers: { "Cache-Control": "no-store" } });
      const pageUrl = page && page.startsWith(BASE + "/") ? page : BASE + "/";
      const url = await ajaxStream(id, translator, season, episode, ip, pageUrl, signal);
      const value = { url };
      cacheSet(key, value, 180000);
      return Response.json(value, { headers: { "Cache-Control": "no-store" } });
    }

    if (page && !page.startsWith(BASE + "/")) {
      return Response.json({ error: "Unsupported page" }, { status: 400 });
    }
    if (!page && !title && !original) {
      return Response.json({ error: "Missing title" }, { status: 400 });
    }
    const key = `title|${ip}|${page || `${title}|${original}|${year}|${serial}`}`;
    const cached = cacheGet(key);
    if (cached) return Response.json(cached, { headers: { "Cache-Control": "no-store" } });

    let pageUrl = page;
    if (!pageUrl) {
      const queries = [...new Set([title, title.split(/\s*[:—–-]\s*/)[0].trim(), original].filter(q => q.length >= 2))];
      const candidates: SearchHit[] = [];
      const seen = new Set<string>();
      for (const query of queries) {
        const hits = await searchRezka(query, ip, signal);
        if (!hits.length) continue;
        const ranked = hits
          .map(hit => {
            const infoTitles = hit.info
              .replace(/^\s*\(|\)\s*$/g, "")
              .replace(/,\s*(?:сериал|мультфильм|аниме|телешоу|документальный)?[^,]*\d{4}[\s\S]*$/i, "")
              .split(/\s*\/\s*/)
              .map(part => part.trim())
              .filter(Boolean);
            const candidateTitles = [hit.title, ...infoTitles];
            const wantedTitles = [title, original].filter(Boolean);
            let bestSim = 0;
            for (const w of wantedTitles) {
              for (const c of candidateTitles) {
                const sim = tokenScore(w, c);
                if (sim > bestSim) bestSim = sim;
              }
            }
            let score = bestSim * 10;
            if (score < 5.5) return { hit, score: -1 };
            if (year && hit.info.includes(year)) score += 5;
            else if (year) score -= 1;
            score += hit.serial === serial ? 2 : -5;
            return { hit, score };
          })
          .filter(item => item.score >= 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 3);
        for (const { hit } of ranked) {
          if (seen.has(hit.url)) continue;
          seen.add(hit.url);
          candidates.push(hit);
        }
        if (candidates.length >= 2) break;
      }
      if (!candidates.length) {
        return Response.json({ error: "Not found on hdrezka" }, { status: 404 });
      }
      pageUrl = candidates[0].url;
    }

    const { html, streams, init } = await filmPage(pageUrl, ip, signal);
    const isSeriesPage = pageUrl.includes("/series/") || /initCDNSeriesEvents/.test(html) || /data-episode_id/.test(html);
    if (isSeriesPage && init?.id && init?.translator) {
      const seasonsList = await ajaxEpisodes(init.id, init.translator, ip, pageUrl, signal);
      if (!seasonsList.length) throw new Error("hdrezka: no episodes");
      const firstSeason = seasonsList[0];
      const firstEpisode = firstSeason.episodes[0];
      const inline = bestStream(streams);
      const firstUrl = inline?.url || (await ajaxStream(init.id, init.translator, firstSeason.season, firstEpisode, ip, pageUrl, signal));
      const seasons = seasonsList.map(item => ({
        season: item.season,
        episodes: item.episodes.map(episode => ({
          episode,
          url: item.season === firstSeason.season && episode === firstEpisode ? firstUrl : "",
        })),
      }));
      const value = { url: firstUrl, page: pageUrl, meta: `${init.id}:${init.translator}`, seasons };
      cacheSet(key, value, 240000);
      return Response.json(value, { headers: { "Cache-Control": "no-store" } });
    }

    const stream = bestStream(streams);
    if (!stream) throw new Error("No HLS URL on hdrezka page");
    const value = { url: stream.url, quality: stream.quality, page: pageUrl };
    cacheSet(key, value, 240000);
    return Response.json(value, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SourceOffline) return Response.json(
      { error: "HDRezka temporarily unavailable" },
      { status: 503, headers: { "Retry-After": "30", "Cache-Control": "no-store" } },
    );
    return Response.json(
      { error: error instanceof Error ? error.message : "hdrezka resolve failed" },
      { status: 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
