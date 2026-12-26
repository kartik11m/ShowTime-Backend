import stripe from "stripe";
import Booking from "../models/Booking.js";
import Show from "../models/Show.js";
import Night from "../models/Night.js";
import {recordRefund} from './cancellation.js'
import {latePayment} from './screening.js'
import {deliverRefundNotice} from './refundNotice.js'
import SnackOrder,{confirmSnack} from '../models/SnackOrder.js'
import { inngest } from "../inngest/index.js";

// Stripe retries and the customer's return can race. One booking owns one pickup.
export async function settleBooking(session){
    const bookingId=session.metadata?.bookingId
    if(!bookingId || session.payment_status!=='paid' || session.mode!=='payment' ||
       session.currency!=='usd' || !Number.isSafeInteger(session.amount_total)) return
    const booking=await Booking.findOneAndUpdate({
        _id:bookingId,checkoutSession:session.id,amount:session.amount_total/100,refundedAt:null,cancelledAt:null,showCancelled:{$ne:true}
    },{$set:{isPaid:true,paymentLink:''}},{new:true})
    if(!booking) return latePayment(session)
    if(booking.snacks?.length){
        const order=await SnackOrder.findOneAndUpdate(
            {user:booking.user,request:'booking-'+booking.id},
            {$setOnInsert:{items:booking.snacks,total:booking.snackTotal,session:session.id,
                status:'paid',paidAt:new Date()}},{upsert:true,new:true})
        await Booking.updateOne({_id:booking.id},{$set:{pickupCode:order.code}})
    }
    return booking
}

export async function syncRefund(client,object){
    const intent=object.payment_intent
    if(!intent) return
    const {data:[session]}=await client.checkout.sessions.list({payment_intent:intent,limit:1})
    const id=session?.metadata?.bookingId
    if(!id || session.currency!=='usd' || !session.amount_total) return
    // Count successful refunds once, including multiple partial refunds and webhook retries.
    let cents=0
    for await(const refund of client.refunds.list({payment_intent:intent,limit:100})){
        if(refund.metadata?.cancellation===id){
            const row=await Booking.findOne({_id:id,checkoutSession:session.id,cancelIntent:intent,cancelledAt:{$ne:null}})
            if(row) await recordRefund(row,refund)
        }
        if(refund.status==='succeeded') cents+=refund.amount
    }
    if(!cents) return
    const full=cents>=session.amount_total
    const notice=await Booking.db.transaction(async tx=>{
        const booking=await Booking.findOneAndUpdate({
            _id:id,checkoutSession:session.id,amount:session.amount_total/100,refundedAt:null,
            $or:[{refundedCents:{$lt:cents}},{refundedCents:null}]
        },{
            $max:{refundedCents:cents},
            $set:{refundNoticeDue:new Date(),...(full?{isPaid:false,refundedAt:new Date(),paymentLink:''}:{})}
        },{new:true,session:tx})
        if(!full || !booking) return booking?._id
        await SnackOrder.deleteOne({user:booking.user,request:'booking-'+booking.id,status:{$in:['paid','ready']}},{session:tx})
        await Night.updateOne({booking:booking._id},{$unset:{booking:1},$inc:{__v:1}},{session:tx})
        if(!booking.checkedInAt && !booking.cancelledAt){
            const fields=Object.fromEntries(booking.bookedSeats.map(s=>['occupiedSeats.'+s,booking.user]))
            await Show.updateOne({_id:booking.show,...fields},{$unset:fields},{session:tx})
        }
        return booking._id
    })
    if(notice) void deliverRefundNotice(notice)
}

export const stripeWebhooks = async(request , response) =>{
    const stripeInstance = new stripe(process.env.STRIPE_SECRET_KEY);
    const sig = request.headers["stripe-signature"];

    let event;

    try{
        event = stripeInstance.webhooks.constructEvent(request.body , sig, process.env.STRIPE_WEBHOOK_SECRET)
    }catch(error){
        return response.status(400).send(`Webhook Error: ${error.message}`);
    }

    try {
        switch(event.type){
            case "refund.created":
            case "refund.failed":
            case "refund.updated":
            case "charge.refunded":
                await syncRefund(stripeInstance,event.data.object)
                break
            case "checkout.session.completed":
            case "checkout.session.async_payment_succeeded":
            case "payment_intent.succeeded":{
                let session = event.data.object;
                if (event.type === "payment_intent.succeeded") {
                    const sessions = await stripeInstance.checkout.sessions.list({payment_intent: session.id});
                    session = sessions.data[0];
                    if (session?.metadata?.bookingId && session.payment_status !== 'paid') {
                        return response.status(503).send('Waiting for checkout payment status');
                    }
                }
                if(session?.metadata?.snackOrder){
                    await confirmSnack(session)
                    break
                }
                const bookingId = session?.metadata?.bookingId;
                if (!bookingId || session.payment_status !== 'paid') break;

                const booking = await settleBooking(session)

                if (!booking) break;
                // Stable event ID for Stripe retries.
                await inngest.send({
                    id: "confirmed-" + bookingId, name: "app/show.booked",
                    data: {bookingId}
                });
                
                break;
            }
            default:
                console.log("Unhadled event type:", event.type)
        }
        response.json({received: true})
        
    } catch (error) {
        console.error("Webhook processing error:", error);
        response.status(500).send("Internal Server Error");
    }
}

