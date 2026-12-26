"use client";
import ArtworkImage from "./ArtworkImage";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Copy,
  Check,
  LogOut,
  Maximize2,
  Minimize2,
  MessageSquare,
  Pause,
  Play,
  Send,
  Users,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { Film, artwork } from "./data";
import { Account } from "./community";
import { EmojiPicker, UserHandleLink } from "./EmojiPicker";
import {
  PartyChatMessage,
  PartyFilm,
  PartyParticipant,
  PartyState,
  PartyStatus,
  WatchPartyClient,
  createPartyRoom,
  getPartyRoom,
} from "./watchParty";

import { directMirrors, isSeries, episodeVoices, playbackRequest, getPlaybackCatalog, playerApi, type CatalogData } from "./playbackCatalog";
import { reportStart } from "./viewingFeed";

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function getClientId(): string {
  try {
    const existing = sessionStorage.getItem("wc_party_cid");
    if (existing) return existing;
    const id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    sessionStorage.setItem("wc_party_cid", id);
    return id;
  } catch {
    return Math.random().toString(36).slice(2, 10);
  }
}

export function filmToPartyFilm(f: Film): PartyFilm {
  return {
    id: f[0],
    title: f[1],
    original: f[8] || "",
    year: Number(f[2] || 0),
    serial: isSeries(f),
    season: 0,
    episode: 0,
    translation: "",
  };
}

