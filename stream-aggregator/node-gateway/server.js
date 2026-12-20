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
import express from "express";
import {
  getAllSourceStats,
  getCachedVideo,
  rankSources,
  recordFailure,
  recordSuccess,
  setCachedVideo,
} from "./cache.js";

const app = express();
app.use(express.json({ limit: "1mb" }));

const PORT = Number(process.env.PORT || 4000);
const WORKER_URL = (process.env.PYTHON_WORKER_URL || "http://127.0.0.1:8010").replace(/\/$/, "");
const SOURCE_TIMEOUT_MS = Number(process.env.SOURCE_TIMEOUT_MS || 2500);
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
async function fetchSingleMirror(entry, timeoutMs = SOURCE_TIMEOUT_MS, preferHls = true) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();

  try {
    if (entry.directUrl) {
      const resp = await fetch(entry.directUrl, {
        method: "HEAD",
        signal: controller.signal,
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
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Worker HTTP ${resp.status}`);
    }
    const data = await resp.json();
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
    await recordFailure(entry.source);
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
async function raceVideo({ id, title, sources, timeoutMs = SOURCE_TIMEOUT_MS, preferHls = true, useProxy = false }) {
  const cached = await getCachedVideo(id);
  if (cached && Array.isArray(cached.mirrors) && cached.mirrors.length > 0) {
    return { ...cached, cacheHit: true };
  }

  const ranked = await rankSources(sources);
  const mirrorPromises = ranked.map((entry) =>
    fetchSingleMirror(entry, timeoutMs, preferHls),
  );

  // Return the fastest valid mirror immediately.
  const winner = await Promise.any(mirrorPromises);
  const immediatePayload = buildPayload(id, title, [winner], useProxy);

  // Background hydration: wait for slower mirrors without blocking the client.
  Promise.allSettled(mirrorPromises)
    .then(async (settled) => {
      const healthy = settled
        .filter((r) => r.status === "fulfilled" && r.value?.url)
        .map((r) => r.value);
      if (healthy.length > 0) {
        const fullPayload = buildPayload(id, title, healthy, useProxy);
        await setCachedVideo(id, fullPayload);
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
  const cached = await getCachedVideo(id);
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

  let aborted = false;
  req.on("close", () => {
    aborted = true;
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

  const tasks = items.map((item) =>
    raceVideo({
      id: item.id,
      title: item.title,
      sources: item.sources,
      useProxy: req.query.proxy === "1",
    })
      .then((payload) => sendEvent("video", payload))
      .catch(() => sendEvent("unavailable", { id: item.id, title: item.title })),
  );

  await Promise.allSettled(tasks);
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
    const upstream = await fetch(target, { headers, redirect: "follow" });
    res.status(upstream.status);
    for (const h of ["content-type", "content-length", "content-range", "accept-ranges"]) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    if (!upstream.body) return res.end();
    for await (const chunk of upstream.body) {
      res.write(chunk);
    }
    res.end();
  } catch {
    res.status(502).end();
  }
});

app.listen(PORT, () => {
  console.log(`stream-aggregator gateway listening on http://127.0.0.1:${PORT}`);
});
