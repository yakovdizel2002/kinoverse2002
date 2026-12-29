import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { isAdmin, isBanned, adminAction } from "./supabase/moderation.mjs";

assert.equal(isAdmin(null), false);
assert.equal(isAdmin({ is_admin: "true" }), false);
assert.equal(isAdmin({ is_admin: true, banned_until: "2999-01-01" }), false);
assert.equal(isBanned({ banned_until: "2000-01-01" }), false);
assert.equal(
  (await adminAction(null, { id: 2 }, { action: "admin_list", kind: "users" }))
    .status,
  403,
);
const db = new PGlite();
const sql = async (name) =>
  readFile(new URL("./supabase/" + name + ".sql", import.meta.url), "utf8");
try {
  await db.exec(
    "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;",
  );
  for (const name of [
    "schema",
    "remote_titles",
    "auth_migration",
    "library",
    "scores",
    "moderation",
  ])
    await db.exec(await sql(name));
  await db.exec(await sql("moderation")); // Upgrade can be retried safely.
  await db.exec(
    `INSERT INTO public.wc_profiles(id,name,username,is_admin) VALUES(1,'Admin','owner',true),(-1,'User','viewer',false),(-2,'Other','other',false)`,
  );
  const change = async (actor, command) =>
    (
      await db.query("SELECT public.wc_admin_change($1,$2::jsonb) AS result", [
        actor,
        JSON.stringify(command),
      ])
    ).rows[0].result;
  const publish = async (body, expected = null) =>
    (
      await db.query(
        "SELECT public.wc_publish_review(-1,'m550',$1,8::smallint,$2::timestamptz) AS result",
        [body, expected],
      )
    ).rows[0].result;
  await db.exec("SET ROLE anon");
  await assert.rejects(db.query("SELECT * FROM public.wc_admin_audit"));
  await assert.rejects(
    change(1, { action: "ban", userId: -1, reason: "forged" }),
  );
  await db.exec("RESET ROLE; SET ROLE service_role");
  await assert.rejects(
    change(-1, { action: "role", userId: -1, isAdmin: true, reason: "forged" }),
  );
  await assert.rejects(
    change(1, { action: "role", userId: 1, isAdmin: false, reason: "self" }),
  );
  await assert.rejects(
    change(1, { action: "profile", userId: -1, name: "Changed", reason: "" }),
  );
  assert.equal((await publish("First review")).ok, true);
  const conflict = await publish("Second review");
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.previous.body, "First review");
  assert.equal(
    (await publish("Second review", conflict.previous.updated_at)).ok,
    true,
  );
  assert.equal(
    (await publish("Stale review", conflict.previous.updated_at)).conflict,
    true,
  );
  const current = (await publish("Probe")).previous;
  const competing = await Promise.all([
    publish("Concurrent A", current.updated_at),
    publish("Concurrent B", current.updated_at),
  ]);
  assert.equal(competing.filter((result) => result.ok).length, 1);
  assert.equal(competing.filter((result) => result.conflict).length, 1);
  await change(1, {
    action: "review_edit",
    userId: -1,
    film: "m550",
    body: "Moderated",
    reason: "Spam removed",
  });
  const audit = (
    await db.query(
      "SELECT * FROM public.wc_admin_audit ORDER BY id DESC LIMIT 1",
    )
  ).rows[0];
  assert.ok(["Concurrent A", "Concurrent B"].includes(audit.before_value.body));
  assert.equal(audit.after_value.body, "Moderated");
  await change(1, {
    action: "review_hide",
    userId: -1,
    film: "m550",
    reason: "Hidden",
  });
  assert.deepEqual(
    (await db.query("SELECT public.wc_scores() AS scores")).rows[0].scores,
    {},
  );
  await change(1, {
    action: "review_restore",
    userId: -1,
    film: "m550",
    reason: "Restored",
  });
  assert.deepEqual(
    (await db.query("SELECT public.wc_scores() AS scores")).rows[0].scores.m550,
    [8, 1],
  );
  await db.exec(
    "INSERT INTO public.wc_sessions(token_hash,user_id,expires_at) VALUES('test',-1,now()+interval '1 day')",
  );
  await change(1, {
    action: "ban",
    userId: -1,
    until: "2999-01-01",
    reason: "Abuse",
  });
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM public.wc_sessions WHERE user_id=-1",
      )
    ).rows[0].n,
    0,
  );
  await assert.rejects(publish("Banned write"));
  await change(1, { action: "unban", userId: -1, reason: "Appeal" });
  await change(1, {
    action: "role",
    userId: -2,
    isAdmin: true,
    reason: "Assigned",
  });
  await change(-2, {
    action: "profile",
    userId: -1,
    name: "Updated",
    reason: "Requested",
  });
  await change(1, {
    action: "role",
    userId: -2,
    isAdmin: false,
    reason: "Revoked",
  });
  await assert.rejects(
    change(-2, {
      action: "profile",
      userId: -1,
      name: "Invalid",
      reason: "Revoked",
    }),
  );
  console.log(
    "Moderation checks passed: real PostgreSQL migration, RLS, admin assignment/revocation, bans, session revocation, audit, hidden scores and compare-and-replace reviews",
  );
} finally {
  await db.close();
}
