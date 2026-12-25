import { promises as fs } from "node:fs";
import path from "node:path";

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

async function readLog(): Promise<Record<string, FailEntry>> {
  try {
    const raw = await fs.readFile(LOG_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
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
  const tmp = LOG_FILE + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
  await fs.rename(tmp, LOG_FILE);
}

function clean(value: unknown, max: number) {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

export async function GET() {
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
    const body = (await request.json()) as Record<string, unknown>;
    const id = clean(body?.id, 40);
    if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) {
      return Response.json({ error: "Invalid id" }, { status: 400 });
    }
    const now = new Date().toISOString();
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
  } catch {
    return Response.json({ error: "Bad payload" }, { status: 400 });
  }
}
