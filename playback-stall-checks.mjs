import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { build } from "esbuild";

const bundle = await build({
  stdin: {resolveDir:process.cwd(),loader:"tsx",contents:`
    import {createRoot} from "react-dom/client";
    import CinemaPlayer from "./app/CinemaPlayer";
    const root=createRoot(document.body.appendChild(document.createElement("main")));
    window.stopTest=()=>root.unmount();
    root.render(<CinemaPlayer rateRef={{current:1}} en={false} caption="Test" onStuck={()=>window.count++}/>);
  `},
  bundle:true, jsx:"automatic", write:false, define:{"process.env.NODE_ENV":'"production"'}
});
const browser = await chromium.launch(process.env.CHROME_BIN
  ? {executablePath:process.env.CHROME_BIN,args:["--disable-gpu","--disable-dev-shm-usage"]}
  : {channel:process.env.BROWSER_CHANNEL || "msedge"});
try {
  const page = await browser.newPage();
  await page.setContent("<body></body>");
  await page.evaluate(()=>{
    let now=0;
    window.count=0;
    performance.now=()=>now;
    const original=window.setInterval;
    window.setInterval=(fn,ms,...args)=>{
      if(ms!==500) return original(fn,ms,...args);
      window.tick=ms=>{ now+=ms; fn(); };
      return 123456;
    };
    const clear=window.clearInterval;
    window.clearInterval=id=>id===123456 ? window.tick=null : clear(id);
  });
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.waitForFunction(()=>!!window.tick);
  const counts=await page.evaluate(()=>{
    const v=document.querySelector("video");
    Object.defineProperties(v,{paused:{value:false,writable:true},seeking:{value:false,writable:true},
      currentTime:{value:0,writable:true}});
    const results=[];
    for(let i=0;i<6;i++) {tick(5000);v.dispatchEvent(new Event("progress"))}
    results.push(count);
    tick(5000);
    results.push(count);
    v.dispatchEvent(new Event("playing"));
    v.currentTime=1;tick(500);
    v.paused=true;tick(30000);v.paused=false;
    v.seeking=true;tick(9000);v.currentTime=98;tick(500);v.seeking=false;
    results.push(count);
    tick(8100);
    results.push(count);
    for(let i=0;i<20;i++){v.currentTime++;tick(1000)}
    results.push(count);
    window.stopTest();
    return results;
  });
  assert.deepEqual(counts,[0,1,1,2,2]);
  assert.equal(await page.evaluate(()=>window.tick===null),true);
  console.log("Slow metadata, deadline, pause, seek, stall, recovery and cleanup passed");
} finally { await browser.close(); }
