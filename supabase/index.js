import { adminAction, isAdmin, isBanned } from "./moderation.mjs";
import { createClient } from "npm:@supabase/supabase-js@2";
const aliases = new Map(
  Object.entries({
    m693134: "15239678",
    m157336: "0816692",
    m438631: "1160419",
    m27205: "1375666",
    m105: "0088763",
    m872585: "15398776",
    m324857: "4633694",
    t1429: "2560140",
    t1396: "0903747",
    m8587: "0110357",
    m496243: "6751668",
    t66732: "4574334",
    m129: "0245429",
    t93405: "10919420",
    m155: "0468569",
    m569094: "9362722",
    m68718: "1853728",
    m603: "0133093",
    m862: "0114709",
    t1399: "0944947",
    m372058: "5311514",
    m120: "0120737",
    m278: "0111161",
    m680: "0110912",
    m787699: "6166392",
    m634649: "10872600",
    m106646: "0993846",
    m49026: "1345836",
    m177677: "2381249",
    m165: "0096874",
    m520763: "8332922",
    t85937: "9335498",
    m533514: "8652818",
    m559969: "9243946",
    m9377: "0091042",
    m209112: "2975590",
    m11423: "0353969",
    m269494: "3697626",
    m497582: "7846844",
    m346364: "1396484",
    m378064: "5323662",
    m4935: "0347149",
    m581526: "12763920",
    m508642: "8119752",
    m4951: "0147800",
    m16869: "0361748",
    m604: "0234215",
    m863: "0120363",
    m296096: "2674426",
    m127585: "1877832",
    m568160: "9426210",
    m121: "0167261",
    m322: "0327056",
    m4551: "0377471",
  }),
);
const allowed = [
  "15239678",
  "0816692",
  "1160419",
  "1375666",
  "0088763",
  "15398776",
  "4633694",
  "2560140",
  "0903747",
  "0110357",
  "6751668",
  "4574334",
  "0245429",
  "10919420",
  "0468569",
  "9362722",
  "1853728",
  "0133093",
  "0114709",
  "0944947",
  "5311514",
  "0120737",
  "0111161",
  "0110912",
  "6166392",
  "10872600",
  "0993846",
  "1345836",
  "2381249",
  "0096874",
  "8332922",
  "9335498",
  "8652818",
  "9243946",
  "0091042",
  "2975590",
  "0353969",
  "3697626",
  "7846844",
  "1396484",
  "5323662",
  "0347149",
  "12763920",
  "8119752",
  "0147800",
  "0361748",
  "0234215",
  "0120363",
  "2674426",
  "1877832",
  "9426210",
  "0167261",
  "0327056",
  "0377471",
];
const TG_BOT_ID = "9142374738";
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const USERNAME_RE = /^[a-zA-Z0-9_]{3,32}$/;
const FILM_RE = /^([0-9]{7,9}|[mt][1-9][0-9]{0,8})$/;
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

const toHex = (buf) =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

const timingSafeEqual = (a, b) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return toHex(digest);
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    256,
  );
  return `${toHex(salt)}$${toHex(bits)}`;
}

async function verifyPassword(password, stored) {
  if (!stored || !stored.includes("$")) return false;
  const [saltHex, expectedHex] = stored.split("$");
  if (!saltHex || !expectedHex || saltHex.length % 2 !== 0) return false;
  const salt = Uint8Array.from(saltHex.match(/../g), (x) => parseInt(x, 16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    256,
  );
  return timingSafeEqual(toHex(bits), expectedHex);
}

function makeToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return toHex(bytes);
}

function normalizeUsername(v) {
  return String(v || "").trim().replace(/^@+/, "").toLowerCase();
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    username: row.username || null,
    photo: row.photo || null,
    email: row.email || null,
    telegramLinked: Boolean(row.telegram_id),
    telegramId: row.telegram_id || null,
    isAdmin: isAdmin(row),
  };
}

function cleanPhoto(photoUrl) {
  return /^https:\/\/(?:[\w-]+\.)*(?:t\.me|telegram\.org|telegram-cdn\.org)\//i.test(
    photoUrl || "",
  )
    ? photoUrl
    : null;
}

