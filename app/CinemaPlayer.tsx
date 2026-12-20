"use client";
import { useEffect, useRef, useState, type VideoHTMLAttributes } from "react";
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  PictureInPicture2,
  RotateCcw,
  RotateCw,
  LoaderCircle,
  Settings2,
} from "lucide-react";

function stamp(value: number) {
  const s = Math.floor(value || 0),
    pad = (v: number) => String(v).padStart(2, "0");
  return (
    (s >= 3600 ? Math.floor(s / 3600) + ":" : "") +
    pad(Math.floor(s / 60) % 60) +
    ":" +
    pad(s % 60)
  );
}
type Props = VideoHTMLAttributes<HTMLVideoElement> & {
  en: boolean;
  caption: string;
  resumeKey?: string;
};
export default function CinemaPlayer({
  en,
  caption,
  resumeKey,
  ...props
}: Props) {
  const video = useRef<HTMLVideoElement>(null),
    box = useRef<HTMLDivElement>(null);
  const [playing, play] = useState(false),
    [waiting, wait] = useState(true),
    [time, tick] = useState(0),
    [duration, length] = useState(0),
    [buffer, fill] = useState(0),
    [volume, level] = useState(1),
    [rate, speed] = useState(1),
    [full, expand] = useState(false),
    [menu, settings] = useState(false),
    [hidden, hide] = useState(false),
    [pip, allowPip] = useState(false),
    [quality, resolution] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    last = useRef(0);
  const t = (ru: string, eng: string) => (en ? eng : ru);
  function wake() {
    clearTimeout(timer.current);
    hide(false);
    timer.current = setTimeout(() => hide(true), 2700);
  }
  useEffect(() => {
    const sync = () => expand(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", sync);
    allowPip(
      !!document.pictureInPictureEnabled &&
        !!video.current?.requestPictureInPicture,
    );
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      clearTimeout(timer.current);
    };
  }, []);
  useEffect(() => {
    const v = video.current;
    if (v && props.autoPlay) void v.play().catch(() => wait(false));
  }, [props.src, props.autoPlay]);
  const recoverAt = useRef<number | null>(null);
  const retried = useRef(false);
  const [stuck, setStuck] = useState(false);
  function reconnect() {
    const v = video.current!;
    recoverAt.current = recoverAt.current ?? v.currentTime;
    retried.current = true;
    setStuck(false);
    wait(true);
    // A stalled byte range can survive load() when the browser reuses the same resource.
    const url = new URL(v.currentSrc || v.src, document.baseURI);
    if (
      url.origin === location.origin &&
      /^\/(player-api\/)?api\/video\/[\w-]+\.mp4$/.test(url.pathname)
    ) {
      url.searchParams.set("retry", String(Date.now()));
      v.src = url.href;
    }
    v.load();
    void v.play().catch(() => {
      wait(false);
      setStuck(true);
    });
  }
  useEffect(() => {
    const v = video.current!;
    let lastTime = v.currentTime,
      since = performance.now();
    const id = setInterval(() => {
      if (
        v.paused ||
        v.ended ||
        v.error ||
        document.hidden ||
        Math.abs(lastTime - v.currentTime) > 0.05
      ) {
        lastTime = v.currentTime;
        since = performance.now();
        return;
      }
      if (performance.now() - since < (retried.current ? 10000 : 6000)) return;
      since = performance.now();
      if (!retried.current) reconnect();
      else {
        v.pause();
        setStuck(true);
        wait(false);
      }
    }, 500);
    return () => clearInterval(id);
  }, [props.src]);
  function toggle() {
    const v = video.current!;
    if (stuck) {
      reconnect();
      return;
    }
    if (v.paused) void v.play().catch(() => wait(false));
    else v.pause();
    wake();
  }
  function seek(n: number) {
    const v = video.current!;
    if (duration) v.currentTime = Math.max(0, Math.min(duration, n));
    wake();
  }
  function fullscreen() {
    const v = video.current as HTMLVideoElement & {
      webkitEnterFullscreen?: () => void;
    };
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (box.current?.requestFullscreen)
      void box.current
        .requestFullscreen()
        .catch(() => v.webkitEnterFullscreen?.());
    else v.webkitEnterFullscreen?.();
  }
  function save(n: number) {
    if (resumeKey)
      try {
        localStorage.setItem(resumeKey, String(n));
      } catch {}
  }
  function progress() {
    const v = video.current!;
    let end = 0;
    for (let i = 0; i < v.buffered.length; i++)
      if (
        v.buffered.start(i) <= v.currentTime + 0.1 &&
        v.buffered.end(i) >= v.currentTime
      )
        end = v.buffered.end(i);
    fill(end);
  }
  const quiet = hidden && playing && !waiting && !menu;
  const label = playing ? t("Пауза", "Pause") : t("Смотреть", "Play");
  return (
    <div
      className={"wcScreen" + (quiet ? " wcQuiet" : "")}
      ref={box}
      role="group"
      aria-label={caption}
      tabIndex={0}
      onPointerMove={wake}
      onFocus={wake}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest("input,button,select")) return;
        const v = video.current!;
        switch (e.key.toLowerCase()) {
          case " ":
          case "k":
            toggle();
            break;
          case "arrowleft":
            seek(v.currentTime - 10);
            break;
          case "arrowright":
            seek(v.currentTime + 10);
            break;
          case "m":
            v.muted = !v.muted;
            break;
          case "f":
            fullscreen();
            break;
          default:
            return;
        }
        e.preventDefault();
        wake();
      }}
    >
      <video
        {...props}
        ref={video}
        playsInline
        aria-label={caption}
        onClick={(e) => {
          box.current?.focus({ preventScroll: true });
          if (menu) {
            settings(false);
            return;
          }
          if (
            e.nativeEvent instanceof PointerEvent &&
            e.nativeEvent.pointerType === "touch"
          ) {
            wake();
            return;
          }
          toggle();
        }}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          length(Number.isFinite(v.duration) ? v.duration : 0);
          resolution(v.videoHeight);
          if (recoverAt.current !== null) {
            v.currentTime = recoverAt.current;
            recoverAt.current = null;
            v.playbackRate = rate;
            return;
          }
          if (resumeKey)
            try {
              const pos = Number(localStorage.getItem(resumeKey));
              if (pos > 0 && pos < v.duration - 5) v.currentTime = pos;
            } catch {}
          props.onLoadedMetadata?.(e);
        }}
        onPlaying={() => {
          setStuck(false);
          play(true);
          wait(false);
          wake();
        }}
        onCanPlay={() => wait(false)}
        onWaiting={() => wait(true)}
        onSeeking={() => wait(true)}
        onSeeked={() => wait(false)}
        onPause={() => {
          play(false);
          wait(false);
        }}
        onError={(e) => {
          if (!retried.current && e.currentTarget.error?.code === 2) {
            reconnect();
            return;
          }
          wait(false);
          play(false);
          props.onError?.(e);
        }}
        onVolumeChange={(e) =>
          level(e.currentTarget.muted ? 0 : e.currentTarget.volume)
        }
        onEnded={(e) => {
          play(false);
          save(0);
          props.onEnded?.(e);
        }}
        onProgress={progress}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          tick(v.currentTime);
          progress();
          if (
            recoverAt.current === null &&
            v.readyState >= 1 &&
            Math.abs(last.current - v.currentTime) >= 2
          ) {
            last.current = v.currentTime;
            save(
              v.currentTime > v.duration - 5 ? 0 : Math.floor(v.currentTime),
            );
          }
          props.onTimeUpdate?.(e);
        }}
      />
      <div className="wcCaption">{caption}</div>
      {stuck ? (
        <button type="button" className="wcRetry" onClick={reconnect}>
          {t("Переподключиться", "Reconnect")}
        </button>
      ) : waiting ? (
        <LoaderCircle
          className="wcWait"
          aria-label={t("Загрузка", "Loading")}
        />
      ) : (
        !playing &&
        !menu && (
          <button
            className="wcStart"
            type="button"
            aria-label={label}
            onClick={toggle}
          >
            <Play fill="currentColor" />
          </button>
        )
      )}
      {menu && (
        <div className="wcMenu">
          <strong>
            {t("Скорость", "Speed")} · {quality ? quality + "p" : ""}
          </strong>
          <div>
            {[0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => (
              <button
                type="button"
                key={n}
                aria-pressed={rate === n}
                onClick={() => {
                  video.current!.playbackRate = n;
                  speed(n);
                  settings(false);
                  wake();
                }}
              >
                {n}×
              </button>
            ))}
          </div>
        </div>
      )}
      <div
        className="wcPanel"
        onClick={() => box.current?.focus({ preventScroll: true })}
      >
        <input
          className="wcTrack"
          aria-label={t("Перемотка", "Seek")}
          aria-valuetext={stamp(time)}
          type="range"
          min={0}
          max={duration || 1}
          step=".1"
          value={time}
          disabled={!duration}
          onChange={(e) => seek(+e.target.value)}
          style={{
            background:
              "linear-gradient(to right,#a77aff " +
              (time / (duration || 1)) * 100 +
              "%,#ffffff66 0 " +
              (buffer / (duration || 1)) * 100 +
              "%,#ffffff30 0)",
          }}
        />
        <div className="wcBar">
          <button type="button" aria-label={label} onClick={toggle}>
            {playing ? (
              <Pause fill="currentColor" />
            ) : (
              <Play fill="currentColor" />
            )}
          </button>
          {[-10, 10].map((n) => (
            <button
              type="button"
              key={n}
              aria-label={n + t(" секунд", " seconds")}
              onClick={() => seek(video.current!.currentTime + n)}
            >
              {n < 0 ? <RotateCcw /> : <RotateCw />}
              <b>10</b>
            </button>
          ))}
          <button
            type="button"
            aria-label={t("Звук", "Mute")}
            onClick={() => {
              const v = video.current!;
              if (!v.volume) v.volume = 1;
              v.muted = volume > 0;
            }}
          >
            {volume ? <Volume2 /> : <VolumeX />}
          </button>
          <input
            className="wcVolume"
            aria-label={t("Громкость", "Volume")}
            type="range"
            min="0"
            max="1"
            step=".02"
            value={volume}
            onChange={(e) => {
              video.current!.muted = false;
              video.current!.volume = +e.target.value;
            }}
          />
          <span>
            {stamp(time)} / {stamp(duration)}
          </span>
          <button
            type="button"
            aria-label={t("Скорость", "Speed")}
            aria-expanded={menu}
            onClick={() => settings(!menu)}
          >
            {rate === 1 ? <Settings2 /> : rate + "×"}
          </button>
          {pip && (
            <button
              type="button"
              aria-label={t("Картинка в картинке", "Picture in picture")}
              onClick={() => {
                void (
                  document.pictureInPictureElement
                    ? document.exitPictureInPicture()
                    : video.current!.requestPictureInPicture()
                ).catch(() => {});
              }}
            >
              <PictureInPicture2 />
            </button>
          )}
          <button
            type="button"
            aria-label={t("Полный экран", "Fullscreen")}
            onClick={fullscreen}
          >
            {full ? <Minimize /> : <Maximize />}
          </button>
        </div>
      </div>
    </div>
  );
}
