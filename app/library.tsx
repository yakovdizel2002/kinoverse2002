import { recordWatch, readWatch, clock, part, type Watch } from "./history";
import CinemaPlayer from "./CinemaPlayer";
import { useEffect, useState, useRef } from "react";
import { Play, ChevronLeft } from "lucide-react";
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
  const [translation, setTranslation] = useState("");
  const [stream, setStream] = useState("");
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const serialHint = film[0].startsWith("t") || /сериал|tv show/i.test(film[6]);
  const params = new URLSearchParams({
    title: film[1],
    original: film[8] || "",
    year: String(film[2] || 0),
    serial: String(data?.kind === "series" || (!data && serialHint)),
  });
  const episodes =
    data?.seasons.find((item) => item.number === season)?.episodes || [];

  async function play(
    info: CatalogData,
    nextSeason: number,
    nextEpisode: number,
    nextTranslation: string,
  ) {
    setBusy(true);
    setError("");
    setUnavailable(false);
    setStream("");
    try {
      const query = new URLSearchParams(params);
      query.set("serial", String(info.kind === "series"));
      query.set("season", String(nextSeason));
      query.set("episode", String(nextEpisode));
      query.set("translation", nextTranslation);
      const response = await fetch(playerApi + "/api/stream?" + query);
      if (response.status === 404) {
        setUnavailable(true);
        return;
      }
      if (response.status === 502) {
        setError(
          en
            ? "The source did not return a video link"
            : "Источник не отдал ссылку на видео",
        );
        return;
      }
      if (!response.ok) throw Error();
      const result: { streams: { quality: string; url: string }[] } =
        await response.json();
      const videos = result.streams.filter((item) =>
        /\.mp4(?:[?#]|$)/i.test(item.url),
      );
      if (!videos.length) {
        setUnavailable(true);
        return;
      }
      setStream(videos[videos.length - 1].url);
    } catch {
      setError(en ? "Video unavailable" : "Видео недоступно");
    } finally {
      setBusy(false);
    }
  }

  async function activatePlayer() {
    setActive(true);
    setBusy(true);
    setError("");
    setUnavailable(false);
    try {
      let response = await fetch(playerApi + "/api/title?" + params);
      if (response.status === 404) {
        const retry = new URLSearchParams(params);
        retry.set("serial", String(!serialHint));
        response = await fetch(playerApi + "/api/title?" + retry);
      }
      if (response.status === 404) {
        setUnavailable(true);
        return;
      }
      if (!response.ok) throw Error();
      const info: CatalogData = await response.json();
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
      setSeason(sn);
      setEpisode(ep);
      setTranslation(voice);
      if (info.kind === "movie") await play(info, 0, 0, voice);
      else if (selected && (requested || !previous?.done))
        await play(info, sn, ep, voice);
    } catch {
      setError(
        en
          ? "Could not reach the video source"
          : "Не удалось связаться с источником видео",
      );
    } finally {
      setBusy(false);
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
                <>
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
                        setStream("");
                      }}
                    >
                      {data.seasons.map((item) => (
                        <option key={item.number} value={item.number}>
                          {item.number}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {en ? "Episode" : "Серия"}
                    <select
                      value={episode}
                      onChange={(event) => {
                        setEpisode(Number(event.target.value));
                        setStream("");
                      }}
                    >
                      {episodes.map((number) => (
                        <option key={number} value={number}>
                          {number}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {data.translations.length > 1 && (
                <label>
                  {en ? "Audio" : "Озвучка"}
                  <select
                    value={translation}
                    onChange={(event) => {
                      setTranslation(event.target.value);
                      setStream("");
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
              <button
                className="primary"
                disabled={busy || (data.kind === "series" && !episode)}
                onClick={() => play(data, season, episode, translation)}
              >
                <Play size={17} /> {busy ? "…" : en ? "Play" : "Запустить"}
              </button>
            </div>
          )}
          {busy && <small>{en ? "Loading…" : "Загрузка…"}</small>}
          {unavailable && (
            <p role="status">
              {en ? "Playback in development" : "Просмотр в разработке"}
            </p>
          )}
          {stream && (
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
              onError={() =>
                setError(
                  en
                    ? "The source blocked playback"
                    : "Источник не дал воспроизвести видео",
                )
              }
            />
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
            : "Видео недоступно. Попробуй открыть источник ниже."}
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
