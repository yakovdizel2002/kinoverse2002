import { build } from "esbuild";
import assert from "node:assert/strict";
const { outputFiles } = await build({
  stdin: { contents: "export { pickRecommendations } from './app/recommendations'; export { collection, aliases } from './app/library'; export { films } from './app/data'; export { englishFilms } from './app/english';", loader: "ts", resolveDir: process.cwd() },
  bundle: true, platform: "node", format: "esm", write: false,
});
const { pickRecommendations, collection, films, englishFilms, aliases } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64")
);
const catalog = [...films, ...collection(false)];
const byId = new Map(catalog.map(f => [f[0], f]));
const watch = (id, done = true, updated = 1) => ({ film: byId.get(id), done, updated });
const choose = (history, notes = {}) => pickRecommendations(catalog, history, notes, aliases, false);
assert.equal(choose([]), null);
assert.equal(choose([watch("t1398", false)]), null);
assert.equal(choose([watch("t1398")]).anchor[0], "t1398");
assert.deepEqual(choose([watch("t1398")]).items.map(x => x.film[0]), ["m238","m769","m524"]);
assert.deepEqual(choose([watch("t1398"), watch("m238", false)], { m769: { seen: true } }).items.map(x => x.film[0]), ["m524"]);
assert.equal(choose([watch("t1398")], { t1398: { rating: 2 } }), null);
assert.equal(choose([watch("t1398", true, 10)], { m807: { rating: 9 } }).anchor[0], "m807");
assert.equal(choose([], { "0816692": { like: true } }).anchor[0], "0816692");
assert.ok(choose([watch("t1398")]).items.every(x => /[А-Яа-я]/.test(x.why)));
assert.equal(pickRecommendations([...englishFilms,...collection(true)], [watch("t1398")], {}, aliases, true).anchor[1], "The Sopranos");
assert.equal(pickRecommendations(catalog, [], {"0816692":{like:true},"m157336":{seen:true}}, aliases, false).items.length, 3);
const seeds = [...new Set(catalog.map(f => aliases[f[0]] || f[0]))].filter(id => choose([], { [id]: { like: true } }));
assert.equal(seeds.length, 36);
assert.ok(seeds.every(id => choose([], { [id]: { like: true } }).items.length === 3));
console.log("Recommendations checks passed: 36 real catalog anchors, watched filtering, favorite priority, aliases, and localization");
