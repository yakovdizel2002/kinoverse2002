import type { Film } from "./data";
import type { Watch } from "./history";

type Theme = readonly [ru: string, en: string];
type Pick = readonly [id: string, ...why: Theme];

const collections: readonly (readonly Pick[])[] = [
  [
    ["t1398","Мафия и семейная жизнь постоянно сталкиваются","Mob life collides with family life"],
    ["m238","Семья, власть и цена верности","Family, power, and the price of loyalty"],
    ["m769","Жизнь внутри мафии с чёрным юмором","Life inside the mob with dark humor"],
    ["m524","Криминальная империя изнутри и её распад","A criminal empire from the inside, and its unraveling"],
  ],
  [
    ["t1396","Компромиссы затягивают героя в криминал","Compromises pull an ordinary man into crime"],
    ["t60059","Медленное падение героя, которому всё ещё сочувствуешь","A slow moral slide you can't stop rooting through"],
    ["m1422","Двойная жизнь и страх разоблачения","Double lives and the fear of exposure"],
    ["m949","Преступники и полицейские как отражения друг друга","Criminals and cops as mirror images"],
  ],
  [
    ["m807","Мрачное расследование, которое меняет детективов","A bleak case that changes the detectives"],
    ["m1949","Расследование постепенно становится одержимостью","An investigation slowly turns into obsession"],
    ["m146233","Мрачная загадка и морально неудобный выбор","A dark mystery and morally uneasy choices"],
    ["t46648","Тягучий детектив, для которого атмосфера важнее экшена","A slow-burning mystery driven by atmosphere, not action"],
  ],
  [
    ["m157336","Большая научная фантастика с личной историей в центре","Big science fiction with a personal story at its center"],
    ["m329865","Контакт с неизвестным и тихая эмоциональная история","First contact with a quietly emotional story"],
    ["m686","Первый контакт, наука и спор о вере","First contact through science and faith"],
    ["m286217","Космос, инженерные задачи и упорство","Space, engineering puzzles, and perseverance"],
  ],
  [
    ["m27205","Игра со слоями реальности","A puzzle built from layers of reality"],
    ["m77","Головоломка, которую собираешь вместе с героем","A puzzle you piece together with the protagonist"],
    ["m1124","Соперничество, обман и тщательно спрятанные подсказки","Rivalry, deception, and carefully hidden clues"],
    ["m11324","Ненадёжное восприятие и загадка, меняющая смысл истории","Unreliable perception and a mystery that reframes the story"],
  ],
  [
    ["m603","Иллюзия реальности и вопрос о свободе выбора","An illusion of reality and a question of free choice"],
    ["m78","Неоновый нуар о том, что делает нас людьми","Neon noir about what makes us human"],
    ["m335984","Медленный киберпанк о памяти и личности","Slow-burning cyberpunk about memory and identity"],
    ["m264660","Камерная фантастика об искусственном разуме","An intimate sci-fi story about artificial minds"],
  ],
  [
    ["m278","Надежда и дружба там, где их меньше всего ждёшь","Hope and friendship where you'd least expect them"],
    ["m497","Сострадание внутри жестокой тюремной системы","Compassion within a harsh prison system"],
    ["m489","Тихая драма о дружбе, доверии и втором шансе","A quiet drama about friendship, trust, and second chances"],
    ["m13","Тёплая история о стойкости и долгой дружбе","A warm story about resilience and lasting friendship"],
  ],
  [
    ["m120467","Сказочная симметрия, эксцентричные герои и сухой юмор","Storybook symmetry, eccentrics, and dry humor"],
    ["m10315","Кукольное приключение с фирменным сухим юмором","A stop-motion caper with deadpan charm"],
    ["m83666","Сказочный мир и нежная история о взрослении","A storybook world and a tender coming-of-age story"],
    ["m546554","Причудливые персонажи и остроумная загадка","Eccentric characters and a playful mystery"],
  ],
  [
    ["m38","Любовь и болезненные воспоминания без мелодраматизма","Love and painful memories without easy sentimentality"],
    ["m152601","Тихая близость и одиночество в большом городе","Quiet intimacy and loneliness in a big city"],
    ["m153","Случайная близость двух потерянных людей","An unexpected connection between two lost people"],
    ["m76","Два человека и разговор, который становится любовной историей","Two people and a conversation that turns into a love story"],
  ],
];

type Note = { like?: boolean; seen?: boolean; rating?: number; time?: number };
export type Recommendation = { film: Film; why: string };

export function pickRecommendations(
  catalog: readonly Film[], history: readonly Watch[],
  notes: Readonly<Record<string, Note>>, aliases: Readonly<Record<string, string>>, en: boolean,
): { anchor: Film; items: Recommendation[] } | null {
  const id = (v: string) => aliases[v] || v;
  const byId = new Map<string, Film>();
  for (const film of catalog) {
    const key = id(film[0]);
    if (!byId.has(key) || film[0] === key) byId.set(key, film);
  }
  const watched = new Set(history.map((x) => id(x.film[0])));
  const eligible = new Map<string, { rank: number; time: number }>();
  const add = (key: string, rank: number, time: number) => {
    const old = eligible.get(key);
    if (!old || rank > old.rank || (rank === old.rank && time > old.time))
      eligible.set(key, { rank, time });
  };
  const disliked = new Set<string>();
  for (const [raw, note] of Object.entries(notes)) {
    const key = id(raw);
    if (note.seen) watched.add(key);
    if (note.rating != null && note.rating > 0 && note.rating < 6) disliked.add(key);
    if (note.like || (note.rating ?? 0) >= 8) add(key, 1, note.time ?? 0);
  }
  for (const x of history) if (x.done) add(id(x.film[0]), 0, x.updated);
  const seeds = [...eligible].sort((a, b) => b[1].rank - a[1].rank || b[1].time - a[1].time);
  for (const [key] of seeds) {
    const anchor = byId.get(key);
    if (!anchor || disliked.has(key)) continue;
    const group = collections.find((row) => row.some(([target]) => id(target) === key));
    if (!group) continue;
    const unique = new Set<string>([key]);
    const items: Recommendation[] = [];
    for (const [target, ru, eng] of group) {
      const match = id(target), film = byId.get(match);
      if (!film || unique.has(match) || watched.has(match) || disliked.has(match)) continue;
      unique.add(match);
      items.push({ film, why: en ? eng : ru });
    }
    if (items.length) return { anchor, items: items.slice(0, 3) };
  }
  return null;
}
