import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const base = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const fixtures = [
  {
    id: -4,
    name: "Яха",
    username: "snusaed2002",
    telegramLinked: true,
    photo: "/fixture-avatar.png",
  },
  {
    id: -5,
    name: "Яков",
    username: "tvyoboss",
    telegramLinked: false,
    email: "fixture@example.test",
    photo: "/fixture-avatar.png",
  },
  {
    id: -6,
    name: "new_user",
    username: "new_user",
    telegramLinked: false,
    photo: null,
  },
];
const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGNsDz3BQApgIkn1qIZRDUNKAwA3EgHEemSMJgAAAABJRU5ErkJggg==",
  "base64",
);
try {
  for (const account of fixtures) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() =>
      localStorage.setItem("wc_session_token", "fixture-session"),
    );
    await page.route("**/fixture-avatar.png", (route) =>
      route.fulfill({ contentType: "image/png", body: image }),
    );
    await page.route("**/functions/v1/wc-community", (route) =>
      route.fulfill({
        headers: { "Access-Control-Allow-Origin": "*" },
        json: {
          me: account,
          ratings: {},
          posts: [],
          scores: {},
          films: [],
          hasTelegramWidget: false,
        },
      }),
    );
    await page.goto(base);
    const profile = page.getByRole("button", {
      name: "Профиль @" + account.username,
      exact: true,
    });
    await profile.waitFor();
    if (account.photo)
      await page.waitForFunction(() => {
        const image = document.querySelector(
          "header nav .accountNavButton img.profileAvatar",
        );
        return image?.complete && image.naturalWidth > 0;
      });
    else
      assert.equal(await profile.locator(".profileAvatarInitial").count(), 1);
    for (const width of [1280, 900, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(
        await profile
          .locator(".profileNames")
          .innerText()
          .then((x) => x.includes("@" + account.username)),
        true,
      );
      const avatar = await profile.locator(".profileAvatar").boundingBox();
      assert.ok(
        avatar.width >= 24 && Math.abs(avatar.width - avatar.height) < 1,
      );
      const box = await profile.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width + 1);
    }
    await profile.click();
    const upload = page.getByRole("button", {
      name: "Выбрать файл аватара",
      exact: true,
    });
    await upload.waitFor();
    assert.equal(
      await page.getByText("Загрузить аватар", { exact: true }).count(),
      0,
    );
    assert.equal(
      await page.getByLabel("Файл аватара", { exact: true }).isVisible(),
      false,
    );
    const chooser = page.waitForEvent("filechooser");
    await upload.focus();
    await page.keyboard.press("Enter");
    await chooser;
    assert.equal(
      (await page.getByText("Telegram подключён", { exact: false }).count()) >
        0,
      account.telegramLinked,
    );
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log(
    "Profile UI checks passed: Telegram/email identities, initials fallback, responsive navigation and keyboard avatar chooser",
  );
} finally {
  await browser.close();
}
