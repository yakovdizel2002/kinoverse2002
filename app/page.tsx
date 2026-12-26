"use client";
import ArtworkImage from "./ArtworkImage";
import { pickRecommendations } from "./recommendations";
import { followLink, episodeLinkTarget } from "./seriesFollow";
import { queueFlags, useLibrarySync } from "./librarySync";
import { History, Meter, useHistory, clock, part, type Watch } from "./history";
import { lookup, useCatalog } from "./catalog";
import { useViewingFeed } from "./viewingFeed";
import { englishFilms } from "./english";

import { lazy, Suspense, useMemo, useEffect, useRef, useState } from "react";
import {
  House,
  Search,
  LayoutGrid,
  Bookmark,
  UserRound,
  Star,
  ChevronLeft,
  ChevronRight,
  Shuffle,
  X,
  Check,
  Heart,
  ArrowRight,
  Flame,
  Clapperboard,
  Users,
} from "lucide-react";
import { WatchPartyRoom, filmToPartyFilm } from "./WatchPartyRoom";
import type { PartyFilm } from "./watchParty";
import { HomeSidebar, FilmReviews } from "./HomeSidebar";
import { UserProfileModal } from "./UserProfileModal";
import {
  films as originals,
  Film,
  types as ruTypes,
  artwork,
  portrait,
} from "./data";
import { extra } from "./cast";
import {
  useAccount,
  AuthPanel,
  LinkTelegram,
  isMiniApp,
  Cast,
  Feed,
  Author,
  Publish,
} from "./community";
const catalog = [...originals, ...extra[0]],
  translated = [...englishFilms, ...extra[1]];
