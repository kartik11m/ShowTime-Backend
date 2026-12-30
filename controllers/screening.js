import Stripe from 'stripe'
import Booking from '../models/Booking.js'
import Show from '../models/Show.js'
import Night from '../models/Night.js'
import User from '../models/User.js'
import SnackOrder from '../models/SnackOrder.js'
import sendEmail from '../configs/nodemailer.js'
import {processCancellation} from './cancellation.js'
import {emailTemplate,escapeHtml} from '../configs/emailTemplate.js'

export function impact(bookings){
  const paid=bookings.filter(b=>b.isPaid)
  return {paid:paid.length,holds:bookings.length-paid.length,
    seats:paid.reduce((n,b)=>n+b.bookedSeats.length,0),
    cents:paid.reduce((n,b)=>n+Math.max(0,Math.round(b.amount*100)-(b.refundedCents||0)),0)}
}

const active=id=>({show:id,cancelledAt:null,refundedAt:null,showCancelled:{$ne:true}})
const conflict=res=>res.status(409).json({message:'The screening or bookings changed. Reopen to review the latest details.'})

export async function preview(req,res){
  if(!/^[a-f0-9]{24}$/.test(req.params.id)) return res.sendStatus(400)
  try{
    const bookings=await Booking.find(active(req.params.id)).select('amount refundedCents bookedSeats isPaid').lean()
    res.set('Cache-Control','no-store').json({success:true,impact:impact(bookings)})
  }catch{res.sendStatus(503)}
}

export async function sendShowNotice(id,send=sendEmail){
  const lease=new Date(Date.now()+600000)
  const row=await Booking.findOneAndUpdate({_id:id,showNoticeDue:{$lte:new Date()}},
    {$set:{showNoticeDue:lease}},{new:true}).populate({path:'show',populate:{path:'movie',select:'title'}})
  if(!row) return
  if(row.showCancelled || (!row.cancelledAt && row.isPaid)){
    const user=await User.findById(row.user)
    if(!user?.email) throw Error('Missing email')
    const title=row.show.movie?.title || 'Your movie'
    const time=new Date(row.show.showDateTime).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST'
    const subject=row.showCancelled?'Screening cancelled':'Your screening time changed'
    const content=row.showCancelled?
      '<p>The screening scheduled for '+escapeHtml(time)+' has been cancelled. Your ticket is no longer valid.</p><p>We’ll return the eligible amount to your original payment method. No cancellation fee applies.</p>':
      '<p>Your screening for <strong>'+escapeHtml(title)+'</strong> has a new time.</p><p>'+escapeHtml(new Date(row.previousTime).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'}))+' → <strong>'+escapeHtml(time)+'</strong></p><p>Your seats and tickets remain valid.</p>'
    await send({to:user.email,subject:'ShowTime • '+subject,body:emailTemplate({eyebrow:row.showCancelled?'SCREENING UPDATE':'TIME CHANGE',title:row.showCancelled?'A change to your movie night.':'Your showtime has changed.',greeting:user.name,
      content:content+'<p>Booking reference: '+escapeHtml(row.id)+'</p>',
      action:{url:(process.env.APP_URL||'https://show-time-blond.vercel.app')+'/my-bookings',label:'View my booking'}})})
  }
  await Booking.updateOne({_id:id,showNoticeDue:lease},{$unset:{showNoticeDue:1}})
}

export async function latePayment(session){
  const row=await Booking.findOneAndUpdate({_id:session.metadata.bookingId,checkoutSession:session.id,
    amount:session.amount_total/100,showCancelled:true,isPaid:false,refundedAt:null,cancelledAt:null},
    {$set:{isPaid:true,paymentLink:'',cancelledAt:new Date(),cancelCents:session.amount_total,
      cancelIntent:session.payment_intent,refundState:'queued',showNoticeDue:new Date()}},{new:true}).select('+cancelIntent +checkoutSession')
  if(row) await runJobs([row])
}

export async function closeCheckout(row){
  if(!row.checkoutSession) return
  const sessions=new Stripe(process.env.STRIPE_SECRET_KEY).checkout.sessions
  const payment=await sessions.retrieve(row.checkoutSession)
  if(payment.status==='open') await sessions.expire(payment.id)
  else if(payment.payment_status==='paid' && payment.currency==='usd' && payment.metadata?.bookingId===row.id)
    await latePayment(payment)
}

async function runJobs(rows){
  for(let i=0;i<rows.length;i+=5){
    const tasks=rows.slice(i,i+5).flatMap(b=>b.isPaid?
      [sendShowNotice(b.id),...(b.showCancelled?[processCancellation(b)]:[])]:[closeCheckout(b)])
    const results=await Promise.allSettled(tasks)
    if(results.some(r=>r.status==='rejected')) console.warn('Screening jobs awaiting reconciliation')
  }
}

export function changeScreening(req,res){
  return applyChange(req,res,runJobs)
}

export async function applyChange(req,res,dispatch){
  const id=req.params.id
  const {action,version,expected,time,price}=req.body || {}
  const cancel=action==='cancel'
  if(!/^[a-f0-9]{24}$/.test(id) || !['cancel','edit'].includes(action) || !Number.isInteger(version) ||
    (!cancel && (!(new Date(time)>new Date()) || !Number.isFinite(price) || price<=0 || Number(price.toFixed(2))!==price))){
    return res.status(400).json({message:'Check the future showtime and ticket price.'})
  }
  try{
    const result=await Booking.db.transaction(async session=>{
      const show=await Show.findOne({_id:id,cancelledAt:null,showDateTime:{$gt:new Date()}}).session(session)
      if(!show || (show.__v??0)!==version) return null
      const bookings=await Booking.find(active(id)).session(session)
      const summary=impact(bookings)
      if(Object.keys(summary).some(k=>summary[k]!==expected?.[k])) return null
      const moved=!cancel && +new Date(time)!==+show.showDateTime
      const now=new Date()
      const changes=cancel?{cancelledAt:now,occupiedSeats:{}}:{showDateTime:new Date(time),showPrice:price}
      await Show.updateOne({_id:id},{$set:{...changes,changedBy:req.auth().userId},$inc:{__v:1}},{session})
      if(!cancel && !moved) return []
      if(cancel){
        await Night.updateMany({screening:id},{$unset:{screening:1,booking:1,'members.$[].seat':1},$inc:{__v:1}},{session})
        await SnackOrder.deleteMany({request:{$in:bookings.map(b=>'booking-'+b.id)},status:{$in:['paid','ready']}},{session})
        await Booking.updateMany(active(id),{$set:{showCancelled:true,paymentLink:'',ticketToken:null}},{session})
        await Booking.updateMany({show:id,showCancelled:true,isPaid:true},[
          {$set:{cancelledAt:now,showNoticeDue:now,refundState:'queued',cancelCents:{$round:[{$multiply:['$amount',100]},0]}}}
        ],{session,updatePipeline:true})
      }else{
        await Booking.updateMany({...active(id),isPaid:true},{$set:{previousTime:show.showDateTime,showNoticeDue:now}},{session})
      }
      return Booking.find({_id:{$in:bookings.filter(b=>cancel||b.isPaid).map(b=>b.id)}})
        .select('+checkoutSession +cancelIntent').session(session)
    })
    if(!result) return conflict(res)
    res.json({success:true})
    void dispatch(result).catch(()=>console.warn('Screening tasks deferred'))
  }catch(error){
    console.error('Screening update failed',error.name,error.code)
    res.status(503).json({message:'Unable to update this screening. Refresh and try again.'})
  }
}
