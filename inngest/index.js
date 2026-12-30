import { Inngest } from "inngest";
import User from "../models/User.js";
import {processCancellation} from '../controllers/cancellation.js'
import {deliverRefundNotice} from '../controllers/refundNotice.js'
import {sendShowNotice,closeCheckout} from '../controllers/screening.js'
import Night from '../models/Night.js';
import Booking from "../models/Booking.js";
import Show from "../models/Show.js";
import Stripe from 'stripe';
import sendEmail from "../configs/nodemailer.js";
import {emailTemplate,escapeHtml} from '../configs/emailTemplate.js'

// Create a client to send and receive events
export const inngest = new Inngest({ id: "movie-ticket-booking" });

// Inngest Function to save user data to a database
const syncUserCreation = inngest.createFunction(
    {id: 'sync-user-from-clerk'},
    {event: 'clerk/user.created'},
    async ({event})=>{
        const {id, first_name, last_name,email_addresses,image_url} = event.data;
        const userData ={
            _id: id,
            email: email_addresses[0].email_address,
            name: first_name+ ' '+ last_name,
            image: image_url,
        }
        await User.create(userData);
    }
)

// Inngest Function to delete user from database
const syncUserDeletion = inngest.createFunction(
    {id: 'delete-user-from-clerk'},
    {event: 'clerk/user.deleted'},
    async ({event})=>{
         const {id} = event.data;
         await User.findByIdAndDelete(id);
    }
)

// Inngest Function to update user from database
const syncUserUpdation = inngest.createFunction(
    {id: 'update-user-from-clerk'},
    {event: 'clerk/user.updated'},
    async ({event})=>{
        const {id, first_name, last_name,email_addresses,image_url} = event.data;
        const userData ={
            _id: id,
            email: email_addresses[0].email_address,
            name: first_name+ ' '+ last_name,
            image: image_url,
        }
        await User.findByIdAndUpdate(id,userData);
    }
)

// Check Stripe before freeing a reservation, even if confirmation delivery is delayed.
const releaseSeatsAndDeleteBooking = inngest.createFunction(
    {id: 'release-seats-delete-booking'},
    {event: 'app/checkpayment'},
    async ({event, step}) => {
        const expiry = event.data.expiresAt * 1000 || Date.now() + 30*60*1000;
        await step.sleepUntil('wait-for-checkout', new Date(expiry + 60000));
        await step.run('check-payment-status', async () => {
            const booking = await Booking.findById(event.data.bookingId).select('+checkoutSession');
            if (!booking || booking.isPaid) return;
            if (booking.checkoutSession) {
                const session = await new Stripe(process.env.STRIPE_SECRET_KEY)
                    .checkout.sessions.retrieve(booking.checkoutSession);
                if (session.status !== 'expired' || session.payment_status !== 'unpaid') return;
            }
            const removed = await Booking.findOneAndDelete({_id:booking._id,isPaid:false});
            if (!removed) return;
            const fields = Object.fromEntries(removed.bookedSeats.map(seat=>['occupiedSeats.'+seat,removed.user]));
            await Show.updateOne({_id:removed.show,...fields}, {$unset:fields});
            await Night.updateOne({booking:removed._id},{$unset:{booking:1},$inc:{__v:1}});
            await Night.updateOne({'members.share':removed._id},{$unset:{'members.$.share':1},$inc:{__v:1}});
        });
    }
)

const sendShowReminders = inngest.createFunction(
	{id: "send-show-reminders"},
	{cron: "0 */8 * * *"},// Every 8 hours
	async ({step}) =>{
		const now = new Date();
		const in8Hours = new Date(now.getTime() + 8*60*60*1000);
		const windowStart = new Date(in8Hours.getTime() - 10 * 60 * 1000);

		// Prepare reminder tasks
		const reminderTasks = await step.run("prepare-reminder-tasks",async ()=>{
			const shows = await Show.find({
				cancelledAt:null,showDateTime: {$gte: windowStart, $lte: in8Hours},
			}).populate('movie');

			const tasks = [];
			for(const show of shows){
				if(!show.movie || !show.occupiedSeats){
					continue;
				}

				const userIds = [...new Set(Object.values(show.occupiedSeats))];
				if(userIds.length === 0) continue;

				const users = await User.find({_id: {$in : userIds}}).select("name email");

				for(const user of users){
					tasks.push({
						userEmail: user.email,
						userName: user.name,
						movieTitle: show.movie.title,
						showTime: show.showDateTime,
					})
				}
			}
			return tasks;
		})

		if(reminderTasks.length === 0){
			return {sent: 0, message:"No reminders to send."}
		}

		// Send reminder emails
		const results = await step.run('send-all-reminders', async ()=>{
			return await Promise.allSettled(
				reminderTasks.map(task => sendEmail({
					to: task.userEmail,
					subject: `ShowTime • ${task.movieTitle} starts in about 8 hours`,
					body: emailTemplate({eyebrow:'YOUR SHOW IS COMING UP',title:'Save your seat for the previews.',greeting:task.userName,
						content:'<p><strong>'+escapeHtml(task.movieTitle)+'</strong> is coming up in about eight hours.</p><p>'+escapeHtml(new Date(task.showTime).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'full'}))+' · '+escapeHtml(new Date(task.showTime).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',timeStyle:'short'}))+' IST</p>',
						action:{url:(process.env.APP_URL||'https://show-time-blond.vercel.app')+'/my-bookings',label:'View my tickets'}})
				}))
			)
		})

		const sent = results.filter(r => r.status === 'fulfilled').length;
		const failed = results.length - sent;

		return{
			sent,
			failed,
			message: `Sent ${sent} reminder(s) , ${failed} failed. `
		}
	}
);

