import { build } from "esbuild";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const bundle = await build({
  stdin: { contents: `
    import {createRoot} from "react-dom/client";
    import {CardPlayback, collection} from "./app/library";
    const root = createRoot(document.querySelector("main"));
    window.mount = id => root.render(<CardPlayback key={id} film={collection(false).find(f=>f[0]===id)} profile="guest" en={false}/>);
    window.mount("m10378");
  `, loader:"tsx", resolveDir:process.cwd() },
  bundle:true, jsx:"automatic", write:false, define:{"process.env":"{}"},
});
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN, args: ["--disable-dev-shm-usage"] } : { channel: process.env.BROWSER_CHANNEL || "msedge" });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const calls = [];
  await page.route("**/*", async r => {
    const url = new URL(r.request().url());
    if (r.request().isNavigationRequest()) return r.fulfill({contentType:"text/html",body:"<main></main>"});
    if (url.pathname.endsWith("/api/title")) {
      calls.push("title");
      return r.fulfill({json:{kind:"movie",translations:[{id:"1",name:"Test"}]}});
    }
    if (url.pathname.endsWith("/api/stream")) {
      calls.push("stream");
      return r.fulfill({json:{streamUrl:"/sample.mp4",mirrors:[{url:"/backup.mp4"}]}});
    }
    if (r.request().resourceType()==="media") return;
    return r.abort();
  });
  await page.goto("https://cinema.test/");
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const watch = () => page.locator(".player .primary").click();
  const video = page.locator("video");
  const expectSource = part => page.waitForFunction(part=>document.querySelector("video")?.src.includes(part),part);
  await watch();
  await expectSource("/open-films/m10378.mp4");
  await video.evaluate(v=>{v.currentTime=47;v.dispatchEvent(new Event("error"))});
  await expectSource("archive.org/download/");
  await video.dispatchEvent("error");
  await expectSource("/sample.mp4");
  await video.evaluate(v=>{Object.defineProperty(v,"duration",{value:600}); v.dispatchEvent(new Event("loadedmetadata"))});
  assert.equal(await video.evaluate(v=>v.currentTime),47);
  await video.dispatchEvent("error");
  await expectSource("/backup.mp4");
  await page.locator(".catalogControls select").first().selectOption({label:"VPS"});
  await expectSource("/open-films/m10378.mp4");
  assert.deepEqual(calls,["title","stream"]);
  await page.evaluate(()=>window.mount("m45745"));
  await watch();
  await expectSource("/open-films/m45745.mp4");
  assert.equal(await video.count(),1);
  await page.evaluate(()=>window.mount("m140607"));
  await watch();
  await expectSource("/sample.mp4");
  assert.deepEqual(calls,["title","stream","title","stream"]);
  assert.equal(await page.locator(".catalogControls select").count(),1);
  console.log("VPS, Archive, catalog, mirror, position, manual selection and title isolation passed");
} finally { await browser.close(); }

