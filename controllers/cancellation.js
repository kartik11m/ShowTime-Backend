import Stripe from 'stripe'
import Booking from '../models/Booking.js'
import Show from '../models/Show.js'
import Night from '../models/Night.js'
import {deliverRefundNotice} from './refundNotice.js'

const attemptFilter=n=>n?{refundAttempt:n}:{refundAttempt:{$in:[null,0]}}

export const policy=[{hours:24,percent:75},{hours:6,percent:50},{hours:1,percent:25},{hours:0,percent:0}]

export function quote(booking,now=Date.now()){
    if(!booking.isPaid || booking.checkedInAt || booking.cancelledAt || booking.refundedCents ||
        !booking.show || !booking.checkoutSession) return null
    const remaining=new Date(booking.show.showDateTime).getTime()-now
    if(!(remaining>0)) return null
    const {percent}=policy.find(t=>remaining>=t.hours*3600000)
    const tickets=Math.round(booking.amount*100)-(booking.snackTotal||0)
    if(!Number.isSafeInteger(tickets)||tickets<=0) return null
    return {percent,tickets,cents:Math.round(tickets*percent/100),policy}
}

export async function recordRefund(booking,refund){
    const amount=booking.showCancelled?booking.cancelCents-(booking.refundedCents||0):booking.cancelCents
    if(refund.amount!==amount || refund.currency!=='usd' ||
        refund.metadata?.cancellation!==String(booking._id)) return
    const attempt=Number(refund.metadata.attempt || 0)
    if(attempt!==(booking.refundAttempt || 0)) return
    const success=refund.status==='succeeded'
    const status=success?'sent':['failed','canceled','requires_action'].includes(refund.status)?'review':'pending'
    const result=await Booking.updateOne({_id:booking._id,cancelledAt:{$ne:null},refundState:{$ne:'sent'},...attemptFilter(attempt)},{
        $set:{refundState:status,cancelRefundId:refund.id,
            refundIssue:status==='review'?refund.failure_reason || refund.status:null,
            ...(success?{refundNoticeDue:new Date()}:{}),
            ...(success && booking.showCancelled?{isPaid:false,refundedAt:new Date()}:{})},
        ...(success?{$max:{refundedCents:booking.cancelCents}}:{})
    })
    if(success && result.modifiedCount) void deliverRefundNotice(booking._id)
}

// Persist the request before contacting Stripe. Reuse the same key on ambiguous network failures.
export async function processCancellation(booking,client=new Stripe(process.env.STRIPE_SECRET_KEY)){
    if(!booking.cancelledAt || !['queued','pending'].includes(booking.refundState)) return
    const id=String(booking._id)
    const attempt=booking.refundAttempt || 0
    if(booking.showCancelled && !booking.cancelIntent){
        const session=booking.checkoutSession && await client.checkout.sessions.retrieve(booking.checkoutSession)
        if(!session?.payment_intent || session.metadata?.bookingId!==id || session.currency!=='usd' ||
            session.payment_status!=='paid' || session.amount_total!==booking.cancelCents){
            await Booking.updateOne({_id:id,refundState:'queued'},{$set:{refundState:'review',refundIssue:'verify_checkout'}})
            return
        }
        booking.cancelIntent=session.payment_intent
        await Booking.updateOne({_id:id},{$set:{cancelIntent:session.payment_intent}})
    }
    if(booking.cancelRefundId){
        return recordRefund(booking,await client.refunds.retrieve(booking.cancelRefundId))
    }
    let previousCents=0
    for await(const existing of client.refunds.list({payment_intent:booking.cancelIntent,limit:100})){
        if(existing.metadata?.cancellation===id && Number(existing.metadata.attempt || 0)===attempt)
            return recordRefund(booking,existing)
        if(booking.showCancelled && existing.status==='succeeded'){
            previousCents+=existing.amount
            continue
        }
        if(!['failed','canceled'].includes(existing.status)){
            await Booking.updateOne({_id:id,refundState:'queued',...attemptFilter(attempt)},
                {$set:{refundState:'review',refundIssue:'other_refund_found'}})
            return
        }
    }
    if(previousCents!==(booking.refundedCents||0) || previousCents>=booking.cancelCents){
        await Booking.updateOne({_id:id,refundState:'queued'},{$set:{refundState:'review',refundIssue:'verify_previous_refunds'}})
        return
    }
    const refund=await client.refunds.create({
        payment_intent:booking.cancelIntent,amount:booking.cancelCents-previousCents,
        reason:'requested_by_customer',metadata:{cancellation:id,...(attempt?{attempt:String(attempt)}:{})}
    },{idempotencyKey:'cancel-'+id+(attempt?'-retry-'+attempt:'')})
    await recordRefund(booking,refund)
}

