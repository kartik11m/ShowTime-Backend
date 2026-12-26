import Booking from '../models/Booking.js'

export function refundReport(bookings){
    const totals={tickets:0,cancellations:0,refunded:0,fees:0,outstanding:0,review:0}
    const rows=bookings.map(b=>{
        const gross=Math.round(b.amount*100)
        const refunded=b.refundedCents || 0
        const full=Boolean(b.refundedAt) || refunded>=gross
        const cancelled=Boolean(b.cancelledAt) || full
        const state=full?'full':!cancelled?'partial':b.refundState || 'review'
        const outstanding=cancelled && !full ? Math.max(0,(b.cancelCents || 0)-refunded) : 0
        // Reserve the promised refund even before Stripe settles it. Extra refunds reduce the fee.
        const fee=b.cancelledAt && !full && b.cancelCents!=null
            ? Math.max(0,gross-(b.snackTotal || 0)-refunded-outstanding) : 0
        if(cancelled){
            totals.cancellations++
            totals.tickets+=b.bookedSeats.length
        }
        totals.refunded+=refunded
        totals.fees+=fee
        totals.outstanding+=outstanding
        if(state==='review') totals.review++
        return {id:b._id,customer:b.user?.name,film:b.show?.movie?.title,showtime:b.show?.showDateTime,
            issue:b.refundIssue,attempt:b.refundAttempt || 0,retriedAt:b.refundRetriedAt,
            canRetry:state==='review' && !!b.cancelRefundId && (!refunded || b.showCancelled) && outstanding>0 &&
                !['requires_action','other_refund_found'].includes(b.refundIssue),
            seats:b.bookedSeats,cancelledAt:b.cancelledAt || b.refundedAt,state,refunded,fee,outstanding}
    })
    return {totals,rows}
}

export async function loadRefundReport(detail=false){
    const query=Booking.find({$or:[{cancelledAt:{$ne:null}},{refundedAt:{$ne:null}},{refundedCents:{$gt:0}}]})
        .select('amount snackTotal cancelCents refundedCents refundedAt cancelledAt bookedSeats refundState')
    if(detail) query.select('user show showCancelled refundIssue refundAttempt refundRetriedAt +cancelRefundId').populate('user','name')
        .populate({path:'show',select:'movie showDateTime',populate:{path:'movie',select:'title'}})
        .sort({cancelledAt:-1,refundedAt:-1,updatedAt:-1})
    return refundReport(await query.lean())
}

export async function getRefundReport(req,res){
    try{
        res.set('Cache-Control','no-store').json({success:true,...await loadRefundReport(true)})
    }catch{
        res.status(500).json({success:false})
    }
}
