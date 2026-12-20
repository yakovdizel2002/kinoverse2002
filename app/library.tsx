import { recordWatch, readWatch, clock, part, type Watch } from "./history";
import CinemaPlayer from "./CinemaPlayer";
import { useEffect, useMemo, useState, useRef, type FormEvent } from "react";
import { Play, ChevronLeft, ChevronRight, Check } from "lucide-react";
import { apiURL, communityURL } from "./endpoints";
import { asFilm } from "./catalog";
import { Film, art, artwork, portrait } from "./data";

import movies from "./movies.json";
import shows from "./shows.json";
import links from "./aliases.json";
import playback from "./playback.json";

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
export function collection(en: boolean) {
  return ([...movies, ...shows] as Row[]).map(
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
          overview: "",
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
          <img
            className="portrait"
            src={portrait(profile[3])}
            decoding="async"
            alt=""
          />
        )}
        <h2>{profile[en ? 2 : 1]}</h2>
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
            <img {...artwork(f)} alt="" />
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
          {scores ? (count ? (sum / count).toFixed(1) : "10") + " / 10" : "—"}
        </strong>
        <small>
          {!scores
            ? en
              ? "Loading or unavailable"
              : "Загрузка или нет связи"
            : count
              ? (en ? "Rated reviews" : "Рецензий с оценкой") + " · " + count
              : en
                ? "Starting score · No rated reviews yet"
                : "Стартовая оценка · Пока нет оценок в рецензиях"}
        </small>
      </div>
    </div>
  );
}
const archive = "https://archive.org/download/";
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
const rutubeSources: Record<string, readonly string[]> = playback;

export function playbackFor(id: string) {
  const chapters = rutubeSources[id];
  return chapters?.map((part) => ({
    page: "https://rutube.ru/video/" + part + "/",
  }));
}

type CatalogData = {
  kind: "movie" | "series";
  seasons: { number: number; episodes: number[] }[];
  translations: { id: string; name: string }[];
};

const playerApi =
  typeof window !== "undefined" &&
  ["localhost", "127.0.0.1"].includes(window.location.hostname)
    ? "http://127.0.0.1:8000"
    : "/player-api";

