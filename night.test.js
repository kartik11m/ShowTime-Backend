import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import axios from 'axios'
import mongoose from 'mongoose'
import Stripe from 'stripe'
import {randomUUID} from 'node:crypto'
import Night from './models/Night.js'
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
test('private rooms, voting, racing seats and one host payment',{skip:!port},async t=>{
  assert.match(port,/^\d{4,5}$/)
  const database='night_test_'+randomUUID().replaceAll('-','')
  await mongoose.connect('mongodb://127.0.0.1:'+port+'/'+database,{serverSelectionTimeoutMS:3000})
  t.after(async()=>{
    await mongoose.disconnect()
  })
  const movie=await Movie.create({_id:'42',title:'Evening',release_date:'2024',runtime:120,
    overview:'Example',poster_path:'/example',backdrop_path:'/example',vote_average:7})
  const show=await Show.create({movie:movie.id,showDateTime:new Date(Date.now()+86400000),showPrice:12,occupiedSeats:{A1:'taken'}})
  const app=express()
  app.use(express.json(),(req,res,next)=>{req.auth=()=>({userId:req.get('test-user')});next()})
  app.use('/rooms',nights)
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
  const {id}=await send('host','/rooms',{title:'Crew',name:'Host'})
  const path='/rooms/'+id
  const room=()=>send('host',path)
  const action=(user,action,value,status)=>send(user,path,{action,value,screening:show.id},status)
  await send('stranger',path,null,404)
  const old=(await room()).invite
  const {invite}=await action('host','rotate')
  await send('guest','/rooms/join',{invite:old,name:'Guest'},404)
  await send('guest','/rooms/join',{invite,name:'Guest'})
  await send('guest','/rooms/join',{invite,name:'Guest'})
  assert.equal((await room()).members.length,2)
  assert.equal((await send('guest',path)).invite,undefined)
  await send('third','/rooms/join',{invite,name:'Third'})
  const third=(await room()).members.at(-1)
  await action('guest','remove',third.key,403)
  await action('host','remove',third.key)
  await send('third',path,null,404)
  await send('third','/rooms/join',{invite,name:'Third'},404)
  const live=()=>send('guest',path+'/live')
  await send('third',path+'/live',null,404)
  await send('third',path+'/chat',{body:'private'},404)
  const initial=await live()
  const listener=send('guest',path+'/live?after='+initial.cursor)
  await send('host',path+'/chat',{body:'Welcome',name:'fake'})
  const first=await listener
  assert.equal(first.messages.length,1)
  assert.equal(first.messages[0].name,'Host')
  assert.equal(first.revision,initial.revision)
  const messageId=first.messages[0]._id
  await send('guest',path+'/chat',{body:' '},400)
  await send('guest',path+'/chat',{body:'x'.repeat(501)},400)
  await send('guest',path+'/chat',{messageId,emoji:'invalid'},400)
  await Promise.all(['guest','host'].map(user=>send(user,path+'/chat',{messageId,emoji:'\u{1f37f}'})))
  assert.equal(Object.keys((await live()).messages[0].reactions).length,2)
  await send('guest',path+'/chat',{messageId,emoji:null})
  assert.equal(Object.keys((await live()).messages[0].reactions).length,1)
  const guestFeed=await live()
  const blocked=send('guest',path+'/live?after='+guestFeed.cursor,null,404)
  await action('guest','leave')
  await blocked
  await send('guest',path+'/chat',{body:'after leaving'},404)
  await send('guest','/rooms/join',{invite:(await room()).invite,name:'Guest'})
  t.mock.method(axios,'get',async()=>({data:{results:[{site:'YouTube',type:'Trailer',key:'abcdefghijk'}]}}))
  const control={movieId:movie.id,playing:true,position:10,previous:null}
  const party=(user,body,status)=>send(user,path+'/party',body,status)
  await party('third',{emoji:'🔥'},404)
  await party('guest',control,403)
  await party('host',{...control,movieId:'invalid'},400)
  await party('host',{...control,movieId:'999'},404)
  const beforeParty=await live()
  const watching=send('guest',path+'/live?after='+beforeParty.cursor)
  await party('host',control)
  const {playback}=(await watching).party
  assert.equal(playback.movieId,movie.id)
  assert.equal(playback.videoKey,'abcdefghijk')
  assert.equal(playback.title,movie.title)
  await party('host',control,409)
  await Promise.all(['host','guest'].map(user=>party(user,{emoji:'🍿'})))
  await party('host',{...control,previous:playback.at,playing:false})
  const afterParty=await live()
  assert.equal(afterParty.revision,beforeParty.revision)
  assert.equal(afterParty.party.pops,2)
  assert.equal(afterParty.party.events.length,2)
  assert.equal(afterParty.party.playback.playing,false)
  await action('guest','timer',30,403)
  await action('host','timer',-1,400)
  const timed=await action('host','timer',30)
  assert.ok(Date.parse(timed.voteEnds)>timed.serverTime)
  await action('host','timer',0)
  await action('guest','movie',movie.id,409)
  await action('guest','time',show.id,409)
  await action('host','timer',null)
  await action('guest','lock',show.id,403)
  await action('guest','time',show.id,409)
  for(const user of ['guest','host']){
    await action(user,'movie',movie.id)
    await action(user,'time',show.id)
  }
  await action('host','lock',show.id)
  await action('guest','movie',null,409)
  await action('guest','seat','A1',409)
  const race=await Promise.all(['host','guest'].map(user=>action(user,'seat','F4',null)))
  assert.equal(race.filter(r=>r.members).length,1)
  const next=(await room()).members.find(m=>!m.seat)
  const ready=await action(next.host?'host':'guest','seat','F5')
  const payload={showId:show.id,roomId:id,revision:ready.revision,selectedSeats:['F4','F5']}
  await send('guest',path+'/chat',{body:'Seats picked!'})
  assert.equal((await room()).revision,ready.revision)
  await send('guest','/pay',payload,409)
  await send('host','/pay',{...payload,selectedSeats:['A2']},409)
  await send('host','/pay',{...payload,revision:0},409)
  process.env.STRIPE_SECRET_KEY='sk_test_dummy'
  const sessions=Object.getPrototypeOf(new Stripe('sk_test_dummy').checkout.sessions)
  t.mock.method(sessions,'create',async params=>{
    if(params.line_items.length===1){
      assert.equal(params.line_items[0].price_data.unit_amount,1200)
      return {id:'solo',url:'https://example.invalid/solo',expires_at:123}
    }
    assert.equal(params.line_items[0].price_data.unit_amount,2400)
    assert.equal(params.line_items[1].price_data.unit_amount,500)
    assert.equal(params.line_items[1].quantity,2)
    return {id:'fixture',url:'https://example.invalid/checkout',expires_at:123}
  })
  t.mock.method(inngest,'send',async()=>({}))
  payload.snacks=[{sku:'butter-Regular',quantity:2}]
  await send('host','/pay',{...payload,snackTotal:1},400)
  payload.snackTotal=1000
  assert.equal((await send('host','/pay',payload)).success,true)
  await send('host','/pay',payload,409)
  assert.equal((await send('stranger','/pay',{showId:show.id,selectedSeats:['F5','F6']})).success,false)
  assert.deepEqual((await Show.findById(show.id)).occupiedSeats,{A1:'taken',F4:'host',F5:'host'})
  assert.equal((await room()).payment,'pending')
  assert.equal((await send('guest',path)).resume,undefined)
  const booking=await Booking.findOne({user:'host'})
  assert.equal(booking.amount,34)
  const session={id:'fixture',payment_status:'paid',mode:'payment',currency:'usd',amount_total:3400,metadata:{bookingId:booking.id}}
  await settleBooking({...session,amount_total:2400})
  assert.equal(await SnackOrder.countDocuments(),0)
  await settleBooking(session)
  await settleBooking(session)
  assert.equal(await SnackOrder.countDocuments(),1)
  assert.equal((await Booking.findById(booking.id)).pickupCode,(await SnackOrder.findOne()).code)
  await send('solo','/pay',{showId:show.id,selectedSeats:['G1']})
  assert.equal((await Booking.findOne({user:'solo'})).amount,12)
  assert.equal((await send('guest',path)).payment,'paid')
  assert.equal(await Night.countDocuments(),1)
  for(let n=0;n<81;n++) await send('host',path+'/chat',{body:'Message '+n})
  const retained=(await live()).messages
  assert.equal(retained.length,80)
  assert.equal(retained[0].body,'Message 1')
  assert.equal(retained.at(-1).body,'Message 80')
})
