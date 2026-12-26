import test from 'node:test'
import assert from 'node:assert/strict'
import Booking from './models/Booking.js'
import User from './models/User.js'
import {retryFailedRefund,recordRefund} from './controllers/cancellation.js'
import {deliverRefundNotice} from './controllers/refundNotice.js'

test('only one retry wins and old failures cannot overwrite a new payment attempt',async t=>{
    const id='123456789012345678901234'
    const row={_id:id,cancelledAt:new Date(),refundState:'review',cancelCents:1500,cancelIntent:'pi',cancelRefundId:'old'}
    const old={id:'old',metadata:{cancellation:id},payment_intent:'pi',amount:1500,currency:'usd',status:'failed'}
    t.mock.method(Booking,'findOne',()=>({select:async()=>({...row})}))
    t.mock.method(Booking,'findOneAndUpdate',(filter,update)=>({select:async()=>{
        if(row.refundState!==filter.refundState) return null
        delete row.cancelRefundId
        return Object.assign(row,update.$set)
    }}))
    t.mock.method(Booking,'updateOne',async(q,u)=>Object.assign(row,u.$set))
    const keys=[]
    const client={refunds:{retrieve:async()=>old,list:()=>[old],create:async(params,opts)=>{
        keys.push(opts.idempotencyKey)
        return {...params,id:'new',currency:'usd',status:'pending'}
    }}}
    const retry=()=>retryFailedRefund(id,0,'staff',client)
    const results=await Promise.all([retry(),retry()])
    assert.equal(results.filter(Boolean).length,1)
    assert.deepEqual(keys,['cancel-'+id+'-retry-1'])
    await recordRefund(row,old)
    assert.equal(row.refundState,'pending')
    assert.equal(row.cancelRefundId,'new')
    assert.equal(row.refundRetriedBy,'staff')
    old.status='requires_action'
    row.cancelRefundId='old'
    assert.equal(await retry(),false)
    assert.equal(keys.length,1)
})

test('concurrent workers send one receipt to the booking owner',async t=>{
    let due=true
    const emails=[]
    t.mock.method(Booking,'findOneAndUpdate',async filter=>{
        assert.equal(filter.refundedCents.$gt,0)
        if(!due) return null
        due=false
        return {_id:'abc',user:'owner',refundedCents:1500}
    })
    t.mock.method(User,'findById',async id=>({email:id+'@example.test'}))
    const save=t.mock.method(Booking,'updateOne',async()=>({}))
    const notify=()=>deliverRefundNotice('abc',async msg=>emails.push(msg))
    await Promise.all([notify(),notify()])
    assert.equal(emails.length,1)
    assert.equal(emails[0].to,'owner@example.test')
    assert.ok(emails[0].body.includes('$15.00'))
    assert.equal(save.mock.callCount(),1)
})
