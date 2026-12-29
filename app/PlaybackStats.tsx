"use client";

import { useEffect, useState, type RefObject } from "react";

export default function PlaybackStats({ video, en }: {
  video: RefObject<HTMLVideoElement | null>; en: boolean;
}) {
  const [stats, setStats] = useState({ fps: null as number | null, dropped: 0, total: 0, buffer: 0, width: 0, height: 0 });
  useEffect(() => {
    const media = video.current;
    if (!media) return;
    let callback: number | undefined, presented = 0, previous = 0, sampled = false;
    let lastTime = performance.now();
    // Track compositor counters without rerendering React on every video frame.
    const frame: VideoFrameRequestCallback = (_, metadata) => {
      presented = metadata.presentedFrames;
      if (!sampled) { previous = presented; sampled = true; lastTime = performance.now(); }
      callback = media.requestVideoFrameCallback(frame);
    };
    if (media.requestVideoFrameCallback) callback = media.requestVideoFrameCallback(frame);
    const timer = window.setInterval(() => {
      const now = performance.now(), elapsed = (now - lastTime) / 1000;
      const quality = media.getVideoPlaybackQuality?.();
      let buffered = 0;
      for (let i = 0; i < media.buffered.length; i++) {
        if (media.buffered.start(i) <= media.currentTime && media.buffered.end(i) >= media.currentTime)
          buffered = media.buffered.end(i) - media.currentTime;
      }
      setStats({
        fps: sampled && elapsed > 0 && !document.hidden ? Math.max(0, Math.round((presented - previous) / elapsed)) : null,
        dropped: quality?.droppedVideoFrames || 0, total: quality?.totalVideoFrames || 0,
        buffer: buffered, width: media.videoWidth, height: media.videoHeight,
      });
      previous = presented; lastTime = now;
    }, 1000);
    return () => {
      clearInterval(timer);
      if (callback !== undefined) media.cancelVideoFrameCallback(callback);
    };
  }, [video]);
  return <div className="wcStats" aria-label={en ? "Playback statistics" : "Статистика видео"}>
    <div>{stats.width}×{stats.height} · {en ? "Displayed FPS" : "Показ кадров/с"}: {stats.fps ?? "—"}</div>
    <div>{en ? "Dropped frames" : "Пропущено кадров"}: {stats.dropped}/{stats.total}</div>
    <div>{en ? "Buffer" : "Буфер"}: {stats.buffer.toFixed(1)} {en ? "s" : "с"}</div>
  </div>;
}