export async function retryFailedRefund(id,attempt,admin,client){
    const row=await Booking.findOne({_id:id,refundState:'review',cancelledAt:{$ne:null},refundedAt:null,
        $or:[{refundedCents:{$in:[null,0]}},{showCancelled:true}],...attemptFilter(attempt)}).select('+cancelIntent +cancelRefundId')
    if(!row?.cancelRefundId || !row.cancelIntent || !row.cancelCents) return false
    const previous=await client.refunds.retrieve(row.cancelRefundId)
    if(previous.payment_intent!==row.cancelIntent || previous.metadata?.cancellation!==id ||
       previous.amount!==row.cancelCents-(row.refundedCents||0) || previous.currency!=='usd' ||
       Number(previous.metadata.attempt || 0)!==attempt) return false
    if(!['failed','canceled'].includes(previous.status)){
        await recordRefund(row,previous)
        return false
    }
    const next=await Booking.findOneAndUpdate({_id:id,refundState:'review',cancelRefundId:previous.id,
        refundedAt:null,refundedCents:row.refundedCents || {$in:[null,0]},...attemptFilter(attempt)},{
        $set:{refundState:'queued',refundAttempt:attempt+1,refundRetriedAt:new Date(),refundRetriedBy:admin},
        $unset:{cancelRefundId:1,refundIssue:1}
    },{new:true}).select('+cancelIntent')
    if(!next) return false
    try{await processCancellation(next,client)}
    catch{console.warn('Refund retry queued for reconciliation',id)}
    return true
}

export async function retryRefund(req,res){
    const {id}=req.params
    const attempt=req.body?.attempt
    if(!/^[a-f0-9]{24}$/.test(id) || !Number.isSafeInteger(attempt) || attempt<0) return res.sendStatus(400)
    try{
        const accepted=await retryFailedRefund(id,attempt,req.auth().userId,new Stripe(process.env.STRIPE_SECRET_KEY))
        if(!accepted) return res.status(409).json({message:'Retry unavailable. Check the latest refund status in Stripe.'})
        res.json({success:true})
    }catch{
        res.status(503).json({message:'Could not verify the refund. Refresh before trying again.'})
    }
}

export function cancelBooking(req,res){
    return handleCancellation(req,res,()=>new Stripe(process.env.STRIPE_SECRET_KEY))
}

export async function handleCancellation(req,res,getClient){
    const user=req.auth().userId
    if(!user) return res.sendStatus(401)
    const id=req.params.id
    if(!/^[a-f0-9]{24}$/.test(id)) return res.sendStatus(400)
    const conflict=()=>res.status(409).json({message:'This ticket or refund has changed. Refresh your bookings and review it again.'})
    try{
        const booking=await Booking.findOne({_id:id,user}).select('+checkoutSession').populate('show','showDateTime')
        if(!booking) return res.sendStatus(404)
        if(booking.cancelledAt) return res.json({success:true})
        const offer=quote(booking)
        if(!offer?.cents || offer.cents!==req.body?.cents || offer.percent!==req.body?.percent) return conflict()
        const client=getClient()
        const payment=await client.checkout.sessions.retrieve(booking.checkoutSession)
        if(payment.metadata?.bookingId!==id || payment.payment_status!=='paid' || payment.currency!=='usd' ||
           payment.amount_total!==Math.round(booking.amount*100) || !payment.payment_intent) return conflict()
        for await(const refund of client.refunds.list({payment_intent:payment.payment_intent,limit:100})){
            if(!['failed','canceled'].includes(refund.status)) return conflict()
        }
        const cancelled=await Booking.db.transaction(async session=>{
            const now=new Date()
            if(quote(booking,now.getTime())?.percent!==offer.percent) return null
            const result=await Booking.findOneAndUpdate({
                _id:id,user,isPaid:true,checkedInAt:null,cancelledAt:null,refundedAt:null,
                refundedCents:{$in:[null,0]},checkoutSession:booking.checkoutSession
            },{$set:{cancelledAt:now,cancelCents:offer.cents,cancelIntent:payment.payment_intent,
                refundState:'queued',ticketToken:null}},{new:true,session}).select('+cancelIntent')
            if(!result) return null
            const owners=Object.fromEntries(booking.bookedSeats.map(s=>['occupiedSeats.'+s,user]))
            const released=await Show.updateOne({_id:booking.show._id,showDateTime:booking.show.showDateTime,...owners},
                {$unset:owners},{session})
            if(!released.matchedCount) throw Error('Seat ownership changed')
            await Night.updateOne({booking:id},{$unset:{booking:1},$inc:{__v:1}},{session})
            return result
        })
        if(!cancelled) return conflict()
        try{await processCancellation(cancelled,client)}
        catch{console.warn('Cancellation queued for refund retry',id)}
        return res.json({success:true})
    }catch{
        return res.status(503).json({message:'Could not confirm cancellation. Refresh your bookings to check the ticket status.'})
    }
}
