import { useEffect, useState } from "react";
import { Film } from "./data";
import { apiURL } from "./endpoints";
type Item = {
  id: string;
  title: string;
  original: string;
  year: string;
  language: string;
  genres: number[];
  country?: string;
  poster: string;
  wide: string;
  overview: string;
  rating: number;
  cast?: { id: number; name: string; character: string; photo: string }[];
};
const genres: Record<number, string[]> = {
  28: ["Боевик", "Action"],
  12: ["Приключения", "Adventure"],
  16: ["Анимация", "Animation"],
  35: ["Комедия", "Comedy"],
  80: ["Криминал", "Crime"],
  99: ["Документальный", "Documentary"],
  18: ["Драма", "Drama"],
  10751: ["Семейный", "Family"],
  14: ["Фэнтези", "Fantasy"],
  36: ["История", "History"],
  27: ["Ужасы", "Horror"],
  10402: ["Музыка", "Music"],
  9648: ["Детектив", "Mystery"],
  10749: ["Романтика", "Romance"],
  878: ["Фантастика", "Sci-Fi"],
  53: ["Триллер", "Thriller"],
  37: ["Вестерн", "Western"],
  10759: ["Приключения", "Adventure"],
  10765: ["Фантастика", "Sci-Fi"],
  10752: ["Военный", "War"],
};
const regions: Intl.DisplayNames[] = [];
function countryName(code: string, en: boolean) {
  const formatter = (regions[+en] ??= new Intl.DisplayNames(
    [en ? "en" : "ru"],
    { type: "region" },
  ));
  return formatter.of(code) || "";
}
export function asFilm(x: Item, en: boolean): Film {
  const tv = x.id.startsWith("t"),
    animation = x.genres?.includes(16);
  const type = animation
    ? x.language === "ja"
      ? 3
      : 4
    : tv
      ? x.language === "ko"
        ? 5
        : 2
      : 1;
  const g =
    genres[x.genres?.[0]]?.[+en] ||
    (tv ? (en ? "TV show" : "Сериал") : en ? "Movie" : "Фильм");
  const country =
    x.country && /^[A-Z]{2}$/.test(x.country) ? countryName(x.country, en) : "";
  return [
    x.id,
    x.title || x.original,
    +x.year || 0,
    type,
    g,
    x.rating || 0,
    tv ? (en ? "TV show" : "Сериал") : en ? "Movie" : "Фильм",
    x.overview,
    x.original || x.title,
    country,
    x.poster,
    x.wide,
  ];
}
export async function lookup(
  id: string,
  en: boolean,
  signal?: AbortSignal,
): Promise<Item> {
  const r = await fetch(apiURL + "?id=" + id + "&lang=" + (en ? "en" : "ru"), {
    signal,
  });
  if (!r.ok) throw Error();
  return r.json();
}
export function useCatalog(en: boolean, search: string) {
  const key = (en ? "en" : "ru") + "-" + search;
  const [state, set] = useState<{
    key: string;
    items: Film[];
    page: number;
    more: boolean;
  }>({ key: "", items: [], page: 1, more: false });
  const [pending, wait] = useState(false),
    [error, fail] = useState(false);
  const [request, change] = useState({ key, page: 1 });
  const page = request.key === key ? request.page : 1;
  useEffect(() => {
    change((prev) => (prev.key === key ? prev : { key, page: 1 }));
  }, [key]);
  useEffect(() => {
    const abort = new AbortController();
    wait(true);
    fail(false);
    const timer = setTimeout(
      async () => {
        try {
          const params = new URLSearchParams({
            lang: en ? "en" : "ru",
            q: search.slice(0, 100),
            page: String(page),
          });
          const res = await fetch(apiURL + "?" + params, {
            signal: abort.signal,
          });
          if (!res.ok) throw Error();
          const data = await res.json();
          const items = data.items.map((x: Item) => asFilm(x, en));
          if (!abort.signal.aborted)
            set((prev) => ({
              key,
              page,
              more: data.more,
              items: page === 1 ? items : prev.items.concat(items),
            }));
        } catch {
          if (!abort.signal.aborted) fail(true);
        } finally {
          if (!abort.signal.aborted) wait(false);
        }
      },
      search ? 400 : 0,
    );
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [key, request, en, search, page]);
  return {
    items: state.key === key ? state.items : [],
    pending,
    error,
    more: state.key === key && state.more,
    next: () => change({ key, page: error ? page : state.page + 1 }),
  };
}
