import express from 'express'
import mongoose from 'mongoose'
import {randomUUID} from 'node:crypto'
import Booking from '../models/Booking.js'
import Show from '../models/Show.js'
import Night from '../models/Night.js'

const Profile=mongoose.model('CinemaProfile',new mongoose.Schema({
 _id:String,code:{type:String,unique:true,default:()=>randomUUID().replaceAll('-','').slice(0,12)},
 name:{type:String,default:'Movie fan'},bio:String,genres:[String],seen:Date,
 alerts:[{_id:false,show:String,seats:[String]}]
}))
const Link=mongoose.model('FriendLink',new mongoose.Schema({
 _id:String,people:[String],accepted:Boolean,invites:[{_id:false,from:String,room:String,token:String}]
}))
const router=express.Router()
const oid=s=>typeof s==='string'&&/^[a-f0-9]{24}$/.test(s)
const publicInfo=p=>({code:p.code,name:p.name,bio:p.bio,genres:p.genres})
const online=p=>Date.now()-p.seen<65000
export const genres=['Action','Comedy','Drama','Romance','Horror','Thriller','Animation','Adventure','Science Fiction','Fantasy','Crime','Family','Mystery','Music','History','Documentary']
export function similarity(a,b){
 if(!a.length||!b.length) return null
 return Math.round(200*a.filter(g=>b.includes(g)).length/(a.length+b.length))
}
async function passport(user){
 const tickets=await Booking.find({user,isPaid:true,cancelledAt:null,refundedAt:null}).select('show checkedInAt').populate({
   path:'show',select:'movie showDateTime cancelledAt',populate:{path:'movie',select:'title genres poster_path'}
 }).lean()
 const stamps=[],counts={}
 for(const {show,checkedInAt} of tickets){
   if(!show?.movie||show.cancelledAt||(!checkedInAt&&show.showDateTime>Date.now())) continue
   stamps.push({title:show.movie.title,poster:show.movie.poster_path,date:show.showDateTime})
   for(const g of show.movie.genres){
     const name=g.name||g
     if(genres.includes(name)) counts[name]=(counts[name]||0)+1
   }
 }
 return {stamps:stamps.sort((a,b)=>b.date-a.date),favorites:Object.keys(counts).sort((a,b)=>counts[b]-counts[a]).slice(0,3)}
}
async function notices(p){
 const shows=await Show.find({_id:{$in:p.alerts.map(a=>a.show)},cancelledAt:null,showDateTime:{$gt:new Date()}}).populate('movie','title')
 return p.alerts.flatMap(a=>{
   const s=shows.find(s=>s.id===a.show)
   if(!s?.movie)return []
   return [{id:s.id,title:s.movie.title,movieId:s.movie.id,time:s.showDateTime,seats:a.seats,
    ready:a.seats.length?a.seats.every(k=>!s.occupiedSeats?.[k]):Object.keys(s.occupiedSeats||{}).length<90}]
 })
}
router.post('/',async(req,res)=>{
 const user=req.auth().userId
 if(!user)return res.sendStatus(401)
 const {action,code,room,show,seats=[],name,bio,preferences}=req.body||{}
 const fail=message=>res.status(400).json({message})
 try{
   const p=await Profile.findOneAndUpdate({_id:user},{$set:{seen:new Date()}},{upsert:true,new:true})
   if(action==='pulse')return res.json({alerts:p.alerts.length?await notices(p):[]})
   if(action==='profile'){
     if(typeof name!=='string'||!name.trim()||name.length>32||typeof bio!=='string'||bio.length>140||
       !Array.isArray(preferences)||preferences.length>6||!preferences.every(g=>genres.includes(g)))return fail('Check your display name and up to six genres.')
     p.name=name.trim();p.bio=bio;p.genres=[...new Set(preferences)]
     await p.save()
   }else if(action==='wait'||action==='unwait'){
     if(!oid(show))return fail('Invalid screening.')
     if(action==='wait'){
       if(!Array.isArray(seats)||seats.length>5||!seats.every(s=>typeof s==='string'&&/^[A-J][1-9]$/.test(s))||
         !await Show.exists({_id:show,cancelledAt:null,showDateTime:{$gt:new Date()}}))return fail('Check your seats and screening.')
       p.alerts=p.alerts.filter(a=>a.show!==show)
       if(p.alerts.length>=30)return fail('Remove an alert first.')
       p.alerts.push({show,seats})
     }else p.alerts=p.alerts.filter(a=>a.show!==show)
     await p.save()
     return res.json({success:true})
   }else if(action!=='load'){
     const other=typeof code==='string'&&await Profile.findOne({code:code.trim().toLowerCase()})
     if(!other||user===other.id)return fail('Enter a friend’s code.')
     const key=JSON.stringify([user,other.id].sort())
     const link=await Link.findById(key)
     if(action==='request'&&!link)await Link.create({_id:key,people:[user,other.id],accepted:false})
     else if(action==='remove'&&link)await link.deleteOne()
     else if(action==='accept'&&link?.people[1]===user)await Link.updateOne({_id:key},{accepted:true})
     else if(action==='invite'&&link?.accepted&&oid(room)){
       const night=await Night.findOne({_id:room,host:user,screening:null})
       if(!night)return fail('Choose an open room you host.')
       await Link.updateOne({_id:key,accepted:true},{$pull:{invites:{room}}})
       await Link.updateOne({_id:key,accepted:true},{$push:{invites:{$each:[{room,from:user,token:night.invite}],$slice:-10}}})
     }else return fail('Request unavailable or already sent.')
   }
   const links=await Link.find({people:user})
   const others=await Profile.find({_id:{$in:links.flatMap(l=>l.people).filter(id=>id!==user)}})
   const ids=links.flatMap(l=>l.invites.map(i=>i.room))
   const nights=await Night.find({screening:null,$or:[{_id:{$in:ids}},{host:user}]})
   const friends=others.map(f=>{
     const l=links.find(l=>l.people.includes(f.id))
     const status=l.accepted?'friend':l.people[0]===user?'sent':'received'
     return {...publicInfo(f),status,...(l.accepted?{online:online(f),match:similarity(p.genres,f.genres),
       invites:nights.filter(n=>n.host===f.id&&l.invites.some(i=>i.room===n.id&&i.from===f.id&&i.token===n.invite)&&!n.members.some(m=>m.user===user))
        .map(n=>({title:n.title,watch:n.watch,invite:n.invite}))}:{})}
   })
   res.json({me:publicInfo(p),genres,friends,rooms:nights.filter(n=>n.host===user).map(n=>({id:n.id,title:n.title})),
     alerts:await notices(p),...await passport(user)})
 }catch(e){console.error('Social update',e.name);fail('Unable to update. Refresh and try again.')}
})
export default router
