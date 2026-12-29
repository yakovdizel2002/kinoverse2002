import ArtworkImage from "./ArtworkImage";
import { useEffect, useState } from "react";
import { artwork, type Film } from "./data";
import { Play, Check } from "lucide-react";

export type Watch = {
  film: Film;
  season: number;
  episode: number;
  voice: string;
  position: number;
  duration: number;
  done: boolean;
  updated: number;
};
export function clock(n: number) {
  const seconds = Math.floor(n),
    pad = (v: number) => String(v).padStart(2, "0");
  return (
    (seconds >= 3600 ? Math.floor(seconds / 3600) + ":" : "") +
    pad(Math.floor(seconds / 60) % 60) +
    ":" +
    pad(seconds % 60)
  );
}
export const historyKey = (profile: string) => "wc-history-v1:" + profile;
const same = (a: Watch, b: Watch) =>
  a.film[0] === b.film[0] && a.season === b.season && a.episode === b.episode;
export function readWatch(profile: string): Watch[] {
  try {
    const rows = JSON.parse(localStorage.getItem(historyKey(profile)) || "[]");
    return rows.filter(
      (x: Watch) =>
        Array.isArray(x?.film) &&
        typeof x.film[0] === "string" &&
        x.duration > 0 &&
        Number.isFinite(x.position) &&
        Number.isFinite(x.duration) &&
        Number.isFinite(x.updated),
    );
  } catch {
    return [];
  }
}
export function recordWatch(profile: string, entry: Watch) {
  try {
    const next = [
      entry,
      ...readWatch(profile).filter((x) => !same(x, entry)),
    ].slice(0, 120);
    localStorage.setItem(historyKey(profile), JSON.stringify(next));
    window.dispatchEvent(new Event("wc-history"));
    if (profile !== "wc1")
      window.dispatchEvent(
        new CustomEvent("wc-watch-write", { detail: { profile, entry } }),
      );
  } catch {}
}
export function useHistory(profile: string, deferred = false) {
  const [state, set] = useState<{ profile: string; items: Watch[] }>({
    profile: "",
    items: [],
  });
  useEffect(() => {
    if (deferred) return;
    const refresh = () => set({ profile, items: readWatch(profile) });
    refresh();
    window.addEventListener("wc-history", refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener("wc-history", refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [profile, deferred]);
  return state.profile === profile ? state.items : [];
}
export function part(x: Watch, en: boolean) {
  return x.episode
    ? (en
        ? "S" + x.season + " · E" + x.episode
        : "С" + x.season + " · Э" + x.episode) + " · "
    : "";
}
export function Meter({ item, en }: { item: Watch; en: boolean }) {
  return (
    <span
      className="watchMeter"
      role="progressbar"
      aria-label={en ? "Watched" : "Просмотрено"}
      aria-valuenow={Math.round((100 * item.position) / item.duration)}
    >
      <i style={{ width: (100 * item.position) / item.duration + "%" }} />
    </span>
  );
}
export function History({
  items,
  en,
  onPlay,
  grid = false,
}: {
  items: Watch[];
  en: boolean;
  onPlay: (item: Watch) => void;
  grid?: boolean;
}) {
  if (!items.length) return null;
  return (
    <div className={"watchList" + (grid ? " watchGrid" : "")}>
      {items.map((x) => {
        const text =
          part(x, en) +
          (x.done
            ? en
              ? "Watched"
              : "Просмотрено"
            : clock(x.position) + " / " + clock(x.duration));
        return (
          <button
            key={JSON.stringify([x.film[0], x.season, x.episode])}
            className="watchTile"
            onClick={() => onPlay(x)}
          >
            <span className="watchThumb">
              <ArtworkImage
                {...artwork(x.film)}
                loading="lazy"
                sizes="(max-width: 550px) 42vw, 170px"
                alt=""
              />
              <span className="watchTime">
                {x.done ? (
                  <Check size={14} />
                ) : (
                  <Play size={11} fill="currentColor" />
                )}
                {clock(x.duration)}
              </span>
              <Meter item={x} en={en} />
            </span>
            <span className="watchCopy">
              <strong>{x.film[1]}</strong>
              <span>{text}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
