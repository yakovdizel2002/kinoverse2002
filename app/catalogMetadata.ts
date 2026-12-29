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
  10759: ["Боевик и приключения", "Action & Adventure"],
  10765: ["Фантастика и фэнтези", "Sci-Fi & Fantasy"],
  10752: ["Военный", "War"],
  10762: ["Детский", "Kids"],
  10763: ["Новости", "News"],
  10764: ["Реалити-шоу", "Reality"],
  10766: ["Мыльная опера", "Soap"],
  10767: ["Ток-шоу", "Talk"],
  10768: ["Война и политика", "War & Politics"],
  10770: ["Телефильм", "TV Movie"],
};
export function genreLabels(ids: readonly number[], en: boolean) {
  return [...new Set(ids.flatMap(id => genres[id]?.[+en] || []))];
}

export function titleCategory(tv: boolean, genreIds: readonly number[], language: string, country?: string) {
  if (genreIds.includes(16)) return (country === "JP" || language === "ja") ? 3 : 4;
  if (!tv) return 1;
  return country === "KR" || (!country && language === "ko") ? 5 : 2;
}

export function categoryLabels(kind: number, tv: boolean, en: boolean) {
  return [
    ...(kind === 3 ? [en ? "Anime" : "Аниме"] : []),
    ...(kind === 5 ? [en ? "K-drama" : "Дорама"] : []),
    ...(tv ? [en ? "TV series" : "Сериал"] : []),
  ];
}
