#!/usr/bin/env node
// Read-only resolver audit. Never downloads playlists, segments or video files.
import { build } from "esbuild";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const { values } = parseArgs({ options: {
  snapshot: { type: "string", default: process.cwd() },
  output: { type: "string", default: "/root/wcinema-playback-audit" },
  manifest: { type: "boolean", default: false },
  limit: { type: "string", default: "0" },
}});
const root = await fs.realpath(values.snapshot);
const output = path.resolve(values.output);
const limit = Number(values.limit);
if (!Number.isSafeInteger(limit) || limit < 0) throw Error("Invalid limit");
const bundle = await build({ stdin: { resolveDir: root, loader: "tsx", contents: `
  import {films} from './app/data';
  import {extra} from './app/cast';
  import {collection,aliases} from './app/library';
  import {asFilm} from './app/catalog';
  import titles from './app/ruTitles.json';
  import featured from './app/featuredGenres.json';
  import {titleCategory} from './app/catalogMetadata';
  export * from './app/playbackCatalog';
  export const cards=[...films,...extra[0]].map(f=>{
    const x=featured[f[0]];
    if(!x) return f;
    const copy=[...f]; copy[3]=titleCategory(x.id.startsWith('t'),x.ids,x.language,x.country);return copy;
  }).concat(collection(false),titles.map(x=>asFilm(x.ru,false)));
  export {aliases};
` }, bundle: true, platform: "node", format: "cjs", write: false,
  external: ["react", "react/jsx-runtime"], define: { "process.env.NEXT_PUBLIC_STANDALONE": '"0"' },
});
const mod = { exports: {} };
new Function("module", "exports", "require", bundle.outputFiles[0].text)(mod, mod.exports, createRequire(path.join(root, "package.json")));
const api = mod.exports;
const cards = [...new Map(api.cards.map(f => [api.aliases[f[0]] || f[0], f])).values()];
const fingerprint = createHash("sha256").update("all-resolvers-v2\n" + bundle.outputFiles[0].text).digest("hex");
await fs.mkdir(output, { recursive: true, mode: 0o700 });
const lock = await fs.open(path.join(output, "running.lock"), "wx", 0o600);
await lock.writeFile(String(process.pid));
try {
  const manifest = { snapshot: root, fingerprint, total: cards.length, cards: cards.map(f => ({ id: f[0], title: f[1], year: f[2], serial: api.isSeries(f) })) };
  const manifestPath = path.join(output, "manifest.json");
  try {
    const previous = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    if (previous.fingerprint !== fingerprint) throw Error("Snapshot changed; use a new output directory");
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ snapshot: root, total: cards.length, fingerprint, output }));
  if (!values.manifest) await run(cards, manifest);
} finally {
  await lock.close(); await fs.unlink(path.join(output, "running.lock"));
}

