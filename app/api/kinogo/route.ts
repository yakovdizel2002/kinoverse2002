const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BASES = ["https://kinogo.biz", "https://kinogo.ec"];
const PAGE_RE = /^https:\/\/kinogo\.(?:biz|ec)\/\d+-[^"'\s]+\.html$/;

type KinogoHit = { url: string; title: string; year: string; seasons: boolean };

function normalize(value: string) {
  return value.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();
}

function decodeOldPlaylist(file: string) {
  const body = file.slice(2);
  const delimiter = body.slice(0, 2);
  const parts = body.slice(2).split(delimiter).map(token => {
    const k = parseInt(token.slice(-1), 10);
    if (!Number.isFinite(k) || k <= 0) return token;
    return token.length > 32
      ? token.substr(2 * k, token.length - 3 * k - 1) + token.substr(0, k)
      : token;
  });
  return JSON.parse(Buffer.from(parts.join(""), "base64").toString("utf8"));
}

// Current cinemar embeds use the newer playerjs string encoding: a two-char
// numeric delimiter, per-chunk rotation, then base64 of the JSON payload.
function decodePlayerjsPlaylist(file: string) {
  const rest = file.slice(2);
  const delimiter = String.fromCharCode(Number(rest.slice(0, 2)));
  const parts = rest.slice(2).split(delimiter).map(token => {
    const k = parseInt(token.slice(-1), 10);
    if (!Number.isFinite(k) || k <= 0) return token;
    return token.length > 32
      ? token.substr(2 * k, token.length - 3 * k - 1) + token.substr(0, k)
      : token;
  });
  let value = parts.join("");
  const padding = value.length % 4;
  if (padding) value += "=".repeat(4 - padding);
  return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
}

function decodeCinemarPlaylist(file: string) {
  if (!file.startsWith("#2")) throw new Error("playlist is not #2");
  try {
    return decodePlayerjsPlaylist(file);
  } catch {
    return decodeOldPlaylist(file);
  }
}

function parseHits(html: string): KinogoHit[] {
  const hits: KinogoHit[] = [];
  const re = /<div class="shortstory__title"><a href="(https:\/\/kinogo\.(?:biz|ec)\/\d+-[^"]+\.html)"><h2>([\s\S]*?)<\/h2><\/a>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const title = match[2].replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#039;/g, "'").trim();
    const seasons = /сезон|сезон/i.test(title);
    const ym = title.match(/\((\d{4})\)\s*$/);
    const clean = title
      .replace(/\s*\((?:[^)]*\d{4}[^)]*|\d+(?:\s*[-–—]\s*\d+)?\s*сезон[^)]*)\)\s*$/i, "")
      .trim();
    hits.push({ url: match[1], title: clean, year: ym ? ym[1] : "", seasons });
    if (hits.length >= 40) break;
  }
  return hits;
}

async function kinogoFetch(url: string, init: RequestInit = {}) {
  const origin = new URL(url).origin;
  return fetch(url, {
    ...init,
    headers: {
      "User-Agent": UA,
      "Accept-Language": "ru-RU,ru;q=0.9",
      Referer: origin + "/",
      ...(init.headers || {}),
    },
    signal: init.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
    cache: "no-store",
  });
}

async function searchKinogo(query: string) {
  if (!query.trim()) return [];
  for (const base of BASES) {
    try {
      const response = await kinogoFetch(base + "/index.php?do=search", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ do: "search", subaction: "search", story: query }),
      });
      if (!response.ok) continue;
      const hits = parseHits(await response.text());
      if (hits.length) return hits;
    } catch {
      // try the next mirror
    }
  }
  return [];
}

async function payloadForPage(page: string, signal: AbortSignal) {
  const html = await (await kinogoFetch(page, { signal })).text();
  const embed = html.match(/https?:\/\/cinemar\.cc\/embed\/[^"'\s<]+/);
  if (!embed) throw new Error("cinemar embed not found");
  const embedResponse = await fetch(embed[0], {
    headers: { "User-Agent": UA, Referer: new URL(page).origin + "/" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    cache: "no-store",
  });
  if (!embedResponse.ok) throw new Error("cinemar embed HTTP " + embedResponse.status);
  const embedHtml = await embedResponse.text();
  const options = embedHtml.match(/Cinemar\((\{[\s\S]*?\})\)<\/script>/);
  if (options) {
    try {
      const parsed = JSON.parse(options[1]) as { file?: string };
      const playlist = decodeCinemarPlaylist(String(parsed.file || ""));
      const list = Array.isArray(playlist) ? playlist : [playlist];
      const item = list.find(entry => entry && entry.data) || list[0];
      if (item?.data) {
        return {
          data: item.data,
          title: item.title ? String(item.title) : "",
          page,
          embed: embed[0],
        };
      }
    } catch {
      // some pages hide the player config behind a packed script
    }
  }
  // Fall back to the datavex embed that kinogo ships on some pages.
  const datavex = html.match(/https?:\/\/api\.datavex\.ws\/embed\/[^"'\s<]+/);
  if (datavex) {
    return { embed: datavex[0], title: "", page };
  }
  throw new Error("cinemar item payload missing");
}

const cache = new Map<string, { expires: number; value: unknown }>();

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const title = (params.get("title") || "").trim();
  const original = (params.get("original") || "").trim();
  const year = (params.get("year") || "").trim();
  const explicit = params.get("page") || "";
  if (explicit && !PAGE_RE.test(explicit)) {
    return Response.json({ error: "Unsupported page" }, { status: 400 });
  }
  if (!explicit && !title && !original) {
    return Response.json({ error: "Missing title" }, { status: 400 });
  }
  const key = explicit || `${title}|${original}|${year}`;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return Response.json(cached.value);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22000);
  try {
    if (explicit) {
      const value = await payloadForPage(explicit, controller.signal);
      cache.set(key, { expires: Date.now() + 600000, value });
      return Response.json(value);
    }
    const queries = [...new Set([title, title.split(/\s*[:—–-]\s*/)[0].trim(), original].filter(q => q.length >= 2))];
    const candidates: KinogoHit[] = [];
    const seen = new Set<string>();
    for (const query of queries) {
      const hits = await searchKinogo(query).catch(() => []);
      if (!hits.length) continue;
      const wanted = new Set([normalize(title), normalize(query)]);
      const ranked = hits.map(hit => {
        let score = 0;
        const hitTitle = normalize(hit.title);
        if (wanted.has(hitTitle)) score += 12;
        else if ([...wanted].some(w => hitTitle.includes(w) || w.includes(hitTitle))) score += 5;
        if (year && hit.year === year) score += 8;
        else if (year && hit.year) score -= 4;
        if (hit.seasons) score -= 1;
        return { hit, score };
      }).filter(x => x.score >= 5).sort((a, b) => b.score - a.score).slice(0, 4);
      for (const { hit } of ranked) {
        if (seen.has(hit.url)) continue;
        seen.add(hit.url);
        candidates.push(hit);
      }
      if (candidates.length >= 3) break;
    }
    if (!candidates.length) {
      return Response.json({ error: "Not found on kinogo" }, { status: 404 });
    }
    let lastError: unknown = null;
    for (const candidate of candidates.slice(0, 4)) {
      try {
        const value = await payloadForPage(candidate.url, controller.signal);
        cache.set(key, { expires: Date.now() + 600000, value });
        return Response.json(value);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("kinogo lookup failed");
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "kinogo resolve failed" },
      { status: 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
