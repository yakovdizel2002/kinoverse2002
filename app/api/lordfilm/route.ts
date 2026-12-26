const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BASE = "https://lordfilm.live";

type LordfilmItem = {
  id: string;
  slug: string;
  title: string;
  original: string;
  year: string;
  kind: string;
  embed: string;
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
    if (cTokens.some(other => token.length >= 4 ? editDistanceAtMostOne(token, other) : token === other)) matched++;
  }
  const coverage = matched / Math.max(qTokens.length, cTokens.length);
  if (qTokens.every(token => cTokens.some(other => token.length >= 4 ? editDistanceAtMostOne(token, other) : token === other))) {
    return Math.max(coverage, 0.85);
  }
  if (c.includes(q) || q.includes(c)) return Math.max(coverage, 0.65);
  return coverage;
}

function decodeEntities(value: string) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\\u0026/g, "&")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

function parseItems(rawHtml: string): LordfilmItem[] {
  const html = rawHtml.replace(/\\"/g, '"').replace(/\\u0026/g, "&");
  const chunks = html.split('{"id":"').slice(1);
  const items: LordfilmItem[] = [];
  for (const body of chunks) {
    const chunk = '{"id":"' + body.slice(0, 8000);
    const id = chunk.match(/^\{"id":"(\d+)"/);
    const slug = chunk.match(/"slug":"([^"]+)"/);
    const title = chunk.match(/"title":"((?:[^"\\]|\\.)*)"/);
    const embed = chunk.match(/"player_collaps":"(https?:\/\/[^"]+)"/);
    if (!id || !slug || !title || !embed) continue;
    const year = chunk.match(/"year":(\d{4})/);
    const kind = chunk.match(/"lf_media_kind":"(movie|tv)"/);
    const orig = chunk.match(/"lf_original_title":"((?:[^"\\]|\\.)*)"/) || chunk.match(/"name":"((?:[^"\\]|\\.)*)"/);
    items.push({
      id: id[1],
      slug: slug[1],
      title: decodeEntities(title[1]).trim(),
      original: orig ? decodeEntities(orig[1]).trim() : "",
      year: year ? year[1] : "",
      kind: kind ? kind[1] : "",
      embed: embed[1],
    });
  }
  const seen = new Set<string>();
  return items.filter(item => {
    if (seen.has(item.id + "|" + item.embed)) return false;
    seen.add(item.id + "|" + item.embed);
    return true;
  });
}

async function searchLordfilm(query: string, signal: AbortSignal) {
  if (!query.trim()) return [];
  const response = await fetch(BASE + "/search?q=" + encodeURIComponent(query), {
    headers: {
      "User-Agent": UA,
      "Accept-Language": "ru-RU,ru;q=0.9",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    cache: "no-store",
  });
  if (!response.ok) return [];
  return parseItems(await response.text());
}

function pickItem(
  items: LordfilmItem[],
  title: string,
  original: string,
  year: string,
  serial: boolean,
): LordfilmItem | null {
  const wanted = [title, baseTitle(title), original, baseTitle(original)].filter(Boolean);
  let best: { item: LordfilmItem; score: number } | null = null;
  for (const item of items) {
    if (!item.embed) continue;
    const cleanTitle = item.title.replace(/\s*\((?:19|20)\d{2}[^)]*\)\s*$/, "").trim();
    const candidates = [cleanTitle, baseTitle(cleanTitle), item.original].filter(Boolean);
    let sim = 0;
    for (const w of wanted) {
      for (const c of candidates) sim = Math.max(sim, tokenScore(w, c));
    }
    if (sim < 0.75) continue;
    const itemYear = Number(item.year) || 0;
    const targetYear = Number(year) || 0;
    if (itemYear && targetYear && Math.abs(itemYear - targetYear) > 1) continue;
    let score = sim * 10;
    if (itemYear && targetYear) score += itemYear === targetYear ? 5 : -2;
    if (item.kind) {
      const isSeries = item.kind === "tv";
      score += isSeries === serial ? 2 : -4;
    }
    if (!best || score > best.score) best = { item, score };
  }
  return best && best.score >= 9 ? best.item : null;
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
  const serial = params.get("serial") === "1" || params.get("serial") === "true";
  if (!title && !original) return Response.json({ error: "Missing title" }, { status: 400 });
  const key = `title|${title}|${original}|${year}|${serial}`;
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
      const items = await searchLordfilm(query, signal).catch(() => [] as LordfilmItem[]);
      const item = pickItem(items, title || original, original, year, serial);
      if (!item) continue;
      const value = {
        embed: item.embed,
        page: `${BASE}/movie/${item.id}/${item.slug}`,
        title: item.title,
        meta: item.id,
      };
      cacheSet(key, value, 240000);
      return Response.json(value, { headers: { "Cache-Control": "no-store" } });
    }
    return Response.json({ error: "Not found on lordfilm" }, { status: 404 });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "lordfilm resolve failed" },
      { status: 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
