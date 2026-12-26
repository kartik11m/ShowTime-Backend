import mongoose from "mongoose";

const bookingSchema = new mongoose.Schema({
    user: {type: String, required: true,ref:'User'},
    show: {type: String, required: true,ref:'Show'},
    amount: {type: Number, required: true},
    refundedCents: {type:Number,default:0},
    refundedAt: Date,
    cancelledAt: Date,
    showCancelled: Boolean,
    showNoticeDue: {type:Date,select:false},
    previousTime: Date,
    cancelCents: Number,
    cancelIntent: {type:String,select:false},
    cancelRefundId: {type:String,select:false},
    refundAttempt: Number,
    refundIssue: String,
    refundRetriedBy: {type:String,select:false},
    refundRetriedAt: Date,
    refundNoticeDue: {type:Date,select:false,index:true},
    refundNotifiedCents: {type:Number,select:false},
    refundState: {type:String,enum:['queued','pending','sent','review'],index:true},
    snacks: {type:[{_id:false,sku:String,name:String,price:Number,quantity:Number}],default:undefined},
    snackTotal: Number,
    pickupCode: String,
    bookedSeats: {type: Array, required: true},
    isPaid: {type: Boolean, default:false},
    ticketToken: {type:String, index:true, select:false},
    checkedInAt: Date,
    checkoutSession: {type:String, select:false},
    paymentLink: {type: String},
},{timestamps:true});

const Booking = mongoose.model("Booking", bookingSchema);

export default Booking;
