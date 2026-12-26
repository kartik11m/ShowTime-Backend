import test from 'node:test'
import assert from 'node:assert/strict'
import Booking from './models/Booking.js'
import {verifyTicket} from './controllers/ticketController.js'

test('only a paid, unexpired group ticket can be admitted once',async t=>{
  const token='12345678-1234-4234-8234-123456789abc'
  async function verify(admit=false, code=token) {
    const res={set(){},status(){return this},json(data){this.data=data}}
    await verifyTicket({body:{token:code,admit}},res)
    return res.data
  }
  let paid=false,used=false
  const show={movie:{title:'Sample film',runtime:90},showDateTime:new Date(Date.now()-120*60000)}
  t.mock.method(Booking,'findOne',filter=>{
    assert.deepEqual(filter,{ticketToken:token,isPaid:true,cancelledAt:null})
    return {populate:async()=>paid ? {show,bookedSeats:['A1','A2'],checkedInAt:used} : null}
  })
  t.mock.method(Booking,'findOneAndUpdate',(filter,update)=>{
    assert.deepEqual(filter,{ticketToken:token,isPaid:true,cancelledAt:null,checkedInAt:null})
    assert.ok(update.$set.checkedInAt instanceof Date)
    if(used) return null
    used=true
    return {}
  })
  assert.equal((await verify(true,'DEMO')).success,false)
  assert.equal((await verify(true)).success,false)
  paid=true
  assert.equal((await verify(true)).success,false)
  show.showDateTime=new Date(Date.now()+60000)
  assert.deepEqual((await verify()).seats,['A1','A2'])
  assert.equal(used,false)
  const results=await Promise.all([verify(true),verify(true)])
  assert.equal(results.filter(r=>r.success).length,1)
  assert.equal((await verify()).checkedIn,true)
})