const ruSections = ["Главная", "Поиск", "Каталог", "Моё", "Вместе", "Профиль"];
const featured = [0, 20, 11, 3, 12];
const popular = [1, 11, 5, 7, 15, 8, 13, 16, 19, 3, 4, 0];
const ruLists = ["Хочу посмотреть", "Избранное", "Просмотрено"] as const;
type Note = {
  want?: boolean;
  like?: boolean;
  seen?: boolean;
  rating?: number;
  review?: string;
  time?: number;
  film?: Film;
};
const fields = ["want", "like", "seen"] as const;
import {
  aliases,
  actorCount,
  Filmography,
  Person,
  collection,
  CardPlayback,
  canWatch,
  CommunityScore,
  useScores,
} from "./library";
import titles from "./ruTitles.json";
import { asFilm } from "./catalog";
import { buildIndex, searchTitles, remoteTitle } from "./search";
import { playbackFor } from "./library";
const Directory = lazy(() => import("./directory"));
const ruFilms = [
  ...catalog,
  ...collection(false),
  ...titles.map((x) => asFilm(x.ru, false)),
];
let english: Film[] | undefined;
function englishCatalog() {
  return (english ??= [
    ...translated,
    ...collection(true),
    ...titles.map((x) => asFilm(x.en, true)),
  ]);
}
let searchIndex: ReturnType<typeof buildIndex> | undefined;
function getSearchIndex() {
  return (searchIndex ??= buildIndex(ruFilms, englishCatalog(), aliases));
}
const codes = new Map(Object.entries(aliases).map(([m, id]) => [id, m]));
function ViewingCard({ film, en, open }: { film: Film; en: boolean; open: (f: Film) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [overview, setOverview] = useState(film[7]);
  useEffect(() => {
    if (film[7] || !ref.current) return;
    const controller = new AbortController();
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      lookup(codes.get(film[0]) || film[0], en, controller.signal)
        .then(data => setOverview(data.overview))
        .catch(() => {});
    });
    observer.observe(ref.current);
    return () => { observer.disconnect(); controller.abort(); };
  }, [film, en]);
  return (
    <button ref={ref} className="viewingCard" onClick={() => open(film)}>
      <ArtworkImage {...artwork(film)} sizes="64px" alt="" />
      <span>
        <strong>{film[1]}</strong>
        <small>{[film[2], film[4]].filter(Boolean).join(" · ")}</small>
        <span className="viewingSynopsis">{film[7] || overview || (en ? "View details" : "Подробнее о фильме")}</span>
      </span>
    </button>
  );
}
function Score({ film }: { film: Film }) {
  return (
    <span className="score">
      <Star size={15} fill="currentColor" />
      {film[5] ? film[5].toFixed(1) : "—"}
    </span>
  );
}
function UserScore({
  film,
  scores,
}: {
  film: Film;
  scores: Record<string, [number, number]> | null;
}) {
  const [sum, count] = scores?.[aliases[film[0]] || film[0]] || [0, 0];
  const val = count ? (sum / count).toFixed(1) : "10";
  return (
    <span className="score userScore" title="WCinema">
      <b>W</b> {val}
    </span>
  );
}
export default function App() {
  const [navigationReady, setNavigationReady] = useState(false);
  useEffect(() => {
    setNavigationReady(true);
  }, []);
  const [revision, refresh] = useState(0);
  const [tab, go] = useState(0),
    [slide, setSlide] = useState(0),
    [selected, selectFilm] = useState<Film | null>(null);
  const [notes, setNotes] = useState<Record<string, Note>>({}),
    [warning, warn] = useState(false);
  const [notesOwner, setNotesOwner] = useState("");
  const [kind, pick] = useState(0),
    [q, query] = useState(""),
    [genre, setGenre] = useState(""),
    [country, setCountry] = useState(""),
    [year, setYear] = useState(""),
    [sort, order] = useState(""),
    [list, show] = useState(0);
  const about = useRef<HTMLDialogElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [en, language] = useState(false);
  const t = (ru: string, english: string) => (en ? english : ru);
  const text = tab === 1 || tab === 2 ? q.trim() : "";
  const matches = useMemo(
    () => (text ? searchTitles(getSearchIndex(), text) : null),
    [text],
  );
  const remote = useCatalog(
    en,
    matches ? remoteTitle(text, getSearchIndex(), matches) : text,
    !!matches && !matches.size,
  );
  const scores = useScores(revision);
  const [person, pickPerson] = useState<Person | null>(null);
  const [mode, section] = useState(0);
  const [playable, setPlayable] = useState(false);
  const [limit, more] = useState(36);
  const base = en ? englishCatalog() : ruFilms;

  const byId = useMemo(() => new Map(base.map((f) => [f[0], f])), [base]);
  const recent = useViewingFeed(tab === 0 && !selected && !person, en, byId);

  const canonical = (f: Film) => byId.get(aliases[f[0]] || f[0]) || f;
  const { trends, films, visible, remoteIds } = useMemo(() => {
    const saved = Object.values(notes).flatMap((n) => (n.film ? [n.film] : []));
    const trends = [
      ...new Map(remote.items.map(canonical).map((f) => [f[0], f])).values(),
    ];
    const films = [
      ...new Map(
        [...base, ...saved, ...trends].map((f) => [f[0], canonical(f)]),
      ).values(),
    ];
    const visible =
      tab === 3
        ? films
        : [...new Map([...trends, ...base].map((f) => [f[0], f])).values()];
    const remoteIds = new Set(trends.map((f) => f[0]));
    return { trends, films, visible, remoteIds };
  }, [base, notes, remote.items, tab, byId]);
  const [requested, requestWatch] = useState<{
    profile: string;
    item: Watch;
  }>();
  function open(f: Film | null) {
    requestWatch(undefined);
    pickPerson(null);
    selectFilm(f ? canonical(f) : null);
  }
  useEffect(() => {
    more(36);
  }, [kind, year, genre, country, sort, tab, mode, q, en]);
  const sections = en
    ? ["Home", "Search", "Catalog", "Library", "Together", "Profile"]
    : ruSections;
  const [partyCode, setPartyCode] = useState("");
  const [partyFilm, setPartyFilm] = useState<PartyFilm | null>(null);
  useEffect(() => {
    try {
      const qs = new URLSearchParams(window.location.search);
      const filmId = qs.get("film");
      if (filmId) {
        const hit = films.find(f => f[0] === filmId);
        if (hit) open(hit);
      }
      const code = qs.get("party");
      if (code) {
        setPartyCode(code.trim().toUpperCase());
        navigate(4);
      }
    } catch {}
  }, []);
  const lists = en ? ["Watchlist", "Favorites", "Watched"] : ruLists;
  const types = en
    ? ["All", "Movies", "TV shows", "Anime", "Animation", "K-dramas"]
    : ruTypes;
  const movie = selected
    ? films.find((f) => f[0] === selected[0]) || selected
    : null;
  const followHref = movie ? followLink(codes.get(movie[0]) || movie[0]) : null;
  const openedSeries = useRef(false);
  useEffect(() => {
    if (openedSeries.current) return;
    const target = episodeLinkTarget(location.search, location.hash);
    if (!target) return;
    const film = byId.get(aliases[target] || target) || byId.get(target);
    if (film) {
      openedSeries.current = true;
      open(film);
    }
  }, [byId]);
  const [details, setDetails] = useState<{
    key: string;
    overview: string;
    cast?: { id: number; name: string; character: string; photo: string }[];
  } | null>(null);
  const detailKey = movie?.[0] + "-" + en;
  useEffect(() => {
    try {
      language(localStorage.getItem("wcLang") === "en");
    } catch {}
  }, []);
  useEffect(() => {
    document.documentElement.lang = en ? "en" : "ru";
  }, [en]);
  useEffect(() => {
    if (!movie) return;
    const controller = new AbortController();
    lookup(codes.get(movie[0]) || movie[0], en, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted)
          setDetails({
            key: detailKey,
            overview: data.overview || movie[7],
            cast: data.cast,
          });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setDetails({ key: detailKey, overview: movie[7] });
      });
    return () => controller.abort();
  }, [detailKey, en]);
  function toggleLanguage() {
    language(!en);
    try {
      localStorage.setItem("wcLang", en ? "ru" : "en");
    } catch {
      warn(true);
    }
    setGenre("");
    setCountry("");
    order("");
  }
  const {
    account,
    failed,
    ratings: serverRatings,
    hasTelegramWidget,
    setAuth,
    saveRating,
    logout,
  } = useAccount();
  const key = account ? "wc1-" + account.id : "wc1";
  const history = useHistory(key);
  const librarySync = useLibrarySync(key, account?.telegramLinked);
  const related = useMemo(
    () => notesOwner === key ? pickRecommendations(base, history, notes, aliases, en) : null,
    [base, history, notes, notesOwner, key, en],
  );
  const latest = useMemo(
    () =>
      new Map(
        history
          .slice()
          .reverse()
          .map((x) => [x.film[0], x]),
      ),
    [history],
  );
  const unfinished = history.filter(
    (x) => !x.done && latest.get(x.film[0]) === x,
  );
  function resume(item: Watch) {
    open(item.film);
    requestWatch({ profile: key, item });
  }
  const [allHistory, showHistory] = useState(false);
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const week = new Date(midnight);
  week.setDate(week.getDate() - ((week.getDay() + 6) % 7));
  const groups = [
    {
      title: t("Сегодня", "Today"),
      rows: history.filter((x) => x.updated >= +midnight),
    },
    {
      title: t("На этой неделе", "This week"),
      rows: history.filter((x) => x.updated < +midnight && x.updated >= +week),
    },
    {
      title: t("Ранее", "Earlier"),
      rows: history.filter((x) => x.updated < +week),
    },
  ];
  const relatedShelf = related && (
    <section className="relatedShelf" aria-labelledby="related-title">
      <h2 id="related-title">
        {t("Похоже на", "Similar to")} {en ? `“${related.anchor[1]}”` : `«${related.anchor[1]}»`}
      </h2>
      <ul className="relatedCards">
        {related.items.map(({ film, why }) => (
          <li key={film[0]}>
            <button type="button" className="relatedCard" onClick={() => open(film)}>
              <ArtworkImage {...artwork(film)} alt="" />
              <span><strong>{film[1]}</strong><small>{why}</small></span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
  const common = { t, en, films, open };
  const hero = films[featured[slide]];
  useEffect(() => {
    try {
      const localData = JSON.parse(localStorage.getItem(key) || "{}");
      if (account && Object.keys(serverRatings).length) {
        const merged: Record<string, Note> = { ...localData };
        for (const [filmId, sr] of Object.entries(serverRatings)) {
          merged[filmId] = {
            ...merged[filmId],
            ...(sr.rating !== undefined ? { rating: sr.rating } : {}),
            ...(sr.review !== undefined ? { review: sr.review } : {}),
          };
        }
        setNotes(merged);
      } else {
        setNotes(localData);
      }
      setNotesOwner(key);
    } catch {
      setNotesOwner("");
      warn(true);
    }
  }, [key, account, serverRatings, librarySync.revision]);
  useEffect(() => {
    if ((movie || person) && dialog.current) dialog.current.scrollTop = 0;
    if (movie || person) {
      dialog.current?.showModal();
      if (requested && !person)
        dialog.current
          ?.querySelector(".player")
          ?.scrollIntoView({ block: "center" });
    } else dialog.current?.close();
  }, [movie, person]);
  function update(f: Film, patch: Note) {
    if (!account && ("rating" in patch || "review" in patch)) return;
    if (account && ("rating" in patch || "review" in patch)) {
      saveRating(f[0], patch.rating, patch.review);
    }
    const time=Date.now();
    const fresh = {
      ...notes,
      [f[0]]: {
        ...notes[f[0]],
        ...patch,
        film: f[10] ? f : undefined,
        time,
      },
    };
    setNotes(fresh);
    try {
      localStorage.setItem(key, JSON.stringify(fresh));
      queueFlags(key, f, patch, time);
    } catch {
      warn(true);
    }
  }
  function navigate(i: number, k = 0) {
    showHistory(false);
    go(i);
    section(0);
    pick(k);
    query("");
    setGenre("");
    setCountry("");
    setYear("");
    setPlayable(false);
    order("");
    window.scrollTo(0, 0);
  }
  const note = (f: Film) => notes[f[0]] || {};
  function save(f: Film) {
    const active = note(f).want;
    return (
      <button
        className={"save " + (active ? "active" : "")}
        aria-pressed={!!active}
        aria-label={
          (active
            ? t("Убрать из списка ", "Remove from watchlist ")
            : t("Хочу посмотреть ", "Add to watchlist ")) + f[1]
        }
        onClick={() => update(f, { want: !active })}
      >
        <Bookmark fill={active ? "currentColor" : "none"} />
      </button>
    );
  }
  function card(f: Film) {
    const watched = latest.get(f[0]);
    return (
      <article key={f[0]}>
        <button className="card" onClick={() => open(f)}>
          <div className="poster">
            <ArtworkImage {...artwork(f)} alt="" />
            <div className="scorePair">
              <Score film={f} />
              <UserScore film={f} scores={scores} />
            </div>
            {watched && (
              <>
                <span className="watchBadge">
                  {part(watched, en)}
                  {watched.done
                    ? t("Просмотрено", "Watched")
                    : clock(watched.position)}
                </span>
                <Meter item={watched} en={en} />
              </>
            )}
          </div>
          <strong>{f[1]}</strong>
          <small>
            {f[2] || "—"} · {f[4]}
          </small>
        </button>
        {save(f)}
      </article>
    );
  }
  function row(title: string, items: Film[]) {
    return (
      <section>
        <div className="heading">
          <h2>{title}</h2>
          <div className="arrows">
            {[-1, 1].map((d) => (
              <button
                key={d}
                aria-label={
                  d < 0 ? t("Назад", "Previous") : t("Вперёд", "Next")
                }
                onClick={(e) =>
                  e.currentTarget
                    .closest("section")
                    ?.querySelector(".rail")
                    ?.scrollBy({
                      left: d * innerWidth * 0.7,
                      behavior: "smooth",
                    })
                }
              >
                {d < 0 ? <ChevronLeft /> : <ChevronRight />}
              </button>
            ))}
          </div>
        </div>
        <div className="rail">{items.map(card)}</div>
      </section>
    );
  }

  useEffect(() => {
    if (tab !== 1 && tab !== 2) return;
    const timer = setTimeout(getSearchIndex, 100);
    return () => clearTimeout(timer);
  }, [tab]);
  const results =
    tab === 0 || tab === 4 || tab === 5 || (tab === 2 && mode === 1)
      ? []
      : visible
          .filter(
            (f) =>
              (tab === 3 || !playable || playbackFor(f[0])) &&
              (tab !== 3 || note(f)[fields[list]]) &&
              (!kind ||
                f[3] === kind ||
                (kind === 2 &&
                  (f[0].startsWith("t") ||
                    codes.get(f[0])?.startsWith("t")))) &&
              (!genre || genre === f[4]) &&
              (!country || country === f[9]) &&
              (!year || year === String(f[2])) &&
              (!matches || remoteIds.has(f[0]) || matches.has(f[0])),
          )
          .sort((a, b) =>
            sort === t("По рейтингу", "Top rated")
              ? b[5] - a[5]
              : sort === t("Сначала новые", "Newest first")
                ? b[2] - a[2]
                : matches
                  ? (matches.get(b[0]) ?? 70) - (matches.get(a[0]) ?? 70)
                  : 0,
          );
  const autoFillKey = JSON.stringify([tab, mode, kind, genre, country, year, q, en]);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const localMore = results.length > limit;
  const autoStepRef = useRef("");
  useEffect(() => { autoStepRef.current = ""; }, [autoFillKey]);
  const autoStep = JSON.stringify([autoFillKey, limit, remote.page, results.length]);
  useEffect(() => {
    const target = loadMoreRef.current;
    if (!target || (!localMore && (tab === 3 || remote.pending || remote.error || !remote.more))) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting || autoStepRef.current === autoStep) return;
      autoStepRef.current = autoStep;
      if (localMore) more(limit + 36);
      else remote.next();
    }, { rootMargin: "0px 0px 240px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [autoStep, localMore, limit, more, tab, remote.pending, remote.error, remote.more, remote.next]);
  function filter(
    label: string,
    options: string[],
    value: string,
    change: (v: string) => void,
  ) {
    return (
      <select
        aria-label={label}
        value={value}
        onChange={(e) => change(e.target.value)}
      >
        <option value="">{label}</option>
        {options.map((s) => (
          <option key={s}>{s}</option>
        ))}
      </select>
    );
  }
  const marked =
    tab !== 5
      ? []
      : films
          .filter((f) => note(f).rating || note(f).review)
          .sort((a, b) => (note(b).time || 0) - (note(a).time || 0));
  return (
    <>
      <header>
        <button
          className="logo"
          onClick={() => navigate(0)}
          aria-label="WCinema"
        >
          <svg width="45" height="36" viewBox="0 0 46 36" fill="none">
            <path
              d="M4 5L14 30L23 10L32 30L42 5"
              stroke="#a580ff"
              strokeWidth="7"
              strokeLinejoin="round"
            />
          </svg>
          Cinema
        </button>
        <nav>
          {[House, Search, LayoutGrid, Bookmark, Users, UserRound].map((Icon, i) => (
            <button
              key={i}
              className={tab === i ? "current" : ""}
              disabled={!navigationReady}
              onClick={() => navigate(i)}
            >
              <Icon size={19} />
              {sections[i]}
            </button>
          ))}
        </nav>
        <div className="tools">
          <button
            className="language"
            onClick={toggleLanguage}
            aria-label={en ? "Switch to Russian" : "Переключить на английский"}
          >
            <span className={!en ? "chosen" : ""}>RU</span>
            <span className={en ? "chosen" : ""}>EN</span>
          </button>
          <button
            aria-label={t("Случайный фильм", "Shuffle")}
            className="random"
            onClick={() =>
              open(films[Math.floor(Math.random() * films.length)])
            }
          >
            <Shuffle size={18} /> <span>{t("Случайный фильм", "Shuffle")}</span>
          </button>
        </div>
      </header>
      <main>
        {warning && (
          <p>
            {t(
              "Хранилище браузера недоступно. Изменения могут пропасть при перезагрузке.",
              "Browser storage unavailable. Changes may be lost on reload.",
            )}
          </p>
        )}
        {tab === 0 ? (
          <div className="homeLayout">
            <HomeSidebar
              account={account}
              films={films}
              t={t}
              open={open}
              revision={revision}
            />
            <div className="homeMain">
              <div className="hero">
                <ArtworkImage
                  key={slide}
                  className="scene"
                  fetchPriority="high"
                  {...artwork(hero, true)}
                  alt=""
                />
                <div className="intro">
                  <div className="label">
                    <Flame size={17} fill="currentColor" />{" "}
                    {t("В ЦЕНТРЕ ВНИМАНИЯ", "IN THE SPOTLIGHT")}
                  </div>
                  <h1>{hero[1]}</h1>
                  <div className="meta">
                    <Score film={hero} />
                    <UserScore film={hero} scores={scores} />
                    {hero[2]}
                    <i />
                    {hero[4]}
                    <i />
                    {hero[6]}
                  </div>
                <p>{hero[7]}</p>
                <div className="actions">
                  <button className="primary" onClick={() => open(hero)}>
                    {t("Подробнее", "More info")} <ArrowRight size={19} />
                  </button>
                  {save(hero)}
                </div>
              </div>
              <div className="dots">
                {featured.map((id, i) => (
                  <button
                    key={id}
                    aria-label={films[id][1]}
                    className={i === slide ? "dot selected" : "dot"}
                    onClick={() => setSlide(i)}
                  />
                ))}
              </div>
              <div className="arrows">
                <button
                  aria-label={t("Предыдущий баннер", "Previous slide")}
                  onClick={() => setSlide((slide + 4) % 5)}
                >
                  <ChevronLeft />
                </button>
                <button
                  aria-label={t("Следующий баннер", "Next slide")}
                  onClick={() => setSlide((slide + 1) % 5)}
                >
                  <ChevronRight />
                </button>
              </div>
            </div>
            {!!unfinished.length && (
              <section>
                <div className="watchHeading">
                  <h2>{t("Продолжить просмотр", "Continue watching")}</h2>
                  <button
                    onClick={() => {
                      navigate(5);
                      showHistory(true);
                    }}
                  >
                    {t("История", "History")} →
                  </button>
                </div>
                <History items={unfinished} en={en} onPlay={resume} />
              </section>
            )}
            {row(
              t("Сейчас в тренде", "Trending now"),
              trends.length ? trends : popular.map((i) => films[i]),
            )}
            <div className="chips">
              {types.slice(1).map((t, i) => (
                <button key={t} onClick={() => navigate(2, i + 1)}>
                  {t} <ChevronRight size={17} />
                </button>
              ))}
            </div>
            {row(
              t("Выбор зрителей", "Audience favorites"),
              [...films].sort((a, b) => b[5] - a[5]).slice(0, 10),
            )}
            {row(
              t("Для всей семьи", "Family picks"),
              [9, 18, 12, 4, 6, 15].map((i) => films[i]),
            )}
            </div>
            <aside className="sideBox viewingFeed" aria-labelledby="viewingTitle">
              <div className="sideHead" id="viewingTitle">
                <span><Clapperboard size={17} />{t("Что смотрят зрители", "Recently watched")}</span>
              </div>
              {recent.items?.length ? (
                <div className="viewingList">
                  {recent.items.map(f => <ViewingCard key={f[0] + en} film={f} en={en} open={open} />)}
                </div>
              ) : (
                <p role="status">{recent.failed
                  ? t("Не удалось обновить ленту. Попробуем снова через 20 секунд.", "Unable to refresh. Retrying in 20 seconds.")
                  : recent.items
                    ? t("Здесь появятся фильмы и сериалы, которые зрители начнут смотреть.", "Films and shows will appear here when someone starts watching.")
                    : t("Загружаем ленту…", "Loading…")}</p>
              )}
            </aside>
          </div>
        ) : (
          <>
            <h1>
              {allHistory
                ? t("История просмотра", "Watch history")
                : sections[tab]}
            </h1>
            {allHistory ? (
              <>
                <button onClick={() => showHistory(false)}>
                  ← {sections[tab]}
                </button>
                {groups.map((g) =>
                  g.rows.length ? (
                    <section key={g.title}>
                      <h2 className="watchGroup">{g.title}</h2>
                      <History items={g.rows} en={en} grid onPlay={resume} />
                    </section>
                  ) : null,
                )}
                {relatedShelf}
              </>
            ) : tab === 4 ? (
              <WatchPartyRoom
                account={account}
                films={films}
                t={t}
                initialCode={partyCode}
                initialFilm={partyFilm}
                onClearInitial={() => {
                  setPartyCode("");
                  setPartyFilm(null);
                }}
              />
            ) : tab === 5 ? (
              <>
                <div className="authHeader">
                  <Author person={account || { name: t("Гость", "Guest") }} />
                  {account && (
                    <button
                      type="button"
                      className="authLogout"
                      onClick={() => logout()}
                    >
                      {t("Выйти", "Sign out")}
                    </button>
                  )}
                </div>
                {account && librarySync.failed && (
                  <p role="status">
                    {t(
                      "Данные на этом устройстве. Повторим синхронизацию автоматически.",
                      "Saved on this device. Sync will retry automatically.",
                    )}
                  </p>
                )}
                {!!history.length && (
                  <div className="watchHeading">
                    <button onClick={() => showHistory(true)}>
                      {t("История просмотра", "Watch history")} ·{" "}
                      {history.length} →
                    </button>
                  </div>
                )}
                {account ? (
                  <div className="authMeta">
                    {account.telegramLinked ? (
                      <span className="authBadge">
                        ✓ {t("Telegram подключён", "Telegram linked")}
                      </span>
                    ) : (
                      <LinkTelegram
                        t={t}
                        hasTelegramWidget={hasTelegramWidget}
                        onLinked={(u, r) => setAuth(u, r)}
                      />
                    )}
                    {account.email && (
                      <small className="authEmail">{account.email}</small>
                    )}
                  </div>
                ) : (
                  <>
                    <p>
                      {failed
                        ? t(
                            "Не удалось подтвердить вход. Войди через форму ниже или перезапусти мини-приложение.",
                            "Sign-in failed. Use the form below or reopen the Mini App.",
                          )
                        : t(
                            "Читай ленту без входа. Чтобы оценивать фильмы и сохранять профиль — войди или зарегистрируйся.",
                            "Read the feed as a guest. Sign in or create an account to rate films.",
                          )}
                    </p>
                    <AuthPanel
                      t={t}
                      hasTelegramWidget={hasTelegramWidget}
                      onSuccess={(u, r, token) => setAuth(u, r, token)}
                    />
                  </>
                )}
                <div className="chips">
                  {lists.map((l, i) => (
                    <button
                      key={l}
                      onClick={() => {
                        show(i);
                        navigate(3);
                      }}
                    >
                      {l} · {films.filter((f) => note(f)[fields[i]]).length}
                    </button>
                  ))}
                </div>
                <Feed
                  key={key + ":" + revision}
                  {...common}
                  account={account}
                  onlyMine
                  local={
                    <>
                      {marked.length === 0 && (
                        <p>
                          {t(
                            "Открой карточку фильма, чтобы оставить первую оценку.",
                            "Open a title to give it your first rating.",
                          )}
                        </p>
                      )}
                      {marked.map((f) => (
                        <div className="review" key={f[0]}>
                          <Author
                            person={account || { name: t("Гость", "Guest") }}
                          />
                          <small>
                            {note(f).time
                              ? new Date(note(f).time!).toLocaleString(
                                  en ? "en-US" : "ru-RU",
                                )
                              : ""}
                          </small>
                          <button className="filmLink" onClick={() => open(f)}>
                            <ArtworkImage {...artwork(f)} alt="" />
                            {f[1]}{" "}
                            {note(f).rating
                              ? "★ " + note(f).rating + "/10"
                              : ""}
                          </button>
                          <p>{note(f).review}</p>
                        </div>
                      ))}
                    </>
                  }
                />{" "}
              </>
            ) : (
              <>
                {tab === 2 && (
                  <div className="chips">
                    {[
                      t("Каталог", "Catalog") + " · " + base.length,
                      t("Актёры", "Actors") + " · " + actorCount,
                    ].map((l, i) => (
                      <button
                        className={mode === i ? "on" : ""}
                        key={i}
                        onClick={() => {
                          navigate(2);
                          section(i);
                        }}
                      >
                        {l}
                      </button>
                    ))}
                  </div>
                )}
                {tab === 2 && mode === 1 ? (
                  <Suspense
                    fallback={<p role="status">{t("Загрузка…", "Loading…")}</p>}
                  >
                    <Directory en={en} pick={pickPerson} />
                  </Suspense>
                ) : (
                  <>
                    {tab === 3 ? (
                      <>
                      {!!history.length && (
                        <div className="watchHeading">
                          <button type="button" onClick={() => { showHistory(true); window.scrollTo(0, 0); }}>
                            {t("История просмотра", "Watch history")} · {history.length} →
                          </button>
                        </div>
                      )}
                      {relatedShelf}
                      <div className="chips">
                        {lists.map((l, i) => (
                          <button
                            className={list === i ? "on" : ""}
                            key={l}
                            onClick={() => show(i)}
                          >
                            {l}
                          </button>
                        ))}
                      </div>
                      </>
                    ) : (
                      <>
                        <label>
                          <Search />
                          <input
                            autoFocus={tab === 1}
                            maxLength={100}
                            placeholder={t(
                              "Название или часть названия",
                              "Title or part of a title",
                            )}
                            value={q}
                            onChange={(e) => query(e.target.value)}
                          />
                          {q && (
                            <button
                              aria-label={t("Очистить", "Clear")}
                              onClick={() => query("")}
                            >
                              <X />
                            </button>
                          )}
                        </label>
                        <div className="chips">
                          {types.map((t, i) => (
                            <button
                              className={kind === i ? "on" : ""}
                              key={t}
                              onClick={() => pick(i)}
                            >
                              {t}
                            </button>
                          ))}
                        </div>
                        <div className="chips">
                          <button
                            aria-pressed={playable}
                            className={playable ? "on" : ""}
                            onClick={() => setPlayable(!playable)}
                          >
                            {t("С плеером на русском", "Russian playback")}
                          </button>
                        </div>
                        <div className="filters">
                          {filter(
                            t("Жанр", "Genre"),
                            [...new Set(films.map((f) => f[4]))],
                            genre,
                            setGenre,
                          )}
                          {filter(
                            t("Страна", "Country"),
                            [...new Set(films.map((f) => f[9]))],
                            country,
                            setCountry,
                          )}
                          {filter(
                            t("Год", "Year"),
                            [...new Set(films.map((f) => String(f[2])))]
                              .sort()
                              .reverse(),
                            year,
                            setYear,
                          )}
                          {filter(
                            t("Сортировка", "Sort by"),
                            [
                              t("По рейтингу", "Top rated"),
                              t("Сначала новые", "Newest first"),
                            ],
                            sort,
                            order,
                          )}
                          <button onClick={() => navigate(tab)}>
                            {t("Сбросить", "Reset")}
                          </button>
                        </div>
                      </>
                    )}
                    <div className="grid">
                      {results.slice(0, limit).map(card)}
                    </div>
                    <div ref={loadMoreRef} aria-hidden="true" style={{ height: 1 }} />
                    {results.length > limit ? (
                      <button
                        className="primary loadmore"
                        onClick={() => more(limit + 36)}
                      >
                        {t("Показать ещё", "Load more")} · {limit} /{" "}
                        {results.length}
                      </button>
                    ) : (
                      <>
                        {tab !== 3 && (remote.error || remote.more) && (
                          <button
                            disabled={remote.pending}
                            className="primary loadmore"
                            onClick={remote.next}
                          >
                            {remote.pending
                              ? "…"
                              : remote.error
                                ? t("Повторить запрос к TMDB", "Retry TMDB")
                                : t("Показать ещё", "Load more")}
                          </button>
                        )}
                      </>
                    )}{" "}
                    {!results.length && !remote.pending && (
                      <p>
                        {tab === 3
                          ? t(
                              "Список пока пуст. Загляни в каталог.",
                              "Your list is empty. Explore the catalog.",
                            )
                          : t(
                              "Ничего не найдено. Попробуй убрать фильтры.",
                              "No matches. Try clearing filters.",
                            )}
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </>
        )}
        <footer>
          <span>
            WCinema ·{" "}
            <button
              className="aboutLink"
              onClick={() => about.current?.showModal()}
            >
              {t("О проекте", "About")}
            </button>
          </span>
          <a href="https://t.me/WCinemaBot">@WCinemaBot</a>
        </footer>
        <dialog className="aboutBox" ref={about} aria-labelledby="aboutTitle">
          <h2 id="aboutTitle">{t("О проекте", "About")} WCinema</h2>
          <a href="https://www.themoviedb.org/">
            <img
              width="40"
              alt="TMDB"
              src="https://www.themoviedb.org/assets/v4/logos/v2/blue_square_2-d537fb228cf3ded904ef09b136fe3fec72548ebc1fea3fbbd1ad9e36364db38b.svg"
            />
          </a>
          <p className="attribution">
            This product uses the TMDB API but is not endorsed or certified by
            TMDB.
          </p>
          <form method="dialog">
            <button>{t("Закрыть", "Close")}</button>
          </form>
        </dialog>
      </main>
      <dialog
        ref={dialog}
        onCancel={() => open(null)}
        onClick={(e) => {
          if (e.target === dialog.current) open(null);
        }}
      >
        {person ? (
          <Filmography
            person={person}
            en={en}
            open={open}
            exclude={movie?.[0]}
            back={() => pickPerson(null)}
          />
        ) : (
          movie && (
            <div key={movie[0]}>
              <ArtworkImage className="wide" {...artwork(movie, true)} alt="" />
              <button
                className="close"
                aria-label={t("Закрыть", "Close")}
                onClick={() => open(null)}
              >
                <X />
              </button>
              <div className="body">
                <h2>{movie[1]}</h2>
                <div className="meta">
                  <Score film={movie} /> TMDB
                  {movie[2] || "—"} · {movie[4]} · {movie[6]}
                </div>
                <CommunityScore film={movie} en={en} scores={scores} />
                <p>
                  {details?.key === detailKey
                    ? details.overview ||
                      t("Описание отсутствует", "No synopsis available")
                    : movie[7] || t("Загружаем описание…", "Loading synopsis…")}
                </p>
                <CardPlayback
                  key={JSON.stringify([key, movie[0]])}
                  requested={
                    requested?.profile === key ? requested.item : undefined
                  }
                  profile={key}
                  film={movie}
                  en={en}
                />
                {!canWatch(movie) && (
                  <small>
                    <Clapperboard size={16} />{" "}
                    {t(
                      "Просмотр пока недоступен",
                      "Playback is not available yet",
                    )}
                  </small>
                )}
                <div className="chips">
                  {[Bookmark, Heart, Check].map((Icon, i) => (
                    <button
                      key={i}
                      className={note(movie)[fields[i]] ? "on" : ""}
                      onClick={() =>
                        update(movie, { [fields[i]]: !note(movie)[fields[i]] })
                      }
                    >
                      <Icon size={16} />
                      {lists[i]}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setPartyFilm(filmToPartyFilm(movie));
                      open(null);
                      navigate(4);
                    }}
                  >
                    <Users size={16} />
                    {t("Вместе", "Party")}
                  </button>
                </div>
                {followHref && (
                  <a className="tgBtn seriesFollow" href={followHref} target="_blank" rel="noopener noreferrer">
                    {t("Следить за сериалом в Telegram", "Follow this show in Telegram")}
                  </a>
                )}
                {details?.key === detailKey && details.cast?.length ? (
                  <div className="cast">
                    <strong>{t("В ролях", "Cast")}</strong>
                    <div className="faces">
                      {details.cast.map((c, i) => (
                        <button
                          type="button"
                          className="performer"
                          key={i}
                          onClick={() =>
                            pickPerson([c.id, c.name, c.name, c.photo])
                          }
                        >
                          <ArtworkImage
                            variant="portrait"
                            className="portrait"
                            src={c.photo ? portrait(c.photo) : undefined}
                            decoding="async"
                            alt=""
                          />
                          {c.name}
                          <small>{c.character}</small>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : !movie[10] ? (
                  <Cast {...common} film={movie} />
                ) : null}
                <FilmReviews
                  filmId={movie[0]}
                  aliasId={aliases[movie[0]]}
                  account={account}
                  t={t}
                  en={en}
                  revision={revision}
                />
                {!account ? (
                  <div className="join">
                    <p>
                      {t(
                        "Оценки и рецензии доступны после входа по почте или через Telegram.",
                        "Sign in with email or Telegram to rate and review.",
                      )}
                    </p>
                    <div className="authJoinActions">
                      <button
                        type="button"
                        className="primary"
                        onClick={() => {
                          open(null);
                          navigate(5);
                        }}
                      >
                        {t("Войти / Регистрация", "Sign in / Sign up")}
                      </button>
                      <a
                        className="tgBtn"
                        href="https://t.me/WCinemaBot?startapp"
                      >
                        {t("Открыть в Telegram", "Open in Telegram")}
                      </a>
                    </div>
                  </div>
                ) : (
                  <>
                    <strong>{t("Моя оценка", "My rating")}</strong>
                    <div className="ratings">
                      {Array.from({ length: 10 }, (_, i) => (
                        <button
                          key={i}
                          className={note(movie).rating === i + 1 ? "on" : ""}
                          onClick={() =>
                            update(movie, {
                              rating: note(movie).rating === i + 1 ? 0 : i + 1,
                            })
                          }
                        >
                          {i + 1}
                        </button>
                      ))}
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        update(movie, {
                          review: String(
                            new FormData(e.currentTarget).get("review"),
                          ).trim(),
                        });
                        open(null);
                        navigate(5);
                      }}
                    >
                      <textarea
                        name="review"
                        maxLength={3000}
                        placeholder={t("Моя рецензия", "My review")}
                        defaultValue={note(movie).review}
                      />
                      <button className="primary">
                        {t("Сохранить в профиле", "Save to profile")}
                      </button>
                      <small>
                        {t(
                          "Сохранится в твоём профиле",
                          "Saved to your profile",
                        )}
                      </small>
                      {account && (
                        <Publish
                          film={movie}
                          t={t}
                          rating={note(movie).rating}
                          done={() => {
                            refresh((x) => x + 1);
                            open(null);
                            navigate(5);
                          }}
                        />
                      )}
                    </form>
                  </>
                )}
              </div>
            </div>
          )
        )}
      </dialog>
      <UserProfileModal films={films} open={open} t={t} en={en} />
    </>
  );
}
