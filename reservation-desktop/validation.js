const SITES = Object.freeze({
  'myrtle-beach-oceanfront': {label: 'MBO', digits: 6},
  'south-beach': {label: 'SBR', digits: 7}
});
function employeeId(value) {
  const id = typeof value === 'string' ? value : '';
  return /^\d{6}$/.test(id) ? id : null;
}
function reservationNumber(site, value) {
  const config = SITES[site];
  const number = String(value ?? '').trim();
  if (!config || !new RegExp('^\\d{' + config.digits + '}$').test(number)) {
    throw Error(config ? config.label + ' requires exactly ' + config.digits + ' digits.' : 'Select MBO or SBR.');
  }
  return number;
}
function verifiedEmployee(user, id) {
  return employeeId(id) === id && !!id && !!user?.id && String(user.email || '').toLowerCase() === id + '@f8.local';
}
function bookingDetails(booked, tid) {
  if (typeof booked !== 'boolean') throw Error('Choose the booking status.');
  const value=typeof tid==='string'?tid.trim():'';
  if (booked && (!value||value.length>64||/[\x00-\x1f\x7f-\x9f]/.test(value)))
    throw Error('Enter a valid TID when Booked is checked.');
  if (!booked && value) throw Error('A TID is only allowed for a booked reservation.');
  return {booked,tid:booked?value:null};
}
module.exports = {SITES, employeeId, reservationNumber, verifiedEmployee, bookingDetails};
