import mongoose from 'mongoose'
import {randomUUID} from 'node:crypto'

const member = new mongoose.Schema({
  key: {type:String,default:randomUUID},
  user: {type:String,required:true},
  name: {type:String,required:true,trim:true,maxlength:32},
  movie: String,
  show: String,
  seat: String,
  virtualSeat:String,
  share:mongoose.Schema.Types.ObjectId,
  plan:{type:mongoose.Schema.Types.Mixed}
},{_id:false})

const chatMessage = new mongoose.Schema({
  name: String,
  author: String,
  sent: Date,
  body: String,
  reactions: {type:Map,of:String}
})

const nightSchema = new mongoose.Schema({
  title: {type:String,required:true,trim:true,maxlength:64},
  watch: Boolean,
  host: {type:String,required:true},
  invite: {type:String,default:randomUUID,unique:true},
  members: [member],
  screening: String,
  split:Boolean,
  voteEnds: Date,
  // Chat writes must not advance the seat/checkout revision (__v).
  game: {type:mongoose.Schema.Types.Mixed,select:false},
  chatVersion: {type:Number,default:0},
  party: {
    playback: {movieId:String,title:String,videoKey:String,playing:Boolean,position:Number,at:Number},
    pops: Number,
    events: {type:[{name:String,emoji:String,at:Number}],default:undefined}
  },
  chat: {type:[chatMessage],default:[],select:false},
  booking: {type:mongoose.Schema.Types.ObjectId,ref:'Booking'}
},{timestamps:true,optimisticConcurrency:true})
nightSchema.index({'members.user':1,updatedAt:-1})

export default mongoose.model('Night',nightSchema)