const sendNewShowNotifications = inngest.createFunction(
	{id: "send-new-show-notifications"},
	{event: "app/show.added"},
	async({event}) =>{
		const {movieTitle} = event.data;

		const users = await User.find({});

		for(const user of users){
			const userEmail = user.email;
			const userName = user.name;

			const subject = `ShowTime • New show added: ${movieTitle}`;
			const body = emailTemplate({eyebrow:'NEW ON THE BIG SCREEN',title:'A new movie just joined the lineup.',greeting:userName,
				content:'<p><strong>'+escapeHtml(movieTitle)+'</strong> is now showing. Pick your seats and make a night of it.</p>',
				action:{url:(process.env.APP_URL||'https://show-time-blond.vercel.app')+'/movies',label:'Explore movies'}})

			await sendEmail({
				to: userEmail,
				subject,
				body,
			})
		}

		return {message : "Notification sent."}
	}
)

const sendBookingConfirmationEmail = inngest.createFunction(
    {id: "send-booking-confirmation-email"},
    {event: "app/show.booked"},
    async ({event , step}) =>{
        const {bookingId} = event.data;

        const booking = await Booking.findById(bookingId).populate({
            path: 'show',
            populate: {path: "movie", model:"Movie"}
        }).populate('user');

        if (!booking?.isPaid || booking.cancelledAt || !booking.user?.email || !booking.show?.movie) return;
        const title = booking.show.movie.title.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
        const date = new Date(booking.show.showDateTime).toUTCString();
        await sendEmail({
            to: booking.user.email,
            subject: 'ShowTime • Your tickets for ' + booking.show.movie.title + ' are ready',
            body: emailTemplate({eyebrow:'YOUR TICKETS ARE READY',title:'It’s a movie night.',greeting:booking.user.name,
                content:'<p>Your booking for <strong>'+title+'</strong> is confirmed.</p><p>'+escapeHtml(date)+'</p><p>Seats: <strong>'+escapeHtml(booking.bookedSeats.join(', '))+'</strong></p><p>Booking reference: '+escapeHtml(booking._id)+'</p><p>Your QR ticket is waiting in My Tickets.</p>',
                action:{url:(process.env.APP_URL||'https://show-time-blond.vercel.app')+'/my-bookings',label:'Open my tickets'}})
        });
    }
)

// Create an empty array where we'll export future Inngest functions
const retryRefunds=inngest.createFunction({id:'reconcile-ticket-refunds'},{cron:'*/5 * * * *'},async()=>{
    const holds=await Booking.find({showCancelled:true,isPaid:false,cancelledAt:null,checkoutSession:{$ne:null},
        createdAt:{$gt:new Date(Date.now()-3600000)}}).select('+checkoutSession').limit(90)
    await Promise.allSettled(holds.map(row=>closeCheckout(row)))
    const changes=await Booking.find({showNoticeDue:{$lte:new Date()}}).select('_id').limit(100)
    await Promise.allSettled(changes.map(row=>sendShowNotice(row._id)))
    const notices=await Booking.find({refundNoticeDue:{$lte:new Date()}}).select('_id').sort({refundNoticeDue:1}).limit(20)
    await Promise.all(notices.map(row=>deliverRefundNotice(row._id)))
    const requests=await Booking.find({refundState:{$in:['queued','pending']},refundedAt:null})
        .select('+cancelIntent +cancelRefundId +checkoutSession').sort({updatedAt:1}).limit(40)
    const outcomes=await Promise.allSettled(requests.map(row=>processCancellation(row)))
    if(outcomes.some(r=>r.status==='rejected')) throw Error('Ticket refunds need another retry')
})

export const functions = [
    retryRefunds,
    syncUserCreation,
    syncUserDeletion,
    syncUserUpdation,
    releaseSeatsAndDeleteBooking,
    sendBookingConfirmationEmail,
	sendShowReminders,
	sendNewShowNotifications,
];
