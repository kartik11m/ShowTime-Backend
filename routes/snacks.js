import express from 'express'
import {registerSnackPush,pushSnackReady} from '../snackPush.js'
import {EventEmitter} from 'node:events'
import Stripe from 'stripe'
import SnackOrder,{confirmSnack} from '../models/SnackOrder.js'
import {protectAdmin} from '../middleware/auth.js'

// Prices in US cents. Each variant is a separate stock-keeping unit.
export const menu=[
  {id:'duo',name:'Double feature',category:'Combos',description:'Large butter popcorn + two regular colas',variants:{Classic:1200}},
  {id:'solo',name:'Solo show',category:'Combos',description:'Regular butter popcorn + regular cola',variants:{Classic:750}},
  ...['Butter','Caramel','Chili'].map((flavor,i)=>({
    id:flavor.toLowerCase(),name:flavor+' popcorn',category:'Popcorn',
    description:['Golden kernels with melted butter','Crunchy caramel glaze','Smoky chili and lime'][i],
    variants:{Regular:500+i*50,Large:700+i*50}
  })),
  {id:'cola',name:'Ice cola',category:'Drinks',description:'Served over crushed ice',variants:{Regular:350,Large:450}},
  {id:'lime',name:'Lime fizz',category:'Drinks',description:'Sparkling lime and mint',variants:{Regular:400,Large:500}},
  {id:'nachos',name:'Loaded nachos',category:'Bites',description:'Corn chips with warm cheese dip',variants:{Classic:650}},
  {id:'hotdog',name:'Cinema dog',category:'Bites',description:'Toasted bun, mustard and ketchup',variants:{Classic:550}}
]
const products=new Map(menu.flatMap(m=>Object.entries(m.variants).map(([variant,price])=>{
  const sku=m.id+'-'+variant
  return [sku,{sku,name:(variant==='Classic'?'':variant+' ')+m.name,price}]
})))
export function quote(cart){
  if(!Array.isArray(cart)||!cart.length||cart.length>products.size) return null
  const items=[]
  for(const item of cart){
    const product=products.get(item?.sku)
    if(!product||!Number.isInteger(item.quantity)||item.quantity<1||item.quantity>10||
       items.some(i=>i.sku===item.sku)) return null
    items.push({...product,quantity:item.quantity})
  }
  return {items,total:items.reduce((sum,i)=>sum+i.price*i.quantity,0)}
}
const router=express.Router()
const stripe=()=>new Stripe(process.env.STRIPE_SECRET_KEY)
const fields='code items total status paidAt'
router.get('/menu',(req,res)=>res.json({menu,test:process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_')}))
router.use((req,res,next)=>{
  res.set('Cache-Control','no-store')
  req.customer=req.auth()?.userId
  if(!req.customer) return res.status(401).json({message:'Sign in to order.'})
  next()
})

registerSnackPush(router)
router.post('/checkout',async(req,res)=>{
  const {request,cart}=req.body || {}
  const priced=quote(cart)
  if(!priced || typeof request!=='string'||!/^[a-f0-9-]{36}$/.test(request))
    return res.status(400).json({message:'Check your items and quantities.'})
  const origin=process.env.CLIENT_ORIGIN || 'http://localhost:5173'
  const filter={user:req.customer,request}
  const order=await SnackOrder.findOneAndUpdate(filter,{$setOnInsert:priced},{upsert:true,new:true})
  if(order.status!=='pending'||order.total!==priced.total||order.items.length!==priced.items.length||
    order.items.some((item,i)=>item.sku!==priced.items[i].sku || item.quantity!==priced.items[i].quantity))
    return res.status(409).json({message:'This tray has changed. Please refresh.'})
  const session=await stripe().checkout.sessions.create({
    mode:'payment',metadata:{snackOrder:order.id},
    success_url:origin+'/snacks?order='+order.id,
    cancel_url:origin+'/snacks?cancelled=1',
    line_items:priced.items.map(i=>({quantity:i.quantity,price_data:{
      currency:'usd',unit_amount:i.price,product_data:{name:i.name}
    }}))
  },{idempotencyKey:'snack-'+order.id})
  await SnackOrder.updateOne({_id:order.id},{$set:{session:session.id}})
  res.json({url:session.url,order:order.id})
})

router.get('/orders',async(req,res)=>{
  const filter={user:req.customer}
  let confirmation
  if(req.query.order && /^[a-f0-9]{24}$/.test(req.query.order)){
    let order=await SnackOrder.findOne({...filter,_id:req.query.order})
    if(!order) return res.status(404).json({message:'Order unavailable.'})
    if(order.status==='pending' && order.session){
      const session=await stripe().checkout.sessions.retrieve(order.session)
      await confirmSnack(session)
      order=await SnackOrder.findById(order.id)
    }
    confirmation=order.status
  }
  const orders=await SnackOrder.find({...filter,status:{$ne:'pending'}}).select(fields).sort({paidAt:-1}).limit(30)
  res.json({orders,confirmation})
})
const updates=new EventEmitter()
router.get('/tracking',async(req,res)=>{
  const read=async()=>{
    const orders=await SnackOrder.find({user:req.customer,status:{$ne:'pending'}})
      .select('code status updatedAt -_id').sort({updatedAt:-1}).lean()
    return {cursor:orders[0]?.updatedAt?.toISOString() || 'empty',
      statuses:Object.fromEntries(orders.map(o=>[o.code,o.status]))}
  }
  let wake,timer
  const change=new Promise(resolve=>{wake=resolve})
  updates.once(req.customer,wake)
  res.once('close',wake)
  try{
    let data=await read()
    if(req.query.after===data.cursor){
      timer=setTimeout(wake,15000)
      await change
      if(res.destroyed) return
      data=await read()
    }
    res.json(data)
  }finally{
    clearTimeout(timer)
    updates.off(req.customer,wake)
    res.off('close',wake)
  }
})
router.get('/queue',protectAdmin,async(req,res)=>{
  const {code}=req.query
  if(code!==undefined && (typeof code!=='string'||! /^[A-F0-9]{10}$/.test(code)))
    return res.status(400).json({message:'Invalid pickup code.'})
  const filter=code?{code,status:{$ne:'pending'}}:{status:{$in:['paid','ready']}}
  const orders=await SnackOrder.find(filter).select(fields).sort({paidAt:1})
  res.json({orders})
})
router.post('/queue/:id',protectAdmin,async(req,res)=>{
  const status=req.body?.status
  if(!['ready','collected'].includes(status)||!/^[a-f0-9]{24}$/.test(req.params.id))
    return res.status(400).json({message:'Invalid order update.'})
  const result=await SnackOrder.findOneAndUpdate({_id:req.params.id,status:status==='ready'?'paid':'ready'},{$set:{status}})
  if(!result) return res.status(409).json({message:'Order already updated.'})
  updates.emit(result.user)
  if(status==='ready') await pushSnackReady(result).catch(()=>console.warn('Pickup push unavailable'))
  res.json({success:true})
})
router.use((err,req,res,next)=>{
  if(res.headersSent) return next(err)
  console.error('Snack request failed',err.type || err.name,err.code)
  res.status(503).json({message:'Snack service unavailable. Please try again.'})
})
export default router
