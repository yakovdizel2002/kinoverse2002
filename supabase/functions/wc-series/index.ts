import { createSeriesHandler } from "./core.mjs";

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};

const get = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error("Missing environment variable: " + name);
  return value;
};
const base = get("SUPABASE_URL").replace(/\/$/, "");
const serviceRole = get("SUPABASE_SERVICE_ROLE_KEY");
const botToken = get("TELEGRAM_BOT_TOKEN");
const tmdbKey = get("TMDB_READ_ACCESS_TOKEN");
const webhookSecret = get("WC_SERIES_WEBHOOK_SECRET");
const cronSecret = get("WC_SERIES_CRON_SECRET");
if (cronSecret === webhookSecret || Math.min(cronSecret.length, webhookSecret.length) < 32)
  throw new Error("Separate secrets of at least 32 characters are required");
const allow = new Set(get("WC_SERIES_IDS").split(",").map(s => s.trim())
  .filter(s => /^[1-9]\d{0,8}$/.test(s)).map(Number));
if (!allow.size || allow.size > 10) throw new Error("Pilot requires 1–10 TMDB show IDs");

async function json(url: string, init: RequestInit, service: string) {
  const res = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(6000) });
  if (!res.ok) throw new Error(service + " HTTP " + res.status);
  return res.json();
}

function pg(path: string, method = "GET", data?: object) {
  return json(base + "/rest/v1/" + path, {
    method,
    headers: {
      apikey: serviceRole, Authorization: "Bearer " + serviceRole,
      "Content-Type": "application/json", Prefer: "return=representation",
    },
    body: data ? JSON.stringify(data) : undefined,
  }, "Database");
}

const db = {
  subscribe: (chat: number, tmdb: number, locale: string, cursor: number) =>
    pg("rpc/wc_series_subscribe", "POST", { p_chat: chat, p_show: tmdb, p_lang: locale, p_cursor: cursor }),
  unsubscribe: async (id: string, chat: number) =>
    (await pg(`wc_series_follows?id=eq.${id}&chat_id=eq.${chat}`, "DELETE"))[0] ?? null,
  list: () => pg("wc_series_follows?select=id,chat_id,tmdb_id,locale,cursor&order=id&limit=100"),
  claim: async (id: string, before: number, after: number) =>
    (await pg(`wc_series_follows?id=eq.${id}&cursor=eq.${before}`, "PATCH", { cursor: after })).length === 1,
};
const bot = async (method: string, payload: object) => {
  if (!["sendMessage", "answerCallbackQuery", "editMessageReplyMarkup"].includes(method)) throw new Error("Unknown Telegram method");
  const data = await json(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  }, "Telegram");
  if (!data.ok) throw new Error("Telegram rejected the request");
  return data.result;
};
const show = (id: number) => json(`https://api.themoviedb.org/3/tv/${id}?language=ru-RU`, {
  headers: { Authorization: "Bearer " + tmdbKey },
}, "TMDB");

Deno.serve(createSeriesHandler({
  db, bot, show, allow, webhookSecret, cronSecret, botName: Deno.env.get("WC_BOT_NAME") || "WCinemaBot",
}));
