import express from 'express'
import {EventEmitter} from 'node:events'
import {randomUUID} from 'node:crypto'
import Night from '../models/Night.js'
import {play,publicGame} from './games.js'
import Show from '../models/Show.js'
import {trailerKey} from '../controllers/trailer.js'
import Booking from '../models/Booking.js'
import {watchPulse,clearWatch} from './watchPulse.js'

const router=express.Router()
const updates=new EventEmitter()
const changed=night=>updates.emit(night.id)
const reactions=['👍','❤️','😂','🍿','🔥','😮']

// Notify local listeners immediately. A bounded wait also catches writes on other instances.
async function readLive(room,user,after,res){
  if(!id(room)) return null
  const read=()=>Night.findOne({_id:room,'members.user':user}).select('chatVersion __v +chat party +game members.key members.user')
  if(!after) return read()
  let timer,wake
  const ready=new Promise(resolve=>{wake=resolve})
  updates.once(room,wake)
  res.once('close',wake)
  try{
    const night=await read()
    if(!night || after!==night.__v+'.'+night.chatVersion) return night
    if(night.game && !night.game.players && !night.game.done && night.game.deadline<=Date.now() && !res.locals.revealed) return night
    const remaining=night.game?.deadline-Date.now()
    timer=setTimeout(wake,night.game&&!night.game.done&&(night.game.players||remaining>0)
      ?Math.min(500,remaining>0?remaining+10:500):8000)
    await ready
    // Recheck membership after a wait, including when a member was removed.
    return res.destroyed ? null : read()
  } finally {
    clearTimeout(timer)
    updates.off(room,wake)
    res.off('close',wake)
  }
}
const id=value=>typeof value==='string' && /^[a-f0-9]{24}$/.test(value)
const text=(value,length)=>typeof value==='string' && value.trim() && value.trim().length<=length
const reject=(res,message,status=409)=>res.status(status).json({success:false,message})
const protect=(handler)=>async(req,res)=>{
  try {
    res.set('Cache-Control','no-store')
    const user=req.auth().userId
    if(!user) return reject(res,'Sign in to use Movie Night.',401)
    await handler(req,res,user)
  } catch(error){
    if(error.name==='VersionError') return reject(res,'Someone just updated the room. Please try again.')
    console.error('Room update failed',error.name,error.code)
    reject(res,'Unable to update the room. Please try again.',500)
  }
}

async function snapshot(night,user){
  const host=night.host===user
  const show=night.screening && await Show.findOne({_id:night.screening,cancelledAt:null}).populate('movie','title poster_path runtime')
  const booking=night.booking && await Booking.findById(night.booking).select('isPaid paymentLink')
  const shares=night.split?await Booking.find({_id:{$in:night.members.map(m=>m.share).filter(Boolean)}}).select('user isPaid cancelledAt refundedAt paymentLink'):[]
  return {
    id:night.id,title:night.title,host,revision:night.__v,watch:!!night.watch,
    serverTime:Date.now(),voteEnds:night.voteEnds,
    invite:host && !night.screening ? night.invite : undefined,
    split:night.split,
    members:night.members.map(m=>{
      const ticket=shares.find(b=>b.user===m.user)
      return {
      plan:m.plan,virtualSeat:m.virtualSeat,
      status:ticket?(ticket.cancelledAt||ticket.refundedAt?'Cancelled':ticket.isPaid?'Paid':'Pending'):m.share?'Processing':null,
      resume:m.user===user&&!ticket?.cancelledAt?ticket?.paymentLink:undefined,
      key:m.key,name:m.name,me:m.user===user,host:m.user===night.host,
      movie:m.movie,show:m.show,seat:m.seat
    }}),
    locked:!!night.screening,
    screening:show && {id:show.id,time:show.showDateTime,price:show.showPrice,
      movie:show.movie,occupied:Object.keys(show.occupiedSeats || {})},
    payment:night.booking ? booking?.isPaid ? 'paid' : 'pending' : null,
    resume:host && !booking?.isPaid ? booking?.paymentLink : undefined,
    bookingId:host ? night.booking : undefined
  }
}

