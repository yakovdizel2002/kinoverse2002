"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { MessageSquare, Send, Star, Users } from "lucide-react";
import { Film } from "./data";
import { Account, api, getSessionToken } from "./community";
import { EmojiPicker, UserHandleLink } from "./EmojiPicker";

type ChatMsg = {
  id: string;
  clientId: string;
  name: string;
  username?: string | null;
  text: string;
  at: number;
  edited?: boolean;
};

type ReviewPost = {
  id?: string;
  film: string;
  body: string;
  rating?: number | null;
  updated_at: string;
  moderated_at?: string | null;
  edited?: boolean;
  wc_profiles: { name: string; username?: string; photo?: string };
  own?: boolean;
  guest?: boolean;
};

function partyApiBase() {
  if (typeof window === "undefined") return "/player-api/api/party";
  return ["localhost", "127.0.0.1"].includes(window.location.hostname)
    ? "http://127.0.0.1:8000/api/party"
    : "/player-api/api/party";
}

function globalChatWsUrl(clientId: string, name: string, username?: string) {
  if (typeof window === "undefined") return "";
  const params = new URLSearchParams({
    clientId,
    name: "Гость",
  });

  if (["localhost", "127.0.0.1"].includes(window.location.hostname)) {
    return `ws://127.0.0.1:8000/api/party/global-chat/ws?${params}`;
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/player-api/api/party/global-chat/ws?${params}`;
}

function getGuestClientId() {
  try {
    const existing = localStorage.getItem("wc_global_cid");
    if (existing) return existing;
    const id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    localStorage.setItem("wc_global_cid", id);
    return id;
  } catch {
    return Math.random().toString(36).slice(2, 10);
  }
}

function displayHandle(profile?: { name: string; username?: string }, fallback = "Гость") {
  if (profile?.username) return "@" + profile.username.replace(/^@+/, "");
  return profile?.name || fallback;
}

export function HomeSidebar({
  account,
  films,
  t,
  open,
  revision,
}: {
  account: Account | null;
  films: readonly Film[];
  t: (ru: string, en: string) => string;
  open: (f: Film) => void;
  revision: number;
}) {
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [online, setOnline] = useState(0);
  const [text, setText] = useState("");
  const [chatError, setChatError] = useState("");
  const [connected, setConnected] = useState(false);
  const [reviews, setReviews] = useState<ReviewPost[]>([]);
  const [reviewTick, setReviewTick] = useState(0);
  useEffect(() => {
    const refresh = () => setReviewTick(x => x + 1);
    window.addEventListener("wc-reviews", refresh);
    return () => window.removeEventListener("wc-reviews", refresh);
  }, []);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const wsRef = useRef<WebSocket | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const clientId = useMemo(() => getGuestClientId(), []);

  // Real-time Global Chat (guests + signed-in users can write)
  useEffect(() => {
    let closed = false;
    let timer: number | null = null;
    let heartbeat: number | null = null;
    const displayName = account?.name || t("Гость", "Guest");

    const connect = () => {
      if (closed) return;
      const url = globalChatWsUrl(clientId, displayName, account?.username);
      if (!url) return;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({type: "auth", sessionToken: getSessionToken()}));
        heartbeat = window.setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping", sessionToken: getSessionToken() })); }, 15000);
        if (!closed) setConnected(true);
      };
      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(String(ev.data));
          if (data.type === "history") {
            setMessages(Array.isArray(data.messages) ? data.messages : []);
            setOnline(Number(data.online || 0));
          } else if (data.type === "chat" && data.message) {
            setMessages((old) => [...old.slice(-99), data.message]);
          } else if (data.type === "reviews_changed") {
            window.dispatchEvent(new Event("wc-reviews"));
            window.dispatchEvent(new Event("wc-scores"));
          } else if (data.type === "error") {
            setChatError(String(data.detail || "Не удалось отправить сообщение"));
          } else if (data.type === "online") {
            setOnline(Number(data.online || 0));
          }
        } catch {
          // Ignore malformed payloads.
        }
      };
      ws.onclose = (event) => {
        if (heartbeat !== null) window.clearInterval(heartbeat);
        if (event.code === 4401 || event.code === 4403) { closed = true; setConnected(false); setChatError("Доступ закрыт. Проверь вход или обратись к администратору."); return; }
        if (closed) return;
        setConnected(false);
        timer = window.setTimeout(connect, 2500);
      };
    };

    connect();
    return () => {
      closed = true;
      if (timer !== null) window.clearTimeout(timer);
      if (heartbeat !== null) window.clearInterval(heartbeat);
      try {
        wsRef.current?.close();
      } catch {
        // Ignore close errors.
      }
      wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account?.id, account?.name, account?.username, clientId]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages]);

  // Fresh ratings & reviews table (Supabase + guest reviews)
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api<{ posts: ReviewPost[] }>("feed", { mine: false }).catch(() => ({ posts: [] })),
      fetch(`${partyApiBase()}/reviews`, { cache: "no-cache" })
        .then((r) => (r.ok ? r.json() : { reviews: [] }))
        .catch(() => ({ reviews: [] })),
    ]).then(([supa, guest]) => {
      if (cancelled) return;
      const merged = [
        ...(Array.isArray(supa.posts) ? supa.posts : []),
        ...(Array.isArray(guest.reviews) ? guest.reviews : []),
      ].sort(
        (a, b) =>
          new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
      );
      setReviews(merged.slice(0, 12));
    });
    return () => {
      cancelled = true;
    };
  }, [revision, reviewTick]);

  const sendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      return;
    }
    wsRef.current.send(
      JSON.stringify({
        type: "chat",
        sessionToken: getSessionToken(),
        text: trimmed,
        name: account?.name || t("Гость", "Guest"),
        username: account?.username || "",
      }),
    );
    setText("");
    setChatError("");
  };

  return (
    <aside className="homeSidebar">
      {chatError && <p role="alert">{chatError}</p>}
      <section className="sideBox sideChat">
        <div className="sideHead">
          <span>
            <MessageSquare size={15} /> {t("Общий чат", "Global chat")}
          </span>
          <small className={connected ? "sideOnline ok" : "sideOnline"}>
            <Users size={12} /> {online}
          </small>
        </div>
        <div className="sideChatList" ref={listRef}>
          {messages.length === 0 ? (
            <p className="sideEmpty">
              {t("Писать могут все — даже гости", "Everyone can chat — guests welcome")}
            </p>
          ) : (
            messages.map((m) => (
              <div className="sideChatMsg" key={m.id}>
                <UserHandleLink name={m.name} username={m.username} />
                <span>{m.text}{m.edited && <small> · изменено модератором</small>}</span>
              </div>
            ))
          )}
        </div>
        <form className="sideChatForm" onSubmit={sendMessage}>
          <EmojiPicker
            onPick={(emoji) => setText((prev) => `${prev}${emoji}`)}
            label={t("Смайлики", "Emojis")}
          />
          <input
            type="text"
            maxLength={500}
            placeholder={
              account
                ? t("Написать в чат…", "Write a message…")
                : t("Сообщение как Гость…", "Message as Guest…")
            }
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button type="submit" disabled={!connected} aria-label={t("Отправить", "Send")}>
            <Send size={14} />
          </button>
        </form>
      </section>

      <section className="sideBox sideRatings">
        <div className="sideHead">
          <span>
            <Star size={15} fill="currentColor" /> {t("Свежие оценки", "Fresh ratings")}
          </span>
        </div>
        <div className="sideTable">
          {reviews.length === 0 ? (
            <p className="sideEmpty">{t("Пока нет оценок", "No ratings yet")}</p>
          ) : (
            reviews.map((r, i) => {
              const rowKey = r.id || `${r.film}-${r.updated_at}-${i}`;
              const film = films.find((f) => f[0] === r.film);
              const body = (r.body || "").trim();
              const isLong = body.length > 90;
              const isOpen = Boolean(expanded[rowKey]);
              return (
                <div key={rowKey} className="sideReviewItem">
                  <div className="sideReviewTop">
                    <UserHandleLink
                      className="sideReviewUser"
                      name={r.wc_profiles?.name || t("Гость", "Guest")}
                      username={r.wc_profiles?.username}
                      showAt
                    />
                    {r.rating ? (
                      <span className="sideRowScore">{r.rating}/10</span>
                    ) : (
                      <span className="sideRowScore guest">{t("Гость", "Guest")}</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="sideFilmBtn"
                    onClick={() => film && open(film)}
                    disabled={!film}
                  >
                    {film ? film[1] : `TMDB ${r.film}`}
                  </button>
                  {body && (
                    <>
                      <p className={`sideReviewText ${isLong && !isOpen ? "clamped" : ""}`}>
                        {body}
                      </p>
                      {isLong && (
                        <button
                          type="button"
                          className="sideExpandBtn"
                          onClick={() =>
                            setExpanded((prev) => ({ ...prev, [rowKey]: !isOpen }))
                          }
                        >
                          {isOpen
                            ? t("Свернуть", "Collapse")
                            : t("Развернуть", "Show more")}
                        </button>
                      )}
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>
    </aside>
  );
}

export function FilmReviews({
  filmId,
  aliasId,
  account,
  t,
  en,
  revision,
}: {
  filmId: string;
  aliasId?: string;
  account?: Account | null;
  t: (ru: string, en: string) => string;
  en: boolean;
  revision: number;
}) {
  const [posts, setPosts] = useState<ReviewPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [guestText, setGuestText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [localBump, setLocalBump] = useState(0);
  useEffect(() => {
    const refresh = () => setLocalBump(x => x + 1);
    window.addEventListener("wc-reviews", refresh);
    return () => window.removeEventListener("wc-reviews", refresh);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const targets = new Set([filmId, aliasId].filter(Boolean));
    Promise.all([
      api<{ posts: ReviewPost[] }>("feed", { mine: false, film: aliasId || filmId }).catch(() => ({ posts: [] })),
      fetch(`${partyApiBase()}/reviews?film=${encodeURIComponent(filmId)}`, { cache: "no-cache" })
        .then((r) => (r.ok ? r.json() : { reviews: [] }))
        .catch(() => ({ reviews: [] })),
    ])
      .then(([supa, guest]) => {
        if (cancelled) return;
        const supaFiltered = (supa.posts || []).filter((p) => targets.has(p.film) && p.body);
        const guestFiltered = Array.isArray(guest.reviews) ? guest.reviews : [];
        const merged = [...supaFiltered, ...guestFiltered].sort(
          (a, b) =>
            new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
        );
        setPosts(merged);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filmId, aliasId, revision, localBump]);

  async function submitGuestReview(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = guestText.trim();
    if (!trimmed) return;
    setBusy(true);
    setMsg("");
    try {
      const res = await fetch(`${partyApiBase()}/reviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ film: filmId, body: trimmed }),
      });
      if (!res.ok) throw new Error(t("Не удалось отправить", "Failed to post"));
      setGuestText("");
      setLocalBump((x) => x + 1);
      window.dispatchEvent(new Event("wc-scores"));
      window.dispatchEvent(new Event("wc-reviews"));
    } catch (err) {
      setMsg(err instanceof Error ? err.message : t("Ошибка отправки", "Error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="filmReviews">
      <strong>
        {t("Рецензии зрителей", "Viewer reviews")}
        {posts.length ? ` · ${posts.length}` : ""}
      </strong>

      {!account && (
        <form className="guestReviewForm" onSubmit={submitGuestReview}>
          <textarea
            maxLength={3000}
            placeholder={t(
              "Оставить рецензию как Гость (без оценки)…",
              "Write a review as Guest (no rating)…",
            )}
            value={guestText}
            onChange={(e) => setGuestText(e.target.value)}
          />
          <div className="guestReviewActions">
            <EmojiPicker
              onPick={(emoji) => setGuestText((prev) => `${prev}${emoji}`)}
              label={t("Смайлики", "Emojis")}
              up={false}
            />
            <button type="submit" className="wpBtn accent" disabled={busy || !guestText.trim()}>
              {busy ? "…" : t("Опубликовать", "Publish")}
            </button>
          </div>
          <small>{t("Оставить рецензию на фильм", "Leave a film review")}</small>
          {msg && <small className="authError">{msg}</small>}
        </form>
      )}

      {loading ? (
        <small>…</small>
      ) : posts.length === 0 ? (
        <small>{t("Пока нет рецензий. Стань первым!", "No reviews yet. Be the first!")}</small>
      ) : (
        posts.map((p, i) => (
          <div className="filmReviewItem" key={p.id || `${p.updated_at}-${i}`}>
            <div className="filmReviewHead">
              <UserHandleLink
                name={p.wc_profiles?.name || t("Гость", "Guest")}
                username={p.wc_profiles?.username}
                showAt
              />
              {p.rating ? <span className="filmReviewRate">★ {p.rating}/10</span> : null}
            </div>
            <p>{p.body}</p>
            {(p.moderated_at || p.edited) && <small>{t("Изменено модератором", "Edited by a moderator")}</small>}
            <small>{new Date(p.updated_at).toLocaleString(en ? "en-US" : "ru-RU")}</small>
          </div>
        ))
      )}
    </div>
  );
}
