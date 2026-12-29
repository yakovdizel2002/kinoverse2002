export function isBanned(user, now = Date.now()) {
  if (!user?.banned_until) return false;
  const expiry = new Date(user.banned_until).getTime();
  return !Number.isFinite(expiry) || expiry > now;
}

export function isAdmin(user) {
  return user?.is_admin === true && !isBanned(user);
}

export async function adminAction(db, actor, data) {
  if (!isAdmin(actor))
    return {
      status: 403,
      body: { detail: "Доступ только для назначенных администраторов" },
    };
  const page = Number(data.page ?? 0);
  if (!Number.isInteger(page) || page < 0 || page > 10000)
    return { status: 400, body: { detail: "Некорректная страница" } };
  if (data.action === "admin_list") {
    const selections = {
      users: [
        "wc_profiles",
        "id,name,username,email,telegram_id,created_at,updated_at,is_admin,banned_until,ban_reason",
        "created_at",
      ],
      reviews: [
        "wc_reviews",
        "author,film,body,rating,updated_at,hidden_at,wc_profiles(name,username)",
        "updated_at",
      ],
      audit: [
        "wc_admin_audit",
        "id,actor,action,target,before_value,after_value,reason,created_at",
        "id",
      ],
    };
    const spec = selections[data.kind];
    if (!spec) return { status: 400, body: { detail: "Неизвестный раздел" } };
    let query = db.from(spec[0]).select(spec[1], { count: "exact" });
    const q = String(data.q ?? "")
      .trim()
      .slice(0, 160);
    if (q && data.kind === "users")
      query = query.ilike("username", "%" + q.replace(/[%_\\]/g, "\\$&") + "%");
    if (q && data.kind === "reviews")
      query = query.ilike("body", "%" + q.replace(/[%_\\]/g, "\\$&") + "%");
    const result = await query
      .order(spec[2], { ascending: false })
      .range(page * 50, page * 50 + 49)
      .throwOnError();
    return { status: 200, body: { items: result.data, total: result.count } };
  }
  if (data.action !== "admin_change")
    return { status: 400, body: { detail: "Неизвестное действие" } };
  const { data: result } = await db
    .rpc("wc_admin_change", { p_actor: actor.id, p_command: data.command })
    .throwOnError();
  return { status: 200, body: result };
}
