import test from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import Show from './models/Show.js'
import Booking from './models/Booking.js'
import User from './models/User.js'
import Movie from './models/Movie.js'
import {applyChange,impact,sendShowNotice} from './controllers/screening.js'
import {processCancellation} from './controllers/cancellation.js'
import {randomUUID} from 'node:crypto'

const port=process.env.SCREEN_TEST_PORT
test('screening changes, stale previews, notices and refund balance',{skip:!port},async t=>{
  assert.match(port,/^[0-9]{4,5}$/)
  await mongoose.connect('mongodb://127.0.0.1:'+port+'/screen_'+randomUUID().replaceAll('-','')+'?replicaSet=screen')
  t.after(()=>mongoose.disconnect())
  await User.create({_id:'u',name:'Sam',email:'sam@example.test',image:'test'})
  await Movie.create({_id:'m',title:'Film',release_date:'2025',overview:'test',poster_path:'a',backdrop_path:'b',vote_average:7,runtime:90})
  const show=await Show.create({movie:'m',showDateTime:Date.now()+86400000,showPrice:15,occupiedSeats:{A1:'u'}})
  const paid=await Booking.create({show:show.id,user:'u',bookedSeats:['A1'],isPaid:true,amount:15,refundedCents:200,checkoutSession:'cs'})
  const expected=impact([paid])
  assert.equal(expected.cents,1300)
  let jobs=[]
  async function change(action,version){
    const req={params:{id:show.id},auth:()=>({userId:'admin'}),body:{action,version,expected,price:16,time:new Date(Date.now()+2*86400000)}}
    let status=200
    await applyChange(req,{status(n){status=n;return this},json(){}},async rows=>{jobs=rows})
    return status
  }
  const emails=[]
  const send=async data=>emails.push(data)
  assert.equal(await change('edit',0),200)
  await sendShowNotice(paid.id,send)
  assert.equal(await change('cancel',0),409)
  assert.equal(await change('cancel',1),200)
  assert.equal(jobs.length,1)
  await sendShowNotice(paid.id,send)
  assert.equal(emails.length,2)
  assert.ok((await Show.findById(show.id)).cancelledAt)
  t.mock.method(User,'findById',async()=>null)
  let cents=0
  await processCancellation(jobs[0],{checkout:{sessions:{retrieve:async()=>({payment_intent:'pi',metadata:{bookingId:paid.id},payment_status:'paid',currency:'usd',amount_total:1500})}},refunds:{
    list:()=>[{status:'succeeded',amount:200}],
    create:async params=>{cents=params.amount;return {...params,id:'re',currency:'usd',status:'succeeded'}}
  }})
  assert.equal(cents,1300)
  const refunded=await Booking.findById(paid.id)
  assert.equal(refunded.refundedCents,1500)
  assert.equal(refunded.isPaid,false)
})
