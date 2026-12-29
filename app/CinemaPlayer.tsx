"use client";

import { useEffect, useRef, useState, type VideoHTMLAttributes } from "react";
import type HlsType from "hls.js";
import PlaybackStats from "./PlaybackStats";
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
type MobileVideo = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void;
  webkitPresentationMode?: string;
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: string) => void;
};
type Props = VideoHTMLAttributes<HTMLVideoElement> & {
  en: boolean;
  caption: string;
  rateRef: { current: number };
  resumeKey?: string;
  onStuck?: (video: HTMLVideoElement) => void;
  onPosition?: (position: number, duration: number, done: boolean) => void;
  onNextEpisode?: () => void;
  skipIntro?: boolean;
};
export default function CinemaPlayer({
  en,
  caption,
  rateRef,
  resumeKey,
  onPosition,
  onStuck,
  onNextEpisode,
  skipIntro = false,
  ...props
}: Props) {
  const video = useRef<HTMLVideoElement>(null),
    box = useRef<HTMLDivElement>(null),
    hls = useRef<HlsType | null>(null);
  const src = typeof props.src === "string" ? props.src : "",
    isHls = !!src && /\.m3u8(?:[?#]|$)/i.test(src);
  const [nativeHls, setNativeHls] = useState(false);
  useEffect(() => {
    // Desktop Chrome advertises native HLS in canPlayType, but its demuxer
    // rejects many CDN playlists/segments. Prefer hls.js whenever MediaSource
    // exists and keep native HLS for iOS Safari where MSE is unavailable.
    setNativeHls(
      typeof MediaSource === "undefined" &&
      !!document.createElement("video").canPlayType(
        "application/vnd.apple.mpegurl",
      ),
    );
  }, []);
  const useHlsJs = isHls && !nativeHls;
  const { src: _mediaSource, ...videoProps } = props;
  const playbackHandlers = useRef({
    autoPlay: props.autoPlay,
    onError: props.onError,
  });
  playbackHandlers.current = { autoPlay: props.autoPlay, onError: props.onError };
  const [playing, play] = useState(false),
    [waiting, wait] = useState(true),
    [time, tick] = useState(0),
    [duration, length] = useState(0),
    [buffer, fill] = useState(0),
    [volume, level] = useState(1),
    [rate, speed] = useState(rateRef.current),
    [full, expand] = useState(false),
    [menu, settings] = useState(false),
    [hidden, hide] = useState(false),
    [pip, setPip] = useState(false),
    [mode, setMode] = useState<"inline" | "wide" | "mini">("inline"),
    [quality, resolution] = useState(0);
  const [showStats, setShowStats] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    last = useRef(0);
  const t = (ru: string, eng: string) => (en ? eng : ru);
  function wake() {
    clearTimeout(timer.current);
    if (hidden && video.current) {
      tick(video.current.currentTime);
      progress();
    }
    hide(false);
    timer.current = setTimeout(() => hide(true), 2700);
  }
  useEffect(() => {
    const v = video.current as MobileVideo;
    const sync = () => {
      expand(document.fullscreenElement === box.current);
      setPip(
        document.pictureInPictureElement === v ||
          v.webkitPresentationMode === "picture-in-picture",
      );
      wake();
    };
    document.addEventListener("fullscreenchange", sync);
    const events = [
      "enterpictureinpicture",
      "leavepictureinpicture",
      "webkitpresentationmodechanged",
      "webkitendfullscreen",
    ];
    events.forEach((name) => v.addEventListener(name, sync));
    return () => {
      events.forEach((name) => v.removeEventListener(name, sync));
      document.removeEventListener("fullscreenchange", sync);
      clearTimeout(timer.current);
    };
  }, []);
  useEffect(() => {
    if (mode === "inline") return;
    const exit = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      setMode("inline");
      wake();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") exit(e);
    };
    const dialog = box.current?.closest("dialog");
    dialog?.addEventListener("cancel", exit);
    document.addEventListener("keydown", escape, true);
    return () => {
      dialog?.removeEventListener("cancel", exit);
      document.removeEventListener("keydown", escape, true);
    };
  }, [mode]);
  useEffect(() => {
    retried.current = false;
    recoverAt.current = null;
    setStuck(false);
    const v = video.current;
    if (!v || !props.autoPlay || useHlsJs) return;
    let disposed = false;
    void v.play().catch(async error => {
      if (disposed) return;
      if (error?.name === "NotAllowedError" && !v.muted) {
        v.muted = true;
        try {
          await v.play();
          if (!disposed) setNeedsSound(true);
          return;
        } catch {
          v.muted = false;
        }
      }
      if (!disposed) wait(false);
    });
    return () => { disposed = true; };
  }, [props.src, props.autoPlay, useHlsJs]);
  useEffect(() => {
    const v = video.current;
    if (!v || !useHlsJs || !src) return;
    let disposed = false;
    let instance: HlsType | null = null;
    void import("hls.js")
      .then(({ default: HlsPlayer }) => {
        if (disposed || !video.current) return;
        if (!HlsPlayer.isSupported()) {
          video.current.dispatchEvent(new Event("error"));
          return;
        }
        const player = new HlsPlayer({
          enableWorker: true,
          capLevelToPlayerSize: true,
          maxBufferLength: 30,
        });
        instance = player;
        hls.current = player;
        const preferRussianAudio = (player: HlsType) => {
          const tracks = player.audioTracks || [];
          if (!tracks.length) return;
          const current = player.audioTrack;
          if (current >= 0 && tracks[current] && /^ru/i.test(String(tracks[current].lang || ""))) return;
          const index = tracks.findIndex(track =>
            /^ru/i.test(String(track.lang || "")) || /рус|russian|rus/i.test(String(track.name || "")),
          );
          if (index >= 0 && player.audioTrack !== index) player.audioTrack = index;
        };
        player.on(HlsPlayer.Events.MANIFEST_PARSED, () => {
          preferRussianAudio(player);
          const media = video.current;
          if (disposed || !media || !playbackHandlers.current.autoPlay) return;
          void media.play().catch(async error => {
            if (disposed || !video.current) return;
            if (error?.name === "NotAllowedError" && !media.muted) {
              media.muted = true;
              try {
                await media.play();
                if (!disposed) setNeedsSound(true);
              } catch {
                media.muted = false;
              }
            }
          });
        });
        player.on(HlsPlayer.Events.AUDIO_TRACKS_UPDATED, () => {
          preferRussianAudio(player);
        });
        player.on(HlsPlayer.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          player.destroy();
          if (hls.current === player) hls.current = null;
          if (!disposed && video.current)
            video.current.dispatchEvent(new Event("error"));
        });
        player.loadSource(src);
        player.attachMedia(video.current);
      })
      .catch(() => {
        if (!disposed && video.current)
          video.current.dispatchEvent(new Event("error"));
      });
    return () => {
      disposed = true;
      if (instance) instance.destroy();
      if (hls.current === instance) hls.current = null;
    };
  }, [src, useHlsJs]);
  useEffect(() => {
    const v = video.current;
    if (!v || !isHls || useHlsJs) return;
    const selectRussian = () => {
      const list = (v as unknown as {
        audioTracks?: { length: number; [key: number]: { enabled: boolean; language?: string; name?: string } };
      }).audioTracks;
      if (!list || !list.length) return;
      for (let i = 0; i < list.length; i++) {
        const track = list[i];
        if (!track) continue;
        const russian = /^ru/i.test(String(track.language || "")) || /рус|russian|rus/i.test(String(track.name || ""));
        track.enabled = russian;
      }
    };
    v.addEventListener("loadedmetadata", selectRussian);
    selectRussian();
    return () => v.removeEventListener("loadedmetadata", selectRussian);
  }, [src, isHls, useHlsJs]);
  const recoverAt = useRef<number | null>(null);
  const retried = useRef(false);
  const [needsSound, setNeedsSound] = useState(false);
  const [stuck, setStuck] = useState(false);
  const [autoNextLeft, setAutoNextLeft] = useState<number | null>(null);
  const autoNextTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const cancelAutoNext = () => {
    if (autoNextTimer.current) {
      clearInterval(autoNextTimer.current);
      autoNextTimer.current = undefined;
    }
    setAutoNextLeft(null);
  };
  useEffect(() => {
    return () => cancelAutoNext();
  }, [props.src]);
  function reconnect() {
    const v = video.current!;
    recoverAt.current = recoverAt.current ?? v.currentTime;
    retried.current = true;
    setStuck(false);
    wait(true);
    if (hls.current) {
      hls.current.startLoad();
      void v.play().catch(() => {
        wait(false);
        setStuck(true);
      });
      return;
    }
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
    let lastTime = v.currentTime, since = performance.now(), lastBuffered = 0;
    const startupLimit = since + 35000;
    const progress = () => {
      const end = v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0;
      // MP4 indexes can take several MB. Before loadedmetadata, buffered is still empty.
      if (!started.current && (v.readyState === 0 || end > lastBuffered)) {
        since = performance.now();
      }
      lastBuffered = end;
    };
    v.addEventListener("progress", progress);
    const id = setInterval(() => {
      const now = performance.now();
      // MSE (hls.js) appends data to the buffer without firing media "progress"
      // events, so watch the buffered end directly while the stream starts.
      const end = v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0;
      if (end > lastBuffered + 0.05) {
        lastBuffered = end;
        if (!started.current) since = now;
      }
      if (
        v.paused ||
        v.ended ||
        v.error ||
        document.hidden ||
        Math.abs(lastTime - v.currentTime) > 0.05
      ) {
        lastTime = v.currentTime;
        since = now;
        return;
      }
      const timeout = !started.current || v.seeking ? 12000 : 8000;
      if (now - since < timeout && (started.current || retried.current || now < startupLimit)) return;
      since = performance.now();
      if (onStuck) {
        retried.current = true;
        onStuck(v);
      } else if (!retried.current) reconnect();
      else {
        v.pause();
        setStuck(true);
        wait(false);
      }
    }, 500);
    return () => {
      v.removeEventListener("progress", progress);
      clearInterval(id);
    };
  }, [props.src]);
  const started = useRef(false),
    sent = useRef(-1);
  function checkpoint(v: HTMLVideoElement, ended = false) {
    if (
      !started.current ||
      recoverAt.current !== null ||
      !Number.isFinite(v.duration) ||
      v.duration <= 0 ||
      v.readyState < 1 ||
      v.error
    )
      return;
    const n = Math.min(v.currentTime, v.duration);
    if (n <= 0 && !ended) return;
    const done =
      ended || v.ended || v.duration - n <= Math.min(5, v.duration * 0.02);
    if (sent.current === (done ? v.duration : n)) return;
    sent.current = done ? v.duration : n;
    save(done ? 0 : n);
    onPosition?.(done ? v.duration : n, v.duration, done);
  }
  useEffect(() => {
    const v = video.current!;
    const flush = () => checkpoint(v);
    const visibility = () => {
      if (document.hidden) flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      flush();
      // Removing a video from the DOM does not reliably stop an open range request.
      if (!v.isConnected) {
        v.pause();
        v.removeAttribute("src");
        v.load();
      }
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [resumeKey]);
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
  async function fullscreen() {
    wake();
    settings(false);
    if (mode === "wide") {
      setMode("inline");
      return;
    }
    const v = video.current as MobileVideo;
    const el = box.current!;
    setMode("inline");
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
      return;
    }
    try {
      if (document.fullscreenEnabled && el.requestFullscreen) {
        await el.requestFullscreen();
        return;
      }
    } catch {
      /* Embedded browsers can deny fullscreen despite advertising support. */
    }
    try {
      if (v.webkitEnterFullscreen && v.readyState >= 1) {
        v.webkitEnterFullscreen();
        return;
      }
    } catch {
      /* Use the entire viewport below. */
    }
    if (box.current) setMode("wide");
  }
  async function windowMode() {
    wake();
    settings(false);
    const v = video.current as MobileVideo;
    if (mode === "mini") {
      setMode("inline");
      return;
    }
    if (document.pictureInPictureElement === v) {
      await document.exitPictureInPicture().catch(() => {});
      return;
    }
    if (v.webkitPresentationMode === "picture-in-picture") {
      v.webkitSetPresentationMode?.("inline");
      return;
    }
    setMode("inline");
    try {
      if (document.pictureInPictureEnabled && v.requestPictureInPicture) {
        await v.requestPictureInPicture();
        return;
      }
    } catch {
      /* Some mobile WebViews reject system PiP. */
    }
    try {
      if (
        v.webkitSetPresentationMode &&
        v.webkitSupportsPresentationMode?.("picture-in-picture")
      ) {
        v.webkitSetPresentationMode("picture-in-picture");
        return;
      }
    } catch {
      /* Keep playback inside the app. */
    }
    if (document.fullscreenElement)
      await document.exitFullscreen().catch(() => {});
    if (box.current) setMode("mini");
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
      data-view={mode}
      onPointerDown={wake}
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
          case "enter":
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
        {...videoProps}
        src={useHlsJs ? undefined : src}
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
          v.defaultPlaybackRate = rateRef.current;
          v.playbackRate = rateRef.current;
          if (recoverAt.current !== null) {
            v.currentTime = recoverAt.current;
            recoverAt.current = null;

            return;
          }
          if (resumeKey)
            try {
              const pos = Number(localStorage.getItem(resumeKey));
              if (pos > 0 && pos < v.duration - Math.min(5, v.duration * 0.02))
                v.currentTime = pos;
            } catch {}
          props.onLoadedMetadata?.(e);
        }}
        onPlaying={(event) => {
          cancelAutoNext();
          if (!started.current) props.onPlaying?.(event);
          started.current = true;
          setStuck(false);
          play(true);
          wait(false);
          wake();
        }}
        onCanPlay={() => wait(false)}
        onWaiting={() => wait(true)}
        onSeeking={() => wait(true)}
        onSeeked={(e) => {
          wait(false);
          checkpoint(e.currentTarget);
        }}
        onPause={(e) => {
          checkpoint(e.currentTarget);
          tick(e.currentTarget.currentTime);
          play(false);
          wait(false);
        }}
        onError={(e) => {
          if (!onStuck && !retried.current && e.currentTarget.error?.code === 2) {
            reconnect();
            return;
          }
          wait(false);
          play(false);
          props.onError?.(e);
        }}
        onVolumeChange={(e) => {
          level(e.currentTarget.muted ? 0 : e.currentTarget.volume);
          if (!e.currentTarget.muted) setNeedsSound(false);
        }}
        onEnded={(e) => {
          play(false);
          checkpoint(e.currentTarget, true);
          save(0);
          started.current = false;
          if (onNextEpisode) {
            cancelAutoNext();
            let left = 5;
            setAutoNextLeft(left);
            autoNextTimer.current = setInterval(() => {
              left -= 1;
              if (left <= 0) {
                cancelAutoNext();
                onNextEpisode();
              } else {
                setAutoNextLeft(left);
              }
            }, 1000);
          }
          props.onEnded?.(e);
        }}
        onProgress={quiet ? undefined : progress}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          const intro = (seconds: number) => seconds >= 5 && seconds < 120;
          if (!quiet || (skipIntro && intro(time) !== intro(v.currentTime))) tick(v.currentTime);
          if (!quiet) progress();
          if (
            recoverAt.current === null &&
            v.readyState >= 1 &&
            Math.abs(last.current - v.currentTime) >= 5
          ) {
            last.current = v.currentTime;
            checkpoint(v);
          }
          props.onTimeUpdate?.(e);
        }}
      />
      <div className="wcCaption">{caption}</div>
      {showStats && <PlaybackStats video={video} en={en} />}
      {needsSound && (
        <button type="button" className="wcEnableSound" onClick={() => {
          if (video.current) video.current.muted = false;
        }}>
          <Volume2 /> {t("Включить звук", "Enable sound")}
        </button>
      )}
      {skipIntro && playing && duration > 120 && time >= 5 && time < 120 && (
        <button
          type="button"
          className="wcSkipIntro"
          onClick={() => seek(video.current!.currentTime + 85)}
        >
          {t("Пропустить интро +85с", "Skip intro +85s")}
        </button>
      )}
      {autoNextLeft !== null && onNextEpisode && (
        <div className="wcAutoNext" role="status">
          <span>
            {t(
              `Следующая серия через ${autoNextLeft} сек…`,
              `Next episode in ${autoNextLeft}s…`,
            )}
          </span>
          <button
            type="button"
            onClick={() => {
              cancelAutoNext();
              onNextEpisode();
            }}
          >
            {t("Смотреть сейчас", "Play now")}
          </button>
          <button type="button" onClick={cancelAutoNext}>
            {t("Отмена", "Cancel")}
          </button>
        </div>
      )}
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
          <button className="wcStatsToggle" type="button" aria-pressed={showStats} onClick={() => {
            setShowStats(value => !value);
            settings(false);
          }}>{t("Статистика видео", "Playback statistics")}</button>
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
                  const v = video.current!;
                  v.defaultPlaybackRate = n;
                  v.playbackRate = n;
                  rateRef.current = n;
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
          <button
            type="button"
            aria-pressed={pip || mode === "mini"}
            aria-label={
              pip || mode === "mini"
                ? t("Вернуть в плеер", "Return to player")
                : t("Картинка в картинке", "Picture in picture")
            }
            onClick={windowMode}
          >
            <PictureInPicture2 />
          </button>
          <button
            type="button"
            aria-pressed={full || mode === "wide"}
            aria-label={
              full || mode === "wide"
                ? t("Свернуть", "Exit fullscreen")
                : t("Полный экран", "Fullscreen")
            }
            onClick={fullscreen}
          >
            {full || mode === "wide" ? <Minimize /> : <Maximize />}
          </button>
        </div>
      </div>
    </div>
  );
}
