import type { Film } from "./data";
import torrentSources from "./torrentSources.json";
import directSources from "./directSources.json";

export function isSeries(film: Film) {
  return film[0].startsWith("t") || film[3] === 2 ||
    /сериал|сезон|tv show|season/i.test(film[6]);
}

export type CatalogData = {
  kind: "movie" | "series";
  seasons: { number: number; episodes: number[]; voices?: Record<number, string[]> }[];
  translations: { id: string; name: string }[];
};

export function episodeVoices(info: CatalogData, season: number, episode: number) {
  const ids = info.seasons.find(s => s.number === season)?.voices?.[episode];
  return ids ? info.translations.filter(t => ids.includes(t.id)) : info.translations;
}

export const playerApi =
  typeof window !== "undefined" &&
  ["localhost", "127.0.0.1"].includes(window.location.hostname)
    ? "http://127.0.0.1:8000"
    : "/player-api";

type Entry = {
  promise: Promise<CatalogData | null>;
  controller: AbortController;
  users: number;
  expires: number;
};

const titles = new Map<string, Entry>();

// Retry a lost connection or a temporary gateway error once within the caller's budget.
// User cancellation and definitive answers (including 404) must never be retried.
export async function playbackRequest(url: string, signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
        cache: "no-store",
      });
      if (attempt || response.headers.has("Retry-After") || ![502, 503, 504].includes(response.status)) return response;
      await response.body?.cancel();
    } catch (error) {
      if (signal.aborted || attempt) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 450));
  }
}

async function loadTitle(key: string, signal: AbortSignal) {
  const params = new URLSearchParams(key);
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await playbackRequest(playerApi + "/api/title?" + params, signal);
    if (response.status === 404) {
      params.set("serial", String(params.get("serial") !== "true"));
      continue;
    }
    if (!response.ok) throw new Error("Title lookup failed");
    const info: CatalogData = await response.json();
    if (!Array.isArray(info?.translations)) return null;
    if (info.kind === "movie") return { ...info, seasons: [] };
    const seasons = info.seasons?.filter(s => s.episodes?.length);
    return seasons?.length ? { ...info, seasons } : null;
  }
  return null;
}

