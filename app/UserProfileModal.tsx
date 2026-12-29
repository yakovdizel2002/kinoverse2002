"use client";

import { useEffect, useMemo, useState } from "react";
import { Star, X } from "lucide-react";
import type { Film } from "./data";
import { api } from "./community";

export type ProfileRef = {
  name: string;
  username?: string | null;
  photo?: string | null;
};

type FeedReview = {
  film: string;
  body?: string | null;
  rating?: number | null;
  updated_at: string;
  wc_profiles?: { name?: string; username?: string; photo?: string };
};

function cleanHandle(username?: string | null): string {
  return (username || "").trim().replace(/^@+/, "").toLowerCase();
}

export function UserProfileModal({
  films,
  open,
  t,
  en,
}: {
  films: readonly Film[];
  open: (film: Film) => void;
  t: (ru: string, en: string) => string;
  en: boolean;
}) {
  const [target, setTarget] = useState<ProfileRef | null>(null);
  const [posts, setPosts] = useState<FeedReview[]>([]);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision(x => x + 1);
    window.addEventListener("wc-reviews", refresh);
    return () => window.removeEventListener("wc-reviews", refresh);
  }, []);

  useEffect(() => {
    const onOpen = (ev: Event) => {
      const detail = (ev as CustomEvent<ProfileRef>).detail;
      if (!detail || (!detail.name && !detail.username)) return;
      setTarget(detail);
    };
    window.addEventListener("wc-open-profile", onOpen);
    return () => window.removeEventListener("wc-open-profile", onOpen);
  }, []);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTarget(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [target]);

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setLoading(true);
    setPosts([]);
    const wantedHandle = cleanHandle(target.username);
    const wantedName = (target.name || "").trim().toLowerCase();

    api<{ posts?: FeedReview[] }>("feed", { mine: false, username: wantedHandle || undefined })
      .then((res) => {
        if (cancelled) return;
        const rows = Array.isArray(res.posts) ? res.posts : [];
        const matched = rows.filter((row) => {
          const rh = cleanHandle(row.wc_profiles?.username);
          const rn = (row.wc_profiles?.name || "").trim().toLowerCase();
          if (wantedHandle && rh) return rh === wantedHandle;
          return Boolean(wantedName && rn === wantedName);
        });
        matched.sort(
          (a, b) =>
            new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
        );
        setPosts(matched);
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
  }, [target, revision]);

  const stats = useMemo(() => {
    const rated = posts.filter((p) => typeof p.rating === "number" && p.rating > 0);
    const avg = rated.length
      ? (rated.reduce((sum, p) => sum + Number(p.rating || 0), 0) / rated.length).toFixed(1)
      : null;
    const reviewsCount = posts.filter((p) => (p.body || "").trim().length > 0).length;
    return { ratedCount: rated.length, reviewsCount, avg };
  }, [posts]);

  if (!target) return null;

  const displayHandle = cleanHandle(target.username);
  const avatarPhoto = target.photo || posts[0]?.wc_profiles?.photo || "";
  const initial = (target.name || displayHandle || "?").trim().charAt(0).toUpperCase();

  return (
    <div
      className="wcProfileBackdrop"
      role="dialog"
      aria-modal="true"
      aria-label={target.name || displayHandle}
      onClick={(e) => {
        if (e.target === e.currentTarget) setTarget(null);
      }}
    >
      <div className="wcProfileCard">
        <button
          type="button"
          className="wcProfileClose"
          aria-label={t("Закрыть", "Close")}
          onClick={() => setTarget(null)}
        >
          <X size={18} />
        </button>

        <div className="wcProfileHead">
          {avatarPhoto ? (
            <img src={avatarPhoto} alt={target.name} className="wcProfileAvatar" />
          ) : (
            <div className="wcProfileAvatar wcProfileInitial">{initial}</div>
          )}
          <div className="wcProfileMeta">
            <h3>{target.name || t("Зритель", "Viewer")}</h3>
            {displayHandle && <span>@{displayHandle}</span>}
          </div>
        </div>

        <div className="wcProfileStats">
          <div>
            <strong>{stats.reviewsCount}</strong>
            <small>{t("Рецензий", "Reviews")}</small>
          </div>
          <div>
            <strong>{stats.ratedCount}</strong>
            <small>{t("Оценок", "Ratings")}</small>
          </div>
          <div>
            <strong>{stats.avg ? `★ ${stats.avg}` : "—"}</strong>
            <small>{t("Средняя", "Average")}</small>
          </div>
        </div>

        <div className="wcProfileList">
          {loading ? (
            <p className="wcProfileEmpty">{t("Загрузка профиля…", "Loading profile…")}</p>
          ) : posts.length === 0 ? (
            <p className="wcProfileEmpty">
              {t(
                "У этого зрителя пока нет опубликованных отзывов и оценок.",
                "This viewer has no published reviews or ratings yet.",
              )}
            </p>
          ) : (
            posts.map((p, i) => {
              const film = films.find((f) => f[0] === p.film);
              return (
                <div className="wcProfileItem" key={`${p.film}-${p.updated_at}-${i}`}>
                  <div className="wcProfileItemTop">
                    <button
                      type="button"
                      className="wcProfileFilmBtn"
                      disabled={!film}
                      onClick={() => {
                        if (!film) return;
                        setTarget(null);
                        open(film);
                      }}
                    >
                      {film ? film[1] : `TMDB ${p.film}`}
                    </button>
                    {p.rating ? (
                      <span className="wcProfileScore">
                        <Star size={12} fill="currentColor" /> {p.rating}/10
                      </span>
                    ) : null}
                  </div>
                  {(p.body || "").trim() && <p>{p.body}</p>}
                  <small>
                    {new Date(p.updated_at).toLocaleString(en ? "en-US" : "ru-RU")}
                  </small>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
