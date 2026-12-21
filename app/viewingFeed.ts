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
  const [items, setItems] = useState<Film[]>([]);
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
        if (!response.ok) return;
        const { films }: { films: string[] } = await response.json();
        const rows = await Promise.all(films.map(async id => {
          if (cache.has(id)) return cache.get(id);
          try {
            const film = asFilm(await lookup(id, en, signal), en);
            cache.set(id, film);
            return film;
          } catch { return undefined; }
        }));
        if (!signal.aborted) setItems(rows.filter((item): item is Film => !!item));
      } catch { /* Keep the last successful feed when offline. */ }
    }
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("wc-viewing", refresh);
    return () => {
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("wc-viewing", refresh);
    };
  }, [active, en, catalog]);
  return items;
}
