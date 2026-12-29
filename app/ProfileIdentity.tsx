"use client";

import { useState } from "react";
import type { Account } from "./community";

export function ProfileAvatar({ account }: { account: Account }) {
  return <AvatarImage key={account.photo || "initials"} account={account} />;
}

function AvatarImage({ account }: { account: Account }) {
  const [failed, setFailed] = useState(false);
  const initial = (account.name || account.username || "?")
    .trim()
    .charAt(0)
    .toUpperCase();
  return account.photo && !failed ? (
    <img
      className="profileAvatar"
      src={account.photo}
      width={56}
      height={56}
      alt=""
      decoding="async"
      onError={() => setFailed(true)}
    />
  ) : (
    <span className="profileAvatar profileAvatarInitial" aria-hidden="true">
      {initial}
    </span>
  );
}

export function ProfileNames({ account }: { account: Account }) {
  const username = account.username?.replace(/^@+/, "");
  const name = account.name?.trim();
  const same = name?.toLowerCase() === username?.toLowerCase();
  return (
    <span className="profileNames">
      <strong>
        {same && username
          ? "@" + username
          : name || (username ? "@" + username : "Профиль")}
      </strong>
      {username && !same && <small>@{username}</small>}
    </span>
  );
}

export default function ProfileIdentity({ account }: { account: Account }) {
  return (
    <span className="profileIdentity">
      <ProfileAvatar account={account} />
      <ProfileNames account={account} />
    </span>
  );
}
