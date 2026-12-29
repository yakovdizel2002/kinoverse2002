"use client";
import { useRef, useState } from "react";
import { Camera } from "lucide-react";
import { getSessionToken, notifyReviews, type Account } from "./community";
import { ProfileAvatar, ProfileNames } from "./ProfileIdentity";

export default function AvatarUpload({
  onSaved,
  account,
  en = false,
}: {
  onSaved: (user: Account) => void;
  account: Account;
  en?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="avatarUpload">
      <div className="profileIdentity">
        <button
          type="button"
          className="avatarPicker"
          disabled={busy}
          aria-label={en ? "Choose an avatar file" : "Выбрать файл аватара"}
          title={
            en
              ? "Choose a file · JPEG, PNG or WebP up to 2 MB"
              : "Выбрать файл · JPEG, PNG или WebP до 2 МБ"
          }
          aria-busy={busy}
          onClick={() => input.current?.click()}
        >
          <ProfileAvatar account={account} />
          <span className="avatarPickerHint" aria-hidden="true">
            {busy ? "…" : en ? "Choose file" : "Выбрать файл"}
          </span>
          <span className="avatarPickerCamera" aria-hidden="true">
            <Camera size={12} />
          </span>
        </button>
        <ProfileNames account={account} />
      </div>
      <input
        ref={input}
        hidden
        aria-label={en ? "Avatar file" : "Файл аватара"}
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
          if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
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
            notifyReviews();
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
      {message && <p role="status">{message}</p>}
    </div>
  );
}
