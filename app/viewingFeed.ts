import { useEffect, useState } from "react";
import { asFilm, lookup } from "./catalog";
import type { Film } from "./data";
import { communityURL } from "./endpoints";

function request(action: string, film?: string, signal?: AbortSignal) {
  return fetch(communityURL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, film }),
    keepalive: !!film,
    signal,
  });
}

export function reportStart(film: string) {
  void request("viewing_start", film)
    .then(r => { if (r.ok) window.dispatchEvent(new Event("wc-viewing")); })
    .catch(() => {});
}

export function useViewingFeed(active: boolean, en: boolean, catalog: Map<string, Film>) {
  const [items, setItems] = useState<Film[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!active) return;
    let controller: AbortController | undefined;
    const cache = new Map(catalog);
    async function refresh() {
      controller?.abort();
      if (document.hidden) return;
      controller = new AbortController();
      const { signal } = controller;
      try {
        const response = await request("viewing_feed", undefined, signal);
        if (!response.ok) throw Error();
        const { films }: { films: string[] } = await response.json();
        const rows = await Promise.all(films.map(async id => {
          if (cache.has(id)) return cache.get(id);
          try {
            const film = asFilm(await lookup(id, en, signal), en);
            cache.set(id, film);
            return film;
          } catch { return undefined; }
        }));
        if (!signal.aborted) {
          const found = rows.filter((item): item is Film => !!item);
          if (films.length && !found.length) throw Error();
          setItems(found);
          setFailed(false);
        }
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 20000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("wc-viewing", refresh);
    return () => {
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("wc-viewing", refresh);
    };
  }, [active, en, catalog]);
  return { items, failed };
}
