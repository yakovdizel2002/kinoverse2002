"use client";

import { useEffect, useRef, useState } from "react";
import { Smile } from "lucide-react";

export const APPLE_EMOJIS = [
  "😂", "🤣", "😭", "🔥", "😱", "🍿",
  "💀", "❤️", "😍", "🤯", "😎", "👏",
  "👀", "🫠", "🤡", "👍", "👎", "💩",
  "🎬", "⭐", "💯", "😴", "🤤", "🤝",
  "🥳", "🥺", "😡", "🫣", "✨", "🙌",
];

function emojiToCodepoint(emoji: string): string {
  const codepoints: string[] = [];
  for (const ch of emoji) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && cp !== 0xfe0f) {
      codepoints.push(cp.toString(16));
    }
  }
  return codepoints.join("-");
}

export function AppleEmojiIcon({
  emoji,
  size = 22,
}: {
  emoji: string;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className="appleEmojiFallback" style={{ fontSize: size - 2 }}>
        {emoji}
      </span>
    );
  }
  const src = `https://cdn.jsdelivr.net/npm/emoji-datasource-apple@15.1.2/img/apple/64/${emojiToCodepoint(emoji)}.png`;
  return (
    <img
      src={src}
      alt={emoji}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

export function EmojiPicker({
  onPick,
  label = "Смайлики",
  up = true,
}: {
  onPick: (emoji: string) => void;
  label?: string;
  up?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="emojiWrap" ref={wrapRef}>
      <button
        type="button"
        className={"emojiBtn" + (open ? " open" : "")}
        onClick={() => setOpen((v) => !v)}
        aria-label={label}
        aria-expanded={open}
        title={label}
      >
        <Smile size={16} />
      </button>
      {open && (
        <div
          className={"emojiPopover" + (up ? " up" : "")}
          role="dialog"
          aria-label={label}
        >
          <div className="emojiGrid">
            {APPLE_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="emojiItem"
                aria-label={emoji}
                onClick={() => {
                  onPick(emoji);
                  setOpen(false);
                }}
              >
                <AppleEmojiIcon emoji={emoji} size={24} />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function openUserProfile(person: {
  name: string;
  username?: string | null;
  photo?: string | null;
}) {
  if (typeof window === "undefined") return;
  const clean = (person.username || "").trim().replace(/^@+/, "");
  if (clean.toLowerCase() === "guest" && !person.name) return;
  window.dispatchEvent(
    new CustomEvent("wc-open-profile", {
      detail: {
        name: person.name,
        username: clean || null,
        photo: person.photo || null,
      },
    }),
  );
}

export function isGuestHandle(username?: string | null, name?: string): boolean {
  const clean = (username || "").trim().replace(/^@+/, "").toLowerCase();
  if (clean === "guest") return true;
  if (!clean && (!name || name === "Гость" || name === "Guest")) return true;
  return false;
}

export function UserHandleLink({
  name,
  username,
  photo,
  className = "",
  showAt = false,
}: {
  name: string;
  username?: string | null;
  photo?: string | null;
  className?: string;
  showAt?: boolean;
}) {
  const clean = username?.trim().replace(/^@+/, "") || "";
  const content = showAt ? (clean ? `@${clean}` : name) : name;

  if (isGuestHandle(username, name)) {
    return (
      <b className={className}>
        {content}
        {!showAt && clean && clean.toLowerCase() !== "guest" ? (
          <small>@{clean}</small>
        ) : null}
      </b>
    );
  }

  return (
    <button
      type="button"
      className={`userProfileLink ${className}`.trim()}
      title={`Открыть профиль ${name}`}
      onClick={(e) => {
        e.stopPropagation();
        openUserProfile({ name, username: clean || null, photo });
      }}
    >
      <b>
        {content}
        {!showAt && clean ? <small>@{clean}</small> : null}
      </b>
    </button>
  );
}
