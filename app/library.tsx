import { useEffect, useState, useRef } from "react";
import { Play, ChevronLeft } from "lucide-react";
import { apiURL, asFilm } from "./tmdb";
import { Film, art } from "./data";
import artists from "./artists.json";
import movies from "./movies.json";
import links from "./aliases.json";
import playback from "./playback.json";

export const aliases: Record<string, string> = links;
export type Person = [number, string, string, string];
export const actors = artists as Person[];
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
  return (movies as Row[]).map(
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
export function Directory({
  en,
  pick,
}: {
  en: boolean;
  pick: (p: Person) => void;
}) {
  const [q, set] = useState(""),
    [limit, more] = useState(48);
  const found = actors.filter((a) =>
    normalize(a[1] + " " + a[2]).includes(normalize(q)),
  );
  return (
    <>
      <label>
        <input
          value={q}
          type="search"
          onChange={(e) => {
            set(e.target.value);
            more(48);
          }}
          placeholder={en ? "Search by name" : "Найти по имени или фамилии"}
        />
      </label>
      <small>
        {en ? "Actors" : "Актёры"} · {found.length}
      </small>
      <div className="peopleGrid">
        {found.slice(0, limit).map((a) => (
          <button key={a[0]} onClick={() => pick(a)}>
            <img
              alt=""
              loading="lazy"
              src={"https://image.tmdb.org/t/p/w185" + a[3]}
            />
            {a[en ? 2 : 1]}
          </button>
        ))}
      </div>
      {limit < found.length && (
        <button className="primary loadmore" onClick={() => more(limit + 48)}>
          {en ? "Load more" : "Показать ещё"}
        </button>
      )}
    </>
  );
}
export function Filmography({
  person,
  en,
  open,
  back,
  exclude,
}: { person: Person; back: () => void; exclude?: string } & Props) {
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
        {person[3] && (
          <img
            className="portrait"
            src={"https://image.tmdb.org/t/p/w185" + person[3]}
            alt=""
          />
        )}
        <h2>{person[en ? 2 : 1]}</h2>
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
            <img loading="lazy" src={art(f)} alt="" />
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
        const r = await fetch(apiURL.replace("wc-tmdb", "wc-community"), {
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
    embed: "https://rutube.ru/play/embed/" + part + "/",
  }));
}

export function isSopranos(film: Film) {
  return film[0] === "t1398" || /(?:сопрано|sopranos)/i.test(film[1] + " " + film[8]);
}

type SopranosCatalog = {
  seasons: { number: number; episodes: number[] }[];
  translations: { id: string; name: string }[];
};

