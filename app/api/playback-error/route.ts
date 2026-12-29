import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { adminAllowed } from "../adminAuth";

type FailEntry = {
  id: string;
  title: string;
  original: string;
  year: string;
  serial: boolean;
  count: number;
  lastReason: string;
  firstSeen: string;
  lastSeen: string;
};

const LOG_FILE = path.join(process.env.HOME || "/opt/wcinema/home", "playback-errors.json");
const MAX_ITEMS = 500;
let writes: Promise<unknown> = Promise.resolve();
const lastWrite = new Map<string, number>();

function serialized<T>(job: () => Promise<T>): Promise<T> {
  const result = writes.then(job, job);
  writes = result.catch(() => undefined);
  return result;
}

async function readLog(): Promise<Record<string, FailEntry>> {
  try {
    const raw = await fs.readFile(LOG_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

async function writeLog(data: Record<string, FailEntry>) {
  const entries = Object.values(data);
  if (entries.length > MAX_ITEMS) {
    entries.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
    const trimmed: Record<string, FailEntry> = {};
    for (const item of entries.slice(0, MAX_ITEMS)) trimmed[item.id] = item;
    data = trimmed;
  }
  const tmp = LOG_FILE + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    await fs.rename(tmp, LOG_FILE);
  } finally { await fs.unlink(tmp).catch(() => undefined); }
}

function clean(value: unknown, max: number) {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

export async function GET(request: Request) {
  if (!await adminAllowed(request)) return Response.json({ detail: "Доступ закрыт" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  const data = await readLog();
  const items = Object.values(data).sort(
    (a, b) => b.count - a.count || b.lastSeen.localeCompare(a.lastSeen),
  );
  return Response.json(
    { total: items.length, items },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  try {
    const reader = request.body?.getReader();
    if (!reader) return Response.json({ error: "Missing body" }, { status: 400 });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 16384) { await reader.cancel(); return Response.json({ error: "Payload too large" }, { status: 413 }); }
      chunks.push(value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    const id = clean(body?.id, 40);
    if (!id || !/^(?:[mt][1-9]\d{0,8}|\d{7,9})$/.test(id)) {
      return Response.json({ error: "Invalid id" }, { status: 400 });
    }
    return await serialized(async () => {
      const stamp = Date.now();
      if (stamp - (lastWrite.get(id) || 0) < 1000) return Response.json({ error: "Too many reports" }, { status: 429 });
      if (lastWrite.size >= MAX_ITEMS) lastWrite.delete(lastWrite.keys().next().value!);
      lastWrite.set(id, stamp);
      const now = new Date(stamp).toISOString();
      const data = await readLog();
      const prev = data[id];
      data[id] = {
      id,
      title: clean(body?.title, 160) || prev?.title || "",
      original: clean(body?.original, 160) || prev?.original || "",
      year: clean(body?.year, 10) || prev?.year || "",
      serial: Boolean(body?.serial),
      count: (prev?.count || 0) + 1,
      lastReason: clean(body?.reason, 160) || "all_sources_failed",
      firstSeen: prev?.firstSeen || now,
      lastSeen: now,
    };
      await writeLog(data);
      return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    });
  } catch (error) {
    if (error instanceof SyntaxError) return Response.json({ error: "Bad payload" }, { status: 400 });
    console.error("Playback error storage unavailable", error instanceof Error ? error.name : "unknown");
    return Response.json({ error: "Storage unavailable" }, { status: 503 });
  }
}
