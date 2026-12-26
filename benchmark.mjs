import { chromium } from "playwright-core";
const browser = await chromium.launch({ channel: "msedge" });
try {
  for (let i = 0; i < 3; i++) {
    const p = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      deviceScaleFactor: 2,
    });
    const c = await p.context().newCDPSession(p);
    await c.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await c.send("Network.enable");
    await c.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 80,
      downloadThroughput: 625000,
      uploadThroughput: 250000,
    });
    await p.addInitScript(() => {
      window.tasks = [];
      window.lcp = 0;
      new PerformanceObserver(list => {
        window.lcp = list.getEntries().at(-1)?.startTime || 0;
      }).observe({type:"largest-contentful-paint", buffered:true});
      const observer = new MutationObserver(() => {
        if (!document.querySelector(".rail .card, .grid .card")) return;
        window.firstCards = Math.round(performance.now());
        observer.disconnect();
      });
      observer.observe(document, {subtree:true, childList:true});
      new PerformanceObserver((l) =>
        tasks.push(...l.getEntries().map((e) => e.duration)),
      ).observe({ type: "longtask" });
    });
    const catalog = p.waitForResponse(r => r.url().includes("/api/catalog?"))
      .then(async r => ({status:r.status(), items:(await r.json()).items?.length ?? 0}))
      .catch(() => ({status:0, items:0}));
    await p.goto(process.argv[2] || "http://127.0.0.1:3210", {
      waitUntil: "domcontentloaded",
    });
    await p.waitForFunction(() =>
      performance
        .getEntriesByType("resource")
        .some((r) => r.name.includes("/api/catalog?")),
    );
    await p.waitForTimeout(500);
    const first = await p.evaluate(() => ({
      firstCards: window.firstCards ?? null,
      lcp: Math.round(window.lcp),
      fcp: Math.round(
        performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
      ),
      js: performance
        .getEntriesByType("resource")
        .filter((e) => e.name.includes(".js"))
        .reduce((n, e) => n + e.encodedBodySize, 0),
      blocking: tasks.reduce((n, t) => n + t - 50, 0),
    }));
    await p
      .getByText("Каталог", { exact: true })
      .first()
      .click({ timeout: 5000 });
    await p.waitForTimeout(500);
    const scroll = await p.evaluate(async () => {
      let a = [],
        t = performance.now();
      for (let i = 0; i < 60; i++) {
        scrollBy(0, 40);
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        a.push(now - t);
        t = now;
      }
      return Math.round(a.sort((a, b) => a - b)[56]);
    });
    await p
      .getByText(/^Актёры ·/)
      .first()
      .click({ timeout: 5000 });
    const input = p.locator('input[placeholder*="фамилии"]');
    await input.waitFor({ timeout: 6000 });
    const typing = await input.evaluate(async (el) => {
      let t = performance.now();
      for (const ch of "Киану") {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        ).set.call(el, el.value + ch);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(r));
      }
      return Math.round(performance.now() - t);
    });
    console.log({ ...first, catalog: await catalog, scrollP95: scroll, typing });
    await p.context().close();
  }
} finally {
  await browser.close();
}
