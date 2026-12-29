import movies from "./movies.json";
import shows from "./shows.json";

export const SITE_URL = "https://wcinema.online";

export type SeoRow = [
  string, // 0: id
  string, // 1: ru title
  string, // 2: eng title
  string, // 3: original title
  string, // 4: year
  number[], // 5: genre ids
  number, // 6: rating
  string, // 7: poster
  string, // 8: wide backdrop
  string, // 9: language
  string, // 10: country
];

export const allMovies = movies as SeoRow[];
export const allShows = shows as SeoRow[];
export const allTitles: SeoRow[] = [...allMovies, ...allShows];

const byId = new Map<string, SeoRow>(allTitles.map(r => [r[0], r]));

const RU_MAP: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z",
  и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

export function translitSlug(value: string): string {
  const lower = String(value || "").toLowerCase();
  let out = "";
  for (const ch of lower) {
    if (RU_MAP[ch] !== undefined) out += RU_MAP[ch];
    else if (/[a-z0-9]/.test(ch)) out += ch;
    else out += "-";
  }
  return out.replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 64);
}

export function filmSlug(row: SeoRow): string {
  const base = translitSlug(row[1] || row[2] || row[3]) || "title";
  const year = /^\d{4}$/.test(row[4]) ? `-${row[4]}` : "";
  return `${base}${year}-${row[0]}`;
}

export function filmUrl(row: SeoRow): string {
  return `/film/${filmSlug(row)}`;
}

export function findFilmByParam(param: string): SeoRow | undefined {
  const clean = decodeURIComponent(param || "").trim();
  if (byId.has(clean)) return byId.get(clean);
  const m = clean.match(/-([mt]\d+)$/i);
  if (m && byId.has(m[1])) return byId.get(m[1]);
  return undefined;
}

export function posterUrl(path: string, size: "w342" | "w500" | "w1280" = "w500"): string {
  if (!path) return "";
  if (path.startsWith("http")) return path;
  return `https://image.tmdb.org/t/p/${size}${path.startsWith("/") ? "" : "/"}${path}`;
}

export function isAnimeRow(row: SeoRow): boolean {
  return Array.isArray(row[5]) && row[5].includes(16) && (row[9] === "ja" || row[10] === "JP");
}

export function isDoramaRow(row: SeoRow): boolean {
  return row[0].startsWith("t") && (row[9] === "ko" || row[10] === "KR");
}

export function categoryForRow(row: SeoRow): { slug: string; name: string } {
  if (isAnimeRow(row)) return { slug: "anime", name: "Аниме" };
  if (isDoramaRow(row)) return { slug: "doramas", name: "Дорамы" };
  if (row[0].startsWith("t")) return { slug: "series", name: "Сериалы" };
  return { slug: "movies", name: "Фильмы" };
}

export type GenreDef = {
  slug: string;
  name: string;
  ids: number[];
  description: string;
};

export const GENRES: GenreDef[] = [
  { slug: "boeviki", name: "Боевики", ids: [28, 10759], description: "Лучшие боевики и экшн-фильмы онлайн в HD 1080p на WCinema." },
  { slug: "komedii", name: "Комедии", ids: [35], description: "Смешные комедии и комедийные сериалы онлайн в хорошем качестве HD на WCinema." },
  { slug: "dramy", name: "Драмы", ids: [18], description: "Сильные драмы с высоким рейтингом смотреть онлайн бесплатно в HD на WCinema." },
  { slug: "trillery", name: "Триллеры", ids: [53], description: "Напряжённые триллеры и психологические фильмы онлайн в HD 1080p на WCinema." },
  { slug: "fantastika", name: "Фантастика", ids: [878, 10765], description: "Научная фантастика, космос и будущее — смотреть онлайн в HD на WCinema." },
  { slug: "uzhasy", name: "Ужасы", ids: [27], description: "Страшные фильмы ужасов и хорроры смотреть онлайн в HD 1080p на WCinema." },
  { slug: "fentezi", name: "Фэнтези", ids: [14, 10765], description: "Фильмы и сериалы в жанре фэнтези онлайн в HD на WCinema." },
  { slug: "multfilmy", name: "Мультфильмы", ids: [16], description: "Популярные мультфильмы и анимация для всей семьи онлайн в HD на WCinema." },
  { slug: "kriminal", name: "Криминал", ids: [80], description: "Криминальные фильмы, детективы и гангстерские драмы онлайн в HD на WCinema." },
  { slug: "melodramy", name: "Мелодрамы", ids: [10749], description: "Романтические фильмы и мелодрамы смотреть онлайн в HD на WCinema." },
  { slug: "priklyucheniya", name: "Приключения", ids: [12, 10759], description: "Приключенческие фильмы и сериалы онлайн в HD 1080p на WCinema." },
  { slug: "detektivy", name: "Детективы", ids: [9648], description: "Захватывающие детективы и расследования смотреть онлайн в HD на WCinema." },
];

export const GENRE_BY_SLUG = new Map<string, GenreDef>(GENRES.map(g => [g.slug, g]));

export function genresForRow(row: SeoRow): GenreDef[] {
  const ids = new Set(Array.isArray(row[5]) ? row[5] : []);
  return GENRES.filter(g => g.ids.some(id => ids.has(id)));
}

export function relatedForRow(row: SeoRow, limit = 8): SeoRow[] {
  const pool = row[0].startsWith("t") ? allShows : allMovies;
  const gSet = new Set(Array.isArray(row[5]) ? row[5] : []);
  const year = Number(row[4]) || 0;
  return pool
    .filter(r => r[0] !== row[0])
    .map(r => {
      let overlap = 0;
      for (const g of r[5] || []) if (gSet.has(g)) overlap++;
      const yDiff = year && Number(r[4]) ? Math.abs(year - Number(r[4])) : 20;
      const score = overlap * 10 + (r[6] || 0) - Math.min(yDiff, 20) * 0.15;
      return { r, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(x => x.r);
}
