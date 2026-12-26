import { timingSafeEqual } from "node:crypto";

const MAX_ID = 999_999_999;
const scale = 10_000;
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const start = /^\/start(?:@[a-zA-Z0-9_]+)?\s+follow_(\d{1,9})$/;
const stop = new RegExp("^wc_unfollow:(" + uuid + ")$");
const idOk = (n) => Number.isSafeInteger(n) && n > 0 && n <= MAX_ID;
const privateOwner = (chat, from) =>
  chat?.type === "private" && Number.isSafeInteger(from?.id) && from.id > 0 && chat.id === from.id;
const tr = (locale, ru, en) => locale === "en" ? en : ru;
const response = (data, status = 200) => Response.json(data, { status });
const safeTitle = (title, fallback) =>
  (typeof title === "string" ? title.replace(/[\r\n\u0000-\u001f]/g, " ").trim().slice(0, 130) : "") || fallback;

function same(actual, expected) {
  if (!actual || !expected || actual.length !== expected.length) return false;
  const encoder = new TextEncoder();
  const a = encoder.encode(actual), b = encoder.encode(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function airedEpisode(episode, today) {
  const { air_date: date, season_number: season, episode_number: number } = episode ?? {};
  // Use only known dates strictly before today (UTC): don't announce an episode
  // early when TMDB provides a date but no broadcast time or time zone.
  if (!dateOnly.test(date ?? "") || date >= today ||
      !Number.isInteger(season) || season < 1 || season >= scale ||
      !Number.isInteger(number) || number < 1 || number >= scale) return null;
  return { season, number, cursor: season * scale + number };
}

export function createSeriesHandler({ db, bot, show, allow, webhookSecret, cronSecret, botName = "WCinemaBot", now = () => new Date() }) {
  if (!/^[A-Za-z0-9_]{5,32}$/.test(botName)) throw new Error("Invalid bot name");
  const day = () => now().toISOString().slice(0, 10);
  const title = (metadata, locale) => safeTitle(
    locale === "en" ? metadata.original_name : metadata.name,
    safeTitle(metadata.name, tr(locale, "Сериал", "TV show")),
  );
  const link = (showId) => `https://t.me/${botName}?startapp=series_t${showId}`;
  const actions = (row, locale = row.locale, active = true) => ({
    inline_keyboard: [[
      { text: tr(locale, "Открыть сериал", "Open show"), url: link(row.tmdb_id) },
      ...(active ? [{ text: tr(locale, "Не следить", "Unfollow"), callback_data: "wc_unfollow:" + row.id }] : []),
    ]],
  });

  async function webhook(update) {
    const m = update?.message;
    const match = start.exec(typeof m?.text === "string" ? m.text : "");
    if (match && privateOwner(m.chat, m.from)) {
      const tmdb = Number(match[1]);
      const chat = m.from.id;
      const locale = m.from.language_code?.startsWith("en") ? "en" : "ru";
      if (!idOk(tmdb) || !allow.has(tmdb)) {
        await bot("sendMessage", { chat_id: chat, text: tr(locale, "Для этого сериала уведомления пока недоступны.", "Alerts aren't available for this show yet.") });
        return { status: "unavailable" };
      }
      const metadata = await show(tmdb);
      // Include a same-day reported episode in the initial baseline, so a new
      // subscriber does not receive an alert for an episode already listed.
      const tomorrow = new Date(now().getTime() + 86_400_000).toISOString().slice(0, 10);
      const baseline = airedEpisode(metadata.last_episode_to_air, tomorrow)?.cursor ?? 0;
      const result = await db.subscribe(chat, tmdb, locale, baseline);
      const name = title(metadata, locale);
      if (result.full) {
        await bot("sendMessage", { chat_id: chat, text: tr(locale, "Тестовый лимит подписок пока исчерпан.", "The pilot subscription limit has been reached.") });
        return { status: "full" };
      }
      await bot("sendMessage", {
        chat_id: chat,
        text: result.added
          ? tr(locale, `Слежу за «${name}». Напишу о новых сериях.`, `Following “${name}”. I’ll let you know about new episodes.`)
          : tr(locale, `Ты уже следишь за «${name}».`, `You're already following “${name}”.`),
        reply_markup: actions({ id: result.id, tmdb_id: tmdb }, locale),
      });
      return { status: result.added ? "subscribed" : "already_subscribed" };
    }
    const q = update?.callback_query;
    const callback = stop.exec(typeof q?.data === "string" ? q.data : "");
    if (!callback || !privateOwner(q.message?.chat, q.from) || typeof q.id !== "string") return { status: "ignored" };
    const locale = q.from.language_code?.startsWith("en") ? "en" : "ru";
    const row = await db.unsubscribe(callback[1], q.from.id);
    // Replayed or old buttons do not cancel a newer subscription (new UUID).
    await bot("answerCallbackQuery", {
      callback_query_id: q.id,
      text: row ? tr(locale, "Подписка отключена", "Unfollowed") : tr(locale, "Подписка уже не действует", "This subscription is no longer active"),
    });
    try {
      await bot("editMessageReplyMarkup", {
        chat_id: q.from.id, message_id: q.message.message_id,
        reply_markup: row ? actions(row, locale, false) : { inline_keyboard: [] },
      });
    } catch { /* The subscription is already off, even if the old message cannot be edited. */ }
    return { status: row ? "unsubscribed" : "inactive" };
  }

  async function scan() {
    const rows = await db.list();
    const groups = new Map();
    for (const row of rows) {
      if (!allow.has(row.tmdb_id)) continue;
      if (!groups.has(row.tmdb_id)) groups.set(row.tmdb_id, []);
      groups.get(row.tmdb_id).push(row);
    }
    const result = { shows: groups.size, sent: 0, failed: 0 };
    const groupsPending = [...groups];
    const today = day();
    await Promise.all(Array.from({ length: Math.min(4, groupsPending.length) }, async () => {
      while (groupsPending.length) {
        const [tmdb, follows] = groupsPending.shift();
        let metadata;
        try { metadata = await show(tmdb); }
        catch { result.failed++; continue; }
        const aired = airedEpisode(metadata.last_episode_to_air, today);
        if (!aired) continue;
        for (const row of follows) {
          if (aired.cursor <= row.cursor) continue;
          try {
            // Compare-and-swap before sending: overlapping scans can't spam.
            // If delivery is ambiguous, don't retry (Bot API has no idempotency key).
            if (!await db.claim(row.id, row.cursor, aired.cursor)) continue;
            const name = title(metadata, row.locale);
            const sameSeason = Math.floor(row.cursor / scale) === aired.season;
            const count = sameSeason ? aired.number - row.cursor % scale : 1;
            const text = count > 1
              ? tr(row.locale, `«${name}»: есть новые серии. Последняя по календарю — серия ${aired.number} (сезон ${aired.season}).`,
                `“${name}”: new episodes. Latest listed as aired: episode ${aired.number} (season ${aired.season}).`)
              : tr(row.locale, `«${name}»: по календарю вышла серия ${aired.number} (сезон ${aired.season}).`,
                `“${name}”: episode ${aired.number} is listed as aired (season ${aired.season}).`);
            await bot("sendMessage", { chat_id: row.chat_id, text, reply_markup: actions(row) });
            result.sent++;
          } catch { result.failed++; }
        }
      }
    }));
    return result;
  }

  return async (request) => {
    if (request.method !== "POST") return response({ error: "method" }, 405);
    const mode = new URL(request.url).searchParams.get("mode");
    try {
      if (mode === "check") {
        if (!same(request.headers.get("x-wc-cron-secret"), cronSecret)) return response({ error: "unauthorized" }, 401);
        const result = await scan();
        return response(result, result.failed ? 502 : 200);
      }
      if (mode !== "telegram") return response({ error: "not_found" }, 404);
      if (!same(request.headers.get("x-telegram-bot-api-secret-token"), webhookSecret)) return response({ error: "unauthorized" }, 401);
      const update = await request.json().catch(() => null);
      return update ? response(await webhook(update)) : response({ error: "invalid_json" }, 400);
    } catch { return response({ error: "upstream_failure" }, 502); }
  };
}
