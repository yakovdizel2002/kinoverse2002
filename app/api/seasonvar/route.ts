import { ProxyAgent, fetch as undiciFetch } from "undici";

const DEFAULT_PAGE = "https://seasonvar.ru/serial-51674-Prazdniki-4-season.html";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// seasonvar.ru is unreachable from the Kazakhstan server, so scrape it through
// the Frankfurt tunnel when one is configured.
const proxyUrl = (process.env.SEASONVAR_PROXY_URL || process.env.REZKA_PROXY_URL || "").trim();
const proxyAgent = proxyUrl ? new ProxyAgent(proxyUrl) : undefined;

function seasonFetch(url: string | URL, init: RequestInit = {}) {
  if (!proxyAgent) return fetch(url, init);
  return undiciFetch(url, { ...init, dispatcher: proxyAgent } as Parameters<typeof undiciFetch>[1]);
}

function decodePlayerjsFile(file: string): string {
  if (!file.startsWith("#2")) return file.startsWith("//") ? "https:" + file : file;
  // Playerjs inserts "//" + base64("ololo") markers into the base64 payload.
  const parts = file.slice(2).split("//");
  const payload = parts.map((part, index) => (index ? part.slice(8) : part)).join("");
  let value = Buffer.from(payload, "base64").toString("utf8");
  if (value.startsWith("//")) value = "https:" + value;
  return value;
}

function normalize(value: string) {
  return value.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();
}

type SearchHit = { url: string; title: string; seasons: number };
type SeasonLink = { season: number; page: string };

function parseSearch(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const blocks = html.split('<div class="pgs-search-wrap">').slice(1);
  for (const block of blocks) {
    const href = block.match(/href="(\/serial-\d+-[^"]+)"/);
    if (!href) continue;
    const info = block.split('<div class="pgs-search-info">').pop() || block;
    const titleMatch = info.match(/<a href="\/serial-\d+-[^"]+"[^>]*>([^<]+)<\/a>/);
    if (!titleMatch) continue;
    const title = titleMatch[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
    if (!title) continue;
    const seasons = Number((block.match(/Сезонов:\s*(\d+)/) || [])[1]) || 1;
    hits.push({ url: "https://seasonvar.ru" + href[1], title, seasons });
    if (hits.length >= 60) break;
  }
  return hits;
}

function parseSeasonLinks(html: string, currentPage: URL): SeasonLink[] {
  const bySeason = new Map<number, string>();
  const re = /<h2[^>]*>[\s\S]*?<a href="(\/serial-\d+-[^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h2>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const text = match[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    const sm = text.match(/(?:^|\D)(\d+)\s*сезон(?:$|[^а-яёa-z0-9])/i);
    if (!sm) continue;
    const num = Number(sm[1]);
    if (!Number.isFinite(num) || num < 1 || num > 60) continue;
    const href = new URL(match[1], currentPage).href;
    if (!bySeason.has(num)) bySeason.set(num, href);
  }
  // Fallback: detect current season number from URL if h2 list was empty
  if (!bySeason.size) {
    const curMatch = currentPage.pathname.match(/-0*(\d+)-+se(?:a)?zon/i);
    const curNum = curMatch ? Number(curMatch[1]) : 1;
    bySeason.set(curNum || 1, currentPage.href);
  }
  return [...bySeason.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([season, page]) => ({ season, page }));
}

async function fetchHtml(page: URL) {
  const headers = { "User-Agent": UA, "Accept-Language": "ru-RU,ru;q=0.9" };
  const pageResponse = await seasonFetch(page, {
    headers,
    signal: AbortSignal.timeout(15000),
    cache: "no-store",
  });
  if (!pageResponse.ok) throw new Error("seasonvar HTTP " + pageResponse.status);
  return pageResponse.text();
}

