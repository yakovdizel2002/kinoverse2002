/**
 * Redis cache + EWMA source latency/reliability tracker + circuit breaker.
 * Falls back transparently to an in-memory Map when REDIS_URL is unavailable.
 */
import Redis from "ioredis";

const REDIS_URL = process.env.REDIS_URL || "";
const DEFAULT_TTL_SEC = Number(process.env.CACHE_TTL_SEC || 600); // 10 min (5-20 min range)
const MIN_TTL_SEC = Number(process.env.CACHE_MIN_TTL_SEC || 60);
const MAX_TTL_SEC = Number(process.env.CACHE_MAX_TTL_SEC || 1200);

const EWMA_ALPHA = 0.3;
const DEFAULT_LATENCY_MS = 1200;
const ERROR_PENALTY_MS = 1500;
const CB_FAIL_THRESHOLD = Number(process.env.CB_FAIL_THRESHOLD || 3);
const CB_OPEN_MS = Number(process.env.CB_OPEN_MS || 30_000);

const memoryCache = new Map(); // key -> { value, expiresAt }
const memoryStats = new Map(); // source -> stats object

let redis = null;
if (REDIS_URL) {
  redis = new Redis(REDIS_URL, {
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    lazyConnect: true,
    enableOfflineQueue: false,
    commandTimeout: 1000,
    retryStrategy: attempt => Math.min(250 * attempt, 3000),
  });
  redis.on("error", () => {
    // Graceful fallback handled per operation.
  });
  redis.connect().catch(() => {});
}

/**
 * Clamp TTL based on any signed expiration timestamp found in the URLs
 * (common query params: exp, expires, e, validto).
 */
export function computeTtlSeconds(mirrors = [], fallback = DEFAULT_TTL_SEC) {
  const nowSec = Math.floor(Date.now() / 1000);
  let earliestRemaining = Math.max(MIN_TTL_SEC, Math.min(MAX_TTL_SEC, fallback));

  for (const m of mirrors) {
    if (!m?.url) continue;
    try {
      const u = new URL(m.url);
      const raw =
        u.searchParams.get("exp") ||
        u.searchParams.get("expires") ||
        u.searchParams.get("validto") ||
        u.searchParams.get("e");
      if (!raw) continue;
      const num = Number(raw);
      if (Number.isFinite(num) && num > 1000000000) {
        const safe = num - nowSec - 30; // 30s safety buffer
        if (safe < earliestRemaining) {
          earliestRemaining = safe;
        }
      }
    } catch {
      // Ignore malformed URLs.
    }
  }

  return Math.max(0, Math.floor(earliestRemaining));
}

async function restoreLocal(key) {
  const local = memoryCache.get(key);
  if (!local) return false;
  const ttl = local.expiresAt - Date.now();
  if (ttl <= 0) return false;
  // Do not overwrite another gateway's entry or renew a signed URL.
  return redis.set(key, JSON.stringify(local.value), "PX", ttl, "NX");
}

export async function getCachedVideo(id) {
  const key = `video:${id}`;
  if (redis && redis.status === "ready") {
    try {
      const raw = await redis.get(key);
      if (raw) {
        memoryCache.delete(key);
        return JSON.parse(raw);
      }
      const local = memoryCache.get(key);
      if (local && local.expiresAt > Date.now()) {
        // Both lookup keys may have been populated while Redis was offline.
        const alias = "video:" + local.value.id;
        if (alias !== key) await restoreLocal(alias);
        const saved = await restoreLocal(key);
        if (!saved) {
          const newer = await redis.get(key);
          if (newer) return JSON.parse(newer);
        }
      }
    } catch {
      // Fall through to memory.
    }
  }
  const hit = memoryCache.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  return hit.value;
}

