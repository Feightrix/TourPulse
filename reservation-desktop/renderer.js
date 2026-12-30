const $ = id => document.getElementById(id);
const api = window.tracker;
const digits = {'myrtle-beach-oceanfront':6,'south-beach':7};
let site = null, linked = false, busy = false, requestId = null, requestKey = null, demo = false;
function message(text='', type='') { $('message').textContent=text; $('message').className='message '+type; }
function showInfo(info) {
  linked=!!info.linked; demo=!!info.demo;
  $('employee').textContent=info.employeeId ? 'Employee #'+info.employeeId : 'Windows employee ID not found';
  $('name').textContent=info.name || 'Detected Windows account';
  $('connection').textContent=linked?'Linked':'Not linked';
  $('entry').classList.toggle('hidden',!linked);
  $('link').classList.toggle('hidden',linked||!info.employeeId);
  $('disconnect').classList.toggle('hidden',!linked||demo);
  $('demo').classList.toggle('hidden',!demo);
  if (!info.employeeId) message('Sign into Windows with your six-digit employee ID.','error');
  else if (info.warning) message(info.warning,'error');
  if (linked && info.site) applySite(info.site);
  else if (linked) { site=null; applySite(null); }
  if (linked && site) $('reservation').focus();
  else if (!linked && info.employeeId) $('pin').focus();
}
function applySite(value) {
  site=digits[value] ? value : null;
  const field=$('reservation'); field.value=''; requestId=null; requestKey=null;
  field.disabled=!site||busy;
  field.removeAttribute('maxlength');
  field.placeholder=site ? '0'.repeat(digits[site]) : 'Choose a site';
  for(const button of document.querySelectorAll('.site')) button.setAttribute('aria-pressed',String(button.dataset.site===site));
  update();
}
function update() {
  const field=$('reservation');
  $('counter').textContent=site ? field.value.length+'/'+digits[site] : '';
  $('submitBtn').disabled=busy||!linked||!site||field.value.length!==digits[site]||!/^[0-9]+$/.test(field.value);
  field.disabled=!site||busy;
  for(const button of document.querySelectorAll('.site')) button.disabled=busy;
  $('disconnect').disabled=busy;
}
document.querySelectorAll('.site').forEach(btn=>btn.addEventListener('click',async()=>{
  if (busy || btn.dataset.site===site) return;
  if ($('reservation').value && !confirm('Discard the reservation number currently entered?')) return;
  busy=true;update();
  try { const r=await api.selectSite(btn.dataset.site); if(!r.ok) throw Error(r.error); applySite(r.site); message(); }
  catch(e){message(e.message,'error');} finally {busy=false;update();$('reservation').focus();}
}));
$('reservation').addEventListener('input',()=>{
  // Never strip invalid characters into a possibly different reservation number.
  if (!/^[0-9]*$/.test($('reservation').value)) message('Use digits only.','error');
  else if (site && $('reservation').value.length>digits[site]) message('Enter exactly '+digits[site]+' digits.','error');
  else message();
  update();
});
$('reservationForm').addEventListener('submit',async e=>{
  e.preventDefault(); if($('submitBtn').disabled) return;
  const number=$('reservation').value, key=site+':'+number;
  if(requestKey!==key){requestId=crypto.randomUUID();requestKey=key;}
  busy=true;update();message(demo?'Logging demo reservation…':'Sending to TourPulse…');
  try {
    const r=await api.submit(site,number,requestId);
    if (!r.ok) throw Error(r.error || 'Reservation not confirmed.');
    message(r.duplicate?'Reservation already logged. No duplicate added.':demo?'Demo reservation logged.':'Reservation '+number+' logged successfully.','success');
    $('reservation').value='';requestId=null;requestKey=null;
  }catch(e){message(e.message+' Your entry is retained for retry.','error');}
  finally{busy=false;update();$('reservation').focus();}
});
async function authenticate(){
  if($('linkBtn').disabled) return;
  $('linkBtn').disabled=true; message('Verifying employee…');
  try{
    const r=await api.authenticate($('pin').value);
    if(!r.ok) throw Error(r.error);
    message(); showInfo(r);
  }catch(e){message(e.message,'error');}
  finally{$('pin').value='';$('linkBtn').disabled=false;}
}
$('linkBtn').addEventListener('click',authenticate);
$('pin').addEventListener('keydown',e=>{if(e.key==='Enter')authenticate();});
$('disconnect').addEventListener('click',async()=>{
  if(!confirm('Unlink TourPulse from this Windows account?'))return;
  const r=await api.disconnect();
  if(!r.ok){message(r.error,'error');return;}
  $('reservation').value='';requestId=null;requestKey=null;message();
  showInfo(await api.initialize());
});
$('hide').addEventListener('click',()=>api.minimize());
api.initialize().then(r=>{if(r.ok)showInfo(r);else message(r.error,'error');}).catch(()=>message('Could not load the tracker.','error'));
