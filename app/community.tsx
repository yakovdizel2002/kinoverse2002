import ArtworkImage from "./ArtworkImage";
import { communityURL } from "./endpoints";
import { lookup, asFilm } from "./catalog";
import { roles, knownFor } from "./cast";
import { useCallback, useEffect, useRef, useState } from "react";
import { Film, artwork } from "./data";
import { credits, people } from "./cast";
import { openUserProfile, isGuestHandle } from "./EmojiPicker";
type Person = { name: string; username?: string; photo?: string };
export type Account = Person & {
  id: number;
  email?: string | null;
  telegramLinked?: boolean;
  telegramId?: number | null;
};
export type ServerRatings = Record<
  string,
  { rating?: number; review?: string; updatedAt?: string }
>;
type Post = {
  film: string;
  body: string;
  rating?: number;
  updated_at: string;
  wc_profiles: Person;
  own: boolean;
};
type Text = (ru: string, en: string) => string;
type Props = {
  t: Text;
  en: boolean;
  films: readonly Film[];
  open: (f: Film) => void;
};
declare global {
  interface Window {
    Telegram?: { WebApp?: { initData: string; ready: () => void } };
    __wcOnTgAuth?: (user: Record<string, unknown>) => void;
  }
}
const SESSION_KEY = "wc_session_token";

function getSessionToken(): string {
  try {
    return localStorage.getItem(SESSION_KEY) || "";
  } catch {
    return "";
  }
}

