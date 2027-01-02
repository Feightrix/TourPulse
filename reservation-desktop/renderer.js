const $ = id => document.getElementById(id);
const api = window.tracker;
const digits = {'myrtle-beach-oceanfront':6,'south-beach':7};
let site = null, linked = false, busy = false, requestId = null, requestKey = null, demo = false, authenticating = false;
function message(text='', type='') { $('message').textContent=text; $('message').className='message '+type; }
function updateAuth(){
  const valid=/^[0-9]{6}$/.test($('emp').value)&&/^[0-9]{4}$/.test($('pin').value);
  $('linkBtn').disabled=authenticating||!valid;
  $('emp').disabled=authenticating;
  $('pin').disabled=authenticating;
}
function numericField(id,limit){
  const field=$(id);
  field.addEventListener('beforeinput',event=>{
    if(event.data==null||String(event.inputType||'').startsWith('delete'))return;
    const next=field.value.slice(0,field.selectionStart)+event.data+field.value.slice(field.selectionEnd);
    if(!/^[0-9]*$/.test(next)||next.length>limit){event.preventDefault();message('Use exactly '+limit+' digits.','error');}
  });
  field.addEventListener('paste',event=>{
    const pasted=event.clipboardData?.getData('text')||'';
    const next=field.value.slice(0,field.selectionStart)+pasted+field.value.slice(field.selectionEnd);
    if(!/^[0-9]*$/.test(next)||next.length>limit){event.preventDefault();message('Use exactly '+limit+' digits.','error');}
  });
  field.addEventListener('input',()=>{message();updateAuth();});
}
function showInfo(info) {
  linked=!!info.linked; demo=!!info.demo;
  $('employee').textContent=info.employeeId ? 'Employee #'+info.employeeId : 'Employee sign-in';
  $('name').textContent=linked?(info.name||'TourPulse account'):(info.employeeId?'Remembered employee ID':'Enter your TourPulse ID');
  $('connection').textContent=linked?'Linked':'Not linked';
  $('entry').classList.toggle('hidden',!linked);
  $('link').classList.toggle('hidden',linked);
  $('disconnect').classList.toggle('hidden',!linked||demo);
  $('demo').classList.toggle('hidden',!demo);
  $('emp').value=info.employeeId||'';
  $('pin').value='';
  if(info.warning)message(info.warning,'error');
  if(linked&&info.site)applySite(info.site);
  else if(linked){site=null;applySite(null);}
  updateAuth();
  if(linked&&site)$('reservation').focus();
  else if(!linked)$(info.employeeId?'pin':'emp').focus();
}
function validTid(value){return typeof value==='string'&&value.trim().length>0&&value.trim().length<=64&&!/[\x00-\x1f\x7f-\x9f]/.test(value.trim());}
function resetEntry(){
  $('reservation').value='';$('booked').checked=false;$('tid').value='';requestId=null;requestKey=null;
}
function applySite(value) {
  site=digits[value] ? value : null;
  const field=$('reservation'); resetEntry();
  field.disabled=!site||busy;
  field.removeAttribute('maxlength');
  field.placeholder=site ? '0'.repeat(digits[site]) : 'Choose a site';
  for(const button of document.querySelectorAll('.site')) button.setAttribute('aria-pressed',String(button.dataset.site===site));
  update();
}
function update() {
  const field=$('reservation');
  $('counter').textContent=site ? field.value.length+'/'+digits[site] : '';
  const booked=$('booked').checked;
  $('booked').disabled=busy||!linked||!site;
  $('tidField').classList.toggle('hidden',!booked);
  $('tid').disabled=busy||!linked||!site||!booked;
  $('tid').required=!!booked;
  $('submitBtn').disabled=busy||!linked||!site||field.value.length!==digits[site]||!/^[0-9]+$/.test(field.value)||(booked&&!validTid($('tid').value));
  field.disabled=!site||busy;
  for(const button of document.querySelectorAll('.site')) button.disabled=busy;
  $('disconnect').disabled=busy;
}
document.querySelectorAll('.site').forEach(btn=>btn.addEventListener('click',async()=>{
  if (busy || btn.dataset.site===site) return;
  if (($('reservation').value||$('booked').checked||$('tid').value) && !confirm('Discard the reservation and booking information currently entered?')) return;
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
$('booked').addEventListener('change',()=>{
  message();
  if(!$('booked').checked)$('tid').value='';
  update();
  if($('booked').checked)$('tid').focus();
});
$('tid').addEventListener('input',()=>{message();update();});
$('reservationForm').addEventListener('submit',async e=>{
  e.preventDefault(); if($('submitBtn').disabled) return;
  const number=$('reservation').value, booked=!!$('booked').checked, tid=booked?$('tid').value.trim():null;
  const key=JSON.stringify([site,number,booked,tid]);
  if(requestKey!==key){requestId=crypto.randomUUID();requestKey=key;}
  busy=true;update();message(demo?'Logging demo reservation…':'Sending to TourPulse…');
  try {
    const r=await api.submit(site,number,requestId,booked,tid);
    if(!r.ok){
      if(r.linked===false){
        const info=await api.initialize();
        if(info.ok&&!info.linked){
          resetEntry();
          showInfo(info);
          message('TourPulse sign-in expired. Link again and re-enter the reservation.','error');
          return;
        }
      }
      throw Error(r.error || 'Reservation not confirmed.');
    }
    if(booked&&!r.bookedConfirmed){
      message('Reservation already logged; booking/TID was not confirmed. Contact your manager.','error');
      return;
    }
    message(r.bookingUpdated?'Reservation '+number+' marked booked.':booked?'Reservation '+number+' booked and TID saved.':r.duplicate?'Reservation already logged. No duplicate added.':demo?'Demo reservation logged.':'Reservation '+number+' logged successfully.','success');
    resetEntry();
  }catch(e){message(e.message+' Your entry is retained for retry.','error');}
  finally{busy=false;update();if(linked)$('reservation').focus();}
});
async function authenticate(){
  if($('linkBtn').disabled||authenticating)return;
  authenticating=true;updateAuth();message('Verifying employee…');
  try{
    const r=await api.authenticate($('emp').value,$('pin').value);
    if(!r.ok)throw Error(r.error);
    message();showInfo(r);
  }catch(e){message(e.message,'error');}
  finally{authenticating=false;$('pin').value='';updateAuth();if(!linked)$('pin').focus();}
}
numericField('emp',6);
numericField('pin',4);
$('linkBtn').addEventListener('click',authenticate);
$('emp').addEventListener('keydown',e=>{if(e.key==='Enter'&&/^[0-9]{6}$/.test($('emp').value))$('pin').focus();});
$('pin').addEventListener('keydown',e=>{if(e.key==='Enter')authenticate();});
$('disconnect').addEventListener('click',async()=>{
  if(!confirm('Change employee? This removes the remembered ID and TourPulse sign-in from this Windows profile.'))return;
  const r=await api.disconnect();
  if(!r.ok){message(r.error,'error');return;}
  resetEntry();message();
  showInfo(await api.initialize());
});
$('hide').addEventListener('click',()=>api.minimize());
api.initialize().then(r=>{if(r.ok)showInfo(r);else message(r.error,'error');}).catch(()=>message('Could not load the tracker.','error'));
