import { createClient } from "npm:@supabase/supabase-js@2";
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
    "Access-Control-Allow-Headers": "content-type",
    "Cache-Control": "no-store",
  };
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const fail = (status) =>
    Response.json({ error: status }, { status, headers: cors });
  if (req.method !== "POST") return fail(405);
  let data, me;
  try {
    data = await req.json();
    me =
      data.action === "feed" && !data.mine && !data.initData
        ? null
        : await identify(data.initData);
  } catch {
    return fail(401);
  }
  const db = createClient(
    Deno.env.get("SUPABASE_URL"),
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
    { auth: { persistSession: false } },
  );
  try {
    if (data.action === "login")
      await db.from("wc_profiles").upsert(me).throwOnError();
    else if (data.action === "publish") {
      if (
        typeof data.film !== "string" ||
        (!allowed.includes(data.film) &&
          !/^[mt][1-9][0-9]{0,8}$/.test(data.film)) ||
        typeof data.body !== "string" ||
        !data.body.trim() ||
        data.body.length > 3000 ||
        (data.rating != null &&
          (!Number.isInteger(data.rating) ||
            data.rating < 1 ||
            data.rating > 10))
      )
        return fail(400);
      await db
        .from("wc_reviews")
        .upsert({
          author: me.id,
          film: data.film,
          body: data.body.trim(),
          rating: data.rating || null,
          updated_at: new Date().toISOString(),
        })
        .throwOnError();
    } else if (data.action === "remove") {
      await db
        .from("wc_reviews")
        .delete()
        .eq("author", me.id)
        .eq("film", data.film)
        .throwOnError();
    } else if (data.action !== "feed") return fail(400);
    let q = db
      .from("wc_reviews")
      .select(
        "author,film,body,rating,updated_at,wc_profiles(name,username,photo)",
      )
      .order("updated_at", { ascending: false })
      .limit(40);
    if (data.mine) q = q.eq("author", me.id);
    if (data.before) q = q.lt("updated_at", data.before);
    const { data: rows } = await q.throwOnError();
    return Response.json(
      {
        me,
        posts: rows.map(({ author, ...r }) => ({
          ...r,
          own: author === me?.id,
        })),
      },
      { headers: cors },
    );
  } catch {
    return fail(503);
  }
});
