import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import express from 'express'
import mongoose from 'mongoose'
import Stripe from 'stripe'
import {clerkClient} from '@clerk/express'
import snacks,{quote} from './routes/snacks.js'
import {confirmSnack} from './models/SnackOrder.js'

const cart=[{sku:'duo-Classic',quantity:1,price:1},{sku:'lime-Large',quantity:2}]
test('server prices, quantities and variants',()=>{
  assert.equal(quote(cart).total,2200)
  for(const invalid of [[],[null],[cart[0],cart[0]],[{sku:'x',quantity:1}],...[0,11,1.5,-1].map(quantity=>[{...cart[0],quantity}])])
    assert.equal(quote(invalid),null)
})

const port=process.env.NIGHT_TEST_MONGO_PORT
test('snack checkout, ownership, payment matching and staff collection',{skip:!port},async t=>{
  assert.match(port,/^\d{4,5}$/)
  await mongoose.connect('mongodb://127.0.0.1:'+port+'/snacks_'+randomUUID())
  t.after(()=>mongoose.disconnect())
  process.env.STRIPE_SECRET_KEY='sk_test_dummy'
  const sessions=Object.getPrototypeOf(new Stripe('sk_test_dummy').checkout.sessions)
  let session
  t.mock.method(sessions,'create',async(params,options)=>{
    assert.equal(params.line_items[0].price_data.unit_amount,1200)
    assert.equal(options.idempotencyKey,'snack-'+params.metadata.snackOrder)
    session={id:'cs_test',metadata:params.metadata,mode:params.mode,currency:'usd',amount_total:2200,payment_status:'paid'}
    return {...session,url:'https://checkout.stripe.com/example'}
  })
  t.mock.method(sessions,'retrieve',async()=>session)
  t.mock.method(Object.getPrototypeOf(clerkClient.users),'getUser',async id=>({privateMetadata:{role:id}}))
  const app=express()
  app.use(express.json(),(req,res,next)=>{req.auth=()=>({userId:req.get('user')});next()},snacks)
  const http=app.listen(0,'127.0.0.1')
  await new Promise(resolve=>http.once('listening',resolve))
  t.after(()=>http.close())
  async function send(path,user,body,status=200){
    const r=await fetch('http://127.0.0.1:'+http.address().port+'/'+path,{
      headers:{user,'Content-Type':'application/json'},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined})
    const result=await r.json()
    assert.equal(r.status,status,JSON.stringify(result))
    return result
  }
  const payload={cart,request:randomUUID()}
  await send('checkout','',payload,401)
  const {order}=await send('checkout','alice',payload)
  assert.equal((await send('checkout','alice',payload)).order,order)
  await send('orders?order='+order,'other',null,404)
  await confirmSnack({...session,amount_total:100})
  await confirmSnack({...session,id:'wrong'})
  assert.equal((await send('orders','alice')).orders.length,0)
  assert.equal((await send('orders?order='+order,'alice')).confirmation,'paid')
  assert.equal((await send('queue','alice')).success,false)
  assert.equal((await send('queue','admin')).orders.length,1)
  const code=(await send('queue','admin')).orders[0].code
  assert.deepEqual((await send('tracking','other')).statuses,{})
  assert.equal((await send('tracking','alice')).statuses[code],'paid')
  assert.equal((await send('queue?code='+code,'alice')).success,false)
  await send('queue/'+order,'admin',{status:'collected'},409)
  const before=await send('tracking','alice')
  const listener=send('tracking?after='+encodeURIComponent(before.cursor),'alice')
  await send('queue/'+order,'admin',{status:'ready'})
  assert.equal((await listener).statuses[code],'ready')
  assert.equal((await send('tracking','alice')).statuses[code],'ready')
  await confirmSnack(session)
  assert.equal((await send('orders','alice')).orders[0].status,'ready')
  await send('queue/'+order,'admin',{status:'collected'})
  await send('queue/'+order,'admin',{status:'collected'},409)
  assert.equal((await send('queue?code='+code,'admin')).orders[0].status,'collected')
  assert.equal((await send('tracking','alice')).statuses[code],'collected')
  assert.equal((await send('queue','admin')).orders.length,0)
})
