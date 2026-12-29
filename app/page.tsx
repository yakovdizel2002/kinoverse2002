"use client";
import "./graphite.css";
import { FilmScene } from "./FilmScene";
import { useRemoteNavigation } from "./remoteNavigation";
import ArtworkImage from "./ArtworkImage";
import CatalogPoster from "./CatalogPoster";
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
  Zap,
  SlidersHorizontal,
  MessageCircle,
  Flame,
  Clapperboard,
  Users,
} from "lucide-react";
import dynamic from "next/dynamic";
import { filmToPartyFilm } from "./partyFilm";
import smallHero from "./dune-780.webp";
import largeHero from "./dune-1600.webp";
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
import { categoryLabels, genreLabels, titleCategory } from "./catalogMetadata";
import featuredGenres from "./featuredGenres.json";
function featuredWithGenres(f: Film, en: boolean): Film {
  const snapshot = (featuredGenres as Record<string, { id: string; ids: number[]; language: string; country: string }>)[f[0]];
  if (!snapshot) return f;
  const { id, ids, language, country } = snapshot;
  const actual = genreLabels(ids, en);
  const updated: [...Film] = [...f];
  updated[3] = titleCategory(id.startsWith("t"), ids, language, country);
  updated[4] = actual[0] || f[4];
  updated[13] = actual;
  return updated;
}
import { buildIndex, searchTitles, remoteTitle } from "./search";
import { playbackFor } from "./library";
const WatchPartyRoom = dynamic(() => import("./WatchPartyRoom").then(m => m.WatchPartyRoom));
const Directory = lazy(() => import("./directory"));
const ruFilms = [
  ...catalog.map(f => featuredWithGenres(f, false)),
  ...collection(false),
  ...titles.map((x) => asFilm(x.ru, false)),
];
let english: Film[] | undefined;
function englishCatalog() {
  return (english ??= [
    ...translated.map(f => featuredWithGenres(f, true)),
    ...collection(true),
    ...titles.map((x) => asFilm(x.en, true)),
  ]);
}
let searchIndex: ReturnType<typeof buildIndex> | undefined;
function getSearchIndex() {
  return (searchIndex ??= buildIndex(ruFilms, englishCatalog(), aliases));
}
const codes = new Map(Object.entries(aliases).map(([m, id]) => [id, m]));
function filmGenres(f: Film) {
  return f[13] ?? (f[4] ? [f[4]] : []);
}

function filterGenres(f: Film, en: boolean) {
  return f[3] === 3 ? [en ? "Anime" : "Аниме", ...filmGenres(f)] : filmGenres(f);
}

function filmIsSeries(f: Film) {
  return f[0].startsWith("t") || Boolean(codes.get(f[0])?.startsWith("t")) || f[3] === 2 || f[3] === 5;
}