router.get('/',protect(async(req,res,user)=>{
  const rooms=await Night.find({'members.user':user}).sort({updatedAt:-1})
  res.json({rooms:rooms.map(n=>({id:n.id,title:n.title,count:n.members.length,locked:!!n.screening,host:n.host===user,watch:!!n.watch}))})
}))

router.post('/',protect(async(req,res,user)=>{
  const {title,name}=req.body || {}
  if(!text(title,64) || !text(name,32)) return reject(res,'Enter a room name and your display name.',400)
  const night=await Night.create({title,host:user,watch:req.body.watch===true,members:[{user,name}]})
  res.json({id:night.id,watch:!!night.watch})
}))

router.post('/join',protect(async(req,res,user)=>{
  const {invite,name}=req.body || {}
  if(!text(name,32) || typeof invite!=='string' || !/^[a-f0-9-]{36}$/.test(invite))
    return reject(res,'Enter your name and a valid invitation.',400)
  const night=await Night.findOne({invite})
  if(!night) return reject(res,'This invitation is no longer valid.',404)
  if(!night.members.some(m=>m.user===user)){
    if(night.screening || (night.voteEnds && night.voteEnds<=new Date()) || night.members.length>=5) return reject(res,'This room is full or voting has closed.')
    night.members.push({user,name})
    await night.save()
    changed(night)
  }
  res.json({id:night.id,watch:!!night.watch})
}))

const findRoom=(room,user)=>id(room) ? Night.findOne({_id:room,'members.user':user}) : null

router.post('/:room/media',protect(async(req,res,user)=>{
  const night=await findRoom(req.params.room,user)
  if(!night?.watch) return reject(res,'Watch room closed.',404)
  res.json(await watchPulse(night,user,req.body))
}))

router.get('/:room/live',protect(async(req,res,user)=>{
  res.locals.revealed=req.query.after?.endsWith('-done')
  const night=await readLive(req.params.room,user,req.query.after?.replace(/-done$/,''),res)
  if(res.destroyed) return
  if(!night) return reject(res,'Room unavailable.',404)
  const game=publicGame(night.game,night.members.find(m=>m.user===user)?.key)
  res.json({revision:night.__v,sequence:night.chatVersion,cursor:night.__v+'.'+night.chatVersion+(game?.done?'-done':''),messages:night.chat,
    serverTime:Date.now(),party:night.party,game})
}))

router.post('/:room/game',protect(async(req,res,user)=>{
  if(!id(req.params.room)) return reject(res,'Invalid room.',400)
  const filter={_id:req.params.room,watch:true,'members.user':user}
  for(let attempt=0;attempt<6;attempt++){
    const night=await Night.findOne(filter).select('+game')
    if(!night) return reject(res,'Room unavailable.',404)
    const key=night.members.find(m=>m.user===user).key
    const rev=night.game?.rev??null
    const next=play(night.game,req.body||{},key,night.members.map(m=>m.key),user===night.host)
    if(typeof next==='string') return reject(res,next)
    const update=next?{$set:{game:{...next,rev:randomUUID()}}}:{$unset:{game:1}}
    const result=await Night.findOneAndUpdate({...filter,__v:night.__v,'game.rev':rev},{...update,$inc:{chatVersion:1}},{new:true}).select('chatVersion')
    if(result){
      changed(night)
      return res.json({success:true,game:publicGame(next,key),sequence:result.chatVersion,serverTime:Date.now()})
    }
  }
  reject(res,'Busy round. Try again.')
}))

