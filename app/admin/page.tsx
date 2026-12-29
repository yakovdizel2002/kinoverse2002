"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, getSessionToken, notifyReviews } from "../community";
import "./style.css";

type Row = Record<string, unknown> & {
  payload?: Record<string, unknown>;
  wc_profiles?: { name?: string; username?: string };
};
type Edit = {
  title: string;
  source: "remote" | "local";
  command: Record<string, unknown>;
  text?: string;
};
const tabs = [
  ["users", "Пользователи"],
  ["reviews", "Рецензии"],
  ["chat", "Чат"],
  ["guest", "Гостевые рецензии"],
  ["rooms", "Комнаты"],
  ["bans", "IP-блокировки"],
  ["errors", "Ошибки плеера"],
  ["audit", "Действия администраторов"],
  ["localAudit", "Действия в чате"],
] as const;
const text = (value: unknown) => (value == null ? "—" : String(value));

async function local(path: string, body?: unknown) {
  const response = await fetch("/player-api/api/party/admin/" + path, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: {
      Authorization: "Bearer " + getSessionToken(),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      typeof result.detail === "string"
        ? result.detail
        : "Не удалось выполнить запрос",
    );
  return result;
}

export default function AdminPage() {
  const [access, setAccess] = useState<"loading" | "yes" | "no">("loading");
  const [tab, setTab] = useState("users");
  const [q, setQ] = useState("");
  const [ip, setIp] = useState("");
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<Row[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [edit, setEdit] = useState<Edit | null>(null);
  const [reason, setReason] = useState("");
  const [body, setBody] = useState("");
  const [days, setDays] = useState("1");
  const [reload, setReload] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let active = true;
    api<{ me?: { isAdmin?: boolean } }>("chat_identity")
      .then((r) => {
        if (active) setAccess(r.me?.isAdmin ? "yes" : "no");
      })
      .catch(() => {
        if (active) setAccess("no");
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (edit) dialog.current?.showModal();
    else dialog.current?.close();
  }, [edit]);
  useEffect(() => {
    if (access !== "yes") return;
    let active = true;
    setBusy(true);
    setError("");
    setItems([]);
    const remote = ["users", "reviews", "audit"].includes(tab);
    const kind =
      tab === "guest" ? "reviews" : tab === "localAudit" ? "audit" : tab;
    const request = remote
      ? api<{ items: Row[]; total?: number }>("admin_list", { kind, q, page })
      : tab === "errors"
        ? fetch("/api/playback-error", {
            cache: "no-store",
            headers: { Authorization: "Bearer " + getSessionToken() },
          }).then(async (r) => {
            if (!r.ok) throw new Error("Доступ к журналу закрыт");
            return r.json();
          })
        : local(
            "data?" + new URLSearchParams({ kind, q, ip, page: String(page) }),
          );
    request
      .then((r) => {
        if (active) {
          setItems(r.items || []);
          setTotal(r.total ?? null);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [access, tab, page, q, ip, reload]);
  const openEdit = useCallback((value: Edit) => {
    setEdit(value);
    setReason("");
    setBody(value.text ?? "");
    setDays("1");
  }, []);
  async function save() {
    if (!edit || !reason.trim()) return;
    setBusy(true);
    setError("");
    try {
      const command: Record<string, unknown> = {
        ...edit.command,
        reason: reason.trim(),
        ...(edit.text !== undefined ? { body } : {}),
      };
      if (command.action === "ban")
        Object.assign(command, {
          until: new Date(Date.now() + Number(days) * 86400000).toISOString(),
        });
      if (command.action === "ip_ban")
        Object.assign(command, {
          until: Date.now() / 1000 + Number(days) * 86400,
        });
      if (command.action === "profile") Object.assign(command, { name: body });
      if (edit.source === "remote") await api("admin_change", { command });
      else await local("change", command);
      if (String(command.action).startsWith("review_")) notifyReviews();
      setEdit(null);
      setReload((x) => x + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      setBusy(false);
    }
  }
  if (access !== "yes")
    return (
      <main className="adminPage">
        <h1>Администрирование</h1>
        <p role="status">
          {access === "loading"
            ? "Проверяем доступ…"
            : "Доступ закрыт. Войди в назначенный администратором аккаунт."}
        </p>
        <a href="/">На сайт</a>
      </main>
    );
  return (
    <main className="adminPage">
      <header>
        <div>
          <a href="/">← На сайт</a>
          <h1>Администрирование</h1>
        </div>
        <button disabled={busy} onClick={() => setReload((x) => x + 1)}>
          Обновить
        </button>
      </header>
      <nav aria-label="Разделы админки">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            aria-current={tab === id ? "page" : undefined}
            onClick={() => {
              setTab(id);
              setPage(0);
              setQ("");
              setIp("");
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      {["users", "reviews", "chat", "guest"].includes(tab) && (
        <form
          className="adminFilters"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            setQ(String(data.get("q") || ""));
            setIp(String(data.get("ip") || ""));
            setPage(0);
          }}
        >
          <label>
            Поиск
            <input
              name="q"
              key={tab + "q"}
              placeholder={tab === "users" ? "Логин пользователя" : "Текст"}
              maxLength={160}
            />
          </label>
          {["chat", "guest"].includes(tab) && (
            <label>
              IP автора
              <input
                name="ip"
                key={tab + "ip"}
                maxLength={64}
                defaultValue={ip}
              />
            </label>
          )}
          <button>Найти</button>
        </form>
      )}
      {["chat", "guest", "bans"].includes(tab) && (
        <p className="adminHint">
          IP виден только администраторам. Один адрес может быть общим для
          нескольких людей. У старых сообщений IP может отсутствовать.
        </p>
      )}
      {error && (
        <p role="alert" className="adminError">
          {error}
        </p>
      )}
      {busy && <p role="status">Загрузка…</p>}
      {!busy && !items.length && !error && <p>Записей пока нет.</p>}
      <section aria-label="Результаты">
        {items.map((row, index) => {
          const p = row.payload || row;
          const localMessage = tab === "chat" || tab === "guest";
          return (
            <article
              className="adminCard"
              key={text(row.id ?? row.author ?? row.code ?? row.ip) + index}
            >
              {tab === "users" ? (
                <>
                  <h2>
                    {text(row.name)} <small>@{text(row.username)}</small>
                  </h2>
                  <p>
                    ID {text(row.id)} · {text(row.email)} · Telegram{" "}
                    {text(row.telegram_id)}
                  </p>
                  <p>
                    {row.is_admin ? "Администратор" : "Пользователь"} ·{" "}
                    {row.banned_until &&
                    new Date(String(row.banned_until)).getTime() > Date.now()
                      ? "Заблокирован до " + text(row.banned_until)
                      : "Без блокировки"}
                  </p>
                  <div className="adminActions">
                    <button
                      onClick={() =>
                        openEdit({
                          title: "Изменить имя",
                          source: "remote",
                          command: { action: "profile", userId: row.id },
                          text: text(row.name),
                        })
                      }
                    >
                      Изменить имя
                    </button>
                    <button
                      onClick={() =>
                        openEdit({
                          title: "Заблокировать пользователя",
                          source: "remote",
                          command: { action: "ban", userId: row.id },
                        })
                      }
                    >
                      Заблокировать
                    </button>
                    <button
                      onClick={() =>
                        openEdit({
                          title: "Снять блокировку",
                          source: "remote",
                          command: { action: "unban", userId: row.id },
                        })
                      }
                    >
                      Разблокировать
                    </button>
                    <button
                      onClick={() =>
                        openEdit({
                          title: row.is_admin
                            ? "Снять права администратора"
                            : "Назначить администратором",
                          source: "remote",
                          command: {
                            action: "role",
                            userId: row.id,
                            isAdmin: !row.is_admin,
                          },
                        })
                      }
                    >
                      {row.is_admin
                        ? "Снять права"
                        : "Дать права администратора"}
                    </button>
                  </div>
                </>
              ) : localMessage || tab === "reviews" ? (
                <>
                  <h2>
                    {text(
                      p.name ||
                        row.wc_profiles?.name ||
                        (p.wc_profiles as { name?: string } | undefined)
                          ?.name ||
                        "Гость",
                    )}
                  </h2>
                  <p className="adminMessage">{text(p.text ?? p.body)}</p>
                  <p>
                    Фильм {text(p.film)} ·{" "}
                    {row.hidden || row.hidden_at
                      ? "Удалено из публикации"
                      : "Опубликовано"}
                  </p>
                  {localMessage && (
                    <p>
                      IP <strong>{text(row.ip)}</strong> · Аккаунт{" "}
                      {text(row.user_id)} · {text(row.scope)}
                    </p>
                  )}
                  <div className="adminActions">
                    <button
                      onClick={() =>
                        openEdit({
                          title: "Изменить текст",
                          source: localMessage ? "local" : "remote",
                          command: localMessage
                            ? { action: "edit", target: row.id }
                            : {
                                action: "review_edit",
                                userId: row.author,
                                film: row.film,
                              },
                          text: String(p.text ?? p.body ?? ""),
                        })
                      }
                    >
                      Редактировать
                    </button>
                    <button
                      onClick={() =>
                        openEdit({
                          title: "Удалить из публикации",
                          source: localMessage ? "local" : "remote",
                          command: localMessage
                            ? { action: "hide", target: row.id }
                            : {
                                action: "review_hide",
                                userId: row.author,
                                film: row.film,
                              },
                        })
                      }
                    >
                      Удалить
                    </button>
                    <button
                      onClick={() =>
                        openEdit({
                          title: "Восстановить публикацию",
                          source: localMessage ? "local" : "remote",
                          command: localMessage
                            ? { action: "restore", target: row.id }
                            : {
                                action: "review_restore",
                                userId: row.author,
                                film: row.film,
                              },
                        })
                      }
                    >
                      Восстановить
                    </button>
                    {localMessage && Boolean(row.ip) && (
                      <button
                        onClick={() =>
                          openEdit({
                            title:
                              "Заблокировать публикации с IP " + text(row.ip),
                            source: "local",
                            command: { action: "ip_ban", target: row.ip },
                          })
                        }
                      >
                        Заблокировать IP
                      </button>
                    )}
                  </div>
                </>
              ) : tab === "bans" ? (
                <>
                  <h2>{text(row.ip)}</h2>
                  <p>
                    {text(row.reason)} · До{" "}
                    {new Date(Number(row.until) * 1000).toLocaleString()}
                  </p>
                  <button
                    onClick={() =>
                      openEdit({
                        title: "Разблокировать IP",
                        source: "local",
                        command: { action: "ip_unban", target: row.ip },
                      })
                    }
                  >
                    Разблокировать
                  </button>
                </>
              ) : (
                <pre>{JSON.stringify(row, null, 2)}</pre>
              )}
            </article>
          );
        })}
      </section>
      <div className="adminPagination">
        <button
          disabled={busy || page === 0}
          onClick={() => setPage((x) => x - 1)}
        >
          Назад
        </button>
        <span>
          Страница {page + 1}
          {total !== null && " · Записей " + total}
        </span>
        <button
          disabled={
            busy || items.length < 50 || tab === "errors" || tab === "rooms"
          }
          onClick={() => setPage((x) => x + 1)}
        >
          Далее
        </button>
      </div>
      <dialog
        ref={dialog}
        onCancel={(event) => {
          if (busy) event.preventDefault();
          else setEdit(null);
        }}
      >
        <h2>{edit?.title}</h2>
        {edit?.text !== undefined && (
          <label>
            Новый текст
            <textarea
              aria-label="Новый текст"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={edit.command.action === "profile" ? 80 : 3000}
            />
          </label>
        )}
        {["ban", "ip_ban"].includes(String(edit?.command.action)) && (
          <label>
            Срок блокировки
            <select value={days} onChange={(e) => setDays(e.target.value)}>
              <option value="1">1 день</option>
              <option value="7">7 дней</option>
              <option value="30">30 дней</option>
              <option value="365">Год</option>
              {edit?.command.action === "ban" && (
                <option value="36500">Бессрочно</option>
              )}
            </select>
          </label>
        )}
        <label>
          Причина
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            required
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="adminActions">
          <button
            disabled={
              busy ||
              !reason.trim() ||
              (edit?.text !== undefined && !body.trim())
            }
            onClick={save}
          >
            Подтвердить
          </button>
          <button disabled={busy} onClick={() => setEdit(null)}>
            Отмена
          </button>
        </div>
      </dialog>
    </main>
  );
}
