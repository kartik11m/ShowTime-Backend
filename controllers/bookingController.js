import Night from '../models/Night.js'
import { inngest } from "../inngest/index.js";
import Booking from "../models/Booking.js";
import Show from "../models/Show.js"
import stripe from "stripe"
import {quote} from '../routes/snacks.js'

// Claim every seat in a single conditional write, shared by solo and room checkouts.
export const createBooking = async (req,res) =>{
    let booking, claimed, room, session
    try{
        const {userId} = req.auth()
        if (!userId) return res.status(401).json({success:false})
        const {origin} = req.headers
        const {showId,selectedSeats,roomId,revision}=req.body
        if(typeof showId!=='string' || !/^[a-f0-9]{24}$/.test(showId) ||
           !Array.isArray(selectedSeats) || !selectedSeats.length || selectedSeats.length>5 ||
           new Set(selectedSeats).size!==selectedSeats.length ||
           !selectedSeats.every(seat=>typeof seat==='string' && /^[A-J][1-9]$/.test(seat))){
            return res.status(400).json({success:false,message:'Invalid seat selection'})
        }
        const snacks=req.body.snacks===undefined?null:quote(req.body.snacks)
        if(req.body.snacks!==undefined && (!snacks || snacks.total!==req.body.snackTotal))
            return res.status(400).json({success:false,message:'Review snack quantities and prices before checkout.'})
        booking=new Booking({show:showId,user:userId,bookedSeats:selectedSeats})
        if(req.body.split===true){
            if(typeof roomId!=='string'||!/^[a-f0-9]{24}$/.test(roomId)||selectedSeats.length!==1)
                return res.status(400).json({success:false,message:'Select your own seat.'})
            room=await Night.findOneAndUpdate({_id:roomId,split:true,screening:showId,booking:null,
                members:{$elemMatch:{user:userId,seat:selectedSeats[0],share:null}}},
                {$set:{'members.$.share':booking._id},$inc:{__v:1}})
            if(!room)return res.status(409).json({success:false,message:'Check your seat or existing ticket.'})
        }else if(roomId!==undefined){
            if(typeof roomId!=='string' || !/^[a-f0-9]{24}$/.test(roomId)) return res.sendStatus(400)
            room=await Night.findOne({_id:roomId,host:userId,screening:showId,booking:null,split:{$ne:true}})
            if(!room || room.__v!==revision || selectedSeats.length!==room.members.length ||
               !room.members.every(m=>selectedSeats.includes(m.seat))){
                return res.status(409).json({success:false,message:'Check the latest group selection before paying.'})
            }
            room.booking=booking._id
            await room.save()
        }
        const empty=Object.fromEntries(selectedSeats.map(s=>['occupiedSeats.'+s,{$exists:false}]))
        const owners=Object.fromEntries(selectedSeats.map(s=>['occupiedSeats.'+s,userId]))
        const expected=req.body.expectedTime
        const conditions=expected?{showPrice:Number(req.body.expectedPrice),$and:[{showDateTime:new Date(expected)}]}:{}
        claimed=await Show.findOneAndUpdate({_id:showId,cancelledAt:null,...conditions,showDateTime:{$gt:new Date()},...empty},
            {$set:owners},{new:true})
        if(!claimed) throw new Error('Seats unavailable')
        await claimed.populate('movie')
        const showData=claimed
        const tickets=Math.round(claimed.showPrice*selectedSeats.length*100)
        if(snacks){
            booking.snacks=snacks.items
            booking.snackTotal=snacks.total
        }
        booking.amount=(tickets+(snacks?.total || 0))/100
        await booking.save()

        //  Stripe Gateway Initialize
        if(!await Show.exists({_id:showId,cancelledAt:null,showDateTime:claimed.showDateTime})) throw Error('Screening changed')
        const stripeInstance = new stripe(process.env.STRIPE_SECRET_KEY);

        // Creating line items to for Stripe
        const line_items = [{
            price_data: {
                currency: 'usd',
                product_data:{
                    name: showData.movie.title,
                },
                unit_amount: tickets
            },
            quantity: 1
        }]

        for(const item of snacks?.items || []){
            line_items.push({quantity:item.quantity,price_data:{currency:'usd',
                unit_amount:item.price,product_data:{name:item.name}}})
        }
        session = await stripeInstance.checkout.sessions.create({
            success_url: `${origin}/my-bookings?booking=${booking._id}`,
            cancel_url: room ? `${origin}/night/${room.id}` : `${origin}/my-bookings`,
            line_items: line_items,
            mode: 'payment',
            metadata:{
                bookingId: booking._id.toString()
            },
            expires_at: Math.floor(Date.now() / 1000) + 31*60, // Include a minute for request latency
        })

        booking.checkoutSession = session.id;
        booking.paymentLink = session.url;
        await booking.save();
        if(await Booking.exists({_id:booking.id,showCancelled:true})){
            booking.paymentLink=''
            await stripeInstance.checkout.sessions.expire(session.id)
            return res.json({success:false,message:'This screening was cancelled.'})
        }

        // Release seats only after Checkout has expired.
        await inngest.send({
            name: "app/checkpayment",
            data:{
                bookingId: booking._id.toString(), expiresAt: session.expires_at,
            }
        })

        res.json({success: true,  url: session.url});
    }catch(error){
        // Never free a group while its Stripe link can still be used.
        if(!session && booking){
            if(room?.split) await Night.updateOne({'members.share':booking._id},{$unset:{'members.$.share':1},$inc:{__v:1}})
            if(claimed){
                const owners=Object.fromEntries(booking.bookedSeats.map(s=>['occupiedSeats.'+s,booking.user]))
                await Show.updateOne({_id:claimed._id,...owners},{$unset:owners})
                await Booking.deleteOne({_id:booking._id,isPaid:false})
            }
            if(room) await Night.updateOne({booking:booking._id},{$unset:{booking:1},$inc:{__v:1}})
        }
        console.error(error.message)
        if(session && booking?.paymentLink && !booking.isModified('paymentLink')){
            return res.json({success:true,url:session.url})
        }
        res.json({success:false,message:session ? 'Check My Tickets before retrying.' :
          'Unable to reserve these seats. Check availability and try again.'})
    }
}

export const getOccupiedSeats = async (req,res) =>{
    try{

        const {showId} = req.params;
        const showData = await Show.findById(showId);

        if(!showData || showData.cancelledAt) return res.json({success:false,message:'Screening unavailable'})
        const occupiedSeats = Object.keys(showData.occupiedSeats || {});

        res.json({success: true, occupiedSeats});

    }catch(error){
        console.error(error.message);
        res.json({success:false, message: error.message})
    }
}
