"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { MessageSquare, Send, Star, Users } from "lucide-react";
import { Film } from "./data";
import { Account, api } from "./community";

type ChatMsg = {
  id: string;
  clientId: string;
  name: string;
  username?: string | null;
  text: string;
  at: number;
};

type ReviewPost = {
  film: string;
  body: string;
  rating?: number;
  updated_at: string;
  wc_profiles: { name: string; username?: string; photo?: string };
  own: boolean;
};

function globalChatWsUrl(clientId: string, name: string, username?: string) {
  if (typeof window === "undefined") return "";
  const params = new URLSearchParams({
    clientId,
    name: name || "Гость",
  });
  if (username) params.set("username", username);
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
  const [connected, setConnected] = useState(false);
  const [reviews, setReviews] = useState<ReviewPost[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const clientId = useMemo(() => getGuestClientId(), []);

  // Real-time Global Chat (guests + signed-in users can write)
  useEffect(() => {
    let closed = false;
    let timer: number | null = null;
    const displayName = account?.name || t("Гость", "Guest");

    const connect = () => {
      if (closed) return;
      const url = globalChatWsUrl(clientId, displayName, account?.username);
      if (!url) return;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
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
          } else if (data.type === "online") {
            setOnline(Number(data.online || 0));
          }
        } catch {
          // Ignore malformed payloads.
        }
      };
      ws.onclose = () => {
        if (closed) return;
        setConnected(false);
        timer = window.setTimeout(connect, 2500);
      };
    };

    connect();
    return () => {
      closed = true;
      if (timer !== null) window.clearTimeout(timer);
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

  // Fresh ratings/reviews table (smaller block under global chat)
  useEffect(() => {
    let cancelled = false;
    api<{ posts: ReviewPost[] }>("feed", { mine: false })
      .then((res) => {
        if (!cancelled) setReviews((res.posts || []).slice(0, 10));
      })
      .catch(() => {
        // Ignore transient errors.
      });
    return () => {
      cancelled = true;
    };
  }, [revision]);

  const sendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      return;
    }
    wsRef.current.send(
      JSON.stringify({
        type: "chat",
        text: trimmed,
        name: account?.name || t("Гость", "Guest"),
        username: account?.username || "",
      }),
    );
    setText("");
  };

  return (
    <aside className="homeSidebar">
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
                <b>
                  {m.name}
                  {m.username ? <small>@{m.username}</small> : null}
                </b>
                <span>{m.text}</span>
              </div>
            ))
          )}
        </div>
        <form className="sideChatForm" onSubmit={sendMessage}>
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
              const film = films.find((f) => f[0] === r.film);
              return (
                <button
                  type="button"
                  key={`${r.film}-${r.updated_at}-${i}`}
                  className="sideRow"
                  onClick={() => film && open(film)}
                  disabled={!film}
                >
                  <span className="sideRowTitle">
                    {film ? film[1] : `TMDB ${r.film}`}
                    <small>{r.wc_profiles?.name || t("Зритель", "Viewer")}</small>
                  </span>
                  <span className="sideRowScore">
                    {r.rating ? `${r.rating}/10` : "—"}
                  </span>
                </button>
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
  t,
  en,
  revision,
}: {
  filmId: string;
  aliasId?: string;
  t: (ru: string, en: string) => string;
  en: boolean;
  revision: number;
}) {
  const [posts, setPosts] = useState<ReviewPost[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api<{ posts: ReviewPost[] }>("feed", { mine: false })
      .then((res) => {
        if (cancelled) return;
        const targets = new Set([filmId, aliasId].filter(Boolean));
        setPosts((res.posts || []).filter((p) => targets.has(p.film) && p.body));
      })
      .catch(() => {
        if (!cancelled) setPosts([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filmId, aliasId, revision]);

  return (
    <div className="filmReviews">
      <strong>
        {t("Рецензии зрителей", "Viewer reviews")}
        {posts.length ? ` · ${posts.length}` : ""}
      </strong>
      {loading ? (
        <small>…</small>
      ) : posts.length === 0 ? (
        <small>{t("Пока нет рецензий. Стань первым!", "No reviews yet. Be the first!")}</small>
      ) : (
        posts.map((p, i) => (
          <div className="filmReviewItem" key={`${p.updated_at}-${i}`}>
            <div className="filmReviewHead">
              <b>{p.wc_profiles?.name || t("Зритель", "Viewer")}</b>
              {p.wc_profiles?.username && <small>@{p.wc_profiles.username}</small>}
              {p.rating ? <span className="filmReviewRate">★ {p.rating}/10</span> : null}
            </div>
            <p>{p.body}</p>
            <small>{new Date(p.updated_at).toLocaleString(en ? "en-US" : "ru-RU")}</small>
          </div>
        ))
      )}
    </div>
  );
}
