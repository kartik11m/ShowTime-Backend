import Booking from '../models/Booking.js'
import User from '../models/User.js'
import sendEmail from '../configs/nodemailer.js'

// A short lease keeps webhook delivery and the scheduled worker from sending together.
export async function deliverRefundNotice(id,send=sendEmail){
    try{
        const lease=new Date(Date.now()+10*60000)
        const row=await Booking.findOneAndUpdate({
            _id:id,refundNoticeDue:{$lte:new Date()},refundedCents:{$gt:0},
            $expr:{$gt:['$refundedCents',{$ifNull:['$refundNotifiedCents',0]}]}
        },{$set:{refundNoticeDue:lease}},{new:true})
        if(!row) return
        const customer=await User.findById(row.user)
        if(!customer?.email) throw Error('Missing email')
        const total=(row.refundedCents/100).toFixed(2)
        await send({to:customer.email,subject:'ShowTime • Your refund was processed',
            body:'<h2>Your refund was processed</h2><p>Total refunded to your original payment method for booking '+
                row._id+': <strong>$'+total+' USD</strong>.</p><p>Your bank may take additional time to post the credit.</p>'})
        await Booking.updateOne({_id:id,refundNoticeDue:lease},{$max:{refundNotifiedCents:row.refundedCents},$unset:{refundNoticeDue:1}})
    }catch{
        console.warn('Refund email awaiting retry',id)
    }
}
