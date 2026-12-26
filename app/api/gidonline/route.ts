import { FRONT_UA, extractDatavexId, pickFrontHit, type FrontHit } from "../dvsearch";

const BASE = "https://gidonline.pro";

function decode(value: string) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseHits(html: string): FrontHit[] {
  const hits: FrontHit[] = [];
  for (const block of html.split('<article class="movie-card">').slice(1)) {
    const link = block.match(/<h2 class="movie-title"><a href="(https:\/\/gidonline\.pro\/[^"]+\.html)">([\s\S]*?)<\/a><\/h2>/);
    if (!link) continue;
    const yearMatch = block.match(/class="movie-year"><a[^>]*>(\d{4})<\/a>/) ||
      link[1].match(/-(\d{4})\.html$/);
    hits.push({ url: link[1], title: decode(link[2]), year: yearMatch ? yearMatch[1] : "" });
    if (hits.length >= 40) break;
  }
  return hits;
}

async function searchGidonline(query: string, signal: AbortSignal) {
  if (!query.trim()) return [];
  const response = await fetch(BASE + "/index.php?do=search", {
    method: "POST",
    headers: {
      "User-Agent": FRONT_UA,
      "Accept-Language": "ru-RU,ru;q=0.9",
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: BASE + "/",
    },
    body: new URLSearchParams({ do: "search", subaction: "search", story: query }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    cache: "no-store",
  });
  if (!response.ok) return [];
  return parseHits(await response.text());
}

async function resolvePage(page: string, signal: AbortSignal) {
  const response = await fetch(page, {
    headers: { "User-Agent": FRONT_UA, "Accept-Language": "ru-RU,ru;q=0.9", Referer: BASE + "/" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("gidonline page HTTP " + response.status);
  const html = await response.text();
  const id = extractDatavexId(html);
  if (!id) throw new Error("gidonline: embed not found");
  return { embed: `https://api.datavex.ws/embed/movie/${id}`, page, meta: id };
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

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const title = (params.get("title") || "").trim();
  const original = (params.get("original") || "").trim();
  const year = (params.get("year") || "").trim();
  if (!title && !original) return Response.json({ error: "Missing title" }, { status: 400 });
  const key = `title|${title}|${original}|${year}`;
  const cached = cacheGet(key);
  if (cached) return Response.json(cached, { headers: { "Cache-Control": "no-store" } });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22000);
  const signal = controller.signal;
  try {
    const queries = [...new Set([
      title,
      title.split(/\s*[:—–-]\s*/)[0].trim(),
      original,
      original.split(/\s*[:—–-]\s*/)[0].trim(),
    ].filter(q => q.length >= 2))];
    for (const query of queries) {
      const hits = await searchGidonline(query, signal).catch(() => [] as FrontHit[]);
      const hit = pickFrontHit(hits, title || original, original, year);
      if (!hit) continue;
      const value = await resolvePage(hit.url, signal);
      cacheSet(key, value, 240000);
      return Response.json(value, { headers: { "Cache-Control": "no-store" } });
    }
    return Response.json({ error: "Not found on gidonline" }, { status: 404 });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "gidonline resolve failed" },
      { status: 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