async function verifyWidgetData(widget) {
  const botToken = (Deno.env.get("TELEGRAM_BOT_TOKEN") || "").trim();
  if (!botToken) throw new Error("widget_not_configured");
  if (!widget || typeof widget !== "object" || !widget.hash) throw Error();
  const age = Date.now() / 1000 - Number(widget.auth_date);
  if (!Number.isFinite(age) || age < -30 || age > 3600) throw Error();
  const allowedKeys = [
    "auth_date",
    "first_name",
    "id",
    "last_name",
    "photo_url",
    "username",
  ];
  const check = allowedKeys
    .filter((k) => widget[k] !== undefined && widget[k] !== null && String(widget[k]) !== "")
    .map((k) => `${k}=${widget[k]}`)
    .join("\n");
  const secretKeyBytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(botToken),
  );
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    secretKeyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    hmacKey,
    new TextEncoder().encode(check),
  );
  if (!timingSafeEqual(toHex(sig), String(widget.hash).toLowerCase())) throw Error();
  const tgId = Number(widget.id);
  const firstName = String(widget.first_name || "").trim();
  if (!Number.isSafeInteger(tgId) || !firstName) throw Error();
  const lastName = String(widget.last_name || "").trim();
  return {
    id: tgId,
    name: [firstName, lastName].filter(Boolean).join(" "),
    username: String(widget.username || "").trim() || null,
    photo: cleanPhoto(widget.photo_url),
  };
}

async function createSession(db, userId) {
  const { data: profile } = await db.from("wc_profiles").select("banned_until").eq("id", userId).single().throwOnError();
  if (isBanned(profile)) throw Object.assign(new Error("Аккаунт заблокирован"), { status: 403 });
  const token = makeToken();
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await db.from("wc_sessions").insert({
    token_hash: tokenHash,
    user_id: userId,
    expires_at: expiresAt,
  }).throwOnError();
  return token;
}

async function userFromSession(db, token) {
  if (!token || typeof token !== "string") return null;
  const tokenHash = await sha256Hex(token);
  const { data: session } = await db
    .from("wc_sessions")
    .select("user_id,expires_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (!session || new Date(session.expires_at).getTime() <= Date.now()) {
    if (session) await db.from("wc_sessions").delete().eq("token_hash", tokenHash);
    return null;
  }
  const { data: profile } = await db
    .from("wc_profiles")
    .select("*")
    .eq("id", session.user_id)
    .maybeSingle();
  return profile || null;
}

async function userRatings(db, userId) {
  const { data: rows } = await db
    .from("wc_reviews")
    .select("film,rating,body,updated_at")
    .eq("author", userId)
    .throwOnError();
  const out = {};
  for (const r of rows || []) {
    out[r.film] = {
      ...(r.rating != null ? { rating: r.rating } : {}),
      ...(r.body != null ? { review: r.body } : {}),
      updatedAt: r.updated_at,
    };
  }
  return out;
}

async function pickUniqueUsername(db, desired, excludeId = null) {
  const base = normalizeUsername(desired);
  if (!base || !USERNAME_RE.test(base)) return null;
  let candidate = base;
  for (let i = 0; i < 100; i++) {
    const { data: existing } = await db
      .from("wc_profiles")
      .select("id")
      .ilike("username", candidate)
      .maybeSingle();
    if (!existing || (excludeId !== null && existing.id === excludeId)) {
      return candidate;
    }
    const suffix = `_${i + 1}`;
    candidate = base.slice(0, 32 - suffix.length) + suffix;
  }
  return null;
}

function validChange(change) {
  if (!change || typeof change.key !== "string" ||
      !Number.isSafeInteger(change.stamp) || change.stamp < 1) return false;
  const [field, id, season, episode, ...rest] = change.key.split(":");
  if (!/^(?:[mt][1-9]\d{0,8}|\d{7,9})$/.test(id) || rest.length) return false;
  const v = change.value;
  if (!v || typeof v !== "object" || JSON.stringify(v).length > 7000) return false;
  if (v.film !== undefined && (!Array.isArray(v.film) || v.film[0] !== id ||
      v.film.length < 10 || v.film.length > 12 || typeof v.film[1] !== "string" ||
      !v.film.every(x => x == null || typeof x === "string" || Number.isFinite(x)))) return false;
  if (field !== "watch") {
    return ["like","seen","want"].includes(field) && season === undefined && typeof v.active === "boolean";
  }
  if (!/^\d{1,6}$/.test(season) || !/^\d{1,6}$/.test(episode) ||
      !Number.isFinite(v.position) || v.position < 0 || v.position > 1e7) return false;
  if (!v.film) return v.duration === undefined && change.stamp === 1;
  return Number.isFinite(v.duration) && v.duration > 0 && v.position <= v.duration &&
    typeof v.done === "boolean" && typeof v.voice === "string" && v.voice.length <= 512;
}

