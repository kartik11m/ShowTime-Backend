import { randomUUID } from 'node:crypto';
import {quote} from './cancellation.js'
import { clerkClient } from "@clerk/express";
import Booking from "../models/Booking.js";
import Movie from "../models/Movie.js";
import Stripe from 'stripe'
import {settleBooking} from './stripeWebhooks.js'

export const getHistory = async (req,res) => {
    const user = req.auth().userId;
    if (!user) return res.status(401).json({success:false});
    const bookings = await Booking.find({user,isPaid:true,cancelledAt:null}).select('show').populate({
        path:'show',select:'movie',populate:{path:'movie',select:'genres'}
    }).lean();
    res.set('Cache-Control','no-store').json({success:true,
        movies:bookings.map(b=>b.show?.movie).filter(Boolean)});
}

// API Controller Function to Get User Bookings details
export const getUserBookings = async (req,res)=>{
    try{
        const user = req.auth().userId;

        if (!user) return res.status(401).json({success:false});
        const ref=req.query.booking
        if(typeof ref==='string' && /^[a-f0-9]{24}$/.test(ref)){
            const pending=await Booking.findOne({_id:ref,user,$or:[{isPaid:false},
                {snackTotal:{$gt:0},pickupCode:null}]}).select('+checkoutSession')
            if(pending?.checkoutSession){
                try{
                    const session=await new Stripe(process.env.STRIPE_SECRET_KEY).checkout.sessions.retrieve(pending.checkoutSession)
                    if(session.metadata?.bookingId===ref) await settleBooking(session)
                }catch{ /* Webhook delivery can still complete the booking. */ }
            }
        }
        const bookings = await Booking.find({user}).select('+ticketToken +checkoutSession').populate({
            path: "show",
            populate: {path: "movie"}
        }).sort({createdAt : -1});

        // Backfill existing paid bookings once, including concurrent requests.
        for (const booking of bookings) {
            if (!booking.isPaid || booking.cancelledAt || booking.ticketToken || !booking.show) continue;
            const filter = {_id:booking._id, user, isPaid:true,cancelledAt:null};
            const issued = await Booking.findOneAndUpdate({...filter, ticketToken:null},
                {$set:{ticketToken:randomUUID()}}, {new:true}).select('+ticketToken')
                || await Booking.findOne(filter).select('+ticketToken');
            booking.ticketToken = issued?.ticketToken;
        }
        res.set('Cache-Control','no-store').json({success:true,bookings:bookings.map(booking=>{
            const item=booking.toObject()
            delete item.checkoutSession
            return {...item,cancellation:quote(booking)}
        })})
    }catch(error){
        console.error(error);
        res.json({success: false, message: error.message});
    }
}

// API Controller Function to update Favorite Movie in Clerk User MetaData

export const updateFavorite = async (req,res) =>{
    try{
        const {movieId} = req.body;
        const userId = req.auth().userId;

        const user = await clerkClient.users.getUser(userId);

        if(!user.privateMetadata.favorites){
            user.privateMetadata.favorites = [];
        }

        if(!user.privateMetadata.favorites.includes(movieId)){
            user.privateMetadata.favorites.push(movieId);
        }else{
            user.privateMetadata.favorites = user.privateMetadata.favorites.filter(item => item !== movieId);
        }

        await clerkClient.users.updateUserMetadata(userId, {privateMetadata: user.privateMetadata})

        res.json({success: true, message: "Favorite Movies Updated Successfully."})
    }catch(error){
        console.error(error);
        res.json({success: false, message: error.message})
    }
}

export const getFavorites = async (req,res)=>{
    try{
        const user = await clerkClient.users.getUser(req.auth().userId);
        const favorites = user.privateMetadata.favorites || [];

        // Getting movies from database
        const movies = await Movie.find({_id: {$in: favorites}});
        res.json({success: true, movies});
    }catch(error){
        console.error(error.message);
        res.json({success: false, message: error.message})
    }
}