// A card and its Play action share the same lookup. Never prefetch video bytes.
export function getPlaybackCatalog(key: string, signal: AbortSignal) {
  signal.throwIfAborted();
  let entry = titles.get(key);
  if (!entry || entry.expires <= Date.now()) {
    const controller = new AbortController();
    const promise = loadTitle(key, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
    const pending = { promise, controller, users: 0, expires: Infinity };
    titles.set(key, pending);
    entry = pending;
    const discard = () => {
      if (titles.get(key) === pending) titles.delete(key);
    };
    promise.then(info => {
      if (!info) return discard();
      pending.expires = Date.now() + 120000;
      for (const [k, item] of titles) {
        if (titles.size <= 32) break;
        if (item.expires !== Infinity) titles.delete(k);
      }
    }, discard);
  }
  const current = entry;
  current.users++;
  function release() {
    signal.removeEventListener("abort", release);
    if (--current.users === 0 && current.expires === Infinity && titles.get(key) === current) {
      titles.delete(key);
      current.controller.abort();
    }
  }
  signal.addEventListener("abort", release, {once:true});
  return current.promise.finally(() => {
    if (!signal.aborted) release();
  });
}

export const sources: Record<string, [string, string, string]> = {
  m10378: [
    "BigBuckBunny_328/BigBuckBunny_512kb.mp4",
    "Big Buck Bunny",
    "Blender Foundation, 2008",
  ],
  m45745: [
    "Sintel/sintel-2048-stereo_512kb.mp4",
    "Sintel",
    "Blender Foundation, 2010",
  ],
  m9761: [
    "ElephantsDream/ed_1024.mp4",
    "Elephants Dream",
    "Blender Foundation / Netherlands Media Art Institute, 2006",
  ],
};

export function directMirrors(id: string, season = 0, episode = 0) {
  const bindings = torrentSources as Record<string, Record<string, string>>;
  const torrent = bindings[id]?.[season + ":" + episode];
  const mirrors = torrent ? [{source: "TorrServer", url: torrent, latencyMs: 0}] : [];
  const item = Object.hasOwn(sources, id) ? sources[id] : undefined;
  if (!item) return mirrors;
  return [
    ...mirrors,
    {source: "VPS", url: playerApi + "/api/open-films/" + id + ".mp4", latencyMs: 0},
    {source: "Internet Archive", url: "https://archive.org/download/" + item[0], latencyMs: 0},
  ];
}

export type StreamSource = {
  source: string;
  quality?: string;
  url?: string;
  latencyMs: number;
  resolver?: "cinemar" | "datavex" | "seasonvar" | "kinogo" | "hdrezka" | "kodik" | "anilibria" | "lordfilm" | "kinokrad" | "gidonline";
  data?: string;
  embed?: string;
  page?: string;
  title?: string;
  original?: string;
  year?: string;
  serial?: boolean;
};

export type DirectEpisode = { episode: number; title?: string; url: string };
export type DirectSeason = { season: number; page?: string; episodes: DirectEpisode[] };
export type DirectPlaylist = { url: string; seasons?: DirectSeason[]; meta?: string };

type DirectSourceData = {
  source: string;
  quality?: string;
  resolver: "cinemar" | "datavex" | "seasonvar";
  page?: string;
  data?: string;
  embed?: string;
};

const directSourceData = directSources as Record<string, DirectSourceData[]>;

// Static per-title descriptors only. Video bytes and resolver requests go
// straight from the visitor's browser to the CDN, never through our server.
export function directStreamSources(id: string): StreamSource[] {
  return (directSourceData[id] || []).map(item => ({
    source: item.source,
    quality: item.quality,
    latencyMs: 0,
    resolver: item.resolver,
    data: item.data,
    embed: item.embed,
    page: item.page,
  }));
}

// Titles without a stored kinogo payload can still be looked up live: our route
// searches kinogo.ec, reads the cinemar embed payload and returns it as JSON,
// then the browser itself resolves the HLS URL on cinemar.
export function liveDirectSources(film: Film): StreamSource[] {
  const stored = directSourceData[film[0]] || [];
  const live: StreamSource[] = [
    {
      source: "hdrezka.me",
      quality: "1080p",
      latencyMs: 0,
      resolver: "hdrezka",
      title: film[1],
      original: film[8] || "",
      year: String(film[2] || ""),
      serial: isSeries(film),
    },
  ];
  if (isSeries(film) && !stored.some(item => item.resolver === "seasonvar")) {
    live.push({
      source: "seasonvar.ru",
      quality: "1080p",
      latencyMs: 0,
      resolver: "seasonvar",
      title: film[1],
      original: film[8] || "",
      year: String(film[2] || ""),
    });
  }
  live.push({
    source: "kinogo.biz",
    quality: "1080p",
    latencyMs: 0,
    resolver: "kinogo",
    title: film[1],
    original: film[8] || "",
    year: String(film[2] || ""),
    serial: isSeries(film),
  });
  live.push({
    source: "lordfilm.live",
    quality: "1080p",
    latencyMs: 0,
    resolver: "lordfilm",
    title: film[1],
    original: film[8] || "",
    year: String(film[2] || ""),
    serial: isSeries(film),
  });
  live.push({
    source: "kinokrad.now",
    quality: "1080p",
    latencyMs: 0,
    resolver: "kinokrad",
    title: film[1],
    original: film[8] || "",
    year: String(film[2] || ""),
    serial: isSeries(film),
  });
  live.push({
    source: "gidonline.pro",
    quality: "1080p",
    latencyMs: 0,
    resolver: "gidonline",
    title: film[1],
    original: film[8] || "",
    year: String(film[2] || ""),
    serial: isSeries(film),
  });
  live.push({
    source: "kodik",
    quality: "720p",
    latencyMs: 0,
    resolver: "kodik",
    title: film[1],
    original: film[8] || "",
    year: String(film[2] || ""),
    serial: isSeries(film),
  });
  if (film[3] === 3) {
    live.push({
      source: "anilibria",
      quality: "1080p",
      latencyMs: 0,
      resolver: "anilibria",
      title: film[1],
      original: film[8] || "",
      year: String(film[2] || ""),
      serial: isSeries(film),
    });
  }
  return live;
}

function parseDatavexSeasons(body: string): DirectSeason[] | undefined {
  let key = body.indexOf('"seasons":');
  let keyLength = '"seasons":'.length;
  if (key < 0) {
    key = body.indexOf("seasons:");
    keyLength = "seasons:".length;
  }
  if (key < 0) return undefined;
  let start = -1;
  for (let i = key + keyLength; i < body.length; i++) {
    if (body[i] === "[") { start = i; break; }
    if (body[i] !== " " && body[i] !== "\n" && body[i] !== "\t" && body[i] !== "\r") break;
  }
  if (start < 0) return undefined;
  let depth = 0, end = -1;
  for (let i = start; i < body.length; i++) {
    const c = body[i];
    if (c === '"') { i++; while (i < body.length && body[i] !== '"') { if (body[i] === "\\") i++; i++; } continue; }
    if (c === "[") depth++;
    else if (c === "]") { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  if (end < 0) return undefined;
  try {
    const raw = JSON.parse(body.slice(start, end)) as {
      season?: number | string;
      episodes?: { episode?: number | string; hls?: string; title?: string }[];
    }[];
    const seasons = raw.map((s, index) => ({
      season: Number(s.season) || index + 1,
      episodes: (s.episodes || [])
        .map((e, epIndex) => ({
          episode: Number(e.episode) || epIndex + 1,
          title: e.title,
          url: String(e.hls || "").replace(/\\\//g, "/"),
        }))
        .filter(e => /^https?:\/\//.test(e.url)),
    })).filter(s => s.episodes.length);
    return seasons.length ? seasons : undefined;
  } catch {
    return undefined;
  }
}

async function cinemarUrl(data: string, signal: AbortSignal): Promise<string> {
  // text/plain keeps this a simple CORS request, so the browser skips preflight.
  // The playlist endpoint decodes a JSON string, so the payload must be quoted.
  const response = await fetch("https://cinemar.cc/api/playlist/load", {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    body: JSON.stringify(data),
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("cinemar HTTP " + response.status);
  const payload = await response.json();
  if (!payload?.file) throw new Error("No HLS URL in cinemar response");
  return String(payload.file);
}

async function datavexPlaylist(embed: string, signal: AbortSignal): Promise<DirectPlaylist> {
  const response = await fetch(embed, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("datavex HTTP " + response.status);
  const body = await response.text();
  const match = body.match(/\bhls\s*:\s*"([^"]+)"/) || body.match(/"hls"\s*:\s*"([^"]+)"/);
  const seasons = parseDatavexSeasons(body);
  const first = seasons?.[0]?.episodes?.[0]?.url;
  if (!match && !first) throw new Error("No HLS URL in datavex embed");
  return {
    url: (match ? match[1].replace(/\\\//g, "/") : first)!,
    seasons,
  };
}

export async function resolveDirectPlaylist(item: StreamSource, signal: AbortSignal): Promise<DirectPlaylist> {
  if (!item.resolver) {
    if (!item.url) throw new Error("Direct source has no URL");
    return { url: item.url };
  }
  if (item.resolver === "datavex") {
    if (!item.embed) throw new Error("Direct source has no embed URL");
    return datavexPlaylist(item.embed, signal);
  }
  if (item.resolver === "seasonvar") {
    // The playlist is signed and lives on a host without CORS, so our own
    // lightweight API route extracts the fresh MP4 URL; playback stays direct.
    const query = item.page
      ? "?page=" + encodeURIComponent(item.page)
      : "?" + new URLSearchParams({ q: item.title || "", original: item.original || "" });
    const response = await fetch("/api/seasonvar" + query, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
      cache: "no-store",
    });
    if (!response.ok) throw new Error("seasonvar HTTP " + response.status);
    const payload = await response.json();
    if (!payload?.url) throw new Error("No MP4 URL in seasonvar response");
    const episodes = Array.isArray(payload.episodes)
      ? (payload.episodes as { episode?: number; title?: string; url?: string }[])
          .map((e, index) => ({
            episode: Number(e.episode) || index + 1,
            title: e.title,
            url: String(e.url || ""),
          }))
          .filter(e => /^https?:\/\//.test(e.url))
      : [];
    const currentSeason = Number(payload.season) || 1;
    const rawSeasons = Array.isArray(payload.seasons)
      ? (payload.seasons as { season?: number; page?: string }[])
          .filter(s => Number(s.season) > 0 && typeof s.page === "string")
      : [];
    const seasons: DirectSeason[] | undefined = rawSeasons.length
      ? rawSeasons.map(s => {
          const num = Number(s.season);
          return num === currentSeason
            ? { season: num, page: s.page, episodes }
            : { season: num, page: s.page, episodes: [{ episode: 1, url: "" }] };
        })
      : episodes.length
        ? [{ season: currentSeason, page: payload.page, episodes }]
        : undefined;
    return {
      url: String(payload.url),
      seasons,
    };
  }
  if (item.resolver === "kinogo") {
    const query = new URLSearchParams({
      title: item.title || "",
      original: item.original || "",
      year: item.year || "",
    });
    const lookup = await fetch("/api/kinogo?" + query, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
      cache: "no-store",
    });
    if (!lookup.ok) throw new Error("kinogo lookup HTTP " + lookup.status);
    const payload = await lookup.json();
    if (payload?.data) return { url: await cinemarUrl(String(payload.data), signal) };
    if (payload?.embed) return datavexPlaylist(String(payload.embed), signal);
    throw new Error("No cinemar payload from kinogo lookup");
  }
  if (item.resolver === "hdrezka") {
    // Our route asks hdrezka for the page with the visitor's IP, so the signed
    // CDN link plays directly in this browser. Playback stays on the CDN.
    const query = new URLSearchParams({
      title: item.title || "",
      original: item.original || "",
      year: item.year || "",
      serial: item.serial ? "1" : "0",
    });
    if (item.page) query.set("page", item.page);
    const lookup = await fetch("/api/hdrezka?" + query, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
      cache: "no-store",
    });
    if (!lookup.ok) throw new Error("hdrezka lookup HTTP " + lookup.status);
    const payload = await lookup.json();
    if (!payload?.url) throw new Error("No HLS URL from hdrezka lookup");
    const seasons: DirectSeason[] | undefined = Array.isArray(payload.seasons) && payload.seasons.length
      ? payload.seasons as DirectSeason[]
      : undefined;
    return { url: String(payload.url), seasons, meta: payload.meta ? String(payload.meta) : undefined };
  }
  if (item.resolver === "lordfilm") {
    const query = new URLSearchParams({
      title: item.title || "",
      original: item.original || "",
      year: item.year || "",
      serial: item.serial ? "1" : "0",
    });
    const lookup = await fetch("/api/lordfilm?" + query, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
      cache: "no-store",
    });
    if (!lookup.ok) throw new Error("lordfilm lookup HTTP " + lookup.status);
    const payload = await lookup.json();
    if (payload?.embed) return datavexPlaylist(String(payload.embed), signal);
    throw new Error("No embed from lordfilm lookup");
  }
  if (item.resolver === "kinokrad" || item.resolver === "gidonline") {
    const query = new URLSearchParams({
      title: item.title || "",
      original: item.original || "",
      year: item.year || "",
    });
    const lookup = await fetch("/api/" + item.resolver + "?" + query, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
      cache: "no-store",
    });
    if (!lookup.ok) throw new Error(item.resolver + " lookup HTTP " + lookup.status);
    const payload = await lookup.json();
    if (payload?.embed) return datavexPlaylist(String(payload.embed), signal);
    throw new Error("No embed from " + item.resolver + " lookup");
  }
  if (item.resolver === "kodik" || item.resolver === "anilibria") {
    const query = new URLSearchParams({
      title: item.title || "",
      original: item.original || "",
      year: item.year || "",
      serial: item.serial ? "1" : "0",
    });
    if (item.page) query.set("page", item.page);
    const lookup = await fetch("/api/" + item.resolver + "?" + query, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
      cache: "no-store",
    });
    if (!lookup.ok) throw new Error(item.resolver + " lookup HTTP " + lookup.status);
    const payload = await lookup.json();
    if (!payload?.url) throw new Error("No HLS URL from " + item.resolver + " lookup");
    const seasons: DirectSeason[] | undefined = Array.isArray(payload.seasons) && payload.seasons.length
      ? (payload.seasons as DirectSeason[])
      : undefined;
    return { url: String(payload.url), seasons, meta: payload.meta ? String(payload.meta) : undefined };
  }
  if (!item.data) throw new Error("Direct source has no cinemar payload");
  return { url: await cinemarUrl(item.data, signal) };
}

export async function resolveDirectEpisode(
  item: StreamSource,
  meta: string,
  season: number,
  episode: number,
  signal: AbortSignal,
): Promise<string> {
  if (item.resolver === "kodik" && meta) {
    const query = new URLSearchParams({
      embed: meta,
      season: String(season),
      episode: String(episode),
    });
    const lookup = await fetch("/api/kodik?" + query, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(14000)]),
      cache: "no-store",
    });
    if (!lookup.ok) throw new Error("kodik episode HTTP " + lookup.status);
    const payload = await lookup.json();
    if (!payload?.url) throw new Error("No episode URL from kodik lookup");
    return String(payload.url);
  }
  if (item.resolver !== "hdrezka" || !meta) throw new Error("Episode lookup is not supported for this source");
  const [id, translator] = meta.split(":");
  const query = new URLSearchParams({
    page: item.page || "",
    id: id || "",
    translator: translator || "",
    season: String(season),
    episode: String(episode),
  });
  const lookup = await fetch("/api/hdrezka?" + query, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(14000)]),
    cache: "no-store",
  });
  if (!lookup.ok) throw new Error("hdrezka episode HTTP " + lookup.status);
  const payload = await lookup.json();
  if (!payload?.url) throw new Error("No episode URL from hdrezka lookup");
  return String(payload.url);
}

