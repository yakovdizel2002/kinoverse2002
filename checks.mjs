import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {renderToStaticMarkup as render} from 'react-dom/server';
import {createElement as h} from 'react';
const result=await build({entryPoints:['app/library.tsx'],bundle:true,platform:'node',external:['react','react/jsx-runtime'],format:'cjs',write:false})
const target={exports:{}}
new Function('module','require',result.outputFiles[0].text)(target,createRequire(import.meta.url))
const {CommunityScore,actorCount,collection,sources,aliases,Player,playbackFor,canWatch,CardPlayback}=target.exports
const films=collection(false)
const actors=createRequire(import.meta.url)("./app/artists.json")
assert.equal(new Set(actors.map(a=>a[0])).size,actorCount)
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
assert.equal(playbackFor('m20803').length,1)
assert.equal(playbackFor('m31139').length,2)
assert.equal(playbackFor('m20873').length,1)
assert.equal(playbackFor('m20875').length,1)
assert.equal(playbackFor('m20878').length,1)
assert.equal(playbackFor('m43430').length,2)
assert.equal(playbackFor('m330878'),undefined) // the 2014 remake
assert.equal(playbackFor('m27046'),undefined) // the 2007 sequel
const manifest=JSON.parse((await import('node:fs')).readFileSync('app/playback.json','utf8'))
const videoIds=Object.entries(manifest).flatMap(([id, parts]) => {
  assert.match(id,/^[mt]\d+$/)
  assert.ok(parts.length)
  parts.forEach(part=>assert.match(part,/^[a-f0-9]{32}$/))
  return parts
})
assert.equal(new Set(videoIds).size,videoIds.length)

assert.equal(playbackFor('m61293'),undefined) // the 2011 remake must not match
assert.equal(playbackFor('m157336'),undefined)
const office=['m31139','Служебный роман']
assert.ok(canWatch(office))
const officeCard=render(h(CardPlayback,{film:office,en:false,profile:'guest'}))
assert.match(officeCard,/Часть 1/)
assert.match(officeCard,/Часть 2/)
assert.match(officeCard,/https:\/\/rutube\.ru\/video\/fa06aec18ca79638784e8a3e6202c099\//)
assert.doesNotMatch(officeCard,/<iframe/) // External links must never embed a third-party player
const fallback=render(h(CardPlayback,{film:['m61293','Test'],en:false,profile:'guest'}))
assert.match(fallback,/catalogPlayer.*Смотреть/)
assert.doesNotMatch(fallback,/<iframe|<video/)
const home=(await import('node:fs')).readFileSync('app/page.tsx','utf8')
assert.doesNotMatch(home,/watchRow|screenings|Смотреть бесплатно|Watch for free|className="badge"/)
console.log('Catalog, scores and player checks passed')
const rows=JSON.parse((await import('node:fs')).readFileSync('app/ruTitles.json','utf8'))
assert.deepEqual(rows.map(x=>x.ru.id).sort(),Object.keys(manifest).sort())
for(const r of rows){
 assert.equal(r.ru.id,r.en.id)
 assert.equal(r.ru.year,r.en.year)
 assert(!aliases[r.ru.id]&&!films.some(f=>f[0]===r.ru.id))
}
const anime=render(h(CardPlayback,{film:['t31910','Наруто'],en:false,profile:'guest'}))
assert.match(anime,/Серия 5/)
assert.match(anime,/catalogPlayer.*Смотреть/)
assert.doesNotMatch(anime,/play\/embed|<iframe/)
assert.doesNotMatch(anime,/Мосфильм|<iframe/)
assert.equal(playbackFor('t46260'),undefined)
console.log(rows.length,'RU titles',videoIds.length,'videos')