async function run(cards, manifest) {
  const resultsPath = path.join(output, "results.jsonl");
  const results = new Map();
  try {
    for (const line of (await fs.readFile(resultsPath, "utf8")).split("\n").filter(Boolean)) {
      const item = JSON.parse(line); results.set(item.id, item);
    }
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  let stopping = false, nextRequest = 0, attempted = 0;
  const shutdown = new AbortController();
  const stop = () => { stopping = true; shutdown.abort(); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input), "http://127.0.0.1:3000");
    if (/\.(?:m3u8|mp4|m4s|ts|mp3|aac)(?:$|[?#])/i.test(url.href)) throw Error("Media download excluded from audit");
    await delay(Math.max(0, nextRequest - Date.now()), undefined, { signal: shutdown.signal });
    options.signal?.throwIfAborted();
    nextRequest = Date.now() + 1000;
    const response = await nativeFetch(url, { ...options, signal: AbortSignal.any([shutdown.signal, options.signal || new AbortController().signal, AbortSignal.timeout(20000)]) });
    if ([429, 502, 503, 504].includes(response.status)) {
      const retry = Number(response.headers.get("retry-after"));
      nextRequest = Date.now() + Math.min(120000, Math.max(10000, Number.isFinite(retry) ? retry * 1000 : 0));
    }
    return response;
  };
  try {
    const health = await nativeFetch("http://127.0.0.1:8000/health", { signal: AbortSignal.timeout(3000) });
    if (!health.ok) throw Error("Player health check failed");
    for (const film of cards) {
      if (stopping || (limit && attempted >= limit)) break;
      if (results.has(film[0])) continue;
      const start = Date.now(), attempts = [];
      const query = new URLSearchParams({ title: film[1], original: film[8] || "", year: String(film[2] || 0), serial: String(api.isSeries(film)) });
      let catalog = "unknown";
      try {
        const r = await fetch("http://127.0.0.1:8000/api/title?" + query);
        catalog = r.ok ? "available" : "HTTP " + r.status;
        await r.body?.cancel();
      } catch { catalog = "timeout_or_network"; }
      let source = "";
      const candidates = [...api.directStreamSources(film[0]), ...api.liveDirectSources(film)];
      for (const candidate of candidates) {
        if (stopping) break;
        try {
          const playlist = await api.resolveDirectPlaylist(candidate, AbortSignal.timeout(25000));
          if (!/^https?:\/\//.test(playlist.url || "")) throw Error("Invalid resolver URL");
          const resolvedSource = candidate.resolver || candidate.source;
          source ||= resolvedSource;
          attempts.push({ source: resolvedSource, status: "resolved_metadata" });
        } catch (e) {
          // Never retain resolver messages: they can contain signed URLs/tokens.
          const status = /HTTP\s+(\d{3})/.exec(String(e.message))?.[1];
          attempts.push({ source: candidate.resolver || candidate.source, status: status ? "HTTP " + status : "unresolved_or_timeout" });
        }
      }
      if (stopping) break; // A partial card is retried on resume.
      const item = { id: film[0], title: film[1], year: film[2], serial: api.isSeries(film),
        status: source ? "resolved_metadata" : "needs_playback_check", source, catalog, attempts,
        durationMs: Date.now() - start, checkedAt: new Date().toISOString() };
      await fs.appendFile(resultsPath, JSON.stringify(item) + "\n", { mode: 0o600 });
      results.set(item.id, item); attempted++;
      // JSONL is checkpointed per card; avoid rewriting a growing CSV thousands of times.
      if (attempted === 1 || attempted % 25 === 0) await report(manifest, results);
      console.log(`${results.size}/${cards.length} ${item.id} ${item.status}`);
    }
    await report(manifest, results);
  } finally { globalThis.fetch = nativeFetch; }
}

async function report(manifest, results) {
  const rows = [...results.values()];
  const unresolved = rows.filter(x => x.status !== "resolved_metadata");
  const sources = {};
  for (const row of rows) for (const attempt of row.attempts) {
    const entry = sources[attempt.source] ||= { checked: 0, resolved: 0, errors: {} };
    entry.checked++;
    if (attempt.status === "resolved_metadata") entry.resolved++;
    else entry.errors[attempt.status] = (entry.errors[attempt.status] || 0) + 1;
  }
  const summary = { snapshot: manifest.snapshot, fingerprint: manifest.fingerprint,
    total: manifest.total, checked: rows.length, remaining: manifest.total - rows.length,
    metadataResolved: rows.length - unresolved.length, needsPlaybackCheck: unresolved.length, sources,
    limitation: "Resolver metadata only. No media downloaded; no browser decoding, CDN access, CORS or every episode verified. Unresolved is not proof of unavailable video." };
  const csv = value => '"' + String(value).replaceAll('"', '""') + '"';
  const files = {
    "summary.json": JSON.stringify(summary, null, 2),
    "needs-check.csv": ["id,title,year,catalog,status", ...unresolved.map(x => [x.id,x.title,x.year,x.catalog,x.status].map(csv).join(","))].join("\n") + "\n",
    "source-errors.csv": ["id,title,year,source,status", ...rows.flatMap(x => x.attempts.filter(a => a.status !== "resolved_metadata").map(a => [x.id,x.title,x.year,a.source,a.status].map(csv).join(",")))].join("\n") + "\n",
  };
  for (const [name, body] of Object.entries(files)) {
    const dest = path.join(output, name), tmp = dest + ".tmp";
    await fs.writeFile(tmp, body, { mode: 0o600 }); await fs.rename(tmp, dest);
  }
}