async function resolvePage(page: URL, preferFirstSeason = false) {
  const headers = { "User-Agent": UA, "Accept-Language": "ru-RU,ru;q=0.9" };
  let target = page;
  let html = await fetchHtml(target);
  const seasons = parseSeasonLinks(html, target);

  if (preferFirstSeason && seasons.length > 1 && seasons[0].page !== target.href) {
    const firstUrl = new URL(seasons[0].page);
    if (allowed(firstUrl)) {
      target = firstUrl;
      html = await fetchHtml(target);
    }
  }

  const currentSeason =
    seasons.find(s => s.page === target.href)?.season ||
    Number(target.pathname.match(/-0*(\d+)-+se(?:a)?zon/i)?.[1]) ||
    1;

  const playlist = html.match(/['"](\/playls2\/[^'"]+plist\.txt[^'"]*)['"]/);
  if (!playlist) throw new Error("playlist not found");
  const playlistUrl = new URL(playlist[1], target).href;
  const listResponse = await seasonFetch(playlistUrl, {
    headers: { ...headers, Referer: target.href },
    signal: AbortSignal.timeout(15000),
    cache: "no-store",
  });
  if (!listResponse.ok) throw new Error("playlist HTTP " + listResponse.status);
  const raw = await listResponse.json();
  if (!Array.isArray(raw) || !raw.length) throw new Error("empty playlist");
  type SvItem = { title?: string; file?: string; folder?: SvItem[] };
  const flat: SvItem[] = [];
  const collect = (items: SvItem[]) => {
    for (const item of items) {
      if (Array.isArray(item?.folder)) collect(item.folder);
      else if (item?.file) flat.push(item);
    }
  };
  collect(raw as SvItem[]);
  const episodes = flat
    .map((item: SvItem, index: number) => ({
      episode: index + 1,
      title: String(item.title || index + 1).replace(/<[^>]+>/g, "").trim(),
      url: decodePlayerjsFile(String(item.file || "")),
    }))
    .filter((item: { url: string }) => /^https?:\/\/.+\.mp4/i.test(item.url));
  if (!episodes.length) throw new Error("no mp4 in playlist");
  return {
    page: target.href,
    season: currentSeason,
    url: episodes[0].url,
    episodes,
    seasons,
  };
}

async function searchPage(query: string): Promise<URL | null> {
  const headers = { "User-Agent": UA, "Accept-Language": "ru-RU,ru;q=0.9" };
  const response = await seasonFetch(
    "https://seasonvar.ru/?mode=search&query=" + encodeURIComponent(query),
    { headers, signal: AbortSignal.timeout(15000), cache: "no-store" },
  );
  if (!response.ok) return null;
  const hits = parseSearch(await response.text());
  if (!hits.length) return null;
  const wanted = normalize(query);
  const ranked = hits.map(hit => {
    const title = normalize(hit.title);
    let score = 0;
    if (title === wanted) score += 20;
    else if (title.startsWith(wanted) || title.includes(wanted)) score += 8;
    else if (wanted.includes(title)) score += 5;
    score += Math.min(hit.seasons, 20) * 0.1;
    return { hit, score };
  }).filter(x => x.score >= 5).sort((a, b) => b.score - a.score);
  return ranked.length ? new URL(ranked[0].hit.url) : null;
}

function allowed(page: URL) {
  return page.protocol === "https:" && page.hostname === "seasonvar.ru" && page.pathname.startsWith("/serial-");
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const requested = params.get("page");
  const query = (params.get("q") || "").trim();
  const original = (params.get("original") || "").trim();
  try {
    let page: URL;
    let preferFirstSeason = false;
    if (requested) {
      page = new URL(requested);
      if (!allowed(page)) return Response.json({ error: "Unsupported page" }, { status: 400 });
    } else if (query || original) {
      let found: URL | null = null;
      for (const candidate of [...new Set([query, original].filter(Boolean))]) {
        found = await searchPage(candidate).catch(() => null);
        if (found) break;
      }
      if (!found) return Response.json({ error: "Not found on seasonvar" }, { status: 404 });
      if (!allowed(found)) return Response.json({ error: "Unsupported page" }, { status: 400 });
      page = found;
      preferFirstSeason = true;
    } else {
      page = new URL(DEFAULT_PAGE);
    }
    const result = await resolvePage(page, preferFirstSeason);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "seasonvar resolve failed" },
      { status: 502 },
    );
  }
}
