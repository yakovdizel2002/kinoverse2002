import ArtworkImage from "./ArtworkImage";
import { recordWatch, readWatch, clock, part, type Watch } from "./history";
import { sources, directMirrors, directStreamSources, liveDirectSources, resolveDirectEpisode, resolveSeasonvarSeason, resolveDirectPlaylist, raceDirectPlaylists, rememberDirectSource, preferredDirectSource, isSeries, episodeVoices, playbackRequest, getPlaybackCatalog, playerApi, type CatalogData, type DirectSeason, type StreamSource } from "./playbackCatalog";
import dynamic from "next/dynamic";
import { reportStart } from "./viewingFeed";
import { useEffect, useMemo, useState, useRef } from "react";
import { Play, ChevronLeft, ChevronRight } from "lucide-react";
import { apiURL, communityURL } from "./endpoints";
import { asFilm } from "./catalog";
import { Film, art, artwork, portrait } from "./data";

import titles from "./ruTitles.json";
import movies from "./movies.json";
import shows from "./shows.json";
import links from "./aliases.json";
import playback from "./playback.json";

const CinemaPlayer = dynamic(() => import("./CinemaPlayer"));

export const aliases: Record<string, string> = links;
export type Person = [number, string, string, string];
export const actorCount = 2000;
type Row = [
  string,
  string,
  string,
  string,
  string,
  number[],
  number,
  string,
  string,
  string,
  string,
];
const openFilmDescriptions: Record<string, [string, string]> = {
  m10378: [
    "Добродушный кролик Бак решает проучить троицу лесных хулиганов. В ход идут ветки, верёвки и изобретательные ловушки.",
    "Gentle giant Buck takes on three woodland bullies with a collection of ingenious traps.",
  ],
  m45745: [
    "Синтел спасает раненого дракончика и даёт ему имя Скайлс. Когда его уносит взрослый дракон, девушка отправляется на поиски друга.",
    "Sintel rescues a wounded baby dragon and names him Scales. When a larger dragon takes him away, she sets out to find her friend.",
  ],
  m9761: [
    "Двое путешественников бродят внутри гигантской машины. Один уверен, что знает её секреты, а другой сомневается в каждом его слове.",
    "Two travelers explore a vast machine. One claims to know its secrets, while the other questions everything he hears.",
  ],
};

// Featured titles and curated translations already have their own catalog entries.
const curatedIds = new Set(titles.map(title => title.ru.id));
const catalogRows = ([...movies, ...shows] as Row[]).filter(
  ([id]) => !aliases[id] && !curatedIds.has(id),
);

