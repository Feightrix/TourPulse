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
module.exports = {SITES, employeeId, reservationNumber, verifiedEmployee};
