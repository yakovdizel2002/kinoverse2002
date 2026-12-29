"use client";
import { useState } from "react";
import { getSessionToken, type Account } from "./community";

export default function AvatarUpload({
  onSaved,
}: {
  onSaved: (user: Account) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <div className="avatarUpload">
      <label>
        Загрузить аватар
        <input
          aria-label="Загрузить аватар"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          disabled={busy}
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            if (file.size > 2 * 1024 * 1024) {
              setMessage("Максимальный размер — 2 МБ");
              return;
            }
            if (
              !["image/jpeg", "image/png", "image/webp"].includes(file.type)
            ) {
              setMessage("Выбери JPEG, PNG или WebP");
              return;
            }
            setBusy(true);
            setMessage("");
            try {
              const response = await fetch("/player-api/api/party/avatar", {
                method: "POST",
                headers: {
                  "Content-Type": file.type,
                  Authorization: "Bearer " + getSessionToken(),
                },
                body: file,
              });
              const result = await response.json();
              if (!response.ok)
                throw new Error(result.detail || "Не удалось загрузить фото");
              onSaved(result.me);
              setMessage("Аватар обновлён");
            } catch (error) {
              setMessage(
                error instanceof Error
                  ? error.message
                  : "Не удалось загрузить фото",
              );
            } finally {
              setBusy(false);
            }
          }}
        />
      </label>
      <small>JPEG, PNG или WebP до 2 МБ</small>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
