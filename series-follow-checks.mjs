import assert from "node:assert/strict";
import { build } from "esbuild";
import { createSeriesHandler, airedEpisode } from "./supabase/functions/wc-series/core.mjs";

const {outputFiles} = await build({ entryPoints:["app/seriesFollow.ts"], bundle:true, platform:"node", format:"esm", write:false, define:{"process.env.NEXT_PUBLIC_SERIES_FOLLOW_IDS":JSON.stringify("1398, 60059")} });
const ui = await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
assert.equal(ui.followLink("t1398"), "https://t.me/WCinemaBot?start=follow_1398");
assert.equal(ui.followLink("m1398"), null);
assert.equal(ui.followLink("t1399"), null);
assert.equal(ui.episodeLinkTarget("?tgWebAppStartParam=series_t1398"), "t1398");
assert.equal(ui.episodeLinkTarget("", "#tgWebAppStartParam=series_t1398"), "t1398");
assert.equal(ui.episodeLinkTarget("?tgWebAppStartParam=series_m1398"), null);

const date = new Date("2026-12-20T08:00:00Z");
const episode = (n, date = "2026-12-18") => ({air_date:date, season_number:3, episode_number:n});
assert.equal(airedEpisode(episode(9, "2026-12-20"),"2026-12-20"),null);
assert.equal(airedEpisode({...episode(9),season_number:0},"2026-12-20"),null);
let latest = episode(5);
let seq = 0, calls = [], info = 0;
const rows = new Map();
const db = {
  async subscribe(chat, tmdb, locale, cursor) {
    const found = [...rows.values()].find(x => x.chat_id === chat && x.tmdb_id === tmdb);
    if (found) return {id:found.id,added:false};
    const id = "550e8400-e29b-41d4-a716-" + String(++seq).padStart(12,"0");
    rows.set(id, {id, chat_id:chat, tmdb_id:tmdb, locale, cursor});
    return {id, added:true};
  },
  async unsubscribe(id, owner) {
    const found = rows.get(id);
    if (found?.chat_id !== owner) return null;
    rows.delete(id);
    return found;
  },
  async list() { return [...rows.values()].map(x=>({...x})); },
  async claim(id, before, after) {
    const found = rows.get(id);
    if (!found || found.cursor !== before) return false;
    found.cursor = after;
    return true;
  },
};
const handler = createSeriesHandler({
  db, allow:new Set([1398,60059]), webhookSecret:"mock-telegram-only", cronSecret:"mock-cron-only",
  now:()=>date, show:async ()=>{info++; return {name:"Сериал", original_name:"Show", last_episode_to_air:latest}},
  bot:async (method,payload)=>{calls.push({method,payload}); return {}},
});
const request=(mode,headers,data)=>handler(new Request("https://test.invalid/wc-series?mode="+mode,{method:"POST",headers,body:data === undefined ? undefined : JSON.stringify(data)}));
const webhook=data=>request("telegram",{"x-telegram-bot-api-secret-token":"mock-telegram-only"},data);
const check=()=>request("check",{"x-wc-cron-secret":"mock-cron-only"});
const msg=(chat,show=1398)=>({message:{chat:{id:chat,type:"private"},from:{id:chat},text:"/start follow_"+show}});
const callback=(chat,id,from=chat)=>({callback_query:{id:"q1",data:"wc_unfollow:"+id,from:{id:from},message:{chat:{id:chat,type:"private"},message_id:7}}});
assert.equal((await request("telegram",{},msg(7))).status,401);
assert.equal((await request("check",{"x-wc-cron-secret":"mock-telegram-only"})).status,401);
assert.equal(info,0);
assert.equal((await webhook(msg(7,999))).status,200);
assert.equal(info,0);
assert.equal((await (await webhook(msg(7))).json()).status,"subscribed");
assert.equal((await (await webhook(msg(7))).json()).status,"already_subscribed");
await webhook(msg(8));
const first = [...rows.values()].find(row=>row.chat_id===7).id;
calls=[];
info=0;
assert.deepEqual(await (await check()).json(),{shows:1,sent:0,failed:0});
assert.equal(info,1);
assert.deepEqual(calls,[]);
latest=episode(7,"2026-12-19");
const results=await Promise.all([check(),check()]).then(x=>Promise.all(x.map(r=>r.json())));
assert.equal(results.reduce((sum,r)=>sum+r.sent,0),2);
assert.equal(calls.length,2);
assert.ok(calls.every(({payload})=>payload.text.includes("есть новые серии") && payload.text.includes("серия 7") && !payload.text.includes("смотреть в WCinema")));
const key=calls.find(c=>c.payload.chat_id===7).payload.reply_markup.inline_keyboard[0][1];
assert.deepEqual(key,{text:"Не следить",callback_data:"wc_unfollow:"+first});
assert.equal((await (await webhook(callback(7,first,8))).json()).status,"ignored");
assert.equal((await (await webhook(callback(8,first))).json()).status,"inactive");
assert.equal(rows.size,2);
assert.equal((await (await webhook(callback(7,first))).json()).status,"unsubscribed");
assert.equal(rows.size,1);
assert.equal(calls.at(-1).payload.reply_markup.inline_keyboard[0].length,1);
calls=[];
latest=episode(8,"2026-12-19");
assert.equal((await (await check()).json()).sent,1);
assert.ok(calls.every(({payload})=>payload.chat_id===8));
await webhook(msg(7));
await webhook(callback(7,first));
assert.ok([...rows.values()].find(row=>row.chat_id===7));
console.log("Series follow checks passed: allowlist, authenticated routes, initial baseline, batch alerts, concurrent deduplication, one-tap opt-out, stale buttons, and links");
