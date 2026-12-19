import { lookup, asFilm } from "./tmdb";
import { roles, knownFor } from "./cast";
import { useEffect, useState } from "react";
import { Film, art } from "./data";
import { credits, people } from "./cast";
type Person = { name: string; username?: string; photo?: string };
type Account = Person & { id: number };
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
    Telegram?: { WebApp: { initData: string; ready: () => void } };
  }
}
async function api(
  action: string,
  params: object = {},
): Promise<{ me: Account; posts: Post[] }> {
  const res = await fetch(
    "https://syxsczmizpmmafcbxhzu.supabase.co/functions/v1/wc-community",
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...params,
        action,
        initData: window.Telegram?.WebApp.initData,
      }),
    },
  );
  if (!res.ok) throw Error();
  return res.json();
}
export function useAccount() {
  const [account, set] = useState<Account | null>(null),
    [failed, error] = useState(false);
  useEffect(() => {
    if (
      !location.hash.includes("tgWebAppData") &&
      !window.Telegram?.WebApp.initData
    )
      return;
    const login = () => {
      const tg = window.Telegram?.WebApp;
      tg?.ready();
      if (tg?.initData)
        api("login")
          .then((r) => set(r.me))
          .catch(() => error(true));
      else error(true);
    };
    if (window.Telegram?.WebApp) return login();
    const script = document.createElement("script");
    script.src = "https://telegram.org/js/telegram-web-app.js?65";
    script.onload = login;
    script.onerror = () => error(true);
    document.head.appendChild(script);
  }, []);
  return { account, failed };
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
  return (
    <div className="by">
      <Portrait key={person.photo} {...person} />
      <div>
        <b>{person.name}</b>
        {person.username && <small>@{person.username}</small>}
      </div>
    </div>
  );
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
      <img src={art(f)} alt="" />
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
}: { account: Account | null; local: React.ReactNode } & Props) {
  const [mode, choose] = useState(0),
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
    if (mode !== 2) load();
  }, [mode]);
  return (
    <div className="feed">
      <h2>{t("Лента отзывов", "Review feed")}</h2>
      {account && (
        <div className="chips">
          {[
            t("Все", "Everyone"),
            t("Мои публикации", "My posts"),
            t("Личные", "Private"),
          ].map((s, i) => (
            <button
              disabled={busy}
              key={i}
              className={mode === i ? "on" : ""}
              onClick={() => choose(i)}
            >
              {s}
            </button>
          ))}
        </div>
      )}
      {mode === 2 ? (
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
