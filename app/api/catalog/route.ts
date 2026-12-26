import { remote } from "../transport";
import { upstream } from "../../endpoints";

type Entry = { body: string; expires: number };
const cache = new Map<string, Entry>();
const pending = new Map<string, Promise<Response>>();

async function load(key: string, ttl: number) {
  try {
    const response = await remote(upstream + "?" + key, {
      headers: { Accept: "application/json" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok)
      return Response.json(
        {},
        { status: response.status >= 400 ? response.status : 502 },
      );
    const data = (await response.json()) as Record<string, unknown>;
    if (
      !data ||
      data.error ||
      !(Array.isArray(data.items) || "overview" in data || "id" in data)
    )
      return Response.json({}, { status: 502 });
    const body = JSON.stringify(data);
    if (body.length <= 64000) {
      if (cache.size >= 300) cache.delete(cache.keys().next().value!);
      cache.set(key, { body, expires: Date.now() + ttl });
    }
    return result(body, "MISS");
  } catch {
    return Response.json({}, { status: 502 });
  }
}
function result(body: string, state: string) {
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Catalog-Cache": state,
    },
  });
}
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const lang = p.get("lang") || "ru",
    id = p.get("id"),
    person = p.get("person"),
    q = p.get("q")?.trim() || "",
    page = Number(p.get("page") || 1);
  if (
    !["ru", "en"].includes(lang) ||
    (id && !/^(?:[mt][1-9]\d{0,8}|\d{7,9})$/.test(id)) ||
    (person && !/^[1-9]\d{0,8}$/.test(person)) ||
    q.length > 100 ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > 500
  )
    return Response.json({}, { status: 400 });
  const params = new URLSearchParams({ lang });
  if (person) params.set("person", person);
  else if (id) params.set("id", id);
  else {
    params.set("page", String(page));
    params.set("q", q);
  }
  const key = params.toString(),
    hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return result(hit.body, "HIT");
  if (hit && Date.now() - hit.expires < 300000) {
    if (!pending.has(key)) {
      const refresh = load(key, id || person ? 3600000 : q ? 60000 : 600000);
      pending.set(key, refresh);
      void refresh.finally(() => pending.delete(key));
    }
    return result(hit.body, "STALE");
  }
  cache.delete(key);
  const existing = pending.get(key);
  if (existing) return (await existing).clone();
  const request = load(key, id || person ? 3600000 : q ? 60000 : 600000);
  pending.set(key, request);
  try {
    return (await request).clone();
  } finally {
    pending.delete(key);
  }
}