function setSessionToken(token: string) {
  try {
    if (token) localStorage.setItem(SESSION_KEY, token);
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function isMiniApp() {
  return (
    typeof window !== "undefined" &&
    Boolean(
      window.Telegram?.WebApp?.initData ||
        location.hash.includes("tgWebAppData"),
    )
  );
}

export async function api<T = { me: Account; posts: Post[]; ratings?: ServerRatings; sessionToken?: string; hasTelegramWidget?: boolean }>(
  action: string,
  params: object = {},
): Promise<T> {
  const sessionToken = getSessionToken();
  const res = await fetch(communityURL, {
    keepalive: action === "library" && JSON.stringify(params).length < 12000,
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: {
      "Content-Type": "application/json",
      ...(sessionToken ? { Authorization: "Bearer " + sessionToken } : {}),
    },
    body: JSON.stringify({
      ...params,
      action,
      sessionToken: sessionToken || undefined,
      initData: window.Telegram?.WebApp?.initData,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof data?.detail === "string" ? data.detail : "Ошибка запроса",
    );
  }
  return data as T;
}

export function useAccount() {
  const [account, set] = useState<Account | null>(null);
  const [ratings, setRatings] = useState<ServerRatings>({});
  const [hasTelegramWidget, setHasWidget] = useState(false);
  const [failed, error] = useState(false);

  const setAuth = useCallback(
    (user: Account | null, nextRatings?: ServerRatings, token?: string) => {
      if (token !== undefined) setSessionToken(token);
      set(user);
      if (nextRatings) setRatings(nextRatings);
      if (!user) {
        setRatings({});
        setSessionToken("");
      }
      error(false);
    },
    [],
  );

  const saveRating = useCallback(
    async (filmId: string, rating?: number, review?: string) => {
      try {
        const res = await api<{ ratings?: ServerRatings; delta?: ServerRatings; removed?: string }>("rate", {
          compact: true,
          film: filmId,
          rating: rating === undefined ? undefined : rating,
          body: review === undefined ? undefined : review,
        });
        setRatings(prev => {
          if (res.ratings) return res.ratings;
          const next = { ...prev, ...res.delta };
          if (res.removed) delete next[res.removed];
          return next;
        });
        window.dispatchEvent(new Event("wc-scores"));
      } catch {
        // Keep local copy even if offline.
      }
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      await api("logout");
    } catch {
      // Ignore network failure on logout.
    }
    setAuth(null);
  }, [setAuth]);

  useEffect(() => {
    let active = true;
    const tgLogin = async () => {
      const tg = window.Telegram?.WebApp;
      tg?.ready();
      if (!tg?.initData) {
        if (active) error(true);
        return;
      }
      try {
        const res = await api<{
          me: Account;
          ratings: ServerRatings;
          sessionToken: string;
          hasTelegramWidget?: boolean;
        }>("telegram_login", { initData: tg.initData });
        if (active) {
          setHasWidget(Boolean(res.hasTelegramWidget));
          setAuth(res.me, res.ratings || {}, res.sessionToken || "");
        }
      } catch {
        if (active) error(true);
      }
    };

    const loadTgScriptAndLogin = () => {
      if (window.Telegram?.WebApp?.initData) return tgLogin();
      const script = document.createElement("script");
      script.src = "https://telegram.org/js/telegram-web-app.js?65";
      script.onload = () => tgLogin();
      script.onerror = () => active && error(true);
      document.head.appendChild(script);
    };

    api<{
      me: Account | null;
      ratings: ServerRatings;
      hasTelegramWidget?: boolean;
    }>("me")
      .then((res) => {
        if (!active) return;
        setHasWidget(Boolean(res.hasTelegramWidget));
        if (res.me) {
          setAuth(res.me, res.ratings || {});
          return;
        }
        if (isMiniApp()) loadTgScriptAndLogin();
      })
      .catch(() => {
        if (active && isMiniApp()) loadTgScriptAndLogin();
      });

    return () => {
      active = false;
    };
  }, [setAuth]);

  return {
    account,
    failed,
    ratings,
    hasTelegramWidget,
    setAuth,
    saveRating,
    logout,
  };
}

function TelegramWidget({
  onAuth,
}: {
  onAuth: (user: Record<string, unknown>) => void;
}) {
  const [ready, setReady] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const callback = useRef(onAuth);
  useEffect(() => { callback.current = onAuth; }, [onAuth]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    window.__wcOnTgAuth = (user) => callback.current(user);
    el.innerHTML = "";
    const s = document.createElement("script");
    s.async = true;
    s.src = "https://telegram.org/js/telegram-widget.js?22";
    s.setAttribute("data-telegram-login", "WCinemaBot");
    s.setAttribute("data-size", "large");
    s.setAttribute("data-radius", "12");
    s.setAttribute("data-onauth", "__wcOnTgAuth(user)");
    s.setAttribute("data-request-access", "write");
    function onWidgetMessage(event: MessageEvent) {
      if (event.origin !== "https://oauth.telegram.org" ||
          event.source !== el?.querySelector("iframe")?.contentWindow) return;
      try {
        const data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (data.event === "ready" || data.event === "resize") setReady(true);
      } catch {
        // Ignore unrelated iframe messages.
      }
    }
    window.addEventListener("message", onWidgetMessage);
    el.appendChild(s);
    return () => {
      window.removeEventListener("message", onWidgetMessage);
      delete window.__wcOnTgAuth;
      if (el) el.innerHTML = "";
    };
  }, []);
  return (
    <>
      <div className="tgWidget" ref={ref} style={ready ? undefined : { position: "absolute", visibility: "hidden", pointerEvents: "none" }} />
      {!ready && (
        <a className="tgBtn" href="https://t.me/WCinemaBot?startapp" target="_blank" rel="noopener noreferrer">
          {document.documentElement.lang === "en" ? "Open WCinema in Telegram" : "Открыть WCinema в Telegram"}
        </a>
      )}
    </>
  );
}

export function AuthPanel({
  t,
  hasTelegramWidget,
  onSuccess,
}: {
  t: Text;
  hasTelegramWidget: boolean;
  onSuccess: (user: Account, ratings: ServerRatings, token?: string) => void;
}) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [loginValue, setLoginValue] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const mini = isMiniApp();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    try {
      if (mode === "register") {
        const res = await api<{
          me: Account;
          ratings: ServerRatings;
          sessionToken: string;
        }>("register", {
          email: email.trim(),
          username: username.trim().replace(/^@+/, ""),
          password,
          name: name.trim(),
        });
        onSuccess(res.me, res.ratings || {}, res.sessionToken || "");
      } else {
        const res = await api<{
          me: Account;
          ratings: ServerRatings;
          sessionToken: string;
        }>("login_email", { login: loginValue.trim(), password });
        onSuccess(res.me, res.ratings || {}, res.sessionToken || "");
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : t("Ошибка входа", "Sign-in error"));
    } finally {
      setBusy(false);
    }
  }

  async function tgWidgetAuth(widgetUser: Record<string, unknown>) {
    setBusy(true);
    setMsg("");
    try {
      const res = await api<{
        me: Account;
        ratings: ServerRatings;
        sessionToken: string;
      }>("telegram_login", { widgetData: widgetUser });
      onSuccess(res.me, res.ratings || {}, res.sessionToken || "");
    } catch (err) {
      setMsg(err instanceof Error ? err.message : t("Ошибка Telegram", "Telegram error"));
    } finally {
      setBusy(false);
    }
  }

  async function tgMiniAppAuth() {
    const initData = window.Telegram?.WebApp?.initData;
    if (!initData) {
      setMsg(t("Открой WCinema внутри Telegram", "Open WCinema inside Telegram"));
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      const res = await api<{
        me: Account;
        ratings: ServerRatings;
        sessionToken: string;
      }>("telegram_login", { initData });
      onSuccess(res.me, res.ratings || {}, res.sessionToken || "");
    } catch (err) {
      setMsg(err instanceof Error ? err.message : t("Ошибка Telegram", "Telegram error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="authCard">
      <div className="authTabs" role="tablist">
        <button
          type="button"
          className={mode === "login" ? "on" : ""}
          onClick={() => {
            setMode("login");
            setMsg("");
          }}
        >
          {t("Вход", "Sign in")}
        </button>
        <button
          type="button"
          className={mode === "register" ? "on" : ""}
          onClick={() => {
            setMode("register");
            setMsg("");
          }}
        >
          {t("Регистрация", "Sign up")}
        </button>
      </div>
      <form className="authForm" onSubmit={submit}>
        {mode === "register" ? (
          <>
            <label className="authField">
              <span>{t("Email", "Email")}</span>
              <input
                type="email"
                required
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label className="authField">
              <span>{t("Логин (как в Telegram)", "Username (like Telegram)")}</span>
              <div className="usernameWrap">
                <b>@</b>
                <input
                  type="text"
                  required
                  minLength={3}
                  maxLength={32}
                  pattern="[A-Za-z0-9_]{3,32}"
                  autoComplete="username"
                  placeholder="my_cinema"
                  value={username}
                  onChange={(e) => setUsername(e.target.value.replace(/^@+/, ""))}
                />
              </div>
            </label>
            <label className="authField">
              <span>{t("Имя (необязательно)", "Name (optional)")}</span>
              <input
                type="text"
                maxLength={80}
                autoComplete="name"
                placeholder={t("Как тебя называть", "Display name")}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          </>
        ) : (
          <label className="authField">
            <span>{t("Email или @логин", "Email or @username")}</span>
            <input
              type="text"
              required
              autoComplete="username"
              placeholder="you@example.com / @my_cinema"
              value={loginValue}
              onChange={(e) => setLoginValue(e.target.value)}
            />
          </label>
        )}
        <label className="authField">
          <span>{t("Пароль", "Password")}</span>
          <input
            type="password"
            required
            minLength={mode === "register" ? 6 : 1}
            autoComplete={mode === "register" ? "new-password" : "current-password"}
            placeholder={mode === "register" ? t("Минимум 6 символов", "Min 6 characters") : "••••••"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <button className="primary" type="submit" disabled={busy}>
          {busy
            ? "…"
            : mode === "register"
              ? t("Создать аккаунт", "Create account")
              : t("Войти", "Sign in")}
        </button>
      </form>
      <div className="authDivider">
        <span>{t("или через Telegram", "or via Telegram")}</span>
      </div>
      {mini ? (
        <button
          type="button"
          className="tgBtn"
          disabled={busy}
          onClick={tgMiniAppAuth}
        >
          {t("Войти через Telegram", "Sign in with Telegram")}
        </button>
      ) : hasTelegramWidget ? (
        <TelegramWidget onAuth={tgWidgetAuth} />
      ) : (
        <a className="tgBtn" href="https://t.me/WCinemaBot?startapp">
          {t("Открыть в Telegram", "Open in Telegram")}
        </a>
      )}
      {msg && (
        <p className="authError" role="alert">
          {msg}
        </p>
      )}
    </div>
  );
}

export function LinkTelegram({
  t,
  hasTelegramWidget,
  onLinked,
}: {
  t: Text;
  hasTelegramWidget: boolean;
  onLinked: (user: Account, ratings: ServerRatings) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const mini = isMiniApp();

  async function linkPayload(body: object) {
    setBusy(true);
    setMsg("");
    try {
      const res = await api<{ me: Account; ratings: ServerRatings }>(
        "link_telegram",
        body,
      );
      onLinked(res.me, res.ratings || {});
    } catch (err) {
      setMsg(err instanceof Error ? err.message : t("Не удалось привязать", "Link failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="authLinkCard">
      <b>{t("Привязать Telegram", "Link Telegram")}</b>
      <small>
        {t(
          "Профиль полностью переключится на ваш Telegram (имя, @ник и фото), а все ваши оценки фильмам сохранятся.",
          "Your profile will switch to Telegram (name, @username, photo) while keeping all your ratings.",
        )}
      </small>
      {mini ? (
        <button
          type="button"
          className="tgBtn"
          disabled={busy}
          onClick={() => {
            const initData = window.Telegram?.WebApp?.initData;
            if (!initData)
              return setMsg(t("Открой WCinema в Telegram", "Open WCinema in Telegram"));
            linkPayload({ initData });
          }}
        >
          {busy ? "…" : t("Привязать текущий Telegram", "Link this Telegram")}
        </button>
      ) : hasTelegramWidget ? (
        <TelegramWidget onAuth={(widgetData) => linkPayload({ widgetData })} />
      ) : (
        <small>
          {t(
            "Чтобы привязать в браузере, добавь TELEGRAM_BOT_TOKEN на VPS — либо открой этот аккаунт в Mini App.",
            "To link from a browser, set TELEGRAM_BOT_TOKEN on the VPS.",
          )}
        </small>
      )}
      {msg && (
        <p className="authError" role="alert">
          {msg}
        </p>
      )}
    </div>
  );
}
function Portrait({ photo, name }: { photo?: string; name: string }) {
  const [broken, set] = useState(false);
  return photo && !broken ? (
    <img
      className="portrait"
      src={photo}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => set(true)}
    />
  ) : (
    <span className="portrait">
      {name
        .split(" ")
        .map((w) => w[0])
        .slice(0, 2)
        .join("")}
    </span>
  );
}
export function Author({ person }: { person: Person }) {
  const inner = (
    <>
      <Portrait key={person.photo} {...person} />
      <div>
        <b>{person.name}</b>
        {person.username && <small>@{person.username}</small>}
      </div>
    </>
  );
  if (!isGuestHandle(person.username, person.name)) {
    return (
      <button
        type="button"
        className="by userProfileLink"
        title={`Открыть профиль ${person.name}`}
        onClick={(e) => {
          e.stopPropagation();
          openUserProfile(person);
        }}
      >
        {inner}
      </button>
    );
  }
  return <div className="by">{inner}</div>;
}
export function Cast({ film, films, t, en, open }: Props & { film: Film }) {
  const [index, show] = useState<number | null>(null);
  const selected = index === null ? null : people[index];
  const other =
    index === null
      ? []
      : films.filter((f) => f[0] !== film[0] && credits[f[0]]?.includes(index));
  return (
    <div className="cast">
      <strong>{t("В ролях", "Cast")}</strong>
      <div className="faces">
        {credits[film[0]]?.map((i) => (
          <button
            key={i}
            aria-expanded={index === i}
            onClick={() => show(i === index ? null : i)}
          >
            <Portrait photo={people[i][2]} name={people[i][+en]} />
            {people[i][+en]}
          </button>
        ))}
      </div>
      {selected && (
        <div className="other">
          <b>{selected[+en]}</b>
          <p>
            {t("Известная роль", "Known for")} · {roles[index!][+en]} —{" "}
            {films[knownFor[index!]][1]}
          </p>
          <small>
            {t(
              "Известные работы в кино и сериалах",
              "Selected film and TV credits",
            )}{" "}
            · {other.length + 1}
          </small>
          {other.map((f) => (
            <FilmLink key={f[0]} f={f} open={open} />
          ))}
        </div>
      )}
    </div>
  );
}
function FilmLink({ f, open }: { f: Film; open: Props["open"] }) {
  return (
    <button className="filmLink" onClick={() => open(f)}>
      <ArtworkImage {...artwork(f)} alt="" />
      <span>
        {f[1]}
        <small>
          {f[2]} · {f[4]}
        </small>
      </span>
      ›
    </button>
  );
}
export function Publish({
  t,
  film,
  rating,
  done,
}: {
  t: Text;
  film: Film;
  rating?: number;
  done: () => void;
}) {
  const [busy, set] = useState(false),
    [error, msg] = useState("");
  return (
    <>
      <button
        type="button"
        className="publish"
        disabled={busy}
        onClick={async (e) => {
          const body = String(
            new FormData(e.currentTarget.form!).get("review"),
          ).trim();
          if (!body)
            return msg(t("Сначала напиши отзыв", "Write a review first"));
          set(true);
          try {
            await api("publish", { body, film: film[0], rating });
            done();
          } catch {
            set(false);
            msg(
              t(
                "Не удалось опубликовать. Открой приложение заново.",
                "Could not post. Reopen the app.",
              ),
            );
          }
        }}
      >
        {t("Опубликовать в общей ленте", "Post to community")}
      </button>
      <small>
        {t(
          "Все посетители увидят имя, доступные фото и ник, оценку и текст. Новый отзыв заменит предыдущий об этом фильме.",
          "All visitors can see your name, available photo and username, rating and text. This replaces your previous post for this title.",
        )}
      </small>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
export function Feed({
  films,
  t,
  en,
  open,
  account,
  local,
  onlyMine = false,
}: {
  account: Account | null;
  local: React.ReactNode;
  onlyMine?: boolean;
} & Props) {
  const [mode, choose] = useState(onlyMine ? 1 : 0),
    [posts, save] = useState<Post[]>([]),
    [more, next] = useState(false),
    [busy, set] = useState(false),
    [failed, error] = useState(false);
  const [titles, cache] = useState<Record<string, Film>>({});
  useEffect(() => {
    const missing = Array.from(new Set(posts.map((p) => p.film))).filter(
      (id) => /^[mt]/.test(id) && !films.some((f) => f[0] === id),
    );
    const ctl = new AbortController();
    Promise.all(
      missing.map(async (id) => {
        try {
          return asFilm(await lookup(id, en, ctl.signal), en);
        } catch {
          return null;
        }
      }),
    ).then((items) => {
      if (!ctl.signal.aborted)
        cache(Object.fromEntries(items.flatMap((f) => (f ? [[f[0], f]] : []))));
    });
    return () => ctl.abort();
  }, [posts, en]);
  async function load(before?: string, remove?: string) {
    set(true);
    error(false);
    try {
      const r = await api(remove ? "remove" : "feed", {
        mine: mode === 1,
        before,
        film: remove,
      });
      if (remove) window.dispatchEvent(new Event("wc-scores"));
      save((old) => (before ? [...old, ...r.posts] : r.posts));
      next(r.posts.length === 40);
    } catch {
      error(true);
    } finally {
      set(false);
    }
  }
  useEffect(() => {
    save([]);
    if (onlyMine && !account) return;
    if (mode !== 2) load();
  }, [mode, onlyMine, account?.id]);
  return (
    <div className="feed">
      <h2>
        {onlyMine
          ? t("Мои отзывы", "My reviews")
          : t("Лента отзывов", "Review feed")}
      </h2>
      {account && (
        <div className="chips">
          {(onlyMine
            ? [
                [t("Мои публикации", "My posts"), 1],
                [t("Личные", "Private"), 2],
              ]
            : [
                [t("Все", "Everyone"), 0],
                [t("Мои публикации", "My posts"), 1],
                [t("Личные", "Private"), 2],
              ]
          ).map(([s, idx]) => (
            <button
              disabled={busy}
              key={String(idx)}
              className={mode === idx ? "on" : ""}
              onClick={() => choose(Number(idx))}
            >
              {s}
            </button>
          ))}
        </div>
      )}
      {onlyMine && !account ? (
        <p>
          {t(
            "Войди в аккаунт, чтобы видеть свои отзывы и оценки.",
            "Sign in to view your reviews and ratings.",
          )}
        </p>
      ) : mode === 2 ? (
        local
      ) : (
        <>
          <button disabled={busy} onClick={() => load()}>
            {t("Обновить", "Refresh")}
          </button>
          {failed && (
            <p role="alert">
              {t(
                "Лента недоступна. Попробуй открыть приложение заново.",
                "Feed unavailable. Try reopening the app.",
              )}
            </p>
          )}
          {!posts.length && !busy && !failed && (
            <p>{t("Пока нет публикаций.", "No posts yet.")}</p>
          )}
          {posts.map((post) => {
            const f =
              films.find((x) => x[0] === post.film) || titles[post.film];
            return (
              <div className="review" key={post.updated_at + post.film}>
                <Author person={post.wc_profiles} />
                <small>
                  {new Date(post.updated_at).toLocaleString(
                    en ? "en-US" : "ru-RU",
                  )}{" "}
                  {post.rating ? " · ★ " + post.rating + "/10" : ""}
                </small>
                {f ? (
                  <FilmLink f={f} open={open} />
                ) : (
                  <small>TMDB · {post.film}</small>
                )}
                <p>{post.body}</p>
                {post.own && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (confirm(t("Удалить публикацию?", "Delete post?")))
                        load(undefined, post.film);
                    }}
                  >
                    {t("Удалить", "Delete")}
                  </button>
                )}
              </div>
            );
          })}
          {busy ? (
            <p>…</p>
          ) : (
            more && (
              <button onClick={() => load(posts.at(-1)?.updated_at)}>
                {t("Показать ещё", "Load more")}
              </button>
            )
          )}
        </>
      )}
    </div>
  );
}
