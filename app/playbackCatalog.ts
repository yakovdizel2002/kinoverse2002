import type { Film } from "./data";
import torrentSources from "./torrentSources.json";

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
