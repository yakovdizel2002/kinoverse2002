import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({entryPoints:["app/playbackCatalog.ts"],bundle:true,format:"esm",write:false});
const {playbackRequest, episodeVoices, isSeries} = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
const info={translations:[{id:"1"},{id:"2"}],seasons:[{number:1,voices:{1:["2"]}}]};
assert.deepEqual(episodeVoices(info,1,1),[{id:"2"}]);
assert.ok(isSeries(["0903747","Во все тяжкие",2008,2,"Драма",9.5,"5 сезонов"]));
assert.ok(isSeries(["001","Example",2020,3,"Anime",8,"2 seasons"]));
assert.equal(isSeries(["m123","Example",2020,1,"Drama",8,"Movie"]), false);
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
} finally { globalThis.fetch=original; }
console.log("Playback retry, cancellation, missing title and episode audio checks passed");
