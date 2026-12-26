import test from 'node:test'
import assert from 'node:assert/strict'
import Booking from './models/Booking.js'
import Show from './models/Show.js'
import Night from './models/Night.js'
import SnackOrder from './models/SnackOrder.js'
import {syncRefund} from './controllers/stripeWebhooks.js'
import {withIncome} from './controllers/adminController.js'

test('movie income includes past screenings and zero-sales shows',()=>{
  const shows=['a','b','c','d'].map((_id,i)=>({_id,movie:{_id:i===3?'other':'film'}}))
  const rows=withIncome(shows,[{_id:'a',income:999},{_id:'b',income:501}])
  assert.deepEqual(rows.map(r=>[r.showIncome,r.movieIncome]),[[9.99,15],[5.01,15],[0,15],[0,0]])
})

test('successful refunds accumulate once and release seats only on full refund',async t=>{
  const session={id:'cs',metadata:{bookingId:'b'},currency:'usd',amount_total:1000}
  const refunds=[{status:'succeeded',amount:200},{status:'pending',amount:800}]
  const stripe={checkout:{sessions:{list:async()=>({data:[session]})}},refunds:{list:()=>refunds}}
  const row={id:'b',isPaid:true,refundedCents:0,user:'u',bookedSeats:['A1'],show:'s'}
  t.mock.method(Booking.db,'transaction',fn=>fn({}))
  t.mock.method(Booking,'findOneAndUpdate',async (filter,update)=>{
    assert.equal(filter.checkoutSession,'cs')
    assert.equal(filter.refundedAt,null)
    if(row.refundedAt) return null
    row.refundedCents=Math.max(row.refundedCents,update.$max.refundedCents)
    return Object.assign(row,update.$set)
  })
  t.mock.method(Night,'updateOne',async()=>{})
  t.mock.method(SnackOrder,'deleteOne',async()=>{})
  const release=t.mock.method(Show,'updateOne',async()=>{})
  const sync=()=>syncRefund(stripe,{payment_intent:'pi'})
  await sync()
  await sync()
  assert.equal(row.refundedCents,200)
  assert.equal(row.isPaid,true)
  assert.equal(release.mock.callCount(),0)
  refunds[1].status='succeeded'
  await sync()
  await sync()
  assert.equal(row.isPaid,false)
  assert.equal(row.refundedCents,1000)
  assert.equal(release.mock.callCount(),1)
})

test('movie collections preserve gross, deduct outstanding amounts and separate same-title films',async()=>{
  const {movieCollections}=await import('./controllers/adminController.js')
  const shows=['a','b','c','d'].map((_id,i)=>({_id,movie:{_id:i===3?'other':'film',title:'Hope'}}))
  const [film,empty]=movieCollections(shows,[
    {_id:'a',gross:2400,tickets:2,refunds:500,pending:0},
    {_id:'b',gross:1200,tickets:0,refunds:0,pending:900},
    {_id:'c',gross:1000,tickets:0,refunds:1000,pending:0}
  ])
  assert.deepEqual([film.gross,film.tickets,film.refunds,film.pending,film.net],[4600,2,1500,900,2200])
  assert.equal(empty.net,0)
})
