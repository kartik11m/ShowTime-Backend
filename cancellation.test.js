import test from 'node:test'
import assert from 'node:assert/strict'
import Booking from './models/Booking.js'
import Show from './models/Show.js'
import Night from './models/Night.js'
import {quote,handleCancellation,processCancellation} from './controllers/cancellation.js'

const id='0123456789abcdef01234567'
const booking={_id:id,user:'owner',checkoutSession:'cs',isPaid:true,amount:24,snackTotal:400,
    bookedSeats:['A1','A2'],show:{_id:'screen',showDateTime:new Date(Date.now()+48*3600000)}}

test('ticket-only quote respects exact cutoffs, check-in and prior refunds',()=>{
    const start=booking.show.showDateTime.getTime()
    for(const [hours,cents] of [[24,1500],[23.99,1000],[6,1000],[5.99,500],[1,500],[0.99,0]]){
        assert.equal(quote(booking,start-hours*3600000).cents,cents)
    }
    assert.equal(quote(booking,start),null)
    for(const change of [{checkedInAt:new Date()},{refundedCents:10},{cancelledAt:new Date()},{isPaid:false}]){
        assert.equal(quote({...booking,...change}),null)
    }
})

test('owner confirmation releases all seats once and retries the same Stripe refund',async t=>{
    const row={...booking}
    const keys=[]
    const stripe={
        checkout:{sessions:{retrieve:async()=>({metadata:{bookingId:id},payment_status:'paid',currency:'usd',amount_total:2400,payment_intent:'pi'})}},
        refunds:{list:()=>[],create:async(params,options)=>{
            keys.push(options.idempotencyKey)
            assert.equal(params.amount,1500)
            if(keys.length===1) throw Error('network')
            return {...params,id:'re',currency:'usd',status:'succeeded'}
        }}
    }
    t.mock.method(Booking,'findOne',filter=>({select:()=>({populate:async()=>filter.user===row.user?row:null})}))
    t.mock.method(Booking.db,'transaction',fn=>fn({}))
    t.mock.method(Booking,'findOneAndUpdate',(filter,update)=>({select:async()=>{
        assert.equal(filter.checkedInAt,null)
        assert.equal(filter.cancelledAt,null)
        return Object.assign(row,update.$set)
    }}))
    t.mock.method(Booking,'updateOne',async(filter,update)=>Object.assign(row,update.$set,update.$max))
    const release=t.mock.method(Show,'updateOne',async(filter,update)=>{
        assert.equal(filter['occupiedSeats.A1'],'owner')
        assert.deepEqual(Object.keys(update.$unset),['occupiedSeats.A1','occupiedSeats.A2'])
        return {matchedCount:1}
    })
    t.mock.method(Night,'updateOne',async()=>{})
    async function submit(user='owner',cents=1500){
        const req={auth:()=>({userId:user}),params:{id},body:{cents,percent:75}}
        const res={sendStatus:n=>n,status(n){this.code=n;return this},json(){return this.code||200}}
        return handleCancellation(req,res,()=>stripe)
    }
    assert.equal(await submit('other'),404)
    assert.equal(await submit('owner',2400),409)
    assert.equal(release.mock.callCount(),0)
    assert.equal(await submit(),200)
    assert.equal(row.refundState,'queued')
    assert.equal(await submit(),200)
    assert.equal(release.mock.callCount(),1)
    await processCancellation(row,stripe)
    assert.equal(row.refundState,'sent')
    assert.equal(row.refundedCents,1500)
    assert.deepEqual(keys,['cancel-'+id,'cancel-'+id])
})
