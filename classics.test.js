import test from 'node:test'
import assert from 'node:assert/strict'
import {play,publicGame} from './routes/games.js'

const keys=['a','b','c']
const start=mode=>play(null,{action:'start',mode,players:['a','b']},'a',keys,true)
const move=(g,value,key=g.players[g.active])=>play(g,{action:'move',id:g.id,value,step:g.step},key,keys,key==='a')
test('hands stay secret and locked until reveal',()=>{
 const g=start('hands')
 move(g,0,'a')
 assert.equal(publicGame(g,'b').hands,undefined)
 assert.equal(publicGame(g,'b').choice,undefined)
 assert.equal(publicGame(g,'a').choice,0)
 assert.equal(typeof move(g,2,'a'),'string')
 move(g,1,'b')
 assert.equal(g.result,'b')
 assert.equal(g.scores.b,150)
 assert.equal(publicGame(g,'a').hands.b,1)
})
test('turn checks, match win and draw',()=>{
 const g=start('grid')
 g.scores.a=400
 assert.equal(typeof move(g,0,'c'),'string')
 assert.equal(typeof move(g,0,'b'),'string')
 for(const n of [0,1,4,2,8]) move(g,n)
 assert.deepEqual(g.winners,['a'])
 assert.equal(typeof move(g,6),'string')
 const tie=start('grid')
 for(const n of [0,1,2,4,3,5,7,6,8]) move(tie,n)
 assert.equal(tie.result,'tie')
})
test('double box keeps turn and awards both boxes',()=>{
 const g=start('boxes')
 for(const n of [0,1,3,4,12,14,13]) move(g,n)
 assert.deepEqual(g.boxes.slice(0,2),[1,1])
 assert.equal(g.active,0)
 for(let i=0;i<24;i++) if(!g.board[i]) move(g,i)
 assert.ok(g.boxes.every(Boolean))
 assert.equal(g.scores[g.result],150)
})
test('larger boards remain playable until all boxes are claimed',()=>{
 for(const n of [5,7]){
   const g=play(null,{action:'start',mode:'boxes',players:['a','b'],gridSize:n},'a',keys,true)
   assert.equal(g.deadline,null)
   assert.equal(g.board.length,2*n*(n+1))
   assert.equal(g.boxes.length,n*n)
   for(let i=0;i<g.board.length;i++){
     const result=move(g,i)
     assert.notEqual(typeof result,'string')
   }
   assert.ok(g.boxes.every(Boolean))
   assert.equal(g.done,true)
 }
 assert.equal(typeof play(null,{action:'start',mode:'boxes',players:['a','b'],gridSize:99},'a',keys,true),'string')
})
test('four in a row respects gravity and boundaries',()=>{
 const g=start('four')
 for(const col of [0,1,0,1,0,1,0]) move(g,col)
 assert.equal(g.result,'a')
 assert.equal(g.board[35],1)
 const h=start('four')
 for(const col of [0,0,1,1,2,2,3]) move(h,col)
 assert.equal(h.result,'a')
})
test('last star wins',()=>{
 const g=start('take')
 assert.equal(typeof move(g,4),'string')
 for(let i=0;i<7;i++) move(g,3)
 assert.equal(g.result,'a')
})
