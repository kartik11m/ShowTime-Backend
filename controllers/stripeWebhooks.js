import stripe from "stripe";
import Booking from "../models/Booking.js";
import {confirmSnack} from '../models/SnackOrder.js'
import { inngest } from "../inngest/index.js";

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

                const booking = await Booking.findOneAndUpdate({
                    _id:bookingId, $or:[{checkoutSession:session.id},{checkoutSession:null}]
                },{
                    isPaid:true,
                    paymentLink: ""
                })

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
