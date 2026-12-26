import ArtworkImage from "./ArtworkImage";
import { useState } from "react";
import { normalize, type Person } from "./library";
import { portrait } from "./data";
import artists from "./artists.json";
export const actors = artists as Person[];
const names = actors.map((a) => normalize(a[1] + " " + a[2]));
export default function Directory({
  en,
  pick,
}: {
  en: boolean;
  pick: (p: Person) => void;
}) {
  const [q, set] = useState(""),
    [limit, more] = useState(48);
  const term = normalize(q);
  const found = term
    ? actors.filter((_, i) => names[i].includes(term))
    : actors;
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
            <ArtworkImage variant="portrait" alt="" loading="lazy" src={a[3] ? portrait(a[3]) : undefined} decoding="async" />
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
