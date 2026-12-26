export const FRONT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export type FrontHit = { url: string; title: string; year: string };

export function normalize(value: string) {
  return value.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();
}

export function baseTitle(value: string) {
  return value
    .replace(/\s*[\[(][^\])]*[\])]\s*/g, " ")
    .replace(/\s+\d+\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function editDistanceAtMostOne(a: string, b: string) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}

export function tokenScore(query: string, candidate: string) {
  const q = normalize(query);
  const c = normalize(candidate);
  if (!q || !c) return 0;
  if (q === c) return 1;
  const qTokens = q.split(" ").filter(Boolean);
  const cTokens = c.split(" ").filter(Boolean);
  if (!qTokens.length || !cTokens.length) return 0;
  let matched = 0;
  for (const token of qTokens) {
    if (cTokens.some(other => token.length >= 4 ? editDistanceAtMostOne(token, other) : token === other)) matched++;
  }
  const coverage = matched / Math.max(qTokens.length, cTokens.length);
  if (qTokens.every(token => cTokens.some(other => token.length >= 4 ? editDistanceAtMostOne(token, other) : token === other))) {
    return Math.max(coverage, 0.85);
  }
  if (c.includes(q) || q.includes(c)) return Math.max(coverage, 0.65);
  return coverage;
}

export function pickFrontHit(
  hits: FrontHit[],
  title: string,
  original: string,
  year: string,
): FrontHit | null {
  const wanted = [title, baseTitle(title), original, baseTitle(original)].filter(Boolean);
  const targetYear = Number(year) || 0;
  let best: { hit: FrontHit; score: number } | null = null;
  for (const hit of hits) {
    if (!hit.url) continue;
    const clean = hit.title.replace(/\s*\((?:19|20)\d{2}[^)]*\)\s*$/, "").trim();
    const candidates = [hit.title, clean, baseTitle(clean)].filter(Boolean);
    let sim = 0;
    for (const w of wanted) for (const c of candidates) sim = Math.max(sim, tokenScore(w, c));
    if (sim < 0.75) continue;
    const hitYear = Number(hit.year) || 0;
    if (hitYear && targetYear && Math.abs(hitYear - targetYear) > 1) continue;
    let score = sim * 10;
    if (hitYear && targetYear) score += hitYear === targetYear ? 5 : -2;
    if (!best || score > best.score) best = { hit, score };
  }
  return best ? best.hit : null;
}

// Many Russian mirrors embed the same datavex player; the id is what matters.
export function extractDatavexId(html: string) {
  const match =
    html.match(/api\.(?:datavex|zenithjs)\.ws\/embed\/movie\/(\d+)/) ||
    html.match(/data-url="\/\/api\.datavex\.ws\/embed\/movie\/(\d+)/) ||
    html.match(/\/embed\/movie\/(\d+)/);
  return match ? match[1] : "";
}
