import type { Film } from "./data";

const keyboard = "qwertyuiop[]asdfghjkl;'zxcvbnm,.";
const russian = "йцукенгшщзхъфывапролджэячсмитьбю";
const letters = "абвгдежзийклмнопрстуфхцчшщъыьэюя";
const latin =
  "a b v g d e zh z i y k l m n o p r s t u f h ts ch sh shch - y - e yu ya".split(
    " ",
  );
const nicknames: Record<string, string[]> = {
  m671: ["Гарри Поттер", "Harry Potter"],
  m209112: ["Бэтмен против Супермена На заре справедливости"],
  m559969: ["El Camino фильм по мотивам сериала Во все тяжкие"],
  m9377: ["Выходной день Ферриса Бьюллера"],
  t2190: [
    "соус парк",
    "саус парк",
    "саут парк",
    "соуф парк",
    "сауф парк",
    "сауз парк",
    "соут парк",
  ],
  t60625: ["рик энд морти", "рик морти"],
  t13916: ["дес нот", "дез ноут", "death note"],
  t37854: ["ван пис", "уан пис"],
  t95479: ["джуджуцу кайсен", "дзюдзюцу кайсен"],
  t127532: ["соло левелинг"],
  t31910: ["наруто шиппуден", "наруто шипуден"],
  t114410: ["человек бензопила", "чейнсо мэн"],
  t1398: ["клан сопрано"],
  t84958: ["локи"],
  t105248: ["киберпанк бегущие по краю"],
  t1429: ["атака на титанов", "аот", "aot"],
  t85937: ["клинок рассекающий демонов", "демон слеер"],
  t1396: ["брейкинг бэд", "брейкинг бед"],
  t66732: ["осд", "стрейнджер сингс"],
  t1399: ["game of thrones", "got"],
};
const clean = (s: string) =>
  s
    .toLowerCase()
    .replaceAll("ё", "е")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const join = (s: string) => s.replaceAll(" ", "");
