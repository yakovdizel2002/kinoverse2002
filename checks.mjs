import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {renderToStaticMarkup as render} from 'react-dom/server';
import {createElement as h} from 'react';
const result=await build({entryPoints:['app/library.tsx'],bundle:true,platform:'node',external:['react','react/jsx-runtime'],format:'cjs',write:false})
const target={exports:{}}
new Function('module','require',result.outputFiles[0].text)(target,createRequire(import.meta.url))
const {CommunityScore,actors,collection,sources,aliases,Player}=target.exports
const films=collection(false)
assert.equal(new Set(actors.map(a=>a[0])).size,2000)
assert.equal(new Set(films.map(f=>f[0])).size,1000)
assert.deepEqual(collection(true).map(f=>f[0]),films.map(f=>f[0]))
assert.ok(films.every(f=>!aliases[f[0]]&&f[1]&&f[10]))
const film=films[0]
const rating=scores=>render(h(CommunityScore,{film,en:false,scores}))
assert.match(rating({}),/Стартовая/)
assert.match(rating({}),/10 \/ 10/)
assert.doesNotMatch(rating(null),/10 \/ 10/)
assert.match(rating({m10378:[7,1]}),/7.0 \/ 10/)
assert.match(rating({m10378:[17,2]}),/8.5 \/ 10/)
assert.equal(Object.keys(sources).length,3)
for(const f of films.slice(0,3))assert.match(render(h(Player,{film:f,en:false,profile:'guest'})),/Смотреть</)
const home=(await import('node:fs')).readFileSync('app/page.tsx','utf8')
assert.doesNotMatch(home,/watchRow|screenings|Смотреть бесплатно|Watch for free|className="badge"/)
console.log('Catalog, scores and player checks passed')
