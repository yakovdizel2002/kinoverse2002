import { chromium } from "playwright-core";
import { build } from "esbuild";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bundle = await build({
  stdin: {
    contents: `
import {createRoot} from "react-dom/client";
import CinemaPlayer from "./app/CinemaPlayer";
import {reportStart} from "./app/viewingFeed";
window.starts = []; window.nextEpisodes = 0;
window.fetch = async (_, options) => {
  window.starts.push(JSON.parse(options.body));
  return new Response(null, {status:204});
};
createRoot(document.querySelector("dialog")).render(<CinemaPlayer onNextEpisode={() => window.nextEpisodes++} rateRef={{current:1}} muted en={false} caption="Test" onPlaying={() => reportStart("m10378")}/>)
`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  define: { "process.env.NEXT_PUBLIC_FUNCTIONS_URL": '""', "process.env.NEXT_PUBLIC_STANDALONE": '"0"' },
  jsx: "automatic",
  write: false,
});
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN, args: ["--disable-dev-shm-usage"] } : { channel: process.env.BROWSER_CHANNEL || "msedge" });
try {
  const p = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  p.setDefaultTimeout(5000);
  await p.setContent(
    '<meta name="viewport" content="width=device-width, initial-scale=1"><dialog></dialog>',
  );
  for (const file of ["style", "CinemaPlayer"])
    await p.addStyleTag({
      content: readFileSync("app/" + file + ".css", "utf8"),
    });
  await p.addScriptTag({ content: bundle.outputFiles[0].text });
  const screen = p.locator(".wcScreen"),
    video = p.locator("video");
  await video.evaluate(async (v) => {
    document.querySelector("dialog").showModal();
    const canvas = document.createElement("canvas"),
      ctx = canvas.getContext("2d");
    setInterval(() => ctx.fillRect(0, 0, 300, 150), 80);
    v.srcObject = canvas.captureStream(10);
    await v.play();
  });
  await video.evaluate(async v => { v.pause(); await v.play(); });
  assert.deepEqual(await p.evaluate(() => window.starts), [
    { action: "viewing_start", film: "m10378" },
  ]);
  const full = p.locator(".wcBar button").last(),
    mini = p.locator(".wcBar button").nth(-2);
  for (const denied of [true, false]) {
    await p.evaluate((deny) => {
      for (const name of ["fullscreenEnabled", "pictureInPictureEnabled"])
        Object.defineProperty(document, name, {
          value: deny,
          configurable: true,
        });
      Element.prototype.requestFullscreen =
        HTMLVideoElement.prototype.requestPictureInPicture = () =>
          Promise.reject(new Error("blocked"));
    }, denied);
    for (const [width, height] of [
      [390, 844],
      [844, 390],
      [320, 640],
    ]) {
      await p.setViewportSize({ width, height });
      await full.tap();
      await p.locator('[data-view="wide"]').waitFor();
      const rect = await screen.boundingBox();
      assert.equal(rect.width, width);
      assert.equal(rect.height, height);
      await full.tap();
      await mini.tap();
      await p.locator('[data-view="mini"]').waitFor();
      const win = await screen.boundingBox();
      assert.ok(win.width < width && win.y + win.height <= height);
      await mini.tap();
      assert.equal(await screen.getAttribute("data-view"), "inline");
      assert.equal(await video.evaluate((v) => v.paused), false);
    }
  }
  await video.dispatchEvent("ended");
  await p.getByRole("button", {name:"Отмена", exact:true}).click();
  assert.equal(await p.locator(".wcAutoNext").count(), 0);
  await video.dispatchEvent("ended");
  await video.dispatchEvent("playing");
  assert.equal(await p.locator(".wcAutoNext").count(), 0);
  await video.dispatchEvent("ended");
  await p.getByRole("button", {name:"Смотреть сейчас", exact:true}).click();
  assert.equal(await p.evaluate(() => window.nextEpisodes), 1);
  console.log("Mobile fullscreen and mini-player fallbacks passed");
} finally {
  await browser.close();
}