export function collection(en: boolean) {
  return catalogRows.map(
    ([
      id,
      ru,
      eng,
      original,
      year,
      genres,
      rating,
      poster,
      wide,
      language,
      country,
    ]) =>
      asFilm(
        {
          id,
          title: en ? eng : ru,
          original,
          year,
          genres,
          rating,
          poster,
          wide,
          language,
          country,
          overview: openFilmDescriptions[id]?.[+en] || "",
        },
        en,
      ),
  );
}
export function normalize(s: string) {
  return s
    .toLowerCase()
    .replaceAll("ё", "е")
    .normalize("NFD")
    .replace(/[^\p{L}\p{N}]/gu, "");
}
type Props = { en: boolean; open: (film: Film) => void };
export function Filmography({
  person,
  en,
  open,
  back,
  exclude,
}: { person: Person; back: () => void; exclude?: string } & Props) {
  const [bio, setBio] = useState("");
  useEffect(() => {
    const ctrl = new AbortController();
    setBio("");
    fetch("/api/biography?id=" + person[0] + "&lang=" + (en ? "en" : "ru"), { signal: ctrl.signal })
      .then(response => response.json())
      .then(data => { if (!ctrl.signal.aborted) setBio(data.bio || ""); })
      .catch(() => {});
    return () => ctrl.abort();
  }, [person, en]);
  const [known, setKnown] = useState<Person | null>(null);
  useEffect(() => {
    let active = true;
    import("./directory")
      .then(({ actors }) => {
        if (active) setKnown(actors.find((a) => a[0] === person[0]) || null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [person]);
  const profile = known?.[0] === person[0] ? known : person;
  const [list, set] = useState<Film[] | null>(null),
    [failed, fail] = useState(false),
    [retry, reload] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    fail(false);
    set(null);
    fetch(apiURL + "?person=" + person[0] + "&lang=" + (en ? "en" : "ru"), {
      signal: ctrl.signal,
    })
      .then((r) => r.json())
      .then((data) =>
        set(
          data.items
            .map((x: Parameters<typeof asFilm>[0]) => asFilm(x, en))
            .filter((f: Film) => f[0] !== exclude && aliases[f[0]] !== exclude),
        ),
      )
      .catch(() => {
        if (!ctrl.signal.aborted) fail(true);
      });
    return () => ctrl.abort();
  }, [en, person, exclude, retry]);
  return (
    <div className="body actorBody">
      <button onClick={back}>
        <ChevronLeft />
        {en ? "Back" : "Назад"}
      </button>
      <div className="by">
        {profile[3] && (
          <ArtworkImage variant="portrait"
            className="portrait"
            src={portrait(profile[3])}
            decoding="async"
            alt=""
          />
        )}
        <div>
          <h2>{profile[en ? 2 : 1]}</h2>
          {bio ? <p>{bio}</p> : !!list?.length && (
            <p>{en ? "Known for " : "Среди работ — "}
              {list.slice(0, 3).map(f => "«" + f[1] + "»").join(", ")}.
            </p>
          )}
        </div>
      </div>
      <strong>{en ? "Selected filmography" : "Избранная фильмография"}</strong>
      {failed ? (
        <button onClick={() => reload(retry + 1)}>
          {en ? "Retry" : "Повторить запрос"}
        </button>
      ) : !list ? (
        <p>…</p>
      ) : !list.length ? (
        <p>{en ? "No other credits yet" : "Другие работы пока не найдены"}</p>
      ) : (
        list.map((f) => (
          <button key={f[0]} className="filmLink" onClick={() => open(f)}>
            <ArtworkImage {...artwork(f)} alt="" />
            <span>
              {f[1]}
              <small>
                {f[2] || "—"} · {f[4]}
              </small>
            </span>
            ›
          </button>
        ))
      )}
    </div>
  );
}

export type Counts = Record<string, [number, number]>;
export function useScores(revision: number) {
  const [scores, set] = useState<Counts | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    const refresh = async () => {
      try {
        const r = await fetch(communityURL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: '{"action":"scores"}',
          signal: ctrl.signal,
        });
        if (!r.ok) throw Error();
        const totals: Counts = {};
        for (const [id, pair] of Object.entries(
          (await r.json()).scores as Counts,
        )) {
          const key = aliases[id] || id;
          const [sum, count] = totals[key] || [0, 0];
          totals[key] = [sum + pair[0], count + pair[1]];
        }
        set(totals);
      } catch {
        if (!ctrl.signal.aborted) set(null);
      }
    };
    refresh();
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, 60000);
    window.addEventListener("wc-scores", refresh);
    return () => {
      ctrl.abort();
      clearInterval(timer);
      window.removeEventListener("wc-scores", refresh);
    };
  }, [revision]);
  return scores;
}
export function CommunityScore({
  film,
  en,
  scores,
}: {
  film: Film;
  en: boolean;
  scores: Counts | null;
}) {
  const [sum, count] = scores?.[aliases[film[0]] || film[0]] || [0, 0];
  return (
    <div className="communityScore">
      <b>W</b>
      <div>
        <strong>
          WCinema ·{" "}
          {scores ? (count ? sum / count : 10).toFixed(1) + " / 10" : "—"}
        </strong>
        <small>
          {!scores
            ? en
              ? "Loading or unavailable"
              : "Загрузка или нет связи"
            : (en ? "Rated reviews" : "Рецензий с оценкой") + " · " + count}
        </small>
      </div>
    </div>
  );
}
export { sources } from "./playbackCatalog";
const officialShows: Record<string, [string, string]> = {
  t2190: ["Paramount+", "https://www.paramountplus.com/shows/south-park/"],
};
const rutubeSources: Record<string, readonly string[]> = playback;

export function playbackFor(id: string) {
  const chapters = rutubeSources[id];
  return chapters?.map((part) => ({
    page: "https://rutube.ru/video/" + part + "/",
  }));
}

type VideoMirror = { url: string; translation?: string };
type VideoResponse = {
  streamUrl?: string;
  translation?: string;
  streams?: { quality: string; url: string }[];
  mirrors?: VideoMirror[];
};