export function WatchPartyRoom({
  account,
  films,
  t,
  initialCode,
  initialFilm,
  onClearInitial,
}: {
  account: Account | null;
  films: readonly Film[];
  t: (ru: string, en: string) => string;
  initialCode?: string;
  initialFilm?: PartyFilm | null;
  onClearInitial?: () => void;
}) {
  const [roomCode, setRoomCode] = useState("");
  const [hostToken, setHostToken] = useState("");
  const [joinInput, setJoinInput] = useState(initialCode || "");
  const [status, setStatus] = useState<PartyStatus>("idle");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const [participants, setParticipants] = useState<PartyParticipant[]>([]);
  const [film, setFilm] = useState<PartyFilm | null>(null);
  const [catalog, setCatalog] = useState<CatalogData | null>(null);
  const [streamUrl, setStreamUrl] = useState("");
  const [mirrors, setMirrors] = useState<{ source: string; url: string; latencyMs: number; translation?: string }[]>([]);
  const [mirrorIdx, setMirrorIdx] = useState(0);
  const [loadingStream, setLoadingStream] = useState(false);
  const [streamError, setStreamError] = useState("");

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const [chatOpen, setChatOpen] = useState(true);
  const [chat, setChat] = useState<PartyChatMessage[]>([]);
  const [toasts, setToasts] = useState<PartyChatMessage[]>([]);
  const [chatText, setChatText] = useState("");
  const [copied, setCopied] = useState(false);
  const [query, setQuery] = useState("");

  const clientRef = useRef<WatchPartyClient | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const chatListRef = useRef<HTMLDivElement>(null);
  const pendingStateRef = useRef<PartyState | null>(null);
  const suppressRef = useRef(false);
  const resumeAfterSeekRef = useRef(false);
  const draggingRef = useRef(false);
  const seekCommitTimerRef = useRef<number | null>(null);
  const chatOpenRef = useRef(chatOpen);
  chatOpenRef.current = chatOpen;

  const clientId = useMemo(() => getClientId(), []);
  const displayName = account?.name || t("Гость", "Guest");

  const filteredFilms = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return films.slice(0, 12);
    return films
      .filter(
        (f) =>
          f[1].toLowerCase().includes(q) ||
          String(f[8] || "").toLowerCase().includes(q) ||
          String(f[2] || "").includes(q),
      )
      .slice(0, 12);
  }, [films, query]);

  const applyRemoteState = useCallback((state: PartyState) => {
    pendingStateRef.current = state;
    setPlaybackRate(state.playbackRate || 1);
    setPlaying(Boolean(state.playing));
    const v = videoRef.current;
    const c = clientRef.current;
    if (!v || !c) return;
    suppressRef.current = true;
    try {
      const expected = c.computeExpectedPosition(state);
      const needsSeek =
        Number.isFinite(v.duration) &&
        expected <= v.duration &&
        Math.abs(v.currentTime - expected) > 1.2;

      if (Math.abs(v.playbackRate - (state.playbackRate || 1)) > 0.01) {
        v.playbackRate = state.playbackRate || 1;
      }

      if (needsSeek) {
        // Pause before seeking so audio never runs ahead of a frozen video frame.
        resumeAfterSeekRef.current = Boolean(state.playing);
        if (!v.paused) v.pause();
        v.currentTime = expected;
        setCurrentTime(expected);
      } else {
        resumeAfterSeekRef.current = false;
        if (state.playing && v.paused) {
          v.play().catch(() => {});
        } else if (!state.playing && !v.paused) {
          v.pause();
        }
        setCurrentTime(v.currentTime || state.position || 0);
      }
    } finally {
      window.setTimeout(() => {
        suppressRef.current = false;
      }, 250);
    }
  }, []);

  const connectToRoom = useCallback(
    (code: string, hToken = "") => {
      clientRef.current?.disconnect();
      const upper = code.trim().toUpperCase();
      setRoomCode(upper);
      setHostToken(hToken);
      setError("");

      const client = new WatchPartyClient(
        upper,
        {
          clientId,
          name: displayName,
          username: account?.username,
          hostToken: hToken || undefined,
        },
        {
          onStatus: setStatus,
          onSnapshot: (snap) => {
            setParticipants(snap.participants || []);
            setChat(snap.chat || []);
            setFilm(snap.film);
            applyRemoteState(snap.state);
          },
          onState: (ev) => {
            setFilm((prev) => {
              if (!prev || prev.id !== ev.film.id || prev.season !== ev.film.season || prev.episode !== ev.film.episode || prev.translation !== ev.film.translation) {
                return ev.film;
              }
              return prev;
            });
            applyRemoteState(ev.state);
          },
          onParticipants: (list) => setParticipants(list),
          onChat: (msg) => {
            setChat((old) => [...old.slice(-49), msg]);
            if (!chatOpenRef.current) {
              setToasts((old) => [...old.slice(-2), msg]);
              window.setTimeout(() => {
                setToasts((old) => old.filter((item) => item.id !== msg.id));
              }, 4500);
            }
          },
          onClosed: () => {
            setRoomCode("");
            setHostToken("");
            setError(t("Комната была закрыта", "Room was closed"));
          },
          onError: (detail) => setError(detail),
        },
      );
      clientRef.current = client;
      client.connect();
    },
    [account?.username, applyRemoteState, clientId, displayName, t],
  );

  // Create room
  const handleCreate = useCallback(
    async (startFilm?: PartyFilm) => {
      setBusy(true);
      setError("");
      try {
        const chosen = startFilm || filmToPartyFilm(films[0]);
        const res = await createPartyRoom(chosen, { hostOnly: false, position: 0 });
        try {
          const url = new URL(window.location.href);
          url.searchParams.set("party", res.code);
          window.history.replaceState({}, "", url.toString());
        } catch {
          // Ignore URL errors.
        }
        connectToRoom(res.code, res.hostToken);
      } catch (err) {
        setError(err instanceof Error ? err.message : t("Ошибка создания", "Create failed"));
      } finally {
        setBusy(false);
      }
    },
    [connectToRoom, films, t],
  );

  // Join existing room
  const handleJoin = useCallback(
    async (codeRaw: string) => {
      const clean = codeRaw.trim().toUpperCase();
      if (clean.length < 4) {
        setError(t("Введи код комнаты", "Enter room code"));
        return;
      }
      setBusy(true);
      setError("");
      try {
        await getPartyRoom(clean);
        try {
          const url = new URL(window.location.href);
          url.searchParams.set("party", clean);
          window.history.replaceState({}, "", url.toString());
        } catch {
          // Ignore URL errors.
        }
        connectToRoom(clean, "");
      } catch (err) {
        setError(err instanceof Error ? err.message : t("Комната не найдена", "Room not found"));
      } finally {
        setBusy(false);
      }
    },
    [connectToRoom, t],
  );

  // Auto-open room from ?party=CODE or film button
  const autoDoneRef = useRef(false);
  useEffect(() => {
    if (autoDoneRef.current) return;
    if (initialFilm) {
      autoDoneRef.current = true;
      onClearInitial?.();
      handleCreate(initialFilm);
    } else if (initialCode) {
      autoDoneRef.current = true;
      onClearInitial?.();
      handleJoin(initialCode);
    }
  }, [handleCreate, handleJoin, initialCode, initialFilm, onClearInitial]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clientRef.current?.disconnect();
    };
  }, []);

  // Load title metadata & stream whenever active film changes
  const filmKey = film
    ? `${film.id}|${film.season || 0}|${film.episode || 0}|${film.translation || ""}`
    : "";

  const startup = useRef(0);
  const buffering = useRef(0);
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(0);
  const resumeMirror = useRef<{time:number; play:boolean; rate:number; state:PartyState|null} | null>(null);
  const changing = useRef(false);
  const catalogFallback = useRef("");
  const reported = useRef("");
  const refresh = useRef<(() => Promise<typeof mirrors>) | null>(null);
  const missing = t("Видео пока нет", "Video is not available yet");
  const offline = t("Не удалось загрузить видео", "Could not load video");

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  async function switchMirror() {
    const v = videoRef.current;
    if (!v || changing.current) return;
    changing.current = true;
    const saved = resumeMirror.current ?? {
      time: v.currentTime || currentTime, play: playing || !v.paused,
      rate: v.playbackRate, state: pendingStateRef.current,
    };
    let list = mirrors;
    if (!list[mirrorIdx + 1] && refresh.current) {
      try {
        const update = refresh.current;
        list = await update();
        if (!list[mirrorIdx + 1] && videoRef.current === v) {
          await new Promise(resolve => setTimeout(resolve, 750));
          if (videoRef.current === v) list = await update();
        }
      } catch { /* use known mirrors */ }
    }
    if (videoRef.current !== v) return;
    if (!v.error && v.currentTime > saved.time + 0.1) {
      changing.current = false;
      return;
    }
    const next = list[mirrorIdx + 1];
    if (!next) {
      if (list[mirrorIdx]?.source === "Internet Archive") {
        resumeMirror.current = saved;
        catalogFallback.current = filmKey;
        setRetry(n => n + 1);
        return;
      }
      setStreamUrl("");
      setStreamError(offline);
      return;
    }
    if (next.translation !== list[mirrorIdx]?.translation) {
      const voice = catalog?.translations.find(tr => tr.id === next.translation)?.name;
      setNotice(t("Озвучка изменена", "Audio track changed") + (voice ? " · " + voice : ""));
    }
    buffering.current = performance.now();
    resumeMirror.current = saved;
    setMirrors(list);
    setMirrorIdx(mirrorIdx + 1);
    setStreamUrl(next.url);
  }

  useEffect(() => {
    changing.current = false;
    const v = videoRef.current;
    if (!v || !streamUrl) return;
    let last = v.currentTime;
    let since = performance.now();
    const timer = setInterval(() => {
      if (v.ended || v.seeking || draggingRef.current || document.hidden ||
          (v.paused && !resumeMirror.current?.play && !(playing && !v.readyState)) ||
          Math.abs(v.currentTime - last) > 0.05) {
        since = performance.now();
        last = v.currentTime;
      } else if (performance.now() - since >= 6000) void switchMirror();
    }, 500);
    return () => clearInterval(timer);
  }, [streamUrl, playing, mirrors]);

  useEffect(() => {
    if (!film) return;
    let cancelled = false;
    const controller = new AbortController();
    const options = {signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])};
    const useCatalog = catalogFallback.current === filmKey;
    catalogFallback.current = "";
    if (!useCatalog) resumeMirror.current = null;
    setStreamUrl("");
    setCatalog(null);
    setMirrors([]);
    setCurrentTime(0);
    setNotice("");
    startup.current = performance.now();
    buffering.current = 0;
    setLoadingStream(true);
    setStreamError("");

    const load = async () => {
      try {
        const direct = directMirrors(film.id, film.season || 0, film.episode || 0);
        if (direct.length && !useCatalog) {
          setMirrors(direct);
          setMirrorIdx(0);
          setStreamUrl(direct[0].url);
          return;
        }
        const params = new URLSearchParams({
          title: film.title,
          original: film.original || "",
          year: String(film.year || 0),
          serial: String(Boolean(film.serial)),
        });
        const info = await getPlaybackCatalog(params.toString(), options.signal);
        if (cancelled) return;
        if (!info) throw new Error(missing);
        setCatalog(info);

        const nextSeason =
          info.kind === "series"
            ? film.season || info.seasons[0]?.number || 1
            : 0;
        const epList =
          info.seasons.find((s) => s.number === nextSeason)?.episodes || [];
        const nextEp =
          info.kind === "series"
            ? epList.includes(film.episode || 0)
              ? film.episode || 0
              : epList[0] || 1
            : 0;
        const hasExplicitTr = Boolean(
          film.translation &&
            episodeVoices(info, nextSeason, nextEp).some((tr) => tr.id === film.translation),
        );
        const nextTr = hasExplicitTr ? film.translation || "" : "auto";

        const q = new URLSearchParams({
          title: film.title,
          original: film.original || "",
          year: String(film.year || 0),
          serial: String(info.kind === "series"),
          season: String(nextSeason),
          episode: String(nextEp),
          translation: nextTr,
          fast: "true",
        });
        const sres = await playbackRequest(`${playerApi}/api/stream?${q}`, options.signal);
        if (!sres.ok) throw new Error(sres.status === 404 ? missing : offline);
        const sdata: {
          streams: { url: string }[];
          translation?: string;
          streamUrl?: string;
          mirrors?: { source: string; url: string; latencyMs: number; translation?: string }[];
        } = await sres.json();
        if (!sdata) throw new Error(missing);
        const mirrorList =
          Array.isArray(sdata.mirrors) && sdata.mirrors.length
            ? sdata.mirrors
            : sdata.streams?.[0]?.url
              ? [{ source: "primary", url: sdata.streams[0].url, latencyMs: 0, translation: sdata.translation }]
              : [];
        const url = sdata.streamUrl || mirrorList[0]?.url || "";
        if (!url) throw new Error(missing);
        if (!cancelled) {
          setMirrors(mirrorList);
          setMirrorIdx(0);
          setStreamUrl(url);
          {
            const known = [...mirrorList];
            refresh.current = async () => {
              const res = await fetch(`${playerApi}/api/stream?${q}`, {
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2500)]),
              });
              if (res.ok) {
                const updated: typeof sdata = await res.json();
                for (const m of updated.mirrors || []) {
                  if (m.url && !known.some(x => x.url === m.url)) known.push(m);
                }
              }
              return [...known];
            };
          }
        }
      } catch (err) {
        if (!cancelled) {
          setStreamUrl("");
          setStreamError(err instanceof Error && err.message === missing ? missing : offline);
        }
      } finally {
        if (!cancelled) setLoadingStream(false);
      }
    };
    load();
    return () => {
      cancelled = true;
      controller.abort();
      refresh.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filmKey, retry]);

  // Keep chat scrolled to bottom
  useEffect(() => {
    if (chatListRef.current) {
      chatListRef.current.scrollTop = chatListRef.current.scrollHeight;
    }
  }, [chat, chatOpen]);

  // Track fullscreen changes
  useEffect(() => {
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v || !clientRef.current) return;
    if (v.paused) {
      clientRef.current.play(v.currentTime || 0);
    } else {
      clientRef.current.pause(v.currentTime || 0);
    }
  };

  const commitSeek = (next: number) => {
    if (seekCommitTimerRef.current !== null) {
      window.clearTimeout(seekCommitTimerRef.current);
      seekCommitTimerRef.current = null;
    }
    const v = videoRef.current;
    setCurrentTime(next);
    if (v) {
      resumeAfterSeekRef.current = !v.paused || playing;
      if (!v.paused) v.pause();
      v.currentTime = next;
    }
    clientRef.current?.seek(next);
  };

  const handleSeek = (next: number) => {
    setCurrentTime(next);
    if (draggingRef.current) return;
    if (seekCommitTimerRef.current !== null) {
      window.clearTimeout(seekCommitTimerRef.current);
    }
    seekCommitTimerRef.current = window.setTimeout(() => commitSeek(next), 180);
  };

  const handleRate = (next: number) => {
    const v = videoRef.current;
    setPlaybackRate(next);
    if (v) v.playbackRate = next;
    clientRef.current?.setRate(next);
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await stageRef.current?.requestFullscreen();
    } catch {
      // Ignore fullscreen denial.
    }
  };

  const copyInvite = async () => {
    const url = `${window.location.origin}/?party=${roomCode}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored.
    }
  };

  const leaveRoom = () => {
    clientRef.current?.disconnect();
    clientRef.current = null;
    setRoomCode("");
    setHostToken("");
    setStreamUrl("");
    setFilm(null);
    setParticipants([]);
    setChat([]);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("party");
      window.history.replaceState({}, "", url.toString());
    } catch {
      // Ignore.
    }
  };

  const sendChatMessage = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = chatText.trim();
    if (!trimmed) return;
    clientRef.current?.sendChat(trimmed);
    setChatText("");
  };

  const switchFilm = (f: Film) => {
    const pf = filmToPartyFilm(f);
    setFilm(pf);
    setStreamUrl("");
    clientRef.current?.changeFilm(pf, 0);
  };

  if (!roomCode) {
    return (
      <div className="wpWrap">
        <div className="wpLobby">
          <div className="wpCard">
            <h2>{t("Создать комнату", "Create a room")}</h2>
            <p>
              {t(
                "Открой общую комнату без лимита зрителей. Любой участник сможет ставить на паузу, перематывать, менять скорость, выбирать фильмы и писать в чат прямо поверх видео.",
                "Start an unlimited Watch Party room. Everyone can play, pause, seek, change speed, pick movies, and chat right over fullscreen video.",
              )}
            </p>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => handleCreate()}
            >
              <Play size={17} /> {busy ? "…" : t("Создать комнату", "Create room")}
            </button>
          </div>
          <div className="wpCard">
            <h2>{t("Войти по коду", "Join by code")}</h2>
            <p>
              {t(
                "Попроси друга прислать ссылку или 6-значный код комнаты.",
                "Ask a friend for the invite link or 6-character room code.",
              )}
            </p>
            <form
              className="wpJoinRow"
              onSubmit={(e) => {
                e.preventDefault();
                handleJoin(joinInput);
              }}
            >
              <input
                type="text"
                maxLength={10}
                placeholder="7T8C3P"
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value.toUpperCase())}
              />
              <button className="primary" type="submit" disabled={busy}>
                {t("Войти", "Join")}
              </button>
            </form>
          </div>
        </div>
        {error && <p className="wpError">{error}</p>}
      </div>
    );
  }

  const activeSeason =
    catalog?.seasons.find((s) => s.number === (film?.season || catalog.seasons[0]?.number)) ||
    catalog?.seasons[0];
  const voices = catalog ? episodeVoices(catalog, activeSeason?.number || 0,
    film?.episode || activeSeason?.episodes[0] || 0) : [];

  return (
    <div className="wpWrap">
      <div className="wpTopBar">
        <div className="wpRoomMeta">
          <span className="wpCode">{roomCode}</span>
          <span className={`wpBadge ${status === "connected" ? "ok" : ""}`}>
            {status === "connected"
              ? t("Синхронизировано", "Synced")
              : status === "reconnecting"
                ? t("Переподключение…", "Reconnecting…")
                : t("Подключение…", "Connecting…")}
          </span>
          <span className="wpBadge">
            <Users size={13} /> {participants.length}
          </span>
        </div>
        <div className="wpTopActions">
          <button type="button" className="wpBtn accent" onClick={copyInvite}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? t("Скопировано!", "Copied!") : t("Скопировать ссылку", "Copy invite")}
          </button>
          <button type="button" className="wpBtn danger" onClick={leaveRoom}>
            <LogOut size={14} /> {t("Выйти", "Leave")}
          </button>
        </div>
      </div>

      {participants.length > 0 && (
        <div className="wpParticipants">
          {participants.map((p) => (
            <span key={p.id} className={`wpPerson ${p.isHost ? "host" : ""}`}>
              {p.isHost ? "👑 " : ""}
              {p.name}
              {p.username ? ` @${p.username}` : ""}
            </span>
          ))}
        </div>
      )}

      {film && (
        <div className="wpSeriesBar">
          <strong>{film.title}</strong>
          {catalog?.kind === "series" && catalog.seasons.length > 0 && (
            <>
              <label>
                {t("Сезон", "Season")}
                <select
                  value={activeSeason?.number || 1}
                  onChange={(e) => {
                    const ns = Number(e.target.value);
                    const ep = catalog.seasons.find((s) => s.number === ns)?.episodes[0] || 1;
                    const next = { ...film, season: ns, episode: ep };
                    setFilm(next);
                    clientRef.current?.changeFilm(next, 0);
                  }}
                >
                  {catalog.seasons.map((s) => (
                    <option key={s.number} value={s.number}>
                      {s.number}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t("Серия", "Episode")}
                <select
                  value={film.episode || activeSeason?.episodes[0] || 1}
                  onChange={(e) => {
                    const next = {
                      ...film,
                      season: activeSeason?.number || 1,
                      episode: Number(e.target.value),
                    };
                    setFilm(next);
                    clientRef.current?.changeFilm(next, 0);
                  }}
                >
                  {(activeSeason?.episodes || []).map((ep) => (
                    <option key={ep} value={ep}>
                      {ep}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {catalog && streamUrl && voices.length > 1 && (
            <label>
              {t("Озвучка", "Audio")}
              <select
                value={mirrors[mirrorIdx]?.translation || film.translation || voices[0]?.id || ""}
                onChange={(e) => {
                  const next = { ...film, translation: e.target.value };
                  setFilm(next);
                  clientRef.current?.changeFilm(next, videoRef.current?.currentTime || 0);
                }}
              >
                {voices.map((tr) => (
                  <option key={tr.id} value={tr.id}>
                    {tr.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      {/* Fullscreen Stage — video + overlay chat stay together in fullscreen! */}
      <div className="wpStage" ref={stageRef}>
        {streamUrl ? (
          <video
            key={streamUrl}
            ref={videoRef}
            className="wpVideo"
            preload="auto"
            src={streamUrl}
            playsInline
            muted={muted}
            onClick={togglePlay}
            onLoadedMetadata={() => {
              const v = videoRef.current;
              if (!v) return;
              setDuration(v.duration || 0);
              const saved = resumeMirror.current;
              resumeMirror.current = null;
              if (saved && saved.state === pendingStateRef.current) {
                v.currentTime = Math.min(saved.time, v.duration || saved.time);
                v.playbackRate = saved.rate;
                if (saved.play) void v.play().catch(() => setPlaying(false));
              } else if (pendingStateRef.current) applyRemoteState(pendingStateRef.current);
            }}
            onTimeUpdate={() => {
              if (!suppressRef.current && !draggingRef.current && videoRef.current) {
                setCurrentTime(videoRef.current.currentTime);
              }
            }}
            onSeeked={() => {
              const v = videoRef.current;
              if (!v) return;
              if (resumeAfterSeekRef.current) {
                resumeAfterSeekRef.current = false;
                v.play().catch(() => {});
              }
            }}
            onWaiting={() => {
              if (!buffering.current) buffering.current = performance.now();
            }}
            onPlaying={() => {
              const partId = film && JSON.stringify([film.id, film.season, film.episode]);
              if (film && partId && reported.current !== partId) {
                reported.current = partId;
                reportStart(film.id);
              }
              if (startup.current) {
                performance.clearMeasures("party-start");
                performance.measure("party-start", {start: startup.current});
                startup.current = 0;
              } else if (buffering.current) {
                performance.clearMeasures("party-buffer");
                performance.measure("party-buffer", {start: buffering.current});
              }
              buffering.current = 0;
            }}
            onPlay={() => setPlaying(true)}
            onPause={() => {
              if (!resumeAfterSeekRef.current) setPlaying(false);
            }}
            onError={() => void switchMirror()}
          />
        ) : (
          <div className="wpEmptyStage">
            {loadingStream
              ? t("Загрузка видеопотока…", "Loading video stream…")
              : streamError || t("Выбери фильм или сериал ниже", "Pick a movie or series below")}
            {streamError && <button onClick={() => setRetry(n => n + 1)}>{t("Повторить", "Retry")}</button>}
          </div>
        )}
        {notice && <span className="wpMirrorNotice" role="status">{notice}</span>}

        {/* Floating chat toasts when drawer is hidden */}
        {!chatOpen && toasts.length > 0 && (
          <div className="wpToasts">
            {toasts.map((m) => (
              <div key={m.id} className="wpToast">
                <b>{m.name}:</b>
                {m.text}
              </div>
            ))}
          </div>
        )}

        {/* Overlay Chat Drawer (works seamlessly in fullscreen!) */}
        {chatOpen && (
          <div className="wpChatOverlay">
            <div className="wpChatHead">
              <span>{t("Чат комнаты", "Room chat")}</span>
              <button
                type="button"
                className="wpIconBtn"
                onClick={() => setChatOpen(false)}
                aria-label={t("Скрыть чат", "Hide chat")}
              >
                <X size={14} />
              </button>
            </div>
            <div className="wpChatList" ref={chatListRef}>
              {chat.length === 0 ? (
                <div className="wpChatEmpty">
                  {t("Напиши первое сообщение — его увидят все в комнате", "Send the first message")}
                </div>
              ) : (
                chat.map((m) => (
                  <div key={m.id} className="wpChatMsg">
                    <UserHandleLink name={m.name} username={m.username} />
                    <span>{m.text}</span>
                  </div>
                ))
              )}
            </div>
            <form className="wpChatForm" onSubmit={sendChatMessage}>
              <EmojiPicker
                onPick={(emoji) => setChatText((prev) => `${prev}${emoji}`)}
                label={t("Смайлики", "Emojis")}
              />
              <input
                type="text"
                maxLength={500}
                placeholder={t("Сообщение…", "Message…")}
                value={chatText}
                onChange={(e) => setChatText(e.target.value)}
              />
              <button type="submit" aria-label={t("Отправить", "Send")}>
                <Send size={14} />
              </button>
            </form>
          </div>
        )}

        {/* Synchronized player controls */}
        <div className="wpControls">
          <input
            type="range"
            className="wpSeek"
            min={0}
            max={duration || 1}
            step={0.5}
            value={Math.min(currentTime, duration || 1)}
            onPointerDown={() => {
              draggingRef.current = true;
            }}
            onPointerUp={(e) => {
              draggingRef.current = false;
              commitSeek(Number((e.target as HTMLInputElement).value));
            }}
            onTouchEnd={(e) => {
              draggingRef.current = false;
              commitSeek(Number((e.target as HTMLInputElement).value));
            }}
            onChange={(e) => handleSeek(Number(e.target.value))}
          />
          <div className="wpCtrlRow">
            <div className="wpCtrlGroup">
              <button type="button" className="wpIconBtn" onClick={togglePlay}>
                {playing ? <Pause size={16} /> : <Play size={16} />}
              </button>
              <button
                type="button"
                className="wpIconBtn"
                onClick={() => setMuted((m) => !m)}
              >
                {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
              </button>
              <span className="wpTime">
                {formatTime(currentTime)} / {formatTime(duration)}
              </span>
            </div>
            <div className="wpCtrlGroup">
              <select
                className="wpRateSelect"
                value={playbackRate}
                onChange={(e) => handleRate(Number(e.target.value))}
              >
                {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                  <option key={r} value={r}>
                    {r}x
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={`wpIconBtn ${chatOpen ? "on" : ""}`}
                onClick={() => {
                  setChatOpen((o) => !o);
                  setToasts([]);
                }}
              >
                <MessageSquare size={15} />
              </button>
              <button type="button" className="wpIconBtn" onClick={toggleFullscreen}>
                {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Movie / series picker inside room */}
      <div className="wpPicker">
        <strong>{t("Выбрать другой фильм или сериал для всех", "Pick another movie or series for everyone")}</strong>
        <input
          type="text"
          placeholder={t("Поиск по каталогу…", "Search catalog…")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="wpResults">
          {filteredFilms.map((f) => (
            <button
              key={f[0]}
              type="button"
              className="wpResultBtn"
              onClick={() => switchFilm(f)}
            >
              <ArtworkImage {...artwork(f)} alt="" />
              <span>
                {f[1]}
                <small>
                  {f[2]} · {f[4]}
                </small>
              </span>
            </button>
          ))}
        </div>
      </div>

      {error && <p className="wpError">{error}</p>}
    </div>
  );
}
