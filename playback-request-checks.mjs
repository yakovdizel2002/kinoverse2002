import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({entryPoints:["app/playbackCatalog.ts"],bundle:true,format:"esm",write:false});
const {playbackRequest, episodeVoices, isSeries, raceDirectPlaylists, rememberDirectSource, preferredDirectSource} = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
const info={translations:[{id:"1"},{id:"2"}],seasons:[{number:1,voices:{1:["2"]}}]};
assert.deepEqual(episodeVoices(info,1,1),[{id:"2"}]);
assert.ok(isSeries(["0903747","Во все тяжкие",2008,2,"Драма",9.5,"5 сезонов"]));
assert.ok(isSeries(["001","Example",2020,3,"Anime",8,"2 seasons"]));
assert.equal(isSeries(["m123","Example",2020,1,"Drama",8,"Movie"]), false);
const remembered = [{resolver:"hdrezka",source:"A"}, {resolver:"kodik",source:"B"}];
assert.equal(preferredDirectSource("fixture",remembered),null);
rememberDirectSource("fixture",remembered[1]);
assert.equal(preferredDirectSource("fixture",remembered.map(s=>({...s}))),1);
assert.equal(preferredDirectSource("other",remembered),null);
assert.equal(preferredDirectSource("fixture",[remembered[0]]),null);
for(let i=0;i<65;i++) rememberDirectSource("evict-"+i,remembered[0]);
assert.equal(preferredDirectSource("fixture",remembered),null);
const original = globalThis.fetch;
try {
  for (const [status, count] of [[200,1],[404,1],[503,2],[502,2],[504,2],[0,2]]) {
    let calls=0;
    globalThis.fetch=async()=>{
      calls++;
      if (calls===1 && !status) throw new TypeError("disconnected");
      return new Response(null,{status:calls===1?status:200});
    };
    const r=await playbackRequest("test",new AbortController().signal);
    assert.equal(r.status,status===404?404:200);
    assert.equal(calls,count);
  }
  let busyCalls = 0;
  globalThis.fetch = async () => {
    busyCalls++;
    return new Response(null, {status:503, headers:{"Retry-After":"30"}});
  };
  assert.equal((await playbackRequest("busy",new AbortController().signal)).status,503);
  assert.equal(busyCalls,1);
  const controller=new AbortController();
  let calls=0;
  globalThis.fetch=async()=>{calls++;controller.abort();throw new Error("cancel");};
  await assert.rejects(playbackRequest("test",controller.signal));
  assert.equal(calls,1);
  const failed = new Set();
  let rejectedCalls = 0;
  globalThis.fetch = async input => {
    if (String(input).includes("failed.example")) { rejectedCalls++; return new Response(null,{status:404}); }
    return Response.json({url:"https://video.example/test.m3u8"});
  };
  const sources = [{resolver:"datavex",embed:"https://failed.example/embed"},
    {resolver:"hdrezka",title:"Fixture"}];
  assert.equal((await raceDirectPlaylists(sources,failed,new AbortController().signal)).index,1);
  assert.ok(failed.has(0));
  await raceDirectPlaylists(sources,failed,new AbortController().signal);
  assert.equal(rejectedCalls,1);
  const cancelled = new AbortController(); cancelled.abort();
  const excluded = new Set();
  await assert.rejects(raceDirectPlaylists(sources,excluded,cancelled.signal));
  assert.equal(excluded.size,0);
  const losers = new Set();
  globalThis.fetch = async (input, options) => {
    if (String(input).includes("hdrezka")) return Response.json({url:"https://video.example/test.m3u8"});
    return new Promise((resolve,reject)=>options.signal.addEventListener("abort",()=>reject(options.signal.reason),{once:true}));
  };
  const win = await raceDirectPlaylists([{resolver:"hdrezka",title:"Fixture"},{resolver:"kodik",title:"Fixture"}],losers,new AbortController().signal);
  assert.equal(win.index,0);
  assert.equal(losers.size,0);
} finally { globalThis.fetch=original; }
console.log("Playback retry, cancellation, missing title and episode audio checks passed");
