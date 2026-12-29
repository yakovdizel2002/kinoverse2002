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
assert.equal(new Set(films.map(f=>f[0])).size,films.length)
const topFilms=createRequire(import.meta.url)("./top-films.json")
const ids=new Set(films.map(f=>f[0]))
assert.equal(new Set(topFilms).size,2000)
assert.ok(topFilms.every(id=>id.startsWith('m')&&(ids.has(id)||aliases[id])))
assert.deepEqual(collection(true).map(f=>f[0]),films.map(f=>f[0]))
assert.ok(films.every(f=>!aliases[f[0]]&&f[1]&&f[10]))
const film=films[0]
const rating=scores=>render(h(CommunityScore,{film,en:false,scores}))
assert.match(rating({}),/Рецензий с оценкой.*0/)
assert.match(rating({}),/10\.0 \/ 10/)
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
const directManifest=JSON.parse((await import('node:fs')).readFileSync('app/directSources.json','utf8'))
const catalogIds=new Set(films.map(f=>f[0]))
for(const row of rows)assert(catalogIds.has(row.ru.id)||manifest[row.ru.id]||directManifest[row.ru.id],'RU title missing from catalog '+row.ru.id)
for(const [id,list] of Object.entries(directManifest)){
 assert.ok(list.length)
 for(const s of list)assert(['cinemar','datavex','seasonvar'].includes(s.resolver))
}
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

const historyBundle=await build({entryPoints:['app/history.tsx'],bundle:true,platform:'node',external:['react','react/jsx-runtime'],format:'cjs',write:false})
const historyModule={exports:{}},cache=new Map()
new Function('module','require','localStorage','window',historyBundle.outputFiles[0].text)(
  historyModule,createRequire(import.meta.url),
  {getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v)},new EventTarget())
const {readWatch,recordWatch,History,clock}=historyModule.exports
const progress={film,season:3,episode:2,voice:"dub",position:12.4,duration:30,updated:1,done:false}
recordWatch("guest",progress)
recordWatch("guest",{...progress,episode:3,updated:2})
recordWatch("guest",{...progress,position:30,done:true,updated:3})
assert.equal(readWatch("account").length,0)
const historyRows=readWatch("guest")
assert.deepEqual(historyRows.map(x=>[x.episode,x.done]),[[2,true],[3,false]])
assert.equal(clock(3672),"1:01:12")
const historyView=render(h(History,{items:historyRows,en:false,onPlay:()=>{}}))
assert.match(historyView,/С3 · Э2 · Просмотрено/)
assert.match(historyView,/С3 · Э3 · 00:12 \/ 00:30/)
assert.match(historyView,/aria-valuenow="100"/)
console.log("Watch history checks passed")

const searchBundle=await build({stdin:{contents:'export * from "./app/search";export {films} from "./app/data";export {extra} from "./app/cast";export {englishFilms} from "./app/english";',resolveDir:process.cwd()},bundle:true,platform:'node',write:false})
const searchModule={exports:{}}
new Function('module','require',searchBundle.outputFiles[0].text)(searchModule,createRequire(import.meta.url))
const {buildIndex,searchTitles,remoteTitle,fallbackTerms,films:originals,extra,englishFilms}=searchModule.exports
const catalog=[...originals,...extra[0],...films]
const index=buildIndex(catalog,[...englishFilms,...extra[1],...collection(true)],aliases)
const fullIds=new Set([...catalog.map(f=>f[0]),...rows.map(r=>r.ru.id)])
assert.equal(fullIds.size,catalog.length+rows.length)
assert.equal(new Set([...fullIds].map(id=>aliases[id]||id)).size,fullIds.size)
for(const id of [...Object.keys(manifest),...Object.keys(directManifest)]){
 assert(fullIds.has(aliases[id]||id),'source for missing card '+id)
}
assert.ok(topFilms.every(id=>fullIds.has(aliases[id]||id)))
for(const [query,id] of Object.entries({
  'соус парк':'t2190','сауспарк':'t2190','саус прак':'t2190','south prk':'t2190',
  'ыщгер зфкл':'t2190','юж парк':'t2190','нарута':'t46260','ван пис':'t37854',
  'игра престлов':'0944947','интреселлар':'0816692','аватра':'m19995',
  'потер гари':'m671','гар пот':'m671','braking bad':'0903747','рек и морти':'t60625',
  'атака тит':'2560140','гладиатр':'m98','titanic':'m597','гамп форрест':'m13'
})){
 const hits=searchTitles(index,query)
 const best=[...hits].sort((a,b)=>b[1]-a[1])[0]
 assert.equal(best?.[0],id,query)
}
assert.equal(remoteTitle("соус парк",index,searchTitles(index,"соус парк")),"South Park")
assert.equal(searchTitles(index,"   ...").size,0)
assert.deepEqual(fallbackTerms('Забытый перулок'),['забытый','перулок'])
console.log('Search checks passed;',fullIds.size,'unique titles, including all 2000 top films')