export function CatalogPlayer({
  film,
  en,
  profile,
  requested,
}: {
  film: Film;
  en: boolean;
  profile: string;
  requested?: Watch;
}) {
  const [previous] = useState(
    () => requested ?? readWatch(profile).find((x) => (aliases[x.film[0]] || x.film[0]) === film[0]),
  );
  const [watchRows, setWatchRows] = useState<Watch[]>(() =>
    readWatch(profile).filter((x) => (aliases[x.film[0]] || x.film[0]) === film[0]),
  );
  useEffect(() => {
    const sync = () =>
      setWatchRows(readWatch(profile).filter((x) => (aliases[x.film[0]] || x.film[0]) === film[0]));
    sync();
    window.addEventListener("wc-history", sync);
    return () => window.removeEventListener("wc-history", sync);
  }, [profile, film[0]]);
  const watchMap = useMemo(() => {
    const map = new Map<string, Watch>();
    for (const row of watchRows) {
      map.set(`${row.season}:${row.episode}`, row);
    }
    return map;
  }, [watchRows]);
  const [data, setData] = useState<CatalogData | null>(null);
  const direct = useMemo<StreamSource[]>(() => [...directStreamSources(film[0]), ...liveDirectSources(film), ...directMirrors(film[0])], [film]);
  const [sourceIndex, setSourceIndex] = useState(0);
  const positionRef = useRef(0);
  const rateRef = useRef(1);
  const directSeasons = useRef<DirectSeason[] | null>(null);
  const directMeta = useRef<string | undefined>(undefined);
  const catalogAttempted = useRef(false);
  const failedDirect = useRef<Set<number>>(new Set());
  const reportedFailure = useRef(false);
  function reportPlaybackFailure(reason: string) {
    if (reportedFailure.current || typeof window === "undefined") return;
    reportedFailure.current = true;
    const payload = JSON.stringify({
      id: film[0],
      title: film[1],
      original: film[8] || "",
      year: String(film[2] || ""),
      serial: serialHint,
      reason,
    });
    void fetch("/api/playback-error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  }
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const reported = useRef("");
  const [active, setActive] = useState(false);
  const [season, setSeason] = useState(0);
  const [episode, setEpisode] = useState(0);
  const [translation, setTranslation] = useState("");
  const [stream, setStream] = useState("");
  const activeStream = useRef("");
  function updateStream(url: string) {
    activeStream.current = url;
    setStream(url);
  }
  const [error, setError] = useState("");
  const credit = sources[film[0]];
  const official = officialShows[film[0]];
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const backup = useRef<{
    query: string;
    mirrors: VideoMirror[];
    tried: Set<string>;
    position: number;
    refreshed: boolean;
  } | null>(null);
  const switching = useRef(false);
  const [voiceNotice, setVoiceNotice] = useState("");
  useEffect(() => {
    if (!voiceNotice) return;
    const id = setTimeout(() => setVoiceNotice(""), 3500);
    return () => clearTimeout(id);
  }, [voiceNotice]);

  async function recover(video: HTMLVideoElement) {
    const state = backup.current;
    const controller = activeRequest.current;
    if (switching.current || !controller || controller.signal.aborted) return;
    if (sourceIndex < direct.length) {
      const guard = direct[sourceIndex].resolver
        ? activeStream.current !== stream
        : video.getAttribute("src") !== direct[sourceIndex].url;
      if (guard) return;
      positionRef.current = video.currentTime || positionRef.current;
      failedDirect.current.add(sourceIndex);
      void activatePlayer(-1);
      return;
    }
    if (state) {
      switching.current = true;
      state.position = video.currentTime || state.position;
      try {
        const unused = (m: VideoMirror) => m.url && !state.tried.has(m.url);
        let next = state.mirrors.find(unused);
        if (!next) {
          const response = await fetch(state.query, {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
          }).catch(() => null);
          if (response?.ok) {
            const result: VideoResponse = await response.json();
            state.mirrors = result.mirrors || [];
            next = state.mirrors.find(unused);
          }
        }
        if (!video.error && video.currentTime > state.position + .1) return;
        if (!next && !state.refreshed && !controller.signal.aborted) {
          state.refreshed = true;
          const fresh = new URL(state.query, document.baseURI);
          fresh.searchParams.set("refresh", "true");
          const response = await fetch(fresh, {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7500)]),
            cache: "no-store",
          });
          if (response.ok) {
            const result: VideoResponse = await response.json();
            state.mirrors = result.mirrors || [];
            next = state.mirrors.find(unused);
          }
        }
        if (!video.error && video.currentTime > state.position + .1) return;
        if (next && !controller.signal.aborted) {
          state.tried.add(next.url);
          if (state.tried.size > 4) throw Error();
          if (next.translation && next.translation !== translation) {
            setVoiceNotice(en ? "Audio track changed" : "Озвучка изменена");
            setTranslation(next.translation);
          }
          updateStream(next.url);
          return;
        }
      } catch {
        // Keep the retry control available after a failed refresh.
      } finally {
        if (controller === activeRequest.current) switching.current = false;
      }
    }
    if (!controller.signal.aborted) {
      if (!video.error && state && video.currentTime > state.position + .1) return;
      updateStream("");
      reportPlaybackFailure("video_playback_failed");
      setError(en ? "Could not load video" : "Не удалось загрузить видео");
    }
  }

  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => activeRequest.current?.abort(), []);
  const serialHint = isSeries(film);
  const params = new URLSearchParams({
    title: film[1],
    original: film[8] || "",
    year: String(film[2] || 0),
    serial: String(serialHint),
  });
  const episodes =
    data?.seasons.find((item) => item.number === season)?.episodes || [];
  const currentIdx = episodes.indexOf(episode);
  const voices = data ? episodeVoices(data, season, episode) : [];

  const lookup = params.toString();
  // Warm metadata only. The video request still starts on Play.
  useEffect(() => {
    if (credit || requested) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getPlaybackCatalog(lookup, controller.signal).catch(() => {});
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [lookup, credit, requested]);
  function initialSelection(info: CatalogData) {
      const resume = requested || (previous?.done ? undefined : previous);
      let sn = 0, ep = 0;
      if (info.kind === "series") {
        const selected = info.seasons.find(s => s.number === resume?.season &&
          s.episodes.includes(resume.episode));
        if (selected && resume) {
          sn = selected.number;
          ep = resume.episode;
        } else {
          for (const season of info.seasons) {
            const first = season.episodes.find(n => !watchMap.get(`${season.number}:${n}`)?.done);
            if (first !== undefined) {
              sn = season.number;
              ep = first;
              break;
            }
          }
          if (!ep) {
            sn = info.seasons[0].number;
            ep = info.seasons[0].episodes[0];
          }
        }
      }
      const saved = episodeVoices(info, sn, ep).find(x => x.id === previous?.voice);
      return {sn, ep, saved};
  }
  function streamRequestUrl(info: CatalogData, nextSeason: number, nextEpisode: number, nextTranslation: string) {
      const query = new URLSearchParams(params);
      query.set("serial", String(info.kind === "series"));
      query.set("season", String(nextSeason));
      query.set("episode", String(nextEpisode));
      query.set("translation", nextTranslation || "auto");
      if (nextTranslation) query.set("fast", "true");
      return playerApi + "/api/stream?" + query;
  }
  // Resolve the link on intent. Only the actual player requests video bytes.
  const prepared = useRef<{key: string; until: number; response: Promise<Response | null>} | null>(null);
  const intent = useRef<AbortController | null>(null);
  useEffect(() => () => {
    intent.current?.abort();
    intent.current = null;
    prepared.current = null;
  }, [lookup]);
  async function prepareStream() {
    if (credit || requested || intent.current) return;
    const controller = new AbortController();
    intent.current = controller;
    try {
      const info = await getPlaybackCatalog(lookup, controller.signal);
      if (!info || controller.signal.aborted || intent.current !== controller) return;
      const {sn, ep, saved} = initialSelection(info);
      const key = streamRequestUrl(info, sn, ep, saved?.id || "");
      const response = fetch(key, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]),
        cache: "no-store",
      }).then(r => r.ok || r.headers.has("Retry-After") ? r : null).catch(() => null);
      prepared.current = {key, until: Date.now() + 30000, response};
    } catch { /* Play can retry an unsuccessful warm-up. */ }
  }
  function startPlayback() {
    catalogAttempted.current = false;
    failedDirect.current.clear();
    const preferred = credit ? null : preferredDirectSource(film[0], direct);
    void activatePlayer(credit ? -1 : preferred ?? direct.length, !credit && preferred === null);
  }
  useEffect(() => {
    if (requested) startPlayback();
  }, [lookup, requested]);

  function selectEpisode(
    info: CatalogData,
    nextSeason: number,
    nextEpisode: number,
    nextTranslation = translation,
  ) {
    setSeason(nextSeason);
    setEpisode(nextEpisode);
    if (sourceIndex < direct.length && directSeasons.current) {
      const seasonEntry = directSeasons.current.find(item => item.season === nextSeason);
      const url = seasonEntry?.episodes.find(item => item.episode === nextEpisode)?.url;
      const source = direct[sourceIndex];
      const meta = directMeta.current;
      if (url || ((source.resolver === "hdrezka" || source.resolver === "kodik") && meta) || (source.resolver === "seasonvar" && seasonEntry?.page)) {
        positionRef.current = 0;
        setTranslation("");
        void playDirectEpisode(source, meta, url, nextSeason, nextEpisode, seasonEntry?.page);
        return;
      }
    }
    const available = episodeVoices(info, nextSeason, nextEpisode);
    const preferred = available.some(t => t.id === nextTranslation) ? nextTranslation : "";
    setTranslation(preferred || available[0]?.id || "");
    void play(info, nextSeason, nextEpisode, preferred);
  }

  async function playDirectEpisode(
    source: StreamSource,
    meta: string | undefined,
    url: string | undefined,
    nextSeason: number,
    nextEpisode: number,
    seasonPage?: string,
  ) {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    setError("");
    setUnavailable(false);
    setBusy(!url);
    if (!url) updateStream("");
    try {
      let resolved = url;
      if (!resolved && source.resolver === "seasonvar" && seasonPage) {
        const loaded = await resolveSeasonvarSeason(seasonPage, controller.signal);
        if (controller.signal.aborted) return;
        if (directSeasons.current) {
          directSeasons.current = directSeasons.current.map(s =>
            s.season === nextSeason ? { ...s, episodes: loaded } : s,
          );
          setData({
            kind: "series",
            seasons: directSeasons.current.map(item => ({
              number: item.season,
              episodes: item.episodes.map(e => e.episode),
            })),
            translations: [],
          });
        }
        const picked = loaded.find(e => e.episode === nextEpisode) || loaded[0];
        if (picked) setEpisode(picked.episode);
        resolved = picked?.url;
      }
      if (!resolved) {
        resolved = await resolveDirectEpisode(
          source, meta || "", nextSeason, nextEpisode, controller.signal,
        );
      }
      if (!controller.signal.aborted && resolved) updateStream(resolved);
    } catch {
      if (!controller.signal.aborted) {
        setError(en ? "Could not load video" : "Не удалось загрузить видео");
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function play(
    info: CatalogData,
    nextSeason: number,
    nextEpisode: number,
    nextTranslation: string,
    changeVoice = false,
    fallbackToDirect = false,
  ) {
    switching.current = false;
    if (!changeVoice) backup.current = null;
    setVoiceNotice("");
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(16000)]);
    setBusy(true);
    setError("");
    setUnavailable(false);
    if (!changeVoice) updateStream("");
    try {
      const urlKey = streamRequestUrl(info, nextSeason, nextEpisode, nextTranslation);
      const warm = prepared.current;
      prepared.current = null;
      const ready = warm && warm.key === urlKey && warm.until > Date.now()
        ? await warm.response : null;
      if (signal.aborted) return;
      const response = ready ?? await playbackRequest(urlKey, signal);
      if (response.status === 404) {
        if (changeVoice || fallbackToDirect) throw Error();
        reportPlaybackFailure("stream_404");
        setUnavailable(true);
        return;
      }
      if (!response.ok) throw Error();
      const result: VideoResponse = await response.json();
      if (controller.signal.aborted) return;
      const videos = (result?.streams || []).filter((item) =>
        /\.mp4(?:[?#]|$)/i.test(item.url),
      );
      const url = result?.streamUrl || videos.at(-1)?.url || result?.mirrors?.[0]?.url;
      if (!url) {
        if (changeVoice || fallbackToDirect) throw Error();
        setUnavailable(true);
        return;
      }
      if (nextTranslation && result.translation && result.translation !== nextTranslation)
        setVoiceNotice(en ? "Playing another available audio track" : "Включена другая доступная озвучка");
      setTranslation(result.translation || nextTranslation);
      backup.current = {
        query: urlKey,
        mirrors: result.mirrors || [],
        tried: new Set([url]),
        position: 0,
        refreshed: false,
      };
      updateStream(url);
    } catch {
      if (controller.signal.aborted) return;
      if (fallbackToDirect && direct.length) {
        void activatePlayer(-1);
        return;
      }
      if (changeVoice) {
        setVoiceNotice(en ? "Audio unavailable, kept the current track" : "Озвучка недоступна, оставил текущую");
      } else {
        setError(en ? "Could not load video" : "Не удалось загрузить видео");
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function activatePlayer(index = -1, catalogFirst = false) {
    const raceMode = index < 0;
    if (!raceMode) setSourceIndex(index);
    switching.current = false;
    backup.current = null;
    directSeasons.current = null;
    directMeta.current = undefined;
    setData(null);
    setTranslation("");
    updateStream("");
    setSeason(0);
    setEpisode(0);
    setActive(true);
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    const signal = controller.signal;
    setBusy(true);
    setError("");
    setUnavailable(false);
    try {
      const hasUntriedDirect = raceMode
        ? direct.some((_, i) => !failedDirect.current.has(i))
        : Boolean(direct[index]);
      if (hasUntriedDirect) {
        try {
          let chosenIndex = index;
          let chosenSource = direct[index];
          let playlist;
          if (raceMode) {
            const winner = await raceDirectPlaylists(direct, failedDirect.current, signal);
            chosenIndex = winner.index;
            chosenSource = winner.source;
            playlist = winner.playlist;
            if (controller.signal.aborted) return;
            setSourceIndex(chosenIndex);
          } else {
            playlist = await resolveDirectPlaylist(
              direct[index],
              AbortSignal.any([signal, AbortSignal.timeout(20000)]),
            );
            if (controller.signal.aborted) return;
          }
          const seasons = playlist.seasons?.length ? playlist.seasons : null;
          directSeasons.current = seasons;
          directMeta.current = playlist.meta;
          let url = playlist.url;
          if (seasons && seasons.length) {
            const saved = previous && seasons.some(s => s.season === previous.season && s.episodes.some(e => e.episode === previous.episode))
              ? previous
              : undefined;
            let first = seasons[0];
            let firstEpisode = first.episodes[0];
            if (saved) {
              first = seasons.find(s => s.season === saved.season) || first;
              firstEpisode = first.episodes.find(e => e.episode === saved.episode) || firstEpisode;
            }
            setData({
              kind: "series",
              seasons: seasons.map(item => ({
                number: item.season,
                episodes: item.episodes.map(e => e.episode),
              })),
              translations: [],
            });
            setSeason(first.season);
            setEpisode(firstEpisode.episode);
            if (firstEpisode.url) {
              url = firstEpisode.url;
            } else if (playlist.meta && (chosenSource.resolver === "hdrezka" || chosenSource.resolver === "kodik")) {
              url = await resolveDirectEpisode(
                chosenSource, playlist.meta, first.season, firstEpisode.episode, signal,
              );
            }
          }
          if (!signal.aborted) updateStream(url);
        } catch (resolveError) {
          if (controller.signal.aborted) return;
          if (!raceMode) {
            failedDirect.current.add(index);
            if (direct.some((_, i) => !failedDirect.current.has(i))) {
              void activatePlayer(-1);
              return;
            }
          }
          if (catalogAttempted.current) {
            reportPlaybackFailure("all_sources_unavailable");
            setUnavailable(true);
            return;
          }
          setSourceIndex(direct.length);
          void activatePlayer(direct.length);
          return;
        }
        return;
      }
      if (raceMode && catalogAttempted.current) {
        setUnavailable(true);
        return;
      }
      catalogAttempted.current = true;
      if (raceMode) setSourceIndex(direct.length);
      directSeasons.current = null;
      const info = await getPlaybackCatalog(lookup, signal);
      if (controller.signal.aborted) return;
      if (!info) {
        if (catalogFirst && direct.length) {
          void activatePlayer(-1);
          return;
        }
        reportPlaybackFailure("catalog_not_found");
        setUnavailable(true);
        return;
      }
      setData(info);
      const {sn, ep, saved} = initialSelection(info);
      const voice = saved?.id ?? info.translations[0]?.id ?? "";
      setSeason(sn);
      setEpisode(ep);
      setTranslation(voice);
      await play(info, sn, ep, saved?.id || "", false, catalogFirst);
    } catch {
      if (controller.signal.aborted) return;
      if (catalogFirst && direct.length) {
        void activatePlayer(-1);
        return;
      }
      reportPlaybackFailure("all_sources_unavailable");
      setError(
        en
          ? "The video source is temporarily unavailable. Try again later."
          : "Источник видео временно недоступен. Попробуйте позже.",
      );
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="player catalogPlayer">
      {!active ? (
        <button className="primary" onPointerEnter={prepareStream} onFocus={prepareStream} onClick={startPlayback}>
          <Play size={17} />{" "}
          {previous && !previous.done
            ? (en ? "Resume" : "Продолжить") +
              " · " +
              part(previous, en) +
              clock(previous.position)
            : en
              ? "Watch"
              : "Смотреть"}
        </button>
      ) : (
        <>
          {direct.length > 0 && (
            <div className="catalogControls">
              <label>
                {en ? "Source" : "Источник"}{" "}
                <select className="epSelectPill" value={sourceIndex} onChange={event => {
                  positionRef.current = videoRef.current?.currentTime || positionRef.current;
                  void activatePlayer(Number(event.target.value));
                }}>
                  {direct.map((item, index) => <option key={item.source + ":" + index} value={index}>{item.source}{item.quality ? " · " + item.quality : ""}</option>)}
                  <option value={direct.length}>{en ? "Catalog" : "Каталог"}</option>
                </select>
              </label>
            </div>
          )}
          {data && (
            <div className="catalogControls">
              {data.kind === "series" && (
                <div className="epSelectRow">
                  <select
                    className="epSelectPill"
                    aria-label={en ? "Season" : "Сезон"}
                    value={season}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      const firstEp =
                        data.seasons.find((item) => item.number === next)
                          ?.episodes[0] || 0;
                      selectEpisode(data, next, firstEp, translation);
                    }}
                  >
                    {data.seasons.map((item) => (
                      <option key={item.number} value={item.number}>
                        {en ? `Season ${item.number}` : `${item.number} сезон`}
                      </option>
                    ))}
                  </select>
                  <select
                    className="epSelectPill"
                    aria-label={en ? "Episode" : "Серия"}
                    value={episode}
                    onChange={(event) => {
                      const nextEp = Number(event.target.value);
                      selectEpisode(data, season, nextEp, translation);
                    }}
                  >
                    {episodes.map((num) => (
                      <option key={num} value={num}>
                        {en ? `Episode ${num}` : `${num} серия`}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {stream && voices.length > 1 && (
                <select
                  className="epSelectPill"
                  aria-label={en ? "Audio" : "Озвучка"}
                  value={translation}
                  onChange={(event) => {
                    const nextVoice = event.target.value;
                    void play(data, season, episode, nextVoice, true);
                  }}
                >
                  {voices.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          {busy && <small role="status">{stream
            ? (en ? "Checking audio…" : "Проверяем озвучку…")
            : (en ? "Starting video…" : "Запускаем видео…")}</small>}
          {unavailable && (
            <p role="status">
              <span>{en ? "Video is not available yet" : "Видео пока нет"}</span>{" "}
              <button onClick={startPlayback}>{en ? "Retry" : "Повторить"}</button>
            </p>
          )}
          {voiceNotice && <small role="status">{voiceNotice}</small>}
          {stream && (
            <>
              <CinemaPlayer
                rateRef={rateRef}
                poster={direct.length ? art(film, true) : undefined}
                onPlaying={() => {
                  if (sourceIndex < direct.length && direct[sourceIndex]) rememberDirectSource(film[0], direct[sourceIndex]);
                  const partId = season + ":" + episode;
                  if (reported.current !== partId) reportStart(film[0]);
                  reported.current = partId;
                }}
                en={en}
                caption={
                  film[1] + (episode ? " · S" + season + " E" + episode : "")
                }
                resumeKey={direct.length && !isSeries(film) ? profile + "-play-" + film[0] : JSON.stringify([
                  "wc-position",
                  profile,
                  film[0],
                  season,
                  episode,
                ])}
                onPosition={(position, duration, done) =>
                  recordWatch(profile, {
                    film,
                    season,
                    episode,
                    voice: translation,
                    position,
                    duration,
                    done,
                    updated: Date.now(),
                  })
                }
                preload="auto"
                key={stream}
                autoPlay
                playsInline
                src={stream}
                skipIntro={data?.kind === "series"}
                onNextEpisode={
                  data?.kind === "series" &&
                  currentIdx >= 0 &&
                  currentIdx < episodes.length - 1
                    ? () =>
                        selectEpisode(
                          data,
                          season,
                          episodes[currentIdx + 1],
                          translation,
                        )
                    : undefined
                }
                onLoadedMetadata={({ currentTarget }) => {
                  videoRef.current = currentTarget;
                  if (document.activeElement === document.body || document.activeElement === currentTarget.closest("dialog")) {
                    currentTarget.closest<HTMLElement>(".wcScreen")?.focus({ preventScroll: true });
                  }
                  const history = watchMap.get(`${season}:${episode}`);
                  const position = positionRef.current || backup.current?.position ||
                    (!currentTarget.currentTime && !history?.done ? history?.position : 0);
                  positionRef.current = 0;
                  if (position && position < currentTarget.duration - 1) {
                    currentTarget.currentTime = position;
                  }
                }}
                onStuck={recover}
                onError={e => void recover(e.currentTarget)}
              />
            </>
          )}
          {data?.kind === "series" && episodes.length > 1 && stream && (
            <div className="epNavRow">
              <button
                type="button"
                disabled={busy || currentIdx <= 0}
                onClick={() =>
                  selectEpisode(
                    data,
                    season,
                    episodes[currentIdx - 1],
                    translation,
                  )
                }
              >
                <ChevronLeft size={16} />{" "}
                {en ? "Previous episode" : "Предыдущая серия"}
              </button>
              <button
                type="button"
                disabled={busy || currentIdx < 0 || currentIdx >= episodes.length - 1}
                onClick={() =>
                  selectEpisode(
                    data,
                    season,
                    episodes[currentIdx + 1],
                    translation,
                  )
                }
              >
                {en ? "Next episode" : "Следующая серия"}{" "}
                <ChevronRight size={16} />
              </button>
            </div>
          )}
          {error && (
            <p role="alert">
              {error}{" "}
              <button onClick={() => {
                if (data && directSeasons.current) {
                  selectEpisode(data, season, episode);
                } else if (data) {
                  void play(data, season, episode, translation);
                } else {
                  void activatePlayer();
                }
              }}>
                {en ? "Retry" : "Повторить"}
              </button>
            </p>
          )}
          {(error || unavailable) && official && (
            <p>
              <a href={official[1]} target="_blank" rel="noopener noreferrer">
                {en ? "Open on " : "Открыть на "}{official[0]} ↗
              </a>{" "}
              <small>{en ? "Availability varies by region and subscription." : "Доступ зависит от региона и подписки."}</small>
            </p>
          )}
        </>
      )}
      {credit && (
      <small>
        <a
          target="_blank"
          rel="noreferrer"
          href={film[0] === "m9761" ? "https://orange.blender.org/" :
            film[0] === "m10378" ? "https://peach.blender.org/about/" : "https://durian.blender.org/sharing/"}
        >
          {credit[1]}
        </a>{" "}
        © {credit[2]} ·{" "}
        <a
          target="_blank"
          rel="noreferrer"
          href={film[0] === "m9761" ? "https://orange.blender.org/page/2/" : "https://creativecommons.org/licenses/by/3.0/"}
        >
          {film[0] === "m9761" ? "CC BY" : "CC BY 3.0"}
        </a>
        {direct[sourceIndex]?.source !== "VPS" ? null : en ? " · MP4, audio converted to stereo AAC" : " · MP4, звук преобразован в стерео AAC"}
      </small>
      )}
    </div>
  );
}

export function canWatch(film: Film) {
  return true;
}

export function CardPlayback({
  film,
  en,
  profile,
  requested,
}: {
  film: Film;
  en: boolean;
  profile: string;
  requested?: Watch;
}) {
  const chapters = playbackFor(film[0]);
  return (
    <>
      <CatalogPlayer
        film={film}
        en={en}
        profile={profile}
        requested={requested}
      />
      {chapters && (
        <details>
          <summary>{en ? "External links" : "Внешние ссылки"}</summary>
          <div className="chips">
            {chapters.map((c, i) => (
              <a
                key={c.page}
                href={c.page}
                target="_blank"
                rel="noopener noreferrer"
              >
                {film[0].startsWith("t")
                  ? en
                    ? "Episode "
                    : "Серия "
                  : en
                    ? "Part "
                    : "Часть "}
                {i + 1}
              </a>
            ))}
          </div>
        </details>
      )}
    </>
  );
}

export const Player = CatalogPlayer;
