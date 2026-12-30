import Booking from '../models/Booking.js'
import User from '../models/User.js'
import sendEmail from '../configs/nodemailer.js'
import {emailTemplate,escapeHtml} from '../configs/emailTemplate.js'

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
        await send({to:customer.email,subject:'ShowTime • Your refund is on its way',
            body:emailTemplate({eyebrow:'REFUND UPDATE',title:'Your refund is on its way.',greeting:customer.name,
                content:'<p><strong>$'+total+' USD</strong> has been returned to your original payment method.</p><p>Booking '+escapeHtml(row._id)+'. Your bank may take a little longer to show the credit.</p>',
                action:{url:(process.env.APP_URL||'https://show-time-blond.vercel.app')+'/my-bookings',label:'View my bookings'}})})
        await Booking.updateOne({_id:id,refundNoticeDue:lease},{$max:{refundNotifiedCents:row.refundedCents},$unset:{refundNoticeDue:1}})
    }catch{
        console.warn('Refund email awaiting retry',id)
    }
}
