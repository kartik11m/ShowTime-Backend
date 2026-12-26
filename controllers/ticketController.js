import Booking from '../models/Booking.js'

export async function verifyTicket(req, res) {
    res.set('Cache-Control','no-store')
    const {token, admit} = req.body || {}
    if (typeof token !== 'string' || !/^[a-f0-9-]{36}$/.test(token)) {
        return res.status(400).json({success:false, message:'Invalid ticket'})
    }
    const filter = {ticketToken:token, isPaid:true,cancelledAt:null}
    const booking = await Booking.findOne(filter).populate({
        path:'show', populate:{path:'movie',select:'title runtime'}
    })
    if (!booking?.show?.movie) return res.json({success:false,message:'No paid ticket found'})
    const {show,bookedSeats} = booking
    const end = new Date(show.showDateTime).getTime() + show.movie.runtime * 60000
    if (!Number.isFinite(end) || Date.now() >= end) return res.json({success:false,message:'Screening ended'})
    let checkedIn = !!booking.checkedInAt
    if (admit === true) {
        const updated = await Booking.findOneAndUpdate({...filter,checkedInAt:null},
            {$set:{checkedInAt:new Date()}})
        if (!updated) return res.json({success:false,message:'Ticket already used or unavailable'})
        checkedIn = true
    }
    res.json({success:true, checkedIn, title:show.movie.title, time:show.showDateTime, seats:bookedSeats})
}