const EPISODE_PAGE_SIZE = 24;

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
    () => requested ?? readWatch(profile).find((x) => x.film[0] === film[0]),
  );
  const [watchRows, setWatchRows] = useState<Watch[]>(() =>
    readWatch(profile).filter((x) => x.film[0] === film[0]),
  );
  useEffect(() => {
    const sync = () =>
      setWatchRows(readWatch(profile).filter((x) => x.film[0] === film[0]));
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
  const activated = useRef(false);
  useEffect(() => {
    if (requested && !activated.current) {
      activated.current = true;
      void activatePlayer();
    }
  }, []);
  const [data, setData] = useState<CatalogData | null>(null);
  const [active, setActive] = useState(false);
  const [season, setSeason] = useState(0);
  const [episode, setEpisode] = useState(0);
  const [epPage, setEpPage] = useState(0);
  const [jumpInput, setJumpInput] = useState("");
  const [translation, setTranslation] = useState("");
  const [stream, setStream] = useState("");
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const backup = useRef<{query: string; tried: Set<string>; position: number} | null>(null);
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
    if (state) {
      switching.current = true;
      state.position = video.currentTime || state.position;
      try {
        const response = await fetch(state.query, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
        });
        if (response.ok) {
          const result: {mirrors?: {url:string; translation:string}[]} = await response.json();
          const next = result.mirrors?.find(m => m.url && !state.tried.has(m.url));
          if (next && !controller.signal.aborted) {
            state.tried.add(next.url);
            if (next.translation !== translation) {
              setVoiceNotice(en ? "Audio track changed" : "Озвучка изменена");
              setTranslation(next.translation);
            }
            setStream(next.url);
            return;
          }
        }
      } catch {
        // Keep the retry control available after a failed refresh.
      } finally {
        if (controller === activeRequest.current) switching.current = false;
      }
    }
    if (!controller.signal.aborted) {
      setStream("");
      setError(en ? "Could not load video" : "Не удалось загрузить видео");
    }
  }

  const activeRequest = useRef<AbortController | null>(null);
  function cancelPlayback() {
    activeRequest.current?.abort();
    setBusy(false);
    setStream("");
    setUnavailable(false);
    setError("");
  }
  useEffect(() => () => activeRequest.current?.abort(), []);
  const serialHint = film[0].startsWith("t") || /сериал|tv show/i.test(film[6]);
  const params = new URLSearchParams({
    title: film[1],
    original: film[8] || "",
    year: String(film[2] || 0),
    serial: String(data?.kind === "series" || (!data && serialHint)),
  });
  const episodes =
    data?.seasons.find((item) => item.number === season)?.episodes || [];
  const totalPages = Math.max(1, Math.ceil(episodes.length / EPISODE_PAGE_SIZE));
  const safePage = Math.min(epPage, totalPages - 1);
  const visibleEpisodes = episodes.slice(
    safePage * EPISODE_PAGE_SIZE,
    (safePage + 1) * EPISODE_PAGE_SIZE,
  );
  const currentIdx = episodes.indexOf(episode);

  const nextUnwatched = useMemo(() => {
    if (!data || data.kind !== "series") return null;
    for (const s of data.seasons) {
      for (const ep of s.episodes) {
        const w = watchMap.get(`${s.number}:${ep}`);
        if (!w || !w.done) return { season: s.number, episode: ep, watch: w };
      }
    }
    return null;
  }, [data, watchMap]);

  function selectEpisode(
    info: CatalogData,
    nextSeason: number,
    nextEpisode: number,
    nextTranslation = translation,
    autoPlay = true,
  ) {
    setSeason(nextSeason);
    setEpisode(nextEpisode);
    const sEps =
      info.seasons.find((item) => item.number === nextSeason)?.episodes || [];
    const idx = sEps.indexOf(nextEpisode);
    if (idx >= 0) setEpPage(Math.floor(idx / EPISODE_PAGE_SIZE));
    if (autoPlay) void play(info, nextSeason, nextEpisode, nextTranslation);
    else cancelPlayback();
  }

  function handleJump(event: FormEvent) {
    event.preventDefault();
    if (!data) return;
    const num = Number(jumpInput.trim());
    if (!Number.isFinite(num) || !episodes.includes(num)) return;
    setJumpInput("");
    selectEpisode(data, season, num, translation, true);
  }

  async function play(
    info: CatalogData,
    nextSeason: number,
    nextEpisode: number,
    nextTranslation: string,
    automatic = false,
  ) {
    switching.current = false;
    backup.current = null;
    setVoiceNotice("");
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
    setBusy(true);
    setError("");
    setUnavailable(false);
    setStream("");
    try {
      const query = new URLSearchParams(params);
      query.set("serial", String(info.kind === "series"));
      query.set("season", String(nextSeason));
      query.set("episode", String(nextEpisode));
      query.set("translation", automatic ? "auto" : nextTranslation);
      const response = await fetch(playerApi + "/api/stream?" + query, { signal });
      if (response.status === 404) {
        setUnavailable(true);
        return;
      }
      if (!response.ok) throw Error();
      const result: { translation?: string; streams: { quality: string; url: string }[] } =
        await response.json();
      const videos = (result?.streams || []).filter((item) =>
        /\.mp4(?:[?#]|$)/i.test(item.url),
      );
      if (!videos.length) {
        setUnavailable(true);
        return;
      }
      const url = videos[videos.length - 1].url;
      if (result.translation) setTranslation(result.translation);
      if (automatic) backup.current = {
        query: playerApi + "/api/stream?" + query, tried: new Set([url]), position: 0,
      };
      setStream(url);
    } catch {
      if (controller.signal.aborted) return;
      setError(en ? "Could not load video" : "Не удалось загрузить видео");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function activatePlayer() {
    setActive(true);
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
    setBusy(true);
    setError("");
    setUnavailable(false);
    try {
      let response = await fetch(playerApi + "/api/title?" + params, { signal });
      if (response.status === 404) {
        const retry = new URLSearchParams(params);
        retry.set("serial", String(!serialHint));
        response = await fetch(playerApi + "/api/title?" + retry, { signal });
      }
      if (response.status === 404) {
        setUnavailable(true);
        return;
      }
      if (!response.ok) throw Error();
      const info: CatalogData = await response.json();
      if (!info || !Array.isArray(info.translations) ||
          (info.kind === "series" && !info.seasons?.some(s => s.episodes.length))) {
        setUnavailable(true);
        return;
      }
      setData(info);
      const selected = info.seasons.find(
        (x) =>
          x.number === previous?.season &&
          x.episodes.includes(previous.episode),
      );
      const sn = selected?.number ?? info.seasons[0]?.number ?? 0;
      const ep =
        selected && previous
          ? previous.episode
          : (info.seasons[0]?.episodes[0] ?? 0);
      const voice =
        info.translations.find((x) => x.id === previous?.voice)?.id ??
        info.translations[0]?.id ??
        "";
      const sEps =
        info.seasons.find((item) => item.number === sn)?.episodes || [];
      const idx = sEps.indexOf(ep);
      setSeason(sn);
      setEpisode(ep);
      setEpPage(idx >= 0 ? Math.floor(idx / EPISODE_PAGE_SIZE) : 0);
      setTranslation(voice);
      if (info.kind === "movie") await play(info, 0, 0, voice, !previous?.voice);
      else if (selected && (requested || !previous?.done))
        await play(info, sn, ep, voice);
    } catch {
      if (controller.signal.aborted) return;
      setError(
        en
          ? "Could not reach the video source"
          : "Не удалось связаться с источником видео",
      );
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="player catalogPlayer">
      {!active ? (
        <button className="primary" onClick={activatePlayer}>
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
          {data && (
            <div className="catalogControls">
              {data.kind === "series" && (
                <label>
                  {en ? "Season" : "Сезон"}
                  <select
                    value={season}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      setSeason(next);
                      setEpisode(
                        data.seasons.find((item) => item.number === next)
                          ?.episodes[0] || 0,
                      );
                      setEpPage(0);
                      cancelPlayback();
                    }}
                  >
                    {data.seasons.map((item) => (
                      <option key={item.number} value={item.number}>
                        {en ? "Season" : "Сезон"} {item.number} (
                        {item.episodes.length})
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {data.translations.length > 1 && (
                <label>
                  {en ? "Audio" : "Озвучка"}
                  <select
                    value={translation}
                    onChange={(event) => {
                      setTranslation(event.target.value);
                      cancelPlayback();
                    }}
                  >
                    {data.translations.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {data.kind === "series" && nextUnwatched && (
                <button
                  type="button"
                  className="epNextBtn"
                  disabled={busy}
                  onClick={() =>
                    selectEpisode(
                      data,
                      nextUnwatched.season,
                      nextUnwatched.episode,
                      translation,
                      true,
                    )
                  }
                >
                  <Play size={15} />{" "}
                  {nextUnwatched.watch && !nextUnwatched.watch.done
                    ? en
                      ? `Continue S${nextUnwatched.season} E${nextUnwatched.episode}`
                      : `Продолжить С${nextUnwatched.season} Э${nextUnwatched.episode}`
                    : en
                      ? `Next unwatched: S${nextUnwatched.season} E${nextUnwatched.episode}`
                      : `Следующая: С${nextUnwatched.season} Э${nextUnwatched.episode}`}
                </button>
              )}
              {data.kind === "movie" && (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => play(data, 0, 0, translation)}
                >
                  <Play size={17} /> {busy ? "…" : en ? "Play" : "Запустить"}
                </button>
              )}
            </div>
          )}
          {busy && <small>{en ? "Loading…" : "Загрузка…"}</small>}
          {unavailable && (
            <p role="status">
              {en ? "Video is not available yet" : "Видео пока нет"}
            </p>
          )}
          {voiceNotice && <small role="status">{voiceNotice}</small>}
          {stream && (
            <>
              <CinemaPlayer
                en={en}
                caption={
                  film[1] + (episode ? " · S" + season + " E" + episode : "")
                }
                resumeKey={JSON.stringify([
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
                          true,
                        )
                    : undefined
                }
                onLoadedMetadata={({ currentTarget }) => {
                  const position = backup.current?.position;
                  if (position && position < currentTarget.duration) currentTarget.currentTime = position;
                }}
                onStuck={backup.current ? recover : undefined}
                onError={e => void recover(e.currentTarget)}
              />
              {data?.kind === "series" && episodes.length > 1 && (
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
                        true,
                      )
                    }
                  >
                    <ChevronLeft size={16} />{" "}
                    {en ? "Prev episode" : "Предыдущая серия"}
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
                        true,
                      )
                    }
                  >
                    {en ? "Next episode" : "Следующая серия"}{" "}
                    <ChevronRight size={16} />
                  </button>
                </div>
              )}
            </>
          )}
          {data?.kind === "series" && episodes.length > 0 && (
            <div className="epSection">
              {totalPages > 1 && (
                <div className="epRanges">
                  <div className="epRangeTabs" role="tablist">
                    {Array.from({ length: totalPages }, (_, pageIdx) => {
                      const start = pageIdx * EPISODE_PAGE_SIZE;
                      const slice = episodes.slice(
                        start,
                        start + EPISODE_PAGE_SIZE,
                      );
                      const label =
                        slice.length > 1
                          ? `${slice[0]}–${slice[slice.length - 1]}`
                          : String(slice[0]);
                      return (
                        <button
                          key={pageIdx}
                          type="button"
                          role="tab"
                          aria-selected={safePage === pageIdx}
                          className={
                            "epRangeTab" +
                            (safePage === pageIdx ? " active" : "")
                          }
                          onClick={() => setEpPage(pageIdx)}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  <form className="epJump" onSubmit={handleJump}>
                    <input
                      type="number"
                      min={episodes[0]}
                      max={episodes[episodes.length - 1]}
                      value={jumpInput}
                      onChange={(e) => setJumpInput(e.target.value)}
                      placeholder={en ? "Ep #" : "Серия #"}
                      aria-label={en ? "Jump to episode" : "Перейти к серии"}
                    />
                    <button type="submit">{en ? "Go" : "Перейти"}</button>
                  </form>
                </div>
              )}
              <div className="epList" role="list">
                {visibleEpisodes.map((num) => {
                  const w = watchMap.get(`${season}:${num}`);
                  const pct =
                    w && w.duration > 0
                      ? Math.min(100, Math.round((100 * w.position) / w.duration))
                      : 0;
                  const isCurrent = num === episode && Boolean(stream);
                  return (
                    <button
                      key={num}
                      type="button"
                      role="listitem"
                      disabled={busy}
                      className={
                        "epRow" +
                        (isCurrent ? " current" : "") +
                        (w?.done ? " done" : "")
                      }
                      onClick={() =>
                        selectEpisode(data, season, num, translation, true)
                      }
                    >
                      <span className="epNum">
                        {w?.done ? (
                          <Check size={14} />
                        ) : (
                          <Play size={13} fill="currentColor" />
                        )}
                      </span>
                      <span className="epInfo">
                        <strong>
                          {en ? `Episode ${num}` : `Серия ${num}`}
                        </strong>
                        <small>
                          {w?.done
                            ? en
                              ? "Watched"
                              : "Просмотрено"
                            : w && w.position > 0
                              ? `${clock(w.position)} / ${clock(w.duration)}`
                              : en
                                ? "Not watched"
                                : "Не просмотрено"}
                        </small>
                      </span>
                      {pct > 0 && !w?.done && (
                        <span className="epMeter" aria-hidden="true">
                          <i style={{ width: `${pct}%` }} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {error && (
            <p role="alert">
              {error}{" "}
              <button onClick={activatePlayer}>
                {en ? "Retry" : "Повторить"}
              </button>
            </p>
          )}
        </>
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
  return sources[film[0]] ? (
    <Player film={film} en={en} profile={profile} requested={requested} />
  ) : (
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

export function Player({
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
  const [src, title, by] = sources[film[0]];
  const id = profile + "-play-" + film[0];
  const [playing, start] = useState(!!requested),
    [error, fail] = useState(false);
  const [time, set] = useState(() => {
    try {
      return Number(localStorage.getItem(id)) || 0;
    } catch {
      return 0;
    }
  });
  return (
    <div className="player">
      {playing ? (
        <CinemaPlayer
          en={en}
          caption={title}
          playsInline
          autoPlay
          preload="metadata"
          poster={art(film, true)}
          src={archive + src}
          resumeKey={id}
          onPosition={(position, duration, done) => {
            recordWatch(profile, {
              film,
              season: 0,
              episode: 0,
              voice: "",
              position,
              duration,
              done,
              updated: Date.now(),
            });
            set(done ? 0 : position);
          }}
          onEnded={() => {
            set(0);
            start(false);
          }}
          onError={() => {
            fail(true);
            start(false);
          }}
        />
      ) : (
        <button
          className="primary"
          onClick={() => {
            fail(false);
            start(true);
          }}
        >
          <Play size={17} fill="white" />
          {time
            ? (en ? "Resume" : "Продолжить") +
              " · " +
              Math.floor(time / 60) +
              ":" +
              String(Math.floor(time % 60)).padStart(2, "0")
            : en
              ? "Watch"
              : "Смотреть"}
        </button>
      )}
      {error && (
        <p role="alert">
          {en
            ? "Video unavailable. Try the source below."
            : "Видео пока нет. Попробуй открыть источник ниже."}
        </p>
      )}
      <small>
        <a
          target="_blank"
          rel="noreferrer"
          href={"https://archive.org/details/" + src.split("/")[0]}
        >
          {title}
        </a>{" "}
        © {by} ·{" "}
        <a
          target="_blank"
          rel="noreferrer"
          href={
            "https://creativecommons.org/licenses/by/3.0/" +
            (film[0] === "m45745" ? "" : "us/")
          }
        >
          CC BY 3.0
        </a>
      </small>
    </div>
  );
}
