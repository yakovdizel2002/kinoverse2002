// UI integration checks use stubbed network responses. Backend permissions are
// separately exercised against SQLite/FastAPI and PostgreSQL in other suites.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const base = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const bundle = await build({
  stdin: {
    contents: `
import {createRoot} from 'react-dom/client';
import ReviewComposer from './app/ReviewComposer';
import AvatarUpload from './app/AvatarUpload';
createRoot(document.getElementById('root')).render(<>
  <ReviewComposer film="m550" onPublished={async()=>{window.published=(window.published||0)+1}}/>
  <AvatarUpload account={{id:7,name:'Яков',username:'tvyoboss'}} onSaved={user=>{window.avatar=user.photo}}/>
</>);`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  write: false,
  jsx: "automatic",
  define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
});
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) =>
    console.error("Browser fixture error:", error.message),
  );
  page.setDefaultTimeout(10000);
  let changes = 0;
  const publications = [];
  await page.route("**/__component-checks", (route) =>
    route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }),
  );
  await page.route("**/functions/v1/wc-community", (route) => {
    const body = route.request().postDataJSON();
    if (body.action === "publish") publications.push(body);
    return route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      contentType: "application/json",
      body: JSON.stringify(
        body.action === "publish" && !body.expectedPrevious
          ? {
              conflict: true,
              previous: {
                body: "Предыдущая рецензия",
                updated_at: "2026-01-01T00:00:00Z",
              },
            }
          : { ok: true },
      ),
    });
  });
  await page.route("**/player-api/api/party/reviews/notify", (route) =>
    route.fulfill({ json: { ok: true } }),
  );
  await page.route("**/player-api/api/party/avatar", (route) => {
    changes++;
    return route.fulfill({
      json: { me: { id: 7, photo: "/test-avatar.webp" } },
    });
  });
  await page.goto(base + "/__component-checks");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page
    .getByRole("textbox", { name: "Моя рецензия" })
    .fill("Новая рецензия");
  assert.equal(
    await page
      .getByRole("button", { name: "Опубликовать", exact: true })
      .count(),
    1,
  );
  await page.getByRole("button", { name: "Опубликовать", exact: true }).click();
  await page.getByText("Предыдущая рецензия", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Оставить", exact: true }).click();
  assert.equal(publications.length, 1);
  assert.equal(
    await page.getByRole("textbox", { name: "Моя рецензия" }).inputValue(),
    "Предыдущая рецензия",
  );
  await page
    .getByRole("textbox", { name: "Моя рецензия" })
    .fill("Новая рецензия");
  await page.getByRole("button", { name: "Опубликовать", exact: true }).click();
  await page.getByRole("button", { name: "Заменить", exact: true }).click();
  await page.waitForFunction(() => window.published === 1);
  assert.equal(publications.at(-1).expectedPrevious, "2026-01-01T00:00:00Z");
  await page.getByLabel("Файл аватара", { exact: true }).setInputFiles({
    name: "huge.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.alloc(2 * 1024 * 1024 + 1),
  });
  await page.getByText("Максимальный размер — 2 МБ", { exact: true }).waitFor();
  assert.equal(changes, 0);
  assert.equal(
    await page.getByText("Загрузить аватар", { exact: true }).count(),
    0,
  );
  const choose = page.waitForEvent("filechooser");
  await page
    .getByRole("button", { name: "Выбрать файл аватара", exact: true })
    .click();
  const chooser = await choose;
  await chooser.setFiles({
    name: "small.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "fixture upload, server decoding covered by Python tests",
    ),
  });
  await page.waitForFunction(() => window.avatar === "/test-avatar.webp");
  assert.equal(changes, 1);
  // Reproduce the exact width/height attribute mismatch from the poster bug.
  await page.setContent(
    '<div class="filmLink"><img width="342" height="513"><span>Film</span></div><div class="peopleGrid"><button><img width="185" height="185">Actor</button></div>',
  );
  await page.addStyleTag({ content: readFileSync("app/style.css", "utf8") });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const poster = await page.locator(".filmLink img").boundingBox();
    const actor = await page.locator(".peopleGrid img").boundingBox();
    assert.equal(poster.height, 63);
    assert.equal(poster.width, 42);
    assert.ok(Math.abs(actor.width - actor.height) < 1);
  }
  let allowed = false;
  let userLists = 0;
  const commands = [];
  const admin = await browser.newPage();
  await admin.route("**/functions/v1/wc-community", (route) => {
    const data = route.request().postDataJSON();
    if (data.action === "admin_list") userLists++;
    if (data.action === "admin_change") commands.push(data.command);
    return route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      contentType: "application/json",
      body: JSON.stringify(
        data.action === "chat_identity"
          ? { me: { id: 1, isAdmin: allowed } }
          : { items: [], total: 0 },
      ),
    });
  });
  await admin.goto(base + "/admin");
  await admin.getByText(/Доступ закрыт/).waitFor();
  assert.equal(userLists, 0);
  allowed = true;
  await admin.route("**/player-api/api/party/admin/data?**", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "test",
            scope: "global",
            ip: "203.0.113.7",
            hidden: 0,
            payload: { text: "Тестовое сообщение", name: "Гость" },
          },
        ],
        total: 1,
      },
    }),
  );
  await admin.route("**/player-api/api/party/admin/change", (route) => {
    commands.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await admin.reload();
  await admin.getByRole("button", { name: "Чат", exact: true }).click();
  await admin.getByText("203.0.113.7", { exact: true }).waitFor();
  await admin.getByRole("button", { name: "Удалить", exact: true }).click();
  await admin.getByLabel("Причина", { exact: true }).fill("Спам");
  await admin.getByRole("button", { name: "Подтвердить", exact: true }).click();
  await admin.waitForFunction(() => !document.querySelector("dialog[open]"));
  assert.deepEqual(commands.at(-1), {
    action: "hide",
    target: "test",
    reason: "Спам",
  });
  const catalog = await browser.newPage();
  const errors = [];
  catalog.on("pageerror", (error) => errors.push(error.message));
  await catalog.route("**/functions/v1/wc-community", (route) =>
    route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      json: { me: null, posts: [], ratings: {}, scores: {}, films: [] },
    }),
  );
  await catalog.goto(base);
  await catalog
    .getByRole("button", { name: "Каталог", exact: true })
    .first()
    .click();
  await catalog.getByRole("button", { name: "Фильтры", exact: true }).click();
  assert.deepEqual(
    await catalog
      .locator("#filterOptions select")
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("aria-label")),
      ),
    ["Жанр", "Сортировка", "Год", "Страна"],
  );
  assert.equal(
    await catalog.getByText("С плеером на русском", { exact: true }).count(),
    0,
  );
  for (const route of [
    "/movies",
    "/series",
    "/anime",
    "/doramas",
    "/genre/dramy",
    "/film/m550",
  ]) {
    const response = await catalog.goto(base + route, {
      waitUntil: "domcontentloaded",
    });
    assert.equal(response.status(), 200);
  }
  assert.deepEqual(errors, []);
  assert.equal((await fetch(base + "/api/playback-error")).status, 403);
  console.log(
    "UI checks passed: one publish button, keep/replace workflow, avatar limits, image geometry at 390/1280px, denied panel and private log, admin deletion, filter order and 7 page smoke check",
  );
} finally {
  await browser.close();
}
