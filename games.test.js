import test from 'node:test'
import assert from 'node:assert/strict'
import {play,publicGame} from './routes/games.js'
import {films,words} from './routes/gameBank.js'

test('difficulty decks cycle independently without leaking answers',()=>{
 let game=null
 for(const level of ['Easy','Medium','Hard']){
   assert.equal(films[level].length,20)
   assert.equal(words[level].length,124)
   for(const mode of ['emoji','trivia','draw','year','shuffle']){
     const seen=new Set()
     const count=mode==='draw'?words[level].length:mode==='year'?5:mode==='shuffle'?films[level].filter(f=>f[0].length>3).length:20
     for(let i=0;i<=count;i++){
       game=play(game,{action:'start',mode,level,id:game?.id},'a',['a','b'],true)
       assert.equal(game.level,level)
       assert.equal(publicGame(game,'b').history,undefined)
       const item=mode==='year'?[...game.options].sort().join('|'):game.answer
       if(i<count) assert.ok(!seen.has(item))
       else assert.notEqual(item,[...seen].at(-1))
       seen.add(item)
       if(game.options) assert.ok(game.options.includes(game.answer))
       game.done=true
     }
   }
 }
})

const move=(game,key,action,value,mode)=>play(game,{id:game?.id,action,value,mode},key,['a','b'],key==='a')
test('unique drawing prompts',()=>{
 assert.equal(new Set(Object.values(words).flat()).size,372)
})
test('artist can win at the threshold, rematch keeps rotation and resets scores',()=>{
 const g=play(null,{action:'start',mode:'draw',target:300},'a',['a','b','c'],true)
 g.scores.a=250
 play(g,{id:g.id,action:'guess',value:g.answer},'b',['a','b','c'],false)
 assert.deepEqual(g.winners,['a'])
 assert.equal(move(g,'b','guess',g.answer),'Round over.')
 const next=move(g,'a','start',null,'draw')
 assert.deepEqual(next.scores,{})
 assert.equal(next.number,1)
 assert.notEqual(next.answer,g.answer)
})
test('guesser wins across modes and cannot change goal mid-match',()=>{
 let g=move(null,'a','start',null,'trivia')
 move(g,'a','reveal')
 g=play(g,{id:g.id,action:'start',mode:'emoji',target:1000},'a',['a','b'],true)
 g.scores.b=400
 move(g,'b','guess',g.answer)
 assert.deepEqual(g.winners,['b'])
 assert.equal(g.done,true)
})
test('artist privacy, permissions and score',()=>{
 assert.equal(typeof move(null,'b','start',null,'draw'),'string')
 const g=move(null,'a','start',null,'draw')
 assert.equal(publicGame(g,'b').answer,undefined)
 assert.equal(publicGame(g,'a').answer,g.answer)
 assert.equal(typeof move(g,'b','clear'),'string')
 assert.equal(typeof move(g,'a','guess',g.answer),'string')
 move(g,'b','guess',g.answer)
 assert.equal(g.scores.a,50)
 assert.ok(g.scores.b>100)
 assert.equal(typeof move(g,'b','guess',g.answer),'string')
 assert.equal(move(g,'a','start',null,'draw').artist,'b')
})
test('choice lock and automatic expiry',()=>{
 const g=move(null,'a','start',null,'trivia')
 move(g,'a','guess',g.options.find(o=>o!==g.answer))
 assert.equal(typeof move(g,'a','guess',g.answer),'string')
 g.deadline=Date.now()-1
 assert.equal(publicGame(g,'b').answer,g.answer)
 assert.equal(typeof move(g,'b','guess',g.answer),'string')
})