export async function setCachedVideo(id, payload) {
  const key = `video:${id}`;
  const ttlSec = computeTtlSeconds(payload.mirrors || []);
  if (!ttlSec) return 0;
  if (redis && redis.status === "ready") {
    try {
      await redis.set(key, JSON.stringify(payload), "EX", ttlSec);
      memoryCache.delete(key);
      return ttlSec;
    } catch {
      // Fall through to memory.
    }
  }
  if (memoryCache.size >= 1000 && !memoryCache.has(key)) {
    memoryCache.delete(memoryCache.keys().next().value);
  }
  memoryCache.set(key, { value: payload, expiresAt: Date.now() + ttlSec * 1000 });
  return ttlSec;
}

function defaultStats(source) {
  return {
    source,
    ewmaMs: DEFAULT_LATENCY_MS,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
    openUntil: 0,
    lastUpdated: 0,
  };
}

async function readStats(source) {
  if (redis && redis.status === "ready") {
    try {
      const raw = await redis.hget("source:stats", source);
      if (raw) return JSON.parse(raw);
    } catch {
      // Fall through.
    }
  }
  return memoryStats.get(source) || defaultStats(source);
}

async function writeStats(source, stats) {
  if (memoryStats.size >= 1000 && !memoryStats.has(source)) {
    memoryStats.delete(memoryStats.keys().next().value);
  }
  memoryStats.set(source, stats);
  if (redis && redis.status === "ready") {
    try {
      await redis.hset("source:stats", source, JSON.stringify(stats));
    } catch {
      // Ignore Redis write error.
    }
  }
}

export async function recordSuccess(source, latencyMs) {
  const st = await readStats(source);
  st.ewmaMs =
    st.successes === 0 && st.failures === 0
      ? Math.round(latencyMs)
      : Math.round(EWMA_ALPHA * latencyMs + (1 - EWMA_ALPHA) * st.ewmaMs);
  st.successes += 1;
  st.consecutiveFailures = 0;
  st.openUntil = 0;
  st.lastUpdated = Date.now();
  await writeStats(source, st);
  return st;
}

export async function recordFailure(source, penaltyMs = ERROR_PENALTY_MS) {
  const st = await readStats(source);
  st.ewmaMs = Math.min(15000, Math.round(st.ewmaMs + EWMA_ALPHA * penaltyMs));
  st.failures += 1;
  st.consecutiveFailures += 1;
  st.lastUpdated = Date.now();
  if (st.consecutiveFailures >= CB_FAIL_THRESHOLD) {
    st.openUntil = Date.now() + CB_OPEN_MS;
  }
  await writeStats(source, st);
  return st;
}

export function isCircuitOpen(stats, now = Date.now()) {
  return Boolean(stats.openUntil && now < stats.openUntil);
}

/**
 * Sort mirrors by learned EWMA speed & reliability, pushing open-circuit
 * sources to the end (or excluding them if healthy sources exist).
 */
export async function rankSources(sources) {
  const now = Date.now();
  const entries = await Promise.all(
    sources.map(async (item) => {
      const st = await readStats(item.source);
      const open = isCircuitOpen(st, now);
      return { item, stats: st, open, score: open ? Number.MAX_SAFE_INTEGER : st.ewmaMs };
    }),
  );
  entries.sort((a, b) => a.score - b.score);
  const healthy = entries.filter((e) => !e.open).map((e) => e.item);
  // If every circuit is open, allow half-open probes so we can recover.
  return healthy.length > 0 ? healthy : entries.map((e) => e.item);
}

export async function getAllSourceStats() {
  const now = Date.now();
  const out = new Map(memoryStats);
  if (redis && redis.status === "ready") {
    try {
      const all = await redis.hgetall("source:stats");
      for (const [k, v] of Object.entries(all || {})) {
        out.set(k, JSON.parse(v));
      }
    } catch {
      // Ignore.
    }
  }
  return Array.from(out.values())
    .map((s) => ({
      ...s,
      circuit: isCircuitOpen(s, now) ? "open" : "closed",
    }))
    .sort((a, b) => a.ewmaMs - b.ewmaMs);
}