function translit(s: string) {
  return s.replace(/[а-я]/g, (c) => {
    const x = latin[letters.indexOf(c)];
    return x === "-" ? "" : x;
  });
}
function swap(s: string, from: string, to: string) {
  return Array.from(s, (c) => to[from.indexOf(c)] ?? c).join("");
}
function phonetic(s: string) {
  return s
    .replace(/tch/g, "ch")
    .replace(/sch/g, "sh")
    .replace(/shch/g, "sh")
    .replace(/ph/g, "f")
    .replace(/th/g, "s")
    .replace(/ck/g, "k")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c(?!h)/g, "k")
    .replace(/x/g, "ks")
    .replace(/w/g, "v")
    .replace(/ou/g, "au")
    .replace(/oo/g, "u")
    .replace(/ee/g, "i")
    .replace(/y/g, "i")
    .replace(/([a-z])\1+/g, "$1")
    .replace(/e\b/g, "");
}
function variants(s: string) {
  const raw = clean(s);
  const latinText = translit(raw);
  return [
    ...new Set([
      raw,
      latinText,
      raw.length >= 4 ? phonetic(latinText).trim() : "",
    ]),
  ].filter(Boolean);
}
type Name = { whole: string; words: string[] };
function names(titles: string[]) {
  return [...new Set(titles.flatMap(variants))].map((s) => ({
    whole: join(s),
    words: s.split(" "),
  }));
}
export function buildIndex(
  ru: Film[],
  en: Film[],
  aliases: Record<string, string>,
) {
  const ids = new Map(Object.entries(aliases).map(([id, old]) => [old, id]));
  return ru.map((film, i) => {
    const id = film[0],
      nick = nicknames[ids.get(id) ?? id] ?? [];
    return {
      id,
      remote: en[i][1],
      names: names([film[1], film[8], en[i][1], ...nick]),
    };
  });
}
// Bounded edit distance with adjacent transpositions. Rows are reused across comparisons.
const rows = Array.from({ length: 3 }, () => new Uint16Array(104));
function distance(a: string, b: string, limit: number) {
  const n = a.length,
    m = b.length;
  if (Math.abs(n - m) > limit || Math.max(n, m) > 102) return limit + 1;
  let [older, prev, next] = rows;
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    next[0] = i;
    let best = i;
    for (let j = 1; j <= m; j++) {
      let d = Math.min(
        prev[j] + 1,
        next[j - 1] + 1,
        prev[j - 1] + Number(a[i - 1] !== b[j - 1]),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d = Math.min(d, older[j - 2] + 1);
      next[j] = d;
      best = Math.min(best, d);
    }
    if (best > limit) return limit + 1;
    const tmp = older;
    older = prev;
    prev = next;
    next = tmp;
  }
  return prev[m];
}
function wordScore(q: string, w: string, multi: boolean) {
  if (q === w) return 90;
  if (w.startsWith(q)) return 78;
  if (q.length < (multi ? 3 : 4) || !w || q.length > 100) return 0;
  const limit = q.length >= 8 ? 2 : 1;
  if (Math.abs(q.length - w.length) > limit) return 0;
  const d = distance(q, w, limit);
  return d <= limit ? 65 - d * 8 : 0;
}
function score(query: Name, title: Name) {
  const q = query.whole,
    s = title.whole;
  if (q === s) return 120;
  if (s.startsWith(q)) return 101;
  if (s.includes(q)) return 82;
  if (q.length < 2 || query.words.length > title.words.length) return 0;
  if (
    query.words.length === 1 &&
    q.length >= 5 &&
    s.length >= 5 &&
    Math.abs(q.length - s.length) <= 2
  ) {
    const fuzzy = wordScore(q, s, false);
    if (fuzzy) return fuzzy + (title.words.length === 1 ? 5 : 0);
  }
  let total = 0;
  const multi = query.words.length > 1;
  let used = 0;
  for (const word of query.words) {
    let best = 0;
    let hit = -1;
    for (let j = 0; j < title.words.length; j++) {
      if (multi && used & (1 << j)) continue;
      const n = wordScore(word, title.words[j], multi);
      if (n > best) {
        best = n;
        hit = j;
        if (best === 90) break;
      }
    }
    if (multi && hit >= 0) used |= 1 << hit;
    if (!best) return 0;
    total += best;
  }
  return (
    total / query.words.length +
    (query.words.length === title.words.length ? 5 : 0)
  );
}
export function searchTitles(
  index: ReturnType<typeof buildIndex>,
  text: string,
) {
  const input = text.trim().toLowerCase().slice(0, 100);
  const normal = clean(input),
    queries = names([normal]);
  const flipped = clean(
    /[а-яё]/.test(input)
      ? swap(input, russian, keyboard)
      : swap(input, keyboard, russian),
  );
  const flippedQuery = join(flipped);
  const allowFlip =
    flipped !== normal &&
    flippedQuery.length >= 3 &&
    flippedQuery.length === join(normal).length;
  const results = new Map<string, number>();
  if (!normal) return results;
  for (const entry of index) {
    let best = 0;
    for (let i = 0; i < queries.length; i++) {
      for (const title of entry.names) {
        best = Math.max(best, score(queries[i], title) - i * 3);
        if (best === 120) break;
      }
      if (best === 120) break;
    }
    if (allowFlip && best < 110) {
      for (const title of entry.names) {
        if (title.whole === flippedQuery) best = 110;
        else if (
          flippedQuery.length >= 4 &&
          title.whole.startsWith(flippedQuery)
        )
          best = Math.max(best, 72);
      }
    }
    if (best > 0) results.set(entry.id, best);
  }
  return results;
}

// Only rewrite a verified alternative spelling, never a partial or ambiguous title.
export function remoteTitle(
  text: string,
  index: ReturnType<typeof buildIndex>,
  hits: Map<string, number>,
) {
  const q = join(clean(text));
  if (!q) return text;
  const exact = index.filter((e) => (hits.get(e.id) ?? 0) >= 110);
  if (exact.length !== 1 || exact[0].names[0]?.whole === q) return text;
  return exact[0].remote || text;
}
export function fallbackTerms(text: string) {
  const words = clean(text)
    .split(" ")
    .filter((w) => w.length >= 3);
  if (words.length >= 2)
    return [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 2);
  if (words.length === 1 && words[0].length >= 6)
    return [words[0].slice(0, -2)];
  return [];
}