export async function resolveDirectSource(item: StreamSource, signal: AbortSignal): Promise<string> {
  return (await resolveDirectPlaylist(item, signal)).url;
}

export type RaceWinner = {
  index: number;
  source: StreamSource;
  playlist: DirectPlaylist;
  latencyMs: number;
};

// Remember only sources that reached the media playing event, within this tab.
const successfulSources = new Map<string, string>();
function sourceKey(source: StreamSource) {
  return JSON.stringify([source.resolver, source.source, source.embed || source.page || source.url || ""]);
}
export function rememberDirectSource(film: string, source: StreamSource) {
  successfulSources.delete(film);
  successfulSources.set(film, sourceKey(source));
  if (successfulSources.size > 64) successfulSources.delete(successfulSources.keys().next().value!);
}
export function preferredDirectSource(film: string, sources: StreamSource[]): number | null {
  const key = successfulSources.get(film);
  if (!key) return null;
  const index = sources.findIndex(source => sourceKey(source) === key);
  return index >= 0 ? index : null;
}

function isBrowserDirect(source: StreamSource) {
  return !source.resolver || source.resolver === "datavex" || source.resolver === "cinemar";
}

async function runRaceBatch(
  batch: { source: StreamSource; index: number }[],
  signal: AbortSignal,
  timeoutMs: number,
  failed: Set<number>,
): Promise<RaceWinner> {
  if (batch.length === 1) {
    const [{ source, index }] = batch;
    const t0 = Date.now();
    try {
      signal.throwIfAborted();
      const playlist = await resolveDirectPlaylist(
        source,
        AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      );
      if (!playlist?.url) throw new Error("Empty stream URL");
      return { index, source, playlist, latencyMs: Date.now() - t0 };
    } catch (error) {
      if (!signal.aborted) failed.add(index);
      throw error;
    }
  }
  const raceCtrl = new AbortController();
  const combined = AbortSignal.any([signal, raceCtrl.signal, AbortSignal.timeout(timeoutMs)]);
  combined.throwIfAborted();
  try {
    return await Promise.any(
      batch.map(async ({ source, index }) => {
        const t0 = Date.now();
        try {
          const playlist = await resolveDirectPlaylist(source, combined);
          if (!playlist?.url) throw new Error("Empty stream URL");
          return { index, source, playlist, latencyMs: Date.now() - t0 };
        } catch (error) {
          // Losing a successful race is cancellation, not an upstream failure.
          if (!signal.aborted && !raceCtrl.signal.aborted) failed.add(index);
          throw error;
        }
      }),
    );
  } finally {
    raceCtrl.abort();
  }
}

