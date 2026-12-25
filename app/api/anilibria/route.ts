import { resilientFetch } from "../doh";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BASES = ["https://aniliberty.top/api/v1", "https://anilibria.top/api/v1"];
const QUALITY_ORDER = ["hls_1080", "hls_720", "hls_480"] as const;

type AnilibriaName = { main?: string; english?: string; alternative?: string };
type AnilibriaRelease = {
  id: number;
  year?: number;
  type?: { value?: string; description?: string };
  name?: AnilibriaName;
  alias?: string;
  episodes_total?: number | null;
  episodes?: AnilibriaEpisode[];
};

type AnilibriaEpisode = {
  id?: string;
  name?: string | null;
  name_english?: string | null;
  ordinal?: number;
  sort_order?: number;
  hls_480?: string;
  hls_720?: string;
  hls_1080?: string;
};

function normalize(value: string) {
  return value.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();
}

function baseTitle(value: string) {
  return value
    .replace(/\s*[\[(][^\])]*[\])]\s*$/g, "")
    .replace(/\s+\d+\s*$/g, "")
    .trim();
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
  for (const token of qTokens) if (cTokens.includes(token)) matched++;
  const coverage = matched / Math.max(qTokens.length, cTokens.length);
  if (c.includes(q) || q.includes(c)) return Math.max(coverage, 0.7);
  return coverage;
}

async function apiGet(path: string, signal: AbortSignal) {
  let lastError: unknown;
  for (const base of BASES) {
    try {
      const response = await resilientFetch(base + path, {
        headers: { "User-Agent": UA, Accept: "application/json" },
        signal,
        cache: "no-store",
      });
      if (!response.ok) {
        lastError = new Error("anilibria HTTP " + response.status);
        continue;
      }
      return await response.json();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("anilibria request failed");
}

async function searchReleases(query: string, signal: AbortSignal): Promise<AnilibriaRelease[]> {
  const payload = await apiGet("/anime/catalog/releases?limit=20&f%5Bsearch%5D=" + encodeURIComponent(query), signal);
  return Array.isArray(payload?.data) ? (payload.data as AnilibriaRelease[]) : [];
}

function pickRelease(
  list: AnilibriaRelease[],
  title: string,
  original: string,
  year: string,
  serial: boolean,
): AnilibriaRelease | null {
  const wanted = normalize(baseTitle(title));
  const wantedOriginal = original ? normalize(baseTitle(original)) : "";
  const targetYear = Number(year) || 0;
  let best: { release: AnilibriaRelease; score: number } | null = null;
  for (const release of list) {
    if (!release?.id) continue;
    const releaseYear = Number(release.year) || 0;
    // A release from a different year is almost always a different show.
    if (releaseYear && targetYear && Math.abs(releaseYear - targetYear) > 1) continue;
    const variants = [release.name?.main, release.name?.english, release.name?.alternative, release.alias]
      .filter((value): value is string => Boolean(value));
    const bases = variants.map(baseTitle).filter(Boolean);
    const normalizedBases = bases.map(normalize);
    const normalizedVariants = variants.map(normalize);
    const exact =
      (wanted && normalizedBases.includes(wanted)) ||
      (wantedOriginal && normalizedBases.includes(wantedOriginal));
    let titleScore = 0;
    if (exact) titleScore = 1;
    else {
      for (const candidate of bases) titleScore = Math.max(titleScore, tokenScore(title, candidate));
      if (wantedOriginal) {
        for (const candidate of bases) titleScore = Math.max(titleScore, tokenScore(original, candidate));
      }
    }
    // Non-exact matches need most of the words to line up; short titles cannot
    // be matched by substring against longer unrelated titles.
    if (!exact && titleScore < 0.75) continue;
    if (!exact && wanted.length <= 5 && !normalizedVariants.some(value => value.startsWith(wanted + " "))) continue;
    let score = titleScore * 30;
    if (releaseYear && targetYear) score += releaseYear === targetYear ? 10 : 4;
    const kind = String(release.type?.value || "").toUpperCase();
    if (serial && ["TV", "ONA", "OVA", "DORAMA"].includes(kind)) score += 3;
    if (!serial && kind === "MOVIE") score += 3;
    if (release.episodes_total) score += Math.min(release.episodes_total, 24) * 0.1;
    if (!best || score > best.score) best = { release, score };
  }
  return best && best.score >= 16 ? best.release : null;
}

function stripQuery(url: string) {
  const index = url.indexOf("?");
  return index >= 0 ? url.slice(0, index) : url;
}

function episodeStream(episode: AnilibriaEpisode) {
  for (const key of QUALITY_ORDER) {
    const raw = episode[key];
    if (typeof raw === "string" && /^https?:\/\//.test(raw)) return stripQuery(raw);
  }
  return "";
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  const signal = controller.signal;
  try {
    if (!title && !original) return Response.json({ error: "Missing title" }, { status: 400 });
    const key = `title|${title}|${original}|${year}|${serial}`;
    const cached = cacheGet(key);
    if (cached) return Response.json(cached, { headers: { "Cache-Control": "no-store" } });

    const queries = [...new Set([title, baseTitle(title), original].filter(q => q.length >= 2))];
    let release: AnilibriaRelease | null = null;
    for (const query of queries) {
      const hits = await searchReleases(query, signal).catch(() => [] as AnilibriaRelease[]);
      release = pickRelease(hits, title || original, original, year, serial);
      if (release) break;
    }
    if (!release?.id) return Response.json({ error: "Not found on AniLibria" }, { status: 404 });

    const detail = (await apiGet("/anime/releases/" + release.id, signal)) as AnilibriaRelease;
    const rawEpisodes = Array.isArray(detail?.episodes) ? detail.episodes : [];
    const episodes = rawEpisodes
      .map((episode, index) => ({
        episode: Number(episode.ordinal) || index + 1,
        title: String(episode.name || episode.name_english || index + 1).trim(),
        url: episodeStream(episode),
      }))
      .filter(item => /^https?:\/\//.test(item.url))
      .sort((a, b) => a.episode - b.episode);
    if (!episodes.length) return Response.json({ error: "No HLS URL on AniLibria" }, { status: 404 });

    const value = serial
      ? { url: episodes[0].url, page: `anilibria:${release.id}`, seasons: [{ season: 1, episodes }] }
      : { url: episodes[0].url, page: `anilibria:${release.id}` };
    cacheSet(key, value, 240000);
    return Response.json(value, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "anilibria resolve failed" },
      { status: 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