async function extractTg(data) {
  if (data.initData) return await identify(data.initData);
  if (data.widgetData) return await verifyWidgetData(data.widgetData);
  throw Error();
}

const key = Uint8Array.from(
  "e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d".match(
    /../g,
  ),
  (x) => parseInt(x, 16),
);
async function identify(raw) {
  const p = new URLSearchParams(raw);
  if (new Set(p.keys()).size !== Array.from(p.keys()).length) throw Error();
  const age = Date.now() / 1000 - Number(p.get("auth_date"));
  if (!Number.isFinite(age) || age < -30 || age > 3600) throw Error();
  const sig = p.get("signature").replaceAll("-", "+").replaceAll("_", "/");
  p.delete("signature");
  p.delete("hash");
  p.sort();
  const message =
    "9142374738:WebAppData\n" +
    Array.from(p, ([k, v]) => k + "=" + v).join("\n");
  const pub = await crypto.subtle.importKey("raw", key, "Ed25519", false, [
    "verify",
  ]);
  if (
    !(await crypto.subtle.verify(
      "Ed25519",
      pub,
      Uint8Array.from(atob(sig), (x) => x.charCodeAt(0)),
      new TextEncoder().encode(message),
    ))
  )
    throw Error();
  const u = JSON.parse(p.get("user"));
  if (!Number.isSafeInteger(u.id) || !u.first_name || u.is_bot) throw Error();
  return {
    id: u.id,
    name: [u.first_name, u.last_name].filter(Boolean).join(" "),
    username: u.username || null,
    photo:
      /^https:\/\/(?:[\w-]+\.)*(?:t\.me|telegram\.org|telegram-cdn\.org)\//i.test(
        u.photo_url,
      )
        ? u.photo_url
        : null,
  };
}
Deno.serve(async (req) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, authorization",
    "Cache-Control": "no-store",
  };
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const fail = (status, detail) =>
    Response.json(
      detail ? { error: status, detail } : { error: status },
      { status, headers: cors },
    );
  if (req.method !== "POST") return fail(405);
  let data;
  try {
    data = await req.json();
  } catch {
    return fail(400, "Некорректный JSON");
  }
  const authHeader = req.headers.get("authorization") || "";
  const sessionToken = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : typeof data.sessionToken === "string"
      ? data.sessionToken.trim()
      : "";
  const hasTelegramWidget = Boolean((Deno.env.get("TELEGRAM_BOT_TOKEN") || "").trim());

  const db = createClient(
    Deno.env.get("SUPABASE_URL"),
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
    { auth: { persistSession: false } },
  );

  try {
    if (data.action === "viewing_start") {
      const film = aliases.get(data.film) ?? data.film;
      if (typeof film !== "string" || (!allowed.includes(film) && !FILM_RE.test(film)))
        return fail(400);
      await db.rpc("wc_start_film", { title_id: film }).throwOnError();
      return new Response(null, { status: 204, headers: cors });
    }
    if (data.action === "viewing_feed") {
      const { data: feed } = await db.from("wc_viewing_feed").select("films").single().throwOnError();
      return Response.json({ films: feed.films.slice(0, 24) }, { headers: cors });
    }
    if (data.action === "scores") {
      const { data: scores } = await db.rpc("wc_scores").throwOnError();
      return Response.json({ scores }, { headers: cors });
    }

    if (data.action === "register") {
      const email = String(data.email || "").trim().toLowerCase();
      const username = normalizeUsername(data.username);
      const password = String(data.password || "");
      const displayName = String(data.name || "").trim() || username;
      if (!EMAIL_RE.test(email)) return fail(400, "Укажи корректный email");
      if (!USERNAME_RE.test(username)) {
        return fail(400, "Логин: 3–32 символа (латинские буквы, цифры или _)");
      }
      if (password.length < 6 || password.length > 128) {
        return fail(400, "Пароль должен быть от 6 символов");
      }
      const { data: emailDup } = await db
        .from("wc_profiles")
        .select("id")
        .ilike("email", email)
        .maybeSingle();
      if (emailDup) return fail(409, "Аккаунт с таким email уже существует");
      const { data: userDup } = await db
        .from("wc_profiles")
        .select("id")
        .ilike("username", username)
        .maybeSingle();
      if (userDup) return fail(409, "Этот @логин уже занят");
      const { data: newId } = await db.rpc("wc_next_email_user_id").throwOnError();
      const passwordHash = await hashPassword(password);
      const now = new Date().toISOString();
      const { data: created } = await db
        .from("wc_profiles")
        .insert({
          id: newId,
          email,
          password_hash: passwordHash,
          name: displayName,
          username,
          created_at: now,
          updated_at: now,
        })
        .select("*")
        .single()
        .throwOnError();
      const token = await createSession(db, created.id);
      return Response.json(
        { me: publicUser(created), sessionToken: token, ratings: {}, hasTelegramWidget },
        { headers: cors },
      );
    }

    if (data.action === "login_email") {
      const rawLogin = String(data.login || "").trim();
      const password = String(data.password || "");
      if (!rawLogin || !password) return fail(400, "Введи логин и пароль");
      const isEmail = rawLogin.includes("@") && rawLogin.split("@")[1]?.includes(".");
      const { data: user } = isEmail
        ? await db.from("wc_profiles").select("*").ilike("email", rawLogin.toLowerCase()).maybeSingle()
        : await db.from("wc_profiles").select("*").ilike("username", normalizeUsername(rawLogin)).maybeSingle();
      if (!user || !(await verifyPassword(password, user.password_hash))) {
        return fail(401, "Неверный логин или пароль");
      }
      const token = await createSession(db, user.id);
      const ratings = await userRatings(db, user.id);
      return Response.json(
        { me: publicUser(user), sessionToken: token, ratings, hasTelegramWidget },
        { headers: cors },
      );
    }

    if (data.action === "logout") {
      if (sessionToken) {
        const tokenHash = await sha256Hex(sessionToken);
        await db.from("wc_sessions").delete().eq("token_hash", tokenHash);
      }
      return Response.json({ ok: true }, { headers: cors });
    }

    if (data.action === "telegram_login") {
      let tg;
      try {
        tg = await extractTg(data);
      } catch (err) {
        if (err?.message === "widget_not_configured") {
          return fail(503, "Добавь TELEGRAM_BOT_TOKEN в Secrets функции wc-community");
        }
        return fail(401, "Не удалось проверить подпись Telegram");
      }
      const { data: existing } = await db
        .from("wc_profiles")
        .select("*")
        .eq("telegram_id", tg.id)
        .maybeSingle();
      const now = new Date().toISOString();
      let profile;
      if (existing) {
        const nextUsername =
          (await pickUniqueUsername(db, tg.username, existing.id)) || existing.username;
        const { data: updated } = await db
          .from("wc_profiles")
          .update({
            name: tg.name,
            username: nextUsername,
            photo: existing?.photo?.startsWith("/player-api/api/party/avatar/") ? existing.photo : tg.photo,
            updated_at: now,
          })
          .eq("id", existing.id)
          .select("*")
          .single()
          .throwOnError();
        profile = updated;
      } else {
        const nextUsername = await pickUniqueUsername(db, tg.username);
        const { data: created } = await db
          .from("wc_profiles")
          .upsert({
            id: tg.id,
            telegram_id: tg.id,
            name: tg.name,
            username: nextUsername,
            photo: existing?.photo?.startsWith("/player-api/api/party/avatar/") ? existing.photo : tg.photo,
            created_at: now,
            updated_at: now,
          })
          .select("*")
          .single()
          .throwOnError();
        profile = created;
      }
      const token = await createSession(db, profile.id);
      const ratings = await userRatings(db, profile.id);
      return Response.json(
        { me: publicUser(profile), sessionToken: token, ratings, hasTelegramWidget },
        { headers: cors },
      );
    }

    // Resolve current user from sessionToken OR Telegram initData
    let meRow = await userFromSession(db, sessionToken);
    let me = publicUser(meRow);
    if (!me && data.initData) {
      try {
        const tg = await identify(data.initData);
        const { data: existing } = await db
          .from("wc_profiles")
          .select("*")
          .eq("telegram_id", tg.id)
          .maybeSingle();
        if (existing) {
          meRow = existing;
          me = publicUser(existing);
        } else {
          me = { ...tg, telegramLinked: true, telegramId: tg.id };
        }
      } catch {
        if (data.action !== "feed") return fail(401, "Не удалось проверить подпись Telegram");
      }
    }

    if (isBanned(meRow)) return fail(403, "Аккаунт заблокирован");
    if (data.action === "set_avatar") {
      if (!meRow || !sessionToken) return fail(401);
      const expected = "/player-api/api/party/avatar/" + meRow.id + ".webp?v=";
      if (typeof data.photo !== "string" || !data.photo.startsWith(expected) || !/^[a-f0-9]{16}$/.test(data.photo.slice(expected.length))) return fail(400);
      const { data: updated } = await db.from("wc_profiles").update({ photo: data.photo, updated_at: new Date().toISOString() }).eq("id", meRow.id).select("*").single().throwOnError();
      return Response.json({ me: publicUser(updated) }, { headers: { ...cors, "Cache-Control": "no-store" } });
    }
    if (data.action === "chat_identity") {
      if (!meRow || !sessionToken) return fail(401, "Войди в аккаунт заново");
      return Response.json({ me: publicUser(meRow), isAdmin: isAdmin(meRow) }, { headers: { ...cors, "Cache-Control": "no-store" } });
    }
    if (data.action === "admin_list" || data.action === "admin_change") {
      const result = await adminAction(db, meRow, data);
      return Response.json(result.body, { status: result.status, headers: { ...cors, "Cache-Control": "no-store" } });
    }

    if (data.action === "library") {
      if (!meRow) return fail(401, "Войди в профиль");
      if (data.profile !== String(meRow.id)) return fail(409, "Профиль изменился");
      const changes = data.changes ?? [];
      if (!Array.isArray(changes) || changes.length > 32 || !changes.every(validChange) ||
          new Set(changes.map(c => c.key)).size !== changes.length) return fail(400, "Некорректная запись");
      const { data: entries } = await db.rpc("wc_sync_library", {
        p_owner: meRow.id, p_changes: changes, p_read: data.read === true,
      }).throwOnError();
      return Response.json({ entries }, { headers: cors });
    }

    if (data.action === "me") {
      if (!me) {
        return Response.json({ me: null, ratings: {}, hasTelegramWidget }, { headers: cors });
      }
      const ratings = await userRatings(db, me.id);
      return Response.json({ me, ratings, hasTelegramWidget }, { headers: cors });
    }

    if (data.action === "link_telegram") {
      if (!meRow) return fail(401, "Сначала войди в аккаунт");
      let tg;
      try {
        tg = await extractTg(data);
      } catch (err) {
        if (err?.message === "widget_not_configured") {
          return fail(503, "Добавь TELEGRAM_BOT_TOKEN в Secrets функции wc-community");
        }
        return fail(401, "Не удалось проверить подпись Telegram");
      }
      const { data: linked } = await db
        .rpc("wc_link_telegram", {
          p_current_id: meRow.id,
          p_tg_id: tg.id,
          p_name: tg.name,
          p_username: tg.username,
          p_photo: tg.photo,
        })
        .throwOnError();
      const ratings = await userRatings(db, linked.id);
      return Response.json(
        { me: publicUser(linked), ratings, hasTelegramWidget },
        { headers: cors },
      );
    }

    if (data.action === "login") {
      if (!me) return fail(401);
      if (me.telegramLinked && !meRow) {
        await db.from("wc_profiles").upsert({
          id: me.id,
          telegram_id: me.id,
          name: me.name,
          username: me.username,
          photo: me.photo,
        }).throwOnError();
      }
    } else if (data.action === "rate") {
      if (!me) return fail(401, "Необходим вход");
      const film = aliases.get(data.film) ?? data.film;
      if (typeof film !== "string" || (!allowed.includes(film) && !FILM_RE.test(film))) {
        return fail(400, "Некорректный ID фильма");
      }
      const { data: existing } = await db
        .from("wc_reviews")
        .select("rating,body")
        .eq("author", me.id)
        .eq("film", film)
        .maybeSingle();
      let nextRating = existing?.rating ?? null;
      if (data.rating !== undefined) {
        if (data.rating === null || data.rating === 0) nextRating = null;
        else if (Number.isInteger(data.rating) && data.rating >= 1 && data.rating <= 10) nextRating = data.rating;
        else return fail(400, "Оценка от 1 до 10");
      }
      let nextBody = existing?.body ?? null;
      if (data.body !== undefined) {
        const trimmed = typeof data.body === "string" ? data.body.trim() : "";
        if (trimmed.length > 3000) return fail(400, "Слишком длинный текст");
        nextBody = trimmed || null;
      }
      const updatedAt = new Date().toISOString();
      if (nextRating === null && nextBody === null) {
        await db.from("wc_reviews").delete().eq("author", me.id).eq("film", film).throwOnError();
      } else {
        await db.from("wc_reviews").upsert({
          author: me.id,
          film,
          rating: nextRating,
          body: nextBody,
          updated_at: updatedAt,
        }).throwOnError();
      }
      if (data.compact === true) {
        const change = nextRating === null && nextBody === null ? { removed: film } :
          { delta: { [film]: {
            ...(nextRating != null ? { rating: nextRating } : {}),
            ...(nextBody != null ? { review: nextBody } : {}), updatedAt,
          } } };
        return Response.json({ ok: true, ...change }, { headers: cors });
      }
      const ratings = await userRatings(db, me.id);
      return Response.json({ ok: true, ratings }, { headers: cors });
    } else if (data.action === "publish") {
      if (!me) return fail(401, "Необходим вход");
      data.film = aliases.get(data.film) ?? data.film;
      if (
        typeof data.film !== "string" ||
        (!allowed.includes(data.film) && !FILM_RE.test(data.film)) ||
        typeof data.body !== "string" ||
        !data.body.trim() ||
        data.body.length > 3000 ||
        (data.rating != null &&
          (!Number.isInteger(data.rating) || data.rating < 1 || data.rating > 10))
      )
        return fail(400);
      const { data: published } = await db.rpc("wc_publish_review", {
        p_author: me.id, p_film: data.film, p_body: data.body.trim(), p_rating: data.rating || null,
        p_expected: data.expectedPrevious || null,
      }).throwOnError();
      return Response.json(published, { headers: { ...cors, "Cache-Control": "no-store" } });
    } else if (data.action === "remove") {
      if (!me) return fail(401);
      data.film = aliases.get(data.film) ?? data.film;
      await db
        .from("wc_reviews")
        .delete()
        .eq("author", me.id)
        .eq("film", data.film)
        .throwOnError();
    } else if (data.action !== "feed") return fail(400);

    if (data.mine && !me) return fail(401);
    let q = db
      .from("wc_reviews")
      .select(
        "author,film,body,rating,updated_at,moderated_at,wc_profiles(name,username,photo)",
      )
      .is("hidden_at", null)
      .not("body", "is", null)
      .order("updated_at", { ascending: false })
      .limit(40);
    if (data.mine) q = q.eq("author", me.id);
    if (data.film && data.action === "feed") {
      const title = aliases.get(data.film) ?? data.film;
      if (typeof title !== "string" || (!allowed.includes(title) && !FILM_RE.test(title))) return fail(400);
      q = q.eq("film", title);
    }
    if (data.username && data.action === "feed") {
      const { data: author } = await db.from("wc_profiles").select("id").eq("username", normalizeUsername(data.username)).maybeSingle().throwOnError();
      if (!author) return Response.json({ me, posts: [] }, { headers: cors });
      q = q.eq("author", author.id);
    }
    if (data.before) q = q.lt("updated_at", data.before);
    const { data: rows } = await q.throwOnError();
    return Response.json(
      {
        me,
        hasTelegramWidget,
        posts: rows.map(({ author, ...r }) => ({
          ...r,
          own: author === me?.id,
        })),
      },
      { headers: cors },
    );
  } catch (err) {
    console.error("wc-community error:", err);
    return fail(err?.status === 403 ? 403 : 503, err?.status === 403 ? "Аккаунт заблокирован" : undefined);
  }
});
