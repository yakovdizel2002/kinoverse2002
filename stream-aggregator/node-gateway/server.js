/**
 * Stream Aggregator Node.js API Gateway (Express)
 *
 * Endpoints:
 *   GET  /health            - liveness check
 *   GET  /sources/stats     - EWMA latency & circuit breaker status per source
 *   POST /video             - race mirrors for one video (returns fastest immediately,
 *                             hydrates remaining mirrors in background into Redis)
 *   GET  /video/:id         - fetch cached video or race query mirrors (?mirrors=JSON)
 *   GET  /feed-stream       - Server-Sent Events (SSE) stream, emitting cards fastest-first
 *   GET  /proxy             - optional opt-in proxy for Referer/CORS-locked streams
 */
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { lookup } from "node:dns";
import { createHash } from "node:crypto";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";
import express from "express";
import {
  getAllSourceStats,
  getCachedVideo,
  rankSources,
  recordFailure,
  recordSuccess,
  setCachedVideo,
} from "./cache.js";

function publicAddress(address) {
  return ipaddr.process(address).range() === "unicast";
}

// Validate the actual socket lookup, including every address in dual-stack DNS.
const publicAgent = new Agent({connect: {
  lookup(host, options, done) {
    lookup(host, options, (err, address, family) => {
      if (err) return done(err);
      const ips = Array.isArray(address) ? address.map(a => a.address) : [address];
      if (!ips.every(publicAddress)) return done(new Error("Private network"));
      done(null, address, family);
    });
  },
}});

async function publicFetch(input, init) {
  let url = new URL(input);
  for (let hop = 0; hop <= 4; hop++) {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
        (ipaddr.isValid(host) && !publicAddress(host))) throw new Error("Invalid destination");
    const response = await fetch(url, {...init, dispatcher: publicAgent, redirect: "manual"});
    if (![301,302,303,307,308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location) throw new Error("Missing redirect");
    url = new URL(location, url);
  }
  throw new Error("Too many redirects");
}

const app = express();
app.use(express.json({ limit: "1mb" }));

const PORT = Number(process.env.PORT || 4000);
const WORKER_URL = (process.env.PYTHON_WORKER_URL || "http://127.0.0.1:8010").replace(/\/$/, "");
const SOURCE_TIMEOUT_MS = Number(process.env.SOURCE_TIMEOUT_MS || 7500);
const ALLOW_PROXY = ["1", "true", "yes"].includes(
  String(process.env.ALLOW_OPTIONAL_PROXY || "").toLowerCase(),
);

// Basic CORS for local testing & frontend demo.
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
});

