const test = require('node:test');
const assert = require('node:assert/strict');
const {employeeId, reservationNumber, verifiedEmployee} = require('./validation');
test('preserves zero-prefixed six-digit employee IDs and rejects nonnumeric values', () => {
  assert.equal(employeeId('001234'), '001234');
  assert.equal(employeeId('Administrator'), null);
  assert.equal(employeeId('1234567'), null);
});
test('MBO validates six-digit reservation numbers without coercion', () => {
  assert.equal(reservationNumber('myrtle-beach-oceanfront','001234'),'001234');
  for (const s of ['12345','1234567','12e345','123a56']) assert.throws(() => reservationNumber('myrtle-beach-oceanfront',s));
});
test('SBR validates seven digits and rejects other sites', () => {
  assert.equal(reservationNumber('south-beach','0123456'),'0123456');
  assert.throws(() => reservationNumber('south-beach','123456'));
  assert.throws(() => reservationNumber('elsewhere','1234567'));
});
test('TourPulse user must match the entered employee ID', () => {
  assert.equal(verifiedEmployee({id:'u',email:'001234@f8.local'},'001234'),true);
  assert.equal(verifiedEmployee({id:'u',email:'001235@f8.local'},'001234'),false);
  assert.equal(verifiedEmployee({id:'u',email:'001234@f8.local'},null),false);
});

test('booking validation requires TID only while booked and preserves leading zeroes',()=>{
  const {bookingDetails}=require('./validation');
  assert.deepEqual(bookingDetails(true,' 000123 '),{booked:true,tid:'000123'});
  assert.deepEqual(bookingDetails(false,null),{booked:false,tid:null});
  for(const args of [[true,''],[true,'a\nB'],[true,'x'.repeat(65)],[false,'000123'],[null,null]])assert.throws(()=>bookingDetails(...args));
});