export function SopranosPlayer({ en }: { en: boolean }) {
  const [catalog, setCatalog] = useState<SopranosCatalog | null>(null);
  const [season, setSeason] = useState(0);
  const [episode, setEpisode] = useState(0);
  const [translation, setTranslation] = useState("");
  const [stream, setStream] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("http://127.0.0.1:8000/api/sopranos", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error();
        return response.json();
      })
      .then((data: SopranosCatalog) => {
        if (!controller.signal.aborted) {
          setCatalog(data);
          setSeason(data.seasons[0]?.number || 0);
          setEpisode(data.seasons[0]?.episodes[0] || 0);
          setTranslation(data.translations[0]?.id || "");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError(en ? "Local player is unavailable" : "Локальный плеер недоступен");
      });
    return () => controller.abort();
  }, [en]);
  const episodes = catalog?.seasons.find((item) => item.number === season)?.episodes || [];
  async function watch() {
    setBusy(true);
    setError("");
    setStream("");
    try {
      const params = new URLSearchParams({
        season: String(season),
        episode: String(episode),
        translation,
      });
      const response = await fetch("http://127.0.0.1:8000/api/sopranos/stream?" + params);
      if (!response.ok) throw Error();
      const data: { streams: { quality: string; url: string }[] } = await response.json();
      const mp4 = data.streams.filter((item) => /\.mp4(?:[?#]|$)/i.test(item.url));
      if (!mp4.length) throw Error();
      setStream(mp4[mp4.length - 1].url);
    } catch {
      setError(en ? "A browser-compatible stream is unavailable" : "Поток для браузера недоступен");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="player sopranosPlayer">
      <strong>{en ? "Watch The Sopranos" : "Смотреть «Клан Сопрано»"}</strong>
      {catalog && catalog.seasons.length > 0 && (
        <div className="sopranosControls">
          <label>{en ? "Season" : "Сезон"}
            <select value={season} onChange={(event) => {
              const next = Number(event.target.value);
              setSeason(next);
              setEpisode(catalog.seasons.find((item) => item.number === next)?.episodes[0] || 0);
              setStream("");
            }}>
              {catalog.seasons.map((item) => <option key={item.number} value={item.number}>{item.number}</option>)}
            </select>
          </label>
          <label>{en ? "Episode" : "Серия"}
            <select value={episode} onChange={(event) => { setEpisode(Number(event.target.value)); setStream(""); }}>
              {episodes.map((number) => <option key={number} value={number}>{number}</option>)}
            </select>
          </label>
          <label>{en ? "Audio" : "Озвучка"}
            <select value={translation} onChange={(event) => { setTranslation(event.target.value); setStream(""); }}>
              {catalog.translations.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <button className="primary" disabled={busy || !episode} onClick={watch}>
            <Play size={17} /> {busy ? "…" : en ? "Watch" : "Смотреть"}
          </button>
        </div>
      )}
      {stream && <video key={stream} controls playsInline src={stream} onError={() => setError(en ? "The source blocked playback" : "Источник не дал воспроизвести видео")} />}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function canWatch(film: Film) {
  return Boolean(isSopranos(film) || sources[film[0]] || playbackFor(film[0]));
}

export function RutubePlayer({
  id,
  chapters,
  title,
  en,
}: {
  id: string;
  chapters: NonNullable<ReturnType<typeof playbackFor>>;
  title: string;
  en: boolean;
}) {
  const [chapter, choose] = useState<number | null>(null);
  const selected = chapters[chapter ?? 0];
  const label = (index: number) =>
    id.startsWith("t")
      ? (en ? "Episode " : "Серия ") + (index + 1)
      : chapters.length === 1
        ? en
          ? "Watch"
          : "Смотреть"
        : (en ? "Part " : "Часть ") + (index + 1);
  return (
    <div className="player">
      <div className="chips">
        {chapters.map((part, i) => (
          <button
            key={part.page}
            className={
              chapters.length === 1 ? "primary" : chapter === i ? "on" : ""
            }
            aria-pressed={chapter === i}
            onClick={() => choose(i)}
          >
            <Play size={17} /> {label(i)}
          </button>
        ))}
      </div>
      {chapter !== null && (
        <iframe
          key={selected.embed}
          referrerPolicy="strict-origin-when-cross-origin"
          className="providerFrame"
          src={selected.embed}
          title={title + (chapters.length > 1 ? " · " + label(chapter) : "")}
          allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
          allowFullScreen
        />
      )}
      <small>
        {id === "t31910"
          ? en
            ? "Russian version listed · Audio unverified"
            : "Заявлена русская версия · Озвучка не проверена"
          : id === "t5904"
            ? en
              ? "Russian · Gorky Film Studio"
              : "Русский · Киностудия Горького"
            : en
              ? "Original Russian audio · Mosfilm"
              : "Русский · Мосфильм"}{" "}
        · {en ? "Availability varies by region" : "Доступ зависит от региона"} ·{" "}
        <a target="_blank" rel="noopener noreferrer" href={selected.page}>
          {en ? "Open on RUTUBE" : "Открыть на RUTUBE"}
        </a>
      </small>
    </div>
  );
}

export function CardPlayback({
  film,
  en,
  profile,
}: {
  film: Film;
  en: boolean;
  profile: string;
}) {
  const chapters = playbackFor(film[0]);
  return isSopranos(film) ? (
    <SopranosPlayer en={en} />
  ) : chapters ? (
    <RutubePlayer id={film[0]} chapters={chapters} title={film[1]} en={en} />
  ) : sources[film[0]] ? (
    <Player film={film} en={en} profile={profile} />
  ) : null;
}

export function Player({
  film,
  en,
  profile,
}: {
  film: Film;
  en: boolean;
  profile: string;
}) {
  const [src, title, by] = sources[film[0]];
  const id = profile + "-play-" + film[0];
  const [playing, start] = useState(false),
    [error, fail] = useState(false);
  const [time, set] = useState(() => {
    try {
      return Number(localStorage.getItem(id)) || 0;
    } catch {
      return 0;
    }
  });
  const last = useRef(-1);
  function store(n: number) {
    try {
      localStorage.setItem(id, String(n));
    } catch {}
  }
  return (
    <div className="player">
      {playing ? (
        <video
          aria-label={title}
          controls
          playsInline
          autoPlay
          preload="metadata"
          poster={art(film, true)}
          src={archive + src}
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            if (time && time < el.duration - 3) el.currentTime = time;
          }}
          onTimeUpdate={(e) => {
            const el = e.currentTarget,
              n = Math.floor(el.currentTime);
            if (n !== last.current) {
              last.current = n;
              store(n >= el.duration - 3 ? 0 : n);
            }
          }}
          onEnded={() => {
            store(0);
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
              String(time % 60).padStart(2, "0")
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