// Sample catalog used by GET /feed-stream when no custom payload is supplied.
const DEFAULT_FEED = [
  {
    id: "video-1",
    title: "Big Buck Bunny (Demo)",
    sources: [
      { source: "fast-hls", directUrl: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8", type: "hls" },
      { source: "archive-mp4", directUrl: "https://archive.org/download/BigBuckBunny_328/BigBuckBunny_512kb.mp4", type: "mp4" },
    ],
  },
  {
    id: "video-2",
    title: "Sintel (Demo)",
    sources: [
      { source: "fast-hls", directUrl: "https://bitdash-a.akamaihd.net/content/sintel/hls/playlist.m3u8", type: "hls" },
      { source: "archive-mp4", directUrl: "https://archive.org/download/Sintel/sintel-2048-stereo_512kb.mp4", type: "mp4" },
    ],
  },
];

/**
 * Call one source mirror with a strict per-source AbortController timeout.
 * Supports either:
 *   - { source, directUrl, type } -> fast HEAD/GET reachability probe
 *   - { source, url }             -> delegates to Python FastAPI + yt-dlp worker
 */
async function fetchSingleMirror(entry, timeoutMs = SOURCE_TIMEOUT_MS, preferHls = true, parent) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, ...(parent ? [parent] : [])]);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();

  try {
    if (entry.directUrl) {
      const resp = await publicFetch(entry.directUrl, {
        method: "HEAD",
        signal,
        redirect: "follow",
      });
      if (!resp.ok && resp.status !== 206 && resp.status !== 405) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const latencyMs = Date.now() - started;
      await recordSuccess(entry.source, latencyMs);
      return {
        source: entry.source,
        url: entry.directUrl,
        latencyMs,
        type: entry.type || (entry.directUrl.includes(".m3u8") ? "hls" : "mp4"),
        requiresHeaders: false,
      };
    }

    const resp = await fetch(`${WORKER_URL}/extract`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: entry.url,
        source: entry.source,
        preferHls,
        allowJsFallback: Boolean(entry.allowJsFallback),
      }),
      signal,
    });
    if (!resp.ok) {
      await resp.body?.cancel();
      throw new Error(`Worker HTTP ${resp.status}`);
    }
    const data = await resp.json();
    if (!data.streamUrl) throw new Error("Missing video");
    const latencyMs = Date.now() - started;
    await recordSuccess(entry.source, latencyMs);
    return {
      source: entry.source,
      url: data.streamUrl,
      latencyMs,
      type: data.type || "mp4",
      quality: data.quality,
      title: data.title,
      requiresHeaders: Boolean(data.requiresHeaders),
      referer: data.referer || null,
    };
  } catch (err) {
    if (!parent?.aborted) await recordFailure(entry.source);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function buildPayload(id, title, mirrors, useProxy = false) {
  const sorted = [...mirrors].sort((a, b) => a.latencyMs - b.latencyMs);
  const formatted = sorted.map((m) => ({
    source: m.source,
    url:
      useProxy && ALLOW_PROXY && m.requiresHeaders
        ? `/proxy?url=${encodeURIComponent(m.url)}&referer=${encodeURIComponent(m.referer || "")}`
        : m.url,
    latencyMs: m.latencyMs,
    type: m.type,
    ...(m.quality ? { quality: m.quality } : {}),
  }));
  return {
    id,
    title: title || sorted[0]?.title || id,
    latencyMs: formatted[0]?.latencyMs ?? 0,
    streamUrl: formatted[0]?.url ?? "",
    mirrors: formatted,
  };
}

/**
 * Race all candidate sources in parallel:
 * 1. Resolve IMMEDIATELY with the first healthy mirror (Promise.any).
 * 2. Keep awaiting remaining mirrors in the background to populate Redis cache
 *    and update EWMA speed/reliability stats for every source.
 */
const inFlight = new Map();

function raceVideo(options) {
  const {id, sources, preferHls = true, useProxy = false, signal} = options;
  if (!id || !Array.isArray(sources) || !sources.length || sources.length > 12 ||
      sources.some(s => !s || typeof s.source !== "string" || !s.source || s.source.length > 64))
    return Promise.reject(new Error("Invalid sources"));
  const key = createHash("sha256").update(JSON.stringify([id, sources, preferHls, useProxy])).digest("hex");
  // A feed owns its cancellation signal and must never cancel another viewer.
  if (signal) return resolveVideo(options, key);
  if (!inFlight.has(key)) {
    const job = resolveVideo(options, key).finally(() => inFlight.delete(key));
    inFlight.set(key, job);
  }
  return inFlight.get(key);
}

async function resolveVideo({ id, title, sources, timeoutMs = SOURCE_TIMEOUT_MS, preferHls = true, useProxy = false, signal }, key) {
  const cached = await getCachedVideo("variant:" + key);
  async function save(payload) {
    await Promise.all([setCachedVideo("variant:" + key, payload), setCachedVideo(id, payload)]);
  }
  if (cached && Array.isArray(cached.mirrors) && cached.mirrors.length > 0) {
    return { ...cached, cacheHit: true };
  }

  signal?.throwIfAborted();
  const ranked = await rankSources(sources);
  const mirrorPromises = ranked.map((entry) =>
    fetchSingleMirror(entry, timeoutMs, preferHls, signal),
  );

  // Return the fastest valid mirror immediately.
  const winner = await Promise.any(mirrorPromises);
  const immediatePayload = buildPayload(id, title, [winner], useProxy);

  await save(immediatePayload);
  // Background hydration: wait for slower mirrors without blocking the client.
  Promise.allSettled(mirrorPromises)
    .then(async (settled) => {
      const healthy = settled
        .filter((r) => r.status === "fulfilled" && r.value?.url)
        .map((r) => r.value);
      if (healthy.length > 0) {
        const fullPayload = buildPayload(id, title, healthy, useProxy);
        await save(fullPayload);
      }
    })
    .catch(() => {});

  return { ...immediatePayload, cacheHit: false };
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, workerUrl: WORKER_URL, sourceTimeoutMs: SOURCE_TIMEOUT_MS });
});

