import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Shuffle, X } from "lucide-react";
import ArtworkImage from "./ArtworkImage";
import { artwork, type Film } from "./data";

export function FilmScene({ movie, id, en, shuffle, close }: {
  movie: Film;
  id: string;
  en: boolean;
  shuffle?: () => void;
  close: () => void;
}) {
  const [frames, setFrames] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  const cover = artwork(movie, true);
  const original = movie[11] || cover.src;
  const count = frames.length + 1;
  const change = (delta: number) => setIndex(i => (i + delta + count) % count);

  useEffect(() => {
    if (!/^[mt]\d+$/.test(id)) return;
    const controller = new AbortController();
    fetch("/api/stills?id=" + id, { signal: controller.signal })
      .then(response => response.ok ? response.json() : [])
      .then((files: string[]) => {
        if (!controller.signal.aborted)
          setFrames(files.filter(file => !original?.endsWith(file)).slice(0, 5));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [id, original]);

  return (
    <div className="filmScene"
      onKeyDown={event => {
        if (!(event.target as HTMLElement).closest(".frameEdge")) return;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        change(event.key === "ArrowLeft" ? -1 : 1);
      }}
      onTouchStart={event => {
        const finger = event.touches[0];
        start.current = event.touches.length === 1 ? { x: finger.clientX, y: finger.clientY } : null;
      }}
      onTouchEnd={event => {
        const from = start.current;
        start.current = null;
        if (!from) return;
        const finger = event.changedTouches[0];
        const dx = finger.clientX - from.x;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(finger.clientY - from.y) * 1.6)
          change(dx < 0 ? 1 : -1);
      }}>
      <ArtworkImage className="wide" {...cover} sizes="(max-width: 920px) 96vw, 880px" fetchPriority="high" alt="" />
      {frames.map((file, i) => (
        <img key={file} className="wide still" width={780} height={439} hidden={index !== i + 1}
          src={"/tmdb-art/w780/" + file} alt="" fetchPriority="low"
          onError={() => {
            setFrames(previous => previous.filter(item => item !== file));
            setIndex(0);
          }} />
      ))}
      {shuffle && <button className="nextRandom" onClick={shuffle}>
        <Shuffle size={16} /> {en ? "Shuffle" : "Случайный выбор"}
      </button>}
      <button className="close" aria-label={en ? "Close" : "Закрыть"} onClick={close}><X /></button>
      {count > 1 && (
        <>
          <button className="frameEdge prev" aria-label={en ? "Previous frame" : "Предыдущий кадр"} onClick={() => change(-1)}><ChevronLeft /></button>
          <button className="frameEdge next" aria-label={en ? "Next frame" : "Следующий кадр"} onClick={() => change(1)}><ChevronRight /></button>
          <span className="frameCount" aria-live="polite">{index + 1} / {count}</span>
        </>
      )}
      <h2 id="filmTitle">{movie[1]}</h2>
    </div>
  );
}
