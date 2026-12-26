import mongoose from 'mongoose'
import {sendNotification} from 'web-push'

const Subscription=mongoose.model('SnackPushSubscription',new mongoose.Schema({
  endpoint:{type:String,unique:true},user:{type:String,index:true},keys:{p256dh:String,auth:String}
}))

function config(){
  const {VAPID_PUBLIC_KEY:publicKey,VAPID_PRIVATE_KEY:privateKey,VAPID_SUBJECT:subject}=process.env
  return publicKey && privateKey && subject ? {publicKey,privateKey,subject} : null
}

export function registerSnackPush(router){
  router.get('/push/key',(req,res)=>res.json({key:config()?.publicKey}))
  router.post('/push',async(req,res)=>{
    const {endpoint,keys}=req.body || {}
    let url
    try{url=new URL(endpoint)}catch{return res.sendStatus(400)}
    const allowed=['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com','notify.windows.com']
    if(typeof endpoint!=='string'||endpoint.length>4096||url.protocol!=='https:'||url.port||url.username||url.password||
      !allowed.some(host=>url.hostname===host||url.hostname.endsWith('.'+host))) return res.sendStatus(400)
    if(req.body.remove){
      await Subscription.deleteOne({endpoint,user:req.customer})
      return res.sendStatus(204)
    }
    if(!config()) return res.sendStatus(503)
    if(!/^[\w-]{87}$/.test(keys?.p256dh)||!/^[\w-]{22}$/.test(keys?.auth)) return res.sendStatus(400)
    await Subscription.updateOne({endpoint},{$set:{user:req.customer,keys}},{upsert:true})
    res.sendStatus(204)
  })
}

export async function pushSnackReady(order){
  const vapidDetails=config()
  if(!vapidDetails) return
  const devices=await Subscription.find({user:order.user}).lean()
  await Promise.allSettled(devices.map(async device=>{
    try{
      await sendNotification({endpoint:device.endpoint,keys:device.keys},
        JSON.stringify({tag:'pickup-'+order.code}),
        {vapidDetails,TTL:900,timeout:5000})
    }catch(error){
      if([404,410].includes(error.statusCode)) await Subscription.deleteOne({_id:device._id,user:order.user})
      else console.warn('Pickup push failed',error.statusCode || error.code)
    }
  }))
}
