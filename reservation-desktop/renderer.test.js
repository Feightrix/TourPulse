const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'renderer.js'),'utf8');
class Node{
  constructor(value=''){this.value=value;this.checked=false;this.disabled=false;this.placeholder='';this.textContent='';this.selectionStart=0;this.selectionEnd=0;this.events={};this.hidden=false;this.classList={toggle:(cls,on)=>{if(cls==='hidden')this.hidden=on;}};}
  addEventListener(name,cb){this.events[name]=cb}
  focus(){this.focused=true}
  removeAttribute(){}
  setAttribute(){}
}
function fixture({remembered=null,linked=false,site=null,submitResponse=null}={}){
  const ids=['message','employee','name','connection','entry','link','disconnect','demo','emp','pin','linkBtn','reservation','counter','submitBtn','reservationForm','hide','booked','tidField','tid'];
  const dom=Object.fromEntries(ids.map(id=>[id,new Node()]));
  const calls=[];
  const api={initialize:async()=>({ok:true,employeeId:remembered,linked,site,demo:false}),
    authenticate:async(emp,pin)=>{calls.push({emp,pin});return{ok:true,employeeId:emp,linked:true,site:'myrtle-beach-oceanfront'}},
    submit:async(site,number,requestId,booked,tid)=>{calls.push({site,number,requestId,booked,tid});return submitResponse||{ok:true,bookedConfirmed:booked,duplicate:false};},
    disconnect:async()=>({ok:true}),minimize:async()=>({ok:true})};
  vm.runInNewContext(source,{window:{tracker:api},document:{getElementById:id=>dom[id],querySelectorAll:()=>[]},confirm:()=>true,crypto:{randomUUID:()=>String(calls.length)+'-request'}});
  return {dom,calls};
}
const wait=()=>new Promise(r=>setImmediate(r));
test('first launch prompts for numeric ID and PIN before linking',async()=>{
  const {dom,calls}=fixture();await wait();
  assert.equal(dom.link.hidden,false);
  assert.equal(dom.entry.hidden,true);
  assert.equal(dom.emp.value,'');
  assert.equal(dom.linkBtn.disabled,true);
  dom.emp.value='001234';dom.emp.events.input();
  dom.pin.value='1234';dom.pin.events.input();
  assert.equal(dom.linkBtn.disabled,false);
  await dom.linkBtn.events.click();
  assert.deepEqual(calls,[{emp:'001234',pin:'1234'}]);
  assert.equal(dom.entry.hidden,false);
  assert.equal(dom.link.hidden,true);
  assert.equal(dom.pin.value,'');
});
test('remembered ID is prefilled when PIN verification must be renewed',async()=>{
  const {dom}=fixture({remembered:'000123'});await wait();
  assert.equal(dom.emp.value,'000123');
  assert.equal(dom.pin.focused,true);
  assert.equal(dom.linkBtn.disabled,true);
  let prevented=false;
  dom.emp.events.beforeinput({data:'A',inputType:'insertText',preventDefault(){prevented=true}});
  assert.equal(prevented,true);
  dom.emp.value='12345A';dom.emp.events.input();dom.pin.value='1234';dom.pin.events.input();
  assert.equal(dom.linkBtn.disabled,true);
});
test('linked session skips ID and PIN on startup',async()=>{
  const {dom}=fixture({remembered:'000123',linked:true});await wait();
  assert.equal(dom.link.hidden,true);
  assert.equal(dom.entry.hidden,false);
  assert.equal(dom.employee.textContent,'Employee #000123');
});

test('Booked reveals required TID, submits as text, then resets controls',async()=>{
  const {dom,calls}=fixture({remembered:'000123',linked:true,site:'myrtle-beach-oceanfront'});await wait();
  dom.reservation.value='001234';dom.reservation.events.input();
  assert.equal(dom.tidField.hidden,true);assert.equal(dom.submitBtn.disabled,false);
  dom.booked.checked=true;dom.booked.events.change();
  assert.equal(dom.tidField.hidden,false);assert.equal(dom.submitBtn.disabled,true);
  dom.tid.value='00001234';dom.tid.events.input();
  assert.equal(dom.submitBtn.disabled,false);
  await dom.reservationForm.events.submit({preventDefault(){}});
  assert.deepEqual(calls,[{site:'myrtle-beach-oceanfront',number:'001234',requestId:'0-request',booked:true,tid:'00001234'}]);
  assert.equal(dom.reservation.value,'');assert.equal(dom.booked.checked,false);assert.equal(dom.tidField.hidden,true);
});
test('unchecking Booked clears the TID and sends explicitly unbooked',async()=>{
  const {dom,calls}=fixture({remembered:'000123',linked:true,site:'south-beach'});await wait();
  dom.reservation.value='0012345';dom.reservation.events.input();
  dom.booked.checked=true;dom.booked.events.change();dom.tid.value='00456';dom.tid.events.input();
  dom.booked.checked=false;dom.booked.events.change();
  assert.equal(dom.tid.value,'');assert.equal(dom.tidField.hidden,true);
  await dom.reservationForm.events.submit({preventDefault(){}});
  assert.equal(calls[0].booked,false);assert.equal(calls[0].tid,null);
});
test('duplicate booking not confirmed is visible and retains the entered TID',async()=>{
  const {dom}=fixture({remembered:'000123',linked:true,site:'south-beach',submitResponse:{ok:true,duplicate:true,bookedConfirmed:false}});await wait();
  dom.reservation.value='0012345';dom.reservation.events.input();dom.booked.checked=true;dom.booked.events.change();dom.tid.value='00321';dom.tid.events.input();
  await dom.reservationForm.events.submit({preventDefault(){}});
  assert.match(dom.message.textContent,/not confirmed/);
  assert.equal(dom.tid.value,'00321');
});
