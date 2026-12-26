const tv = /^t([1-9]\d{0,8})$/;
const bot = "https://t.me/WCinemaBot";

export const followIds = new Set(
  (process.env.NEXT_PUBLIC_SERIES_FOLLOW_IDS || "").split(",").map(x => x.trim())
    .filter(x => /^[1-9]\d{0,8}$/.test(x)).map(x => "t" + x),
);
export function followLink(id: string) {
  const match = tv.exec(id);
  return match && followIds.has(id) ? `${bot}?start=follow_${match[1]}` : null;
}
export function episodeLinkTarget(search: string, hash = "") {
  const name = "tgWebAppStartParam";
  const a = new URLSearchParams(search).get(name);
  const b = new URLSearchParams(hash.replace(/^#/, "")).get(name);
  const match = /^series_(t[1-9]\d{0,8})$/.exec(a || b || "");
  return match ? match[1] : null;
}
