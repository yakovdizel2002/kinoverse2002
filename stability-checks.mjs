import {chromium} from "playwright-core";
import {build} from "esbuild";
import assert from "node:assert/strict";

const bundle = await build({
  stdin: {loader:"tsx", resolveDir:process.cwd(), contents:`
import {createRoot} from "react-dom/client";
import {WatchPartyRoom} from "./app/WatchPartyRoom";
import {WatchPartyClient} from "./app/watchParty";
import {CardPlayback} from "./app/library";
const root=createRoot(document.body.appendChild(document.createElement("main")));
const film={id:"m123",title:"Test",year:2001};
WatchPartyClient.prototype.connect=function(){
  this.handlers.onSnapshot({film,state:{playing:false,position:0,playbackRate:1}});
};
WatchPartyClient.prototype.computeExpectedPosition=()=>0;
window.room=()=>root.render(<WatchPartyRoom films={[]} account={null} initialCode="TEST" t={ru=>ru}/>);
root.render(<CardPlayback profile="test" en={false} film={["m123","Test",2001,0,0,0,"movie"]}/>);
`},
  bundle:true, jsx:"automatic", write:false, define:{"process.env":"{}"},
});
const browser=await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN, args: ["--disable-dev-shm-usage"] } : { channel: process.env.BROWSER_CHANNEL || "msedge" });
try {
  const page=await browser.newPage();
  page.setDefaultTimeout(9500);
  page.on("pageerror", e=>console.error(e));
  await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:"<body></body>"}));
  await page.goto("http://localhost/");
  await page.evaluate(()=>{
    let calls=0;
    window.fetch=async input=>{
      const url=String(input);
      if(url.includes("/api/title"))return Response.json({kind:"movie",seasons:[],translations:[{id:"1",name:"A"},{id:"2",name:"B"}]});
      if(!url.includes("/api/stream"))return Response.json({});
      window.calls=++calls;
      if(calls===1)return Response.json({streams:[]});
      return Response.json({streamUrl:"/a.mp4",mirrors:["a","b","c"].map((id,i)=>({url:"/"+id+".mp4",translation:String(i+1)}))});
    };
    // Simulate playback deterministically, without a network or codec.
    Object.defineProperties(HTMLMediaElement.prototype,{
      currentTime:{get(){return this.at||0},set(n){this.at=n}},
      paused:{get(){return !this.running}},
      duration:{get(){return 600}},
      play:{value(){this.running=true;this.dispatchEvent(new Event("play"));return Promise.resolve()}},
    });
    document.addEventListener("error",e=>{if(e.isTrusted && e.target.tagName==="VIDEO")e.stopImmediatePropagation()},true);
  });
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText("Смотреть",{exact:true}).click();
  await page.getByText("Видео пока нет",{exact:true}).waitFor();
  await page.evaluate(()=>window.room());
  const first=page.locator('video[src="/a.mp4"]');
  await first.evaluate(v=>{v.currentTime=47;v.play()});
  const second=page.locator('video[src="/b.mp4"]');
  await second.waitFor({state:"attached"});
  await second.dispatchEvent("loadedmetadata");
  assert.equal(await second.evaluate(v=>v.currentTime),47);
  await page.getByText(/Озвучка изменена/).waitFor();
  await second.dispatchEvent("error");
  const third=page.locator('video[src="/c.mp4"]');
  await third.dispatchEvent("loadedmetadata");
  assert.equal(await third.evaluate(v=>v.currentTime),47);
  assert.equal(await page.evaluate(()=>window.calls),2);
  console.log("Empty video, stall, translation notice, error recovery, position and request count OK");
} finally { await browser.close(); }