function filmLabels(f: Film, en: boolean) {
  return [...new Set([...categoryLabels(f[3], filmIsSeries(f), en), ...filmGenres(f)])].join(" · ");
}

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
        <small>{[film[2], filmLabels(film, en)].filter(Boolean).join(" · ")}</small>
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
  const val = scores ? (count ? sum / count : 10).toFixed(1) : "—";
  return (
    <span className="score userScore" title="WCinema">
      <b>W</b> {val}
    </span>
  );
}
export default function App() {
  useRemoteNavigation();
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
  const [feedTab, setFeedTab] = useState(0);
  const [largeFeed, setLargeFeed] = useState(false);
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const [randomMode, setRandomMode] = useState(false);
  const lastPick = useRef("");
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
  const applied = [genre, country, year, sort, playable].filter(Boolean).length;
  const [limit, more] = useState(36);
  const base = en ? englishCatalog() : ruFilms;
  const byId = useMemo(() => {
    const index = new Map(base.map(f => [f[0], f]));
    for (const [alias, id] of Object.entries(aliases)) {
      const film = index.get(id);
      if (film) index.set(alias, film);
    }
    return index;
  }, [base]);
  const recent = useViewingFeed(tab === 0 && !selected && !person, en, byId);

  const canonical = (f: Film) => byId.get(aliases[f[0]] || f[0]) || f;
  const { trends, films, visible, remoteIds } = useMemo(() => {
    const saved = Object.values(notes).flatMap((n) => (n.film ? [n.film] : []));
    const trends = [
      ...new Map(remote.items.map(canonical).map((f) => [f[0], f])).values(),
    ];
    const films = [
      ...new Map(
        [...base, ...saved, ...trends].map(canonical).map((f) => [f[0], f]),
      ).values(),
    ];
    const visible =
      tab === 3
        ? films
        : [...new Map([...trends, ...base].map((f) => [f[0], f])).values()];
    const remoteIds = new Set(trends.map((f) => f[0]));
    return { trends, films, visible, remoteIds };
  }, [base, notes, remote.items, tab, byId]);
  function shuffle() {
    const previous = selected?.[0] || lastPick.current;
    const choices = base.filter(film => film[0] !== previous);
    const film = choices[Math.floor(Math.random() * choices.length)];
    if (!film) return;
    lastPick.current = film[0];
    open(film);
    setRandomMode(true);
  }

  const [requested, requestWatch] = useState<{
    profile: string;
    item: Watch;
  }>();
  function open(f: Film | null) {
    setRandomMode(false);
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
      const search = qs.get("q")?.trim().slice(0, 100);
      if (search) {
        navigate(1);
        query(search);
      }
      const filmId = qs.get("film");
      if (filmId) {
        const hit = films.find(f => f[0] === (aliases[filmId] || filmId));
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
    error?: boolean;
    cast?: { id: number; name: string; character: string; photo: string }[];
  } | null>(null);
  const movieId = movie?.[0];
  const detailKey = movieId + "-" + en;
  const [detailRetry, retryDetails] = useState(0);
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
          setDetails({ key: detailKey, overview: movie[7], error: true });
      });
    return () => controller.abort();
  }, [detailKey, en, detailRetry]);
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
  const history = useHistory(key, !!movie);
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
          .map((x) => [aliases[x.film[0]] || x.film[0], x]),
      ),
    [history],
  );
  const unfinished = history.filter(
    (x) => !x.done && latest.get(aliases[x.film[0]] || x.film[0]) === x,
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
  const { favorites, family } = useMemo(() => {
    const ranked = [...films].sort((a, b) => b[5] - a[5]);
    const picks = [9, 18, 12, 4, 6, 15].map(i => films[i]);
    const family = ranked.filter(f => filmGenres(f).includes(en ? "Family" : "Семейный") && !picks.includes(f));
    return { favorites: ranked.filter(f => f[5] > 0), family: [...picks, ...family] };
  }, [films, en]);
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
    const element = dialog.current;
    if (!element) return;
    if (movieId || person) {
      if (!element.open) element.showModal();
      if (!person && !requested) {
        element.querySelector<HTMLElement>(".catalogPlayer > .primary, .filmActions button")?.focus({ preventScroll: true });
      }
      element.scrollTop = 0;
      if (requested && !person) {
        element.querySelector(".player")?.scrollIntoView({ block: "center" });
      }
    } else if (element.open) {
      element.close();
    }
  }, [movieId, person, requested]);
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
    setExpanded(i === 2);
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
  const cardKinds = en
    ? ["", "Movie", "Series", "Anime", "Animation", "K-drama"]
    : ["", "Фильм", "Сериал", "Аниме", "Мультфильм", "Дорама"];
  function card(f: Film, compact = false) {
    const watched = latest.get(f[0]);
    return (
      <article key={f[0]}>
        <button className="card" onClick={() => open(f)}>
          <div className="poster">
            <CatalogPoster film={f} />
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
          <strong title={f[1]}>{f[1]}</strong>
          <small title={filmLabels(f, en)}>
            {[f[2] || "—", compact ? cardKinds[f[3]] : filmLabels(f, en)].filter(Boolean).join(" · ")}
            {compact && f[4] && f[4] !== cardKinds[f[3]] && " · " + f[4]}
          </small>
        </button>
        {save(f)}
      </article>
    );
  }
  const [rowSizes, setRowSizes] = useState<Record<string, number>>({});
  useEffect(() => {
    if (tab !== 0 || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const rail = entry.target.parentElement;
        if (!rail) continue;
        observer.unobserve(entry.target);
        const id = rail.id;
        const size = rowSizes[id] || 32;
        const total = Number(rail.dataset.count);
        if (size < total) {
          setRowSizes(prev => ({ ...prev, [id]: size + 32 }));
        } else if (id === "trending" && remote.more && !remote.pending && !remote.error && remote.page < 500) {
          remote.next();
        }
      }
    }, { rootMargin: "160px 0px" });
    for (const rail of document.querySelectorAll(".shelf .rail")) {
      const target = rail.children[Math.max(0, rail.children.length - 8)];
      if (target) observer.observe(target);
    }
    return () => observer.disconnect();
  }, [tab, rowSizes, trends.length, remote.page, remote.pending, remote.more, remote.error, en]);

  function row(id: string, title: string, items: Film[]) {
    const expanded = !!openRows[id];
    const moreTrends = id === "trending" && remote.more && remote.page < 500;
    return (
      <section className="shelf" data-expanded={expanded}>
        <div className="heading">
          <h2>{title}</h2>
          <button className="shelfToggle" aria-controls={id} aria-expanded={expanded}
            onClick={() => setOpenRows(rows => ({ ...rows, [id]: !rows[id] }))}>
            {expanded ? t("Свернуть", "Collapse") : t("Все", "All") + " · " + items.length + (moreTrends ? "+" : "")}
            <ChevronRight size={16} />
          </button>
          <div className="arrows">
            {[-1, 1].map((d) => (
              <button
                key={d}
                aria-label={
                  d < 0 ? t("Назад", "Previous") : t("Вперёд", "Next")
                }
                onClick={() => {
                  const rail = document.getElementById(id);
                  if (!rail) return;
                  const end = rail.scrollWidth - rail.clientWidth;
                  const next = rail.scrollLeft + d * rail.clientWidth;
                  const wrap = d > 0 && rail.scrollLeft >= end - 1 && !moreTrends && rail.children.length === items.length;
                  rail.scrollTo({
                    left: wrap ? (d > 0 ? 0 : end) : next,
                    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
                  });
                }}
              >
                {d < 0 ? <ChevronLeft /> : <ChevronRight />}
              </button>
            ))}
          </div>
        </div>
        <div className="rail" id={id} data-count={items.length}>
          {items.slice(0, rowSizes[id] || 32).map(f => card(f, true))}
        </div>
        {id === "trending" && remote.error && (
          <button onClick={remote.next}>{t("Загрузить ещё раз", "Retry")}</button>
        )}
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
              (!kind || (kind === 1 ? !filmIsSeries(f) : kind === 2 ? filmIsSeries(f) : f[3] === kind)) &&
              (!genre || filterGenres(f, en).includes(genre)) &&
              (!country || country === f[9]) &&
              (!year || year === String(f[2])) &&
              (!matches || remoteIds.has(f[0]) || matches.has(f[0]) || matches.has(codes.get(f[0]) || "")),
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
      <header className={tab <= 3 ? "graphite-header" : undefined}>
        <button
          className="logo"
          onClick={() => navigate(0)}
          aria-label="WCinema"
        >
          <img src="/design-brand.svg" width={34} height={34} alt="" />
          WCinema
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
          {tab === 0 && (
            <a className="communityLink" href="#community" aria-label={t("Чат и оценки", "Chat and ratings")} title={t("Чат и оценки", "Chat and ratings")}>
              <MessageCircle size={19} />
            </a>
          )}
          <button
            className="language"
            onClick={toggleLanguage}
            aria-label={en ? "Switch to Russian" : "Переключить на английский"}
          >
            <span className={!en ? "chosen" : ""}>RU</span>
            <span className={en ? "chosen" : ""}>EN</span>
          </button>
          <button
            aria-label={t("Случайный выбор", "Shuffle")}
            aria-haspopup="dialog"
            className="random"
            onClick={shuffle}
          >
            <Shuffle size={18} /> <span>{t("Случайный выбор", "Shuffle")}</span>
          </button>

        </div>
      </header>
      <main className={tab <= 3 ? "cinema" : undefined} data-tab={tab}>
        {warning && (
          <p>
            {t(
              "Хранилище браузера недоступно. Изменения могут пропасть при перезагрузке.",
              "Browser storage unavailable. Changes may be lost on reload.",
            )}
          </p>
        )}
        {tab === 0 ? (
          <div className="homeLayout graphite-home">
            <div className="homeMain">
            <a className="vpnPromo" href="https://wvpn.win/" target="_blank" rel="noopener noreferrer">
              <img src="/design-brand.svg" alt="" width={28} height={28} />
              <strong>Wvpn</strong>
              <span>{t("Наш VPN", "Our VPN")}</span>
              <b><Zap size={16} fill="currentColor" />{t("Попробовать 3 дня бесплатно", "Try free for 3 days")}</b>
            </a>
              <div className="hero">
                <ArtworkImage
                  key={slide}
                  className="scene"
                  fetchPriority="high"
                  {...(hero[0] === "15239678" ? {
                    src: largeHero.src,
                    srcSet: smallHero.src + " 780w, " + largeHero.src + " 1600w",
                    sizes: "(max-width: 700px) 92vw, 75vw",
                  } : artwork(hero, true))}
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
                    {filmLabels(hero, en)}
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
            <div id="community" tabIndex={-1} data-feed={feedTab} data-large={largeFeed}>
              <div className="feedTools">
                <div className="feedChoices">
                  {[t("Чат", "Chat"), t("Оценки", "Ratings"), t("Смотрят", "Watching")].map((label, index) => (
                    <button key={label} aria-pressed={feedTab === index} onClick={() => setFeedTab(index)}>
                      {label}
                    </button>
                  ))}
                </div>
                <button aria-expanded={largeFeed} onClick={() => setLargeFeed(!largeFeed)}>
                  {largeFeed ? t("Свернуть", "Collapse") : t("Развернуть", "Expand")}
                  <ChevronRight size={16} />
                </button>
              </div>
              <HomeSidebar
                account={account}
                films={films}
                t={t}
                open={open}
                revision={revision}
              />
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
            {!!unfinished.length && (
              <section>
                <div className="watchHeading">
                  <h2>{t("Продолжить просмотр", "Continue watching")}</h2>
                  <button
                    onClick={() => {
                      navigate(3);
                    }}
                  >
                    {t("История", "History")} →
                  </button>
                </div>
                <History items={unfinished} en={en} onPlay={resume} />
              </section>
            )}
            {row(
              "trending", t("Сейчас в тренде", "Trending now"),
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
              "favorites", t("Выбор зрителей", "Audience favorites"),
              favorites,
            )}
            {row(
              "family", t("Для всей семьи", "Family picks"),
              family,
            )}
            </div>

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
                      t("Фильмы и сериалы", "Movies and shows") + " · " + base.length,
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
                        <section className="recentHistory">
                          <div className="heading">
                            <h2>{t("История просмотра", "Watch history")} <small>{history.length}</small></h2>
                            <div className="arrows">
                              {[-1, 1].map(direction => (
                                <button key={direction}
                                  aria-label={direction < 0 ? t("К началу истории", "Previous") : t("К ранним просмотрам", "Next")}
                                  onClick={event => {
                                    const rail = event.currentTarget.closest("section")?.querySelector(".watchList");
                                    rail?.scrollBy({ left: direction * rail.clientWidth * .85, behavior: "smooth" });
                                  }}>
                                  {direction < 0 ? <ChevronLeft /> : <ChevronRight />}
                                </button>
                              ))}
                            </div>
                          </div>
                          <History items={history} en={en} onPlay={resume} />
                        </section>
                      )}
                      <h2>{t("Мои списки", "My lists")}</h2>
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
                        <div className="discover">
                        <div className="queryBar">
                          <Search size={22} />
                          <input
                            ref={searchInput}
                            aria-label={t("Поиск по названию", "Search by title")}
                            onKeyDown={e => { if (e.key === "Escape") query(""); }}
                            autoFocus={tab === 1}
                            maxLength={100}
                            placeholder={t(
                              "Фильм, сериал, аниме или дорама",
                              "Title or part of a title",
                            )}
                            value={q}
                            onChange={(e) => query(e.target.value)}
                          />
                          {q && (
                            <button
                              aria-label={t("Очистить", "Clear")}
                              onClick={() => { query(""); searchInput.current?.focus(); }}
                            >
                              <X />
                            </button>
                          )}
                        </div>
                        <div className="typeRow">
                        <div className="chips">
                          {types.map((t, i) => (
                            <button
                              aria-pressed={kind === i}
                              className={kind === i ? "on" : ""}
                              key={t}
                              onClick={() => pick(i)}
                            >
                              {t}
                            </button>
                          ))}
                        </div>
                        <button className="filterToggle" aria-expanded={expanded} aria-controls="filterOptions" onClick={() => setExpanded(!expanded)}>
                          <SlidersHorizontal size={17} /> {t("Фильтры", "Filters")}{applied > 0 && " · " + applied}
                        </button>
                        </div>
                        <div id="filterOptions" hidden={!expanded}>
                        <div className="filters">
                          <button
                            aria-pressed={playable}
                            className={playable ? "on" : ""}
                            onClick={() => setPlayable(!playable)}
                          >
                            {t("С плеером на русском", "Russian playback")}
                          </button>
                          {filter(
                            t("Жанр", "Genre"),
                            [...new Set(films.flatMap((f) => filterGenres(f, en)))],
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
                          <button className="clearFilters" onClick={() => {
                            pick(0);
                            setGenre("");
                            setCountry("");
                            setYear("");
                            order("");
                            setPlayable(false);
                          }}>
                            {t("Сбросить", "Reset")}
                          </button>
                        </div>
                        </div>
                        </div>
                      </>
                    )}
                    {tab !== 3 && (
                      <h2 className="resultTitle" aria-live="polite">
                        {text ? t("Результаты поиска", "Search results") :
                          applied || kind ? t("Подборка", "Selection") :
                          tab === 1 ? t("Популярное", "Popular") : t("Все тайтлы", "All titles")}
                        <small>{remote.pending ? "…" : results.length}</small>
                      </h2>
                    )}
                    <div className="grid">
                      {results.slice(0, limit).map(f => card(f))}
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
                    {tab === 3 && relatedShelf}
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
          <div className="projectLinks">
            <a href="https://wvpn.win/" target="_blank" rel="noopener noreferrer">
              {t("Наш VPN Wvpn", "Our VPN Wvpn")} <span>wvpn.win ↗</span>
            </a>
            <a href="https://t.me/WCinemaBot" target="_blank" rel="noopener noreferrer">
              {t("Бот в Telegram", "Telegram bot")} <span>@WCinemaBot ↗</span>
            </a>
            <a href="https://wcinema.online/">{t("Сайт", "Website")} <span>wcinema.online ↗</span></a>
          </div>
          <form method="dialog">
            <button>{t("Закрыть", "Close")}</button>
          </form>
        </dialog>
      </main>
      <dialog
        ref={dialog}
        className={movie && !person ? "filmDialog" : undefined}
        aria-labelledby={movie && !person ? "filmTitle" : undefined}
        onCancel={event => {
          if (event.defaultPrevented) return;
          if (person && movie) {
            event.preventDefault();
            pickPerson(null);
          } else open(null);
        }}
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
            <div key={movie[0]} className="filmSheet">
              <FilmScene shuffle={randomMode ? shuffle : undefined} movie={movie} id={codes.get(movie[0]) || movie[0]} en={en} close={() => open(null)} />
              <div className="body">
                <div className="filmFacts">
                <div className="meta">
                  <span className="filmScore"><Score film={movie} /> TMDB</span>
                  {[movie[2] || "—", filmLabels(movie, en), !/^(?:Фильм|Сериал|Movie|TV show)$/.test(movie[6]) && movie[6]].filter(Boolean).join(" · ")}
                </div>
                <CommunityScore film={movie} en={en} scores={scores} />
                </div>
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
                <div className="chips filmActions">
                  {[Bookmark, Heart, Check].map((Icon, i) => (
                    <button
                      key={i}
                      aria-pressed={!!note(movie)[fields[i]]}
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
                <p className="synopsis">
                  {details?.key === detailKey
                    ? details.overview ||
                      t("Описание отсутствует", "No synopsis available")
                    : movie[7] || t("Загружаем описание…", "Loading synopsis…")}
                </p>
                {details?.key === detailKey && details.error && (
                  <button type="button" className="secondary" onClick={() => {
                    setDetails(null);
                    retryDetails(count => count + 1);
                  }}>
                    {t("Повторить загрузку описания и актёров", "Retry synopsis and cast")}
                  </button>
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
                            loading={i < 4 ? "eager" : "lazy"}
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
      <footer
        aria-label="Навигация по каталогу"
        style={{
          maxWidth: 1200,
          margin: "48px auto 88px",
          padding: "20px 24px 0",
          borderTop: "1px solid rgba(255,255,255,0.08)",
          fontSize: "0.86rem",
          color: "#9da5b4",
          lineHeight: 1.8,
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 16px", marginBottom: 8 }}>
          <strong style={{ color: "#e6ebf4" }}>WCinema:</strong>
          <a href="/movies" style={{ color: "#cfd6e4", textDecoration: "none" }}>Фильмы онлайн</a>
          <a href="/series" style={{ color: "#cfd6e4", textDecoration: "none" }}>Сериалы онлайн</a>
          <a href="/anime" style={{ color: "#cfd6e4", textDecoration: "none" }}>Аниме онлайн</a>
          <a href="/doramas" style={{ color: "#cfd6e4", textDecoration: "none" }}>Дорамы онлайн</a>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px" }}>
          <a href="/genre/boeviki" style={{ color: "#9da5b4", textDecoration: "none" }}>Боевики</a>
          <a href="/genre/komedii" style={{ color: "#9da5b4", textDecoration: "none" }}>Комедии</a>
          <a href="/genre/dramy" style={{ color: "#9da5b4", textDecoration: "none" }}>Драмы</a>
          <a href="/genre/trillery" style={{ color: "#9da5b4", textDecoration: "none" }}>Триллеры</a>
          <a href="/genre/fantastika" style={{ color: "#9da5b4", textDecoration: "none" }}>Фантастика</a>
          <a href="/genre/uzhasy" style={{ color: "#9da5b4", textDecoration: "none" }}>Ужасы</a>
          <a href="/genre/fentezi" style={{ color: "#9da5b4", textDecoration: "none" }}>Фэнтези</a>
          <a href="/genre/multfilmy" style={{ color: "#9da5b4", textDecoration: "none" }}>Мультфильмы</a>
          <a href="/genre/kriminal" style={{ color: "#9da5b4", textDecoration: "none" }}>Криминал</a>
          <a href="/genre/melodramy" style={{ color: "#9da5b4", textDecoration: "none" }}>Мелодрамы</a>
          <a href="/genre/priklyucheniya" style={{ color: "#9da5b4", textDecoration: "none" }}>Приключения</a>
          <a href="/genre/detektivy" style={{ color: "#9da5b4", textDecoration: "none" }}>Детективы</a>
        </div>
      </footer>
      <UserProfileModal films={films} open={open} t={t} en={en} />
    </>
  );
}
