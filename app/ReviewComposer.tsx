"use client";
import { useState } from "react";
import { api, notifyReviews } from "./community";

type Previous = { body: string; rating?: number; updated_at: string };
export default function ReviewComposer({
  film,
  initial,
  rating,
  onPublished,
  en = false,
}: {
  film: string;
  initial?: string;
  rating?: number;
  onPublished: () => Promise<void>;
  en?: boolean;
}) {
  const [draft, setDraft] = useState(initial || "");
  const [previous, setPrevious] = useState<Previous | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function publish(replace = false) {
    setBusy(true);
    setError("");
    try {
      const result = await api<{
        ok?: boolean;
        conflict?: boolean;
        previous?: Previous;
      }>("publish", {
        film,
        body: draft.trim(),
        rating: rating || null,
        expectedPrevious: replace ? previous?.updated_at : null,
      });
      if (result.conflict && result.previous) {
        setPrevious(result.previous);
        return;
      }
      setPrevious(null);
      notifyReviews();
      await onPublished();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось опубликовать");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="reviewComposer"
      onSubmit={(e) => {
        e.preventDefault();
        if (!previous) void publish();
      }}
    >
      <textarea
        name="review"
        aria-label={en ? "My review" : "Моя рецензия"}
        maxLength={3000}
        placeholder={en ? "My review" : "Моя рецензия"}
        value={draft}
        disabled={busy}
        onChange={(e) => {
          setDraft(e.target.value);
          setPrevious(null);
        }}
      />
      {!previous ? (
        <>
          <button className="primary" disabled={busy || !draft.trim()}>
            {busy ? "…" : en ? "Publish" : "Опубликовать"}
          </button>
          <small>
            {en ? "Leave a film review" : "Оставить рецензию на фильм"}
          </small>
        </>
      ) : (
        <section
          className="reviewReplace"
          aria-label={en ? "Previous review" : "Прошлая рецензия"}
        >
          <strong>
            {en
              ? "You have already reviewed this film"
              : "Ты уже оставил рецензию на этот фильм"}
          </strong>
          <blockquote>{previous.body}</blockquote>
          <button
            className="primary"
            type="button"
            disabled={busy}
            onClick={() => void publish(true)}
          >
            {en ? "Replace" : "Заменить"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setDraft(previous.body);
              setPrevious(null);
            }}
          >
            {en ? "Keep" : "Оставить"}
          </button>
        </section>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
