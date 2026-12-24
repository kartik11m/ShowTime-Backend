import mongoose from 'mongoose'
import {randomBytes} from 'node:crypto'

const schema=new mongoose.Schema({
  user:{type:String,required:true,index:true},
  request:{type:String,required:true},
  items:[{_id:false,sku:String,name:String,price:Number,quantity:Number}],
  total:Number,
  code:{type:String,default:()=>randomBytes(5).toString('hex').toUpperCase(),unique:true},
  session:String,
  status:{type:String,enum:['pending','paid','ready','collected'],default:'pending',index:true},
  paidAt:Date
},{timestamps:true})
schema.index({user:1,request:1},{unique:true})
schema.index({createdAt:1},{expireAfterSeconds:604800,partialFilterExpression:{status:'pending'}})
const SnackOrder=mongoose.model('SnackOrder',schema)
export default SnackOrder

export async function confirmSnack(session){
  const id=session?.metadata?.snackOrder
  if(!id || session.payment_status!=='paid' || session.currency!=='usd' || session.mode!=='payment') return
  return SnackOrder.findOneAndUpdate({
    _id:id,status:'pending',total:session.amount_total,session:session.id
  },{$set:{status:'paid',paidAt:new Date()}},{new:true})
}
