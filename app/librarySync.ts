import { useEffect, useState } from "react";
import { api } from "./community";
import { readWatch, historyKey, type Watch } from "./history";
import type { Film } from "./data";

const fields = ["want", "like", "seen"] as const;
type Flag = (typeof fields)[number];
type ListNote = Partial<Record<Flag, boolean>> & { film?: Film; time?: number };
type Payload = {
  film?: Film;
  active?: boolean;
  position?: number;
  done?: boolean;
  duration?: number;
  voice?: string;
};
type Change = { key: string; stamp: number; value: Payload };
const prefix = (profile: string) => "wc-outbox:" + profile + ":";
const watchKey = (id: string, s: number, e: number) =>
  "watch:" + id + ":" + s + ":" + e;
function enqueue(profile: string, change: Change) {
  const k = prefix(profile) + change.key;
  const old = localStorage.getItem(k);
  if (!old || JSON.parse(old).stamp <= change.stamp)
    localStorage.setItem(k, JSON.stringify(change));
}
function historyChange(x: Watch): Change {
  return {
    key: watchKey(x.film[0], x.season, x.episode),
    stamp: x.updated,
    value: {
      film: x.film,
      position: x.position,
      duration: x.duration,
      voice: String(x.voice ?? ""),
      done: x.done,
    },
  };
}
export function queueFlags(
  profile: string,
  film: Film,
  patch: ListNote,
  stamp: number,
) {
  if (profile === "wc1") return;
  for (const field of fields)
    if (typeof patch[field] === "boolean") {
      enqueue(profile, {
        key: field + ":" + film[0],
        stamp,
        value: { film, active: patch[field] },
      });
      window.dispatchEvent(new Event("wc-library-write"));
    }
}
function pending(profile: string): Change[] {
  const start = prefix(profile);
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(start))
    .map((k) => JSON.parse(localStorage.getItem(k)!));
}
// Only migrate this account's private cache. Guest data is never claimed on login.
function migrate(profile: string) {
  const marker = "wc-import-v1:" + profile;
  if (localStorage.getItem(marker)) return;
  const notes: Record<string, ListNote> = JSON.parse(
    localStorage.getItem(profile) || "{}",
  );
  for (const [id, note] of Object.entries(notes)) {
    if (!/^(?:[mt][1-9]\d{0,8}|\d{7,9})$/.test(id)) continue;
    for (const f of fields)
      if (typeof note[f] === "boolean")
        enqueue(profile, {
          key: f + ":" + id,
          stamp: 1,
          value: { film: note.film, active: note[f] },
        });
  }
  for (const x of readWatch(profile)) enqueue(profile, historyChange(x));
  // Pre-history player versions only stored seconds, with no reliable modification date.
  for (const k of Object.keys(localStorage)) {
    let id = "",
      s = 0,
      e = 0;
    if (k.startsWith(profile + "-play-"))
      id = k.slice((profile + "-play-").length);
    else if (k.startsWith('["wc-position",')) {
      try {
        const a = JSON.parse(k);
        if (a[1] !== profile) continue;
        [, , id, s, e] = a;
      } catch {
        continue;
      }
    } else continue;
    const position = Number(localStorage.getItem(k));
    if (
      position > 0 &&
      position <= 1e7 &&
      /^(?:[mt][1-9]\d{0,8}|\d{7,9})$/.test(id) &&
      Number.isInteger(s) &&
      Number.isInteger(e)
    )
      enqueue(profile, {
        key: watchKey(id, s, e),
        stamp: 1,
        value: { position },
      });
  }
  localStorage.setItem(marker, "1");
}
function applySnapshot(profile: string, entries: Change[]) {
  const notes: Record<string, ListNote> = JSON.parse(
    localStorage.getItem(profile) || "{}",
  );
  const history: Watch[] = [];
  for (const { key, stamp, value } of entries) {
    const [field, id, s, e] = key.split(":");
    if (field === "watch") {
      const season = Number(s),
        episode = Number(e);
      const position = value.done ? 0 : value.position!;
      localStorage.setItem(
        JSON.stringify(["wc-position", profile, id, season, episode]),
        String(position),
      );
      if (!season && !episode)
        localStorage.setItem(profile + "-play-" + id, String(position));
      if (value.film && value.duration)
        history.push({
          film: value.film,
          season,
          episode,
          voice: value.voice || "",
          position: value.position!,
          duration: value.duration,
          done: !!value.done,
          updated: stamp,
        });
    } else if (fields.includes(field as Flag)) {
      const note = (notes[id] ??= {});
      note[field as Flag] = !!value.active;
      if (value.film && !note.film) note.film = value.film;
    }
  }
  localStorage.setItem(profile, JSON.stringify(notes));
  localStorage.setItem(historyKey(profile), JSON.stringify(history));
  window.dispatchEvent(new Event("wc-history"));
}
export function useLibrarySync(profile: string, linked?: boolean) {
  const [revision, refresh] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    if (profile === "wc1") return;
    let closed = false,
      busy = false,
      wantRead = false;
    async function sync(read = false) {
      wantRead ||= read;
      if (busy || closed) return;
      busy = true;
      try {
        migrate(profile);
        while (!closed) {
          const queue = pending(profile);
          if (!queue.length && !wantRead) break;
          const changes = queue.slice(0, 32);
          const pull = wantRead && queue.length <= 32;
          if (pull) wantRead = false;
          const { entries } = await api<{ entries: Change[] }>("library", {
            profile: profile.slice(4),
            changes,
            read: pull,
          });
          if (closed) return;
          for (const c of changes) {
            const k = prefix(profile) + c.key;
            if (localStorage.getItem(k) === JSON.stringify(c))
              localStorage.removeItem(k);
          }
          if (pull) {
            if (pending(profile).length) {
              wantRead = true;
              continue;
            }
            if (!document.querySelector(".wcScreen video")) {
              applySnapshot(profile, entries);
              refresh((n) => n + 1);
            }
          }
        }
        if (!closed) setFailed(false);
      } catch {
        if (!closed) setFailed(true);
      } finally {
        busy = false;
      }
    }
    const push = () => void sync();
    const pull = () => {
      if (!document.hidden) void sync(true);
    };
    const saveWatch = (e: Event) => {
      const data = (e as CustomEvent<{ profile: string; entry: Watch }>).detail;
      if (data.profile !== profile) return;
      try {
        enqueue(profile, historyChange(data.entry));
        push();
      } catch {
        setFailed(true);
      }
    };
    window.addEventListener("wc-watch-write", saveWatch);
    window.addEventListener("wc-library-write", push);
    window.addEventListener("online", pull);
    window.addEventListener("focus", pull);
    document.addEventListener("visibilitychange", pull);
    const timer = setInterval(() => {
      if (!document.querySelector(".wcScreen video")) pull();
    }, 60000);
    void sync(true);
    return () => {
      closed = true;
      clearInterval(timer);
      window.removeEventListener("wc-watch-write", saveWatch);
      window.removeEventListener("wc-library-write", push);
      window.removeEventListener("online", pull);
      window.removeEventListener("focus", pull);
      document.removeEventListener("visibilitychange", pull);
    };
  }, [profile, linked]);
  return { revision, failed };
}