router.post('/:room/party',protect(async(req,res,user)=>{
  const night=await findRoom(req.params.room,user)
  if(!night) return reject(res,'Room unavailable.',404)
  const member=night.members.find(m=>m.user===user)
  const {emoji,movieId,playing,position,previous}=req.body || {}
  const filter={_id:night._id,'members.key':member.key}
  const update={$inc:{chatVersion:1}}
  if(emoji!==undefined){
    if(!reactions.includes(emoji)) return reject(res,'Unsupported reaction.',400)
    if(emoji==='🍿') update.$inc['party.pops']=1
    const event={name:member.name,emoji,at:Date.now()}
    update.$push={'party.events':{$each:[event],$slice:-16}}
  } else {
    if(night.host!==user) return reject(res,'Only the host controls playback.',403)
    if(typeof movieId!=='string'||!/^\d{1,10}$/.test(movieId)||typeof playing!=='boolean'||
      !Number.isFinite(position)||position<0||position>900||
      !(previous===null||Number.isSafeInteger(previous))) return reject(res,'Invalid trailer controls.',400)
    const current=night.party.playback
    if((current?.at ?? null)!==previous) return reject(res,'Playback changed. Try again.',409)
    // Pin one provider video across pauses, reconnects and catalog changes.
    let title=current?.title, videoKey=current?.videoKey
    if(movieId!==current?.movieId || !videoKey){
      const show=await Show.findOne({cancelledAt:null,movie:movieId,showDateTime:{$gte:new Date()}})
        .populate('movie','title original_language')
      if(!show?.movie) return reject(res,'This film is no longer showing.',404)
      title=show.movie.title
      try {videoKey=await trailerKey(movieId,show.movie.original_language)}
      catch {return reject(res,'Trailer service unavailable. Please retry.',503)}
      if(!videoKey) return reject(res,'No trailer available for '+title+'. Choose another film.',404)
    }
    filter.host=user
    filter['party.playback.at']=previous
    update.$set={'party.playback':{movieId,title,videoKey,playing,position,at:Math.max(Date.now(),previous+1)}}
  }
  const result=await Night.updateOne(filter,update)
  if(!result.matchedCount) return reject(res,'Room changed. Please try again.',409)
  changed(night)
  res.json({success:true})
}))

router.post('/:room/chat',protect(async(req,res,user)=>{
  const night=await findRoom(req.params.room,user)
  if(!night) return reject(res,'Room unavailable.',404)
  const member=night.members.find(m=>m.user===user)
  const {body,messageId,emoji}=req.body || {}
  const filter={_id:night._id,'members.key':member.key}
  const update={$inc:{chatVersion:1}}
  const options={}
  if(messageId!==undefined){
    if(!id(messageId) || (emoji!==null && !reactions.includes(emoji)))
      return reject(res,'Choose a supported reaction.',400)
    filter['chat._id']=messageId
    options.arrayFilters=[{'message._id':messageId}]
    const path='chat.$[message].reactions.'+member.key
    if(emoji===null) update.$unset={[path]:1}
    else update.$set={[path]:emoji}
  } else {
    if(!text(body,500)) return reject(res,'Write a message of up to 500 characters.',400)
    const item={author:member.key,name:member.name,sent:new Date(),body:body.trim()}
    update.$push={chat:{$each:[item],$slice:-80}}
  }
  // Atomic bounded append or per-member reaction. Only a current member can write.
  const result=await Night.updateOne(filter,update,options)
  if(!result.matchedCount) return reject(res,'Message or room no longer available.')
  changed(night)
  res.json({success:true})
}))

router.get('/:room',protect(async(req,res,user)=>{
  const night=await findRoom(req.params.room,user)
  if(!night) return reject(res,'Room unavailable. Ask the host for an invitation.',404)
  res.json(await snapshot(night,user))
}))