app.get("/sources/stats", async (_req, res) => {
  const stats = await getAllSourceStats();
  res.json({ sources: stats });
});

app.post("/video", async (req, res) => {
  const { id, title, sources, timeoutMs, preferHls, proxy } = req.body || {};
  if (!id || !Array.isArray(sources) || sources.length === 0) {
    return res.status(400).json({ error: "Provide id and non-empty sources[]" });
  }
  try {
    const result = await raceVideo({
      id: String(id),
      title: title ? String(title) : String(id),
      sources,
      timeoutMs: timeoutMs ? Math.min(10000, Math.max(500, Number(timeoutMs))) : SOURCE_TIMEOUT_MS,
      preferHls: preferHls !== false,
      useProxy: Boolean(proxy),
    });
    return res.json(result);
  } catch {
    return res.status(502).json({ error: "All sources failed or timed out" });
  }
});

app.get("/video/:id", async (req, res) => {
  const id = req.params.id;
  const cached = req.query.sources ? null : await getCachedVideo(id);
  if (cached) return res.json({ ...cached, cacheHit: true });

  if (!req.query.sources) {
    return res.status(404).json({ error: "Not cached; pass ?sources=JSON or use POST /video" });
  }
  let sources;
  try {
    sources = JSON.parse(String(req.query.sources));
  } catch {
    return res.status(400).json({ error: "Invalid sources JSON" });
  }
  try {
    const result = await raceVideo({
      id,
      title: String(req.query.title || id),
      sources,
      useProxy: req.query.proxy === "1",
    });
    return res.json(result);
  } catch {
    return res.status(502).json({ error: "All sources failed or timed out" });
  }
});

/**
 * SSE endpoint: streams each video card to the client as soon as its fastest
 * source responds (fastest-first order, never waits for slow/dead videos).
 */
app.get("/feed-stream", async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const controller = new AbortController();
  let aborted = false;
  req.on("close", () => {
    aborted = true;
    if (!res.writableEnded) controller.abort();
  });

  const sendEvent = (event, data) => {
    if (aborted) return;
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  let items = DEFAULT_FEED;
  if (req.query.items) {
    try {
      const parsed = JSON.parse(String(req.query.items));
      if (Array.isArray(parsed) && parsed.length > 0) items = parsed;
    } catch {
      sendEvent("error", { message: "Invalid items JSON" });
      return res.end();
    }
  }

  sendEvent("start", { total: items.length });

  let cursor = 0;
  async function consume() {
    while (!aborted && cursor < items.length) {
      const item = items[cursor++];
      try {
        const payload = await raceVideo({...item, timeoutMs: SOURCE_TIMEOUT_MS,
          signal: controller.signal, useProxy: req.query.proxy === "1"});
        sendEvent("video", payload);
      } catch {
        sendEvent("unavailable", { id: item?.id, title: item?.title });
      }
    }
  }
  await Promise.all(Array.from({length: 5}, consume));
  sendEvent("done", { total: items.length });
  res.end();
});

/**
 * Optional opt-in proxy ONLY when a source enforces strict Referer/CORS rules.
 * Disabled by default (ALLOW_OPTIONAL_PROXY=1 to enable).
 */
app.get("/proxy", async (req, res) => {
  if (!ALLOW_PROXY) {
    return res.status(403).json({ error: "Direct CDN mode active; proxy disabled" });
  }
  const target = String(req.query.url || "");
  if (!target.startsWith("https://") && !target.startsWith("http://")) {
    return res.status(400).json({ error: "Invalid url" });
  }
  const headers = {};
  if (req.headers.range) headers.Range = req.headers.range;
  if (req.query.referer) headers.Referer = String(req.query.referer);
  try {
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    headers["accept-encoding"] = "identity";
    const upstream = await publicFetch(target, { headers, signal: controller.signal });
    res.status(upstream.status);
    for (const h of ["content-type", "content-length", "content-range", "accept-ranges"]) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    if (!upstream.body) return res.end();
    await pipeline(Readable.fromWeb(upstream.body), res, {signal: controller.signal});
  } catch {
    if (!res.headersSent) res.status(502).end();
    else res.destroy();
  }
});

app.listen(PORT, () => {
  console.log(`stream-aggregator gateway listening on http://127.0.0.1:${PORT}`);
});