// Two-stage race:
// Stage 1: Race browser-direct sources (datavex/cinemar) first with zero VPS requests.
// Stage 2: Only if no browser-direct source exists or all fail, race VPS resolvers in parallel.
export async function raceDirectPlaylists(
  items: StreamSource[],
  exclude: Set<number>,
  signal: AbortSignal,
): Promise<RaceWinner> {
  const candidates = items
    .map((source, index) => ({ source, index }))
    .filter(({ index }) => !exclude.has(index));
  if (!candidates.length) throw new Error("No direct sources left");

  const browserBatch = candidates.filter(({ source }) => isBrowserDirect(source));
  const serverBatch = candidates.filter(({ source }) => !isBrowserDirect(source));

  if (browserBatch.length) {
    try {
      return await runRaceBatch(browserBatch, signal, 9000, exclude);
    } catch (error) {
      if (signal.aborted || !serverBatch.length) throw error;
    }
  }
  return runRaceBatch(serverBatch, signal, 20000, exclude);
}

export async function resolveSeasonvarSeason(
  page: string,
  signal: AbortSignal,
): Promise<DirectEpisode[]> {
  const response = await fetch("/api/seasonvar?page=" + encodeURIComponent(page), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("seasonvar season HTTP " + response.status);
  const payload = await response.json();
  const episodes = Array.isArray(payload?.episodes)
    ? (payload.episodes as { episode?: number; title?: string; url?: string }[])
        .map((e, index) => ({
          episode: Number(e.episode) || index + 1,
          title: e.title,
          url: String(e.url || ""),
        }))
        .filter(e => /^https?:\/\//.test(e.url))
    : [];
  if (!episodes.length) throw new Error("No episodes in seasonvar season");
  return episodes;
}
