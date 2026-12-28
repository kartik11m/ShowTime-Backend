import mongoose from 'mongoose'

// Only temporary connection descriptions are stored. Audio and video go between browsers.
const schema=new mongoose.Schema({
  _id:String,room:String,member:String,session:String,seen:Date,
  cam:Boolean,mic:Boolean,sharing:String,started:Date,
  signals:[{_id:false,to:String,type:{type:String},sdp:String,round:String}]
})
schema.index({seen:1},{expireAfterSeconds:60})
schema.index({room:1})
const Peer=mongoose.model('WatchPeer',schema)
const token=v=>typeof v==='string' && /^[a-f0-9-]{36}$/.test(v)

export function clearWatch(room){return Peer.deleteMany({room})}

export async function watchPulse(night,user,body){
  const member=night.members.find(m=>m.user===user).key
  const room=night.id
  const _id=room+'-'+member
  const {session,signals,cam,mic,sharing,join,exit}=body || {}
  if(!token(session) || !Array.isArray(signals) || signals.length>4 ||
     signals.some(s=>!token(s?.to) || !token(s.round) || !['offer','answer','reset'].includes(s.type) ||
     typeof s.sdp!=='string'||s.sdp.length>20000)) return {invalid:true}
  if(exit){
    await Peer.deleteOne({_id,session})
    return {closed:true}
  }
  const now=new Date()
  const old=await Peer.findById(_id).lean()
  if(old && !join && old.session!==session) return {closed:true}
  const mode=['screen','screen-cam','file','link'].includes(sharing)?sharing:''
  const record={room,member,session,seen:now,cam:cam===true,mic:mic===true,sharing:mode,
    started:mode && old?.sharing && old.session===session?old.started:now,
    signals:signals.map(s=>({to:s.to,type:s.type,sdp:s.sdp,round:s.round}))}
  const result=await Peer.updateOne(join?{_id}:{_id,session},{$set:record},{upsert:!old})
  if(!result.matchedCount && !result.upsertedCount) return {closed:true}
  const active=await Peer.find({room,member:{$in:night.members.map(m=>m.key)},seen:{$gte:new Date(Date.now()-45000)}})
    .sort({started:1,_id:1}).lean()
  const presenter=active.find(p=>p.sharing)?.member
  return {presenter,peers:active.map(p=>({
    member:p.member,session:p.session,cam:p.cam,mic:p.mic,sharing:p.sharing,
    signal:p.signals.find(s=>s.to===session)
  }))}
}
