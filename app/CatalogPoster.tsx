"use client";

import { useEffect, useRef, useState } from "react";
import ArtworkImage from "./ArtworkImage";
import { artwork, type Film } from "./data";

let observer: IntersectionObserver | undefined;
const callbacks = new WeakMap<Element, () => void>();

export default function CatalogPoster({ film }: { film: Film }) {
  const marker = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const target = marker.current;
    if (!target) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    observer ??= new IntersectionObserver((entries, current) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        current.unobserve(entry.target);
        callbacks.get(entry.target)?.();
        callbacks.delete(entry.target);
      }
    }, { rootMargin: "200px 0px" });
    callbacks.set(target, () => setVisible(true));
    observer.observe(target);
    return () => {
      observer?.unobserve(target);
      callbacks.delete(target);
    };
  }, []);

  if (visible) return <ArtworkImage {...artwork(film)} loading="eager" fetchPriority="low" alt="" />;
  return <span ref={marker} className="catalogPosterMarker" aria-hidden="true" />;
}
