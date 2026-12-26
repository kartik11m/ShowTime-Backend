import test from 'node:test'
import assert from 'node:assert/strict'
import {refundReport} from './controllers/refundReport.js'

test('fees exclude snacks and distinguish completed refunds from outstanding amounts',()=>{
    const b={amount:24,snackTotal:400,bookedSeats:['A1','A2'],cancelledAt:new Date(),cancelCents:1500}
    const {totals,rows}=refundReport([
        {...b,refundState:'sent',refundedCents:1500},
        {...b,refundState:'pending'},
        {...b,refundState:'review'},
        {...b,refundedAt:new Date(),refundedCents:2400},
        {amount:12,bookedSeats:['B1'],refundedCents:200}
    ])
    assert.deepEqual(totals,{tickets:8,cancellations:4,fees:1500,refunded:4100,outstanding:3000,review:1})
    assert.deepEqual(rows.map(r=>r.state),['sent','pending','review','full','partial'])
    assert.equal(refundReport([]).totals.fees,0)
})