router.post('/:room',protect(async(req,res,user)=>{
  const night=await findRoom(req.params.room,user)
  if(!night) return reject(res,'Room unavailable.',404)
  const {action,value}=req.body || {}
  const me=night.members.find(m=>m.user===user)
  if(action==='end'){
    if(night.host!==user) return reject(res,'Only the host can end this room.',403)
    await Night.deleteOne({_id:night.id,host:user})
    changed(night)
    if(night.watch) await clearWatch(night.id)
    return res.json({success:true})
  }
  if(night.watch && action==='sit'){
    if(value!==null&&(typeof value!=='string'||!/^[A-J][1-9]$/.test(value)||night.members.some(m=>m.virtualSeat===value&&m.user!==user)))return reject(res,'Choose another seat.')
    me.virtualSeat=value||undefined
    await night.save()
    changed(night)
    return res.json(await snapshot(night,user))
  }
  if(night.watch && !['leave','remove','rotate'].includes(action)) return reject(res,'Invalid watch room action.',400)
  if(night.split&&action!=='seat')return reject(res,'Separate checkout is active. End the room to start a new plan.')
  if(action==='seat'&&me.share)return reject(res,'Your checkout has already started.')
  if(night.booking) return reject(res,'Checkout has already started.')
  if(['lock','reopen','rotate','remove','timer'].includes(action) && night.host!==user)
    return reject(res,'Only the host can do that.',403)
  if(action==='split'&&night.host===user&&night.screening&&night.members.length>1){
    night.split=true
  }else if(action==='plan'&&!night.screening){
    const {from,to,budget,genre}=value||{}
    if(!Number.isFinite(budget)||budget<0||typeof genre!=='string'||genre.length>30||
       ![from,to].every(t=>t===null||Number.isFinite(t))||(from&&to&&from>=to))return reject(res,'Check your planning preferences.')
    me.plan={from,to,budget,genre}
  }else if(action==='leave'){
    if(night.host===user) return reject(res,'The host cannot leave the room.')
    night.members=night.members.filter(m=>m.user!==user)
    await night.save()
    changed(night)
    return res.json({success:true})
  } else if(action==='remove'){
    const guest=night.members.find(m=>m.key===value && m.user!==night.host)
    if(!guest) return reject(res,'Member not found.')
    night.members=night.members.filter(m=>m.key!==guest.key)
    night.invite=randomUUID()
  } else if(action==='reopen' && night.screening){
    night.screening=undefined
    night.voteEnds=undefined
    night.members.forEach(m=>{m.seat=undefined})
  } else if(action==='seat' && night.screening){
    if(req.body.screening!==night.screening) return reject(res,'The screening changed. Refresh your seat choice.')
    if(value!==null){
      if(typeof value!=='string' || !/^[A-J][1-9]$/.test(value)) return reject(res,'Invalid seat.',400)
      const show=await Show.findOne({_id:night.screening,cancelledAt:null})
      if(!show || show.showDateTime<=new Date() || show.occupiedSeats?.[value] ||
         night.members.some(m=>m.user!==user && m.seat===value)) return reject(res,'That seat is no longer available.')
    }
    me.seat=value || undefined
  } else if(night.screening){
    return reject(res,'The host has closed voting.')
  } else if(action==='rotate'){
    night.invite=randomUUID()
  } else if(action==='timer'){
    if(![null,0,30,60,180,300].includes(value)) return reject(res,'Invalid voting duration.',400)
    night.voteEnds=value===null ? undefined : new Date(Date.now()+value*1000)
  } else if(night.voteEnds && night.voteEnds<=new Date() && ['movie','time','pickPlan'].includes(action)){
    return reject(res,'Voting has ended. Ask the host to reopen it.')
  } else if(action==='movie'){
    if(value!==null && (!text(value,128) || !await Show.exists({cancelledAt:null,movie:value,showDateTime:{$gt:new Date()}})))
      return reject(res,'That film has no upcoming shows.')
    me.movie=value || undefined
    me.show=undefined
  } else if(action==='time' && value===null){
    me.show=undefined
  } else if(action==='time' || action==='lock'||action==='pickPlan'){
    const show=id(value) && await Show.findOne({_id:value,cancelledAt:null})
    if(!show || show.showDateTime<=new Date() || 90-Object.keys(show.occupiedSeats || {}).length<night.members.length)
      return reject(res,'That screening is no longer available for your group.')
    if(action==='lock'){
      if(!night.members.some(m=>m.show===value)) return reject(res,'Choose a screening with at least one vote.')
      night.screening=value
      night.voteEnds=undefined
    } else {
      if(action==='pickPlan')me.movie=String(show.movie)
      if(me.movie!==String(show.movie)) return reject(res,'Vote for that movie first.')
      me.show=value
    }
  } else return reject(res,'Invalid room action.',400)
  await night.save()
  changed(night)
  res.json(await snapshot(night,user))
}))

export default router
