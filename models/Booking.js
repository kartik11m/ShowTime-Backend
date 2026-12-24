import mongoose from "mongoose";

const bookingSchema = new mongoose.Schema({
    user: {type: String, required: true,ref:'User'},
    show: {type: String, required: true,ref:'Show'},
    amount: {type: Number, required: true},
    bookedSeats: {type: Array, required: true},
    isPaid: {type: Boolean, default:false},
    ticketToken: {type:String, index:true, select:false},
    checkedInAt: Date,
    checkoutSession: {type:String, select:false},
    paymentLink: {type: String},
},{timestamps:true});

const Booking = mongoose.model("Booking", bookingSchema);

export default Booking;