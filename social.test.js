import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import axios from 'axios'
import mongoose from 'mongoose'
import Stripe from 'stripe'
import {randomUUID} from 'node:crypto'
import social from './routes/social.js'
import {handleCancellation} from './controllers/cancellation.js'
import Movie from './models/Movie.js'
import Show from './models/Show.js'
import Booking from './models/Booking.js'
import SnackOrder from './models/SnackOrder.js'
import {settleBooking} from './controllers/stripeWebhooks.js'
import nights from './routes/nightRoutes.js'
import {createBooking} from './controllers/bookingController.js'
import {inngest} from './inngest/index.js'

// Run against a separate, temporary loopback MongoDB instance.
const port=process.env.NIGHT_TEST_MONGO_PORT
test('social, split payments, waitlist and virtual seats',{skip:!port},async t=>{
  assert.match(port,/^\d{4,5}$/)
  const database='night_test_'+randomUUID().replaceAll('-','')
  await mongoose.connect('mongodb://127.0.0.1:'+port+'/'+database,{serverSelectionTimeoutMS:3000})
  t.after(async()=>{
    await mongoose.disconnect()
  })
  const movie=await Movie.create({_id:'42',title:'Evening',release_date:'2024',runtime:120,
    overview:'Example',poster_path:'/example',backdrop_path:'/example',vote_average:7})
  const show=await Show.create({movie:movie.id,showDateTime:new Date(Date.now()+172800000),showPrice:12,occupiedSeats:{A1:'taken'}})
  const app=express()
  app.use(express.json(),(req,res,next)=>{req.auth=()=>({userId:req.get('test-user')});next()})
  app.use('/rooms',nights)
  app.use('/social',social)
  app.post('/cancel/:id',(req,res)=>handleCancellation(req,res,()=>({
   checkout:{sessions:{retrieve:async()=>({metadata:{bookingId:req.params.id},payment_status:'paid',currency:'usd',amount_total:1200,payment_intent:'pi_test'})}},
   refunds:{list:()=>[],create:async()=>({id:'refund',status:'succeeded',amount:900})}
  })))
  app.post('/pay',createBooking)
  const http=app.listen(0,'127.0.0.1')
  await new Promise(resolve=>http.once('listening',resolve))
  t.after(()=>http.close())
  async function send(user,path,body,status=200){
    const response=await fetch('http://127.0.0.1:'+http.address().port+path,{
      method:body?'POST':'GET',headers:{'test-user':user,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined})
    const data=await response.json()
    if(status) assert.equal(response.status,status,JSON.stringify(data))
    return data
  }
  const socialCall=(user,action,props={})=>send(user,'/social',{action,...props})
  const profiles=await Promise.all(['host','guest'].map(name=>socialCall(name,'profile',{name,bio:'Fan',preferences:['Action']})))
  const [a,b]=profiles.map(d=>d.me.code)
  assert.notEqual(a,b)
  await socialCall('host','request',{code:b})
  const pair=await socialCall('guest','accept',{code:a})
  assert.equal(pair.friends[0].match,100)
  assert.equal(pair.friends[0].online,true)
  for(const watch of [true,false]){
    const {id}=await send('host','/rooms',{title:'Crew',name:'Host',watch})
    const path='/rooms/'+id
    const act=(u,action,value,status)=>send(u,path,{action,value,screening:show.id},status)
    await socialCall('host','invite',{code:b,room:id})
    const {invite}=(await socialCall('guest','load')).friends[0].invites.find(i=>!!i.watch===watch)
    await send('guest','/rooms/join',{invite,name:'Guest'})
    if(watch){
      await act('guest','sit','F5')
      await act('host','sit','F5',409)
      assert.equal((await send('host',path)).members[1].virtualSeat,'F5')
      continue
    }
    await act('guest','plan',{from:null,to:null,budget:18,genre:'Action'})
    await act('host','pickPlan',show.id)
    await act('host','lock',show.id)
    await act('host','split')
    await act('host','seat','B1')
    await act('guest','seat','B2')
    process.env.STRIPE_SECRET_KEY='sk_test_dummy'
    const sessions=Object.getPrototypeOf(new Stripe('sk_test_dummy').checkout.sessions)
    t.mock.method(sessions,'create',async p=>({id:p.metadata.bookingId,url:'https://example.invalid/'+p.metadata.bookingId,expires_at:123}))
    t.mock.method(inngest,'send',async()=>({}))
    const pay=(u,seat,status)=>send(u,'/pay',{roomId:id,split:true,showId:show.id,selectedSeats:[seat]},status)
    await pay('host','B2',409)
    const checks=await Promise.all([pay('host','B1'),pay('guest','B2')])
    assert.ok(checks.every(c=>c.success))
    await pay('guest','B2',409)
    const room=await send('host',path)
    assert.equal(room.members[1].resume,undefined)
    assert.equal(room.members[0].resume,checks[0].url)
    await Booking.updateMany({show:show.id},{isPaid:true,paymentLink:''})
    await socialCall('third','wait',{show:show.id,seats:['B2']})
    assert.equal((await socialCall('third','pulse')).alerts[0].ready,false)
    const guest=await Booking.findOne({user:'guest'})
    await send('guest','/cancel/'+guest.id,{percent:75,cents:900})
    assert.equal((await socialCall('third','pulse')).alerts[0].ready,true)
    assert.equal((await Show.findById(show.id)).occupiedSeats.B1,'host')
    assert.deepEqual((await send('host',path)).members.map(m=>m.status),['Paid','Cancelled'])
    await Show.updateOne({_id:show.id},{showDateTime:new Date(0)})
    assert.equal((await socialCall('host','load')).stamps.length,1)
    assert.equal((await socialCall('guest','load')).stamps.length,0)
  }
})
