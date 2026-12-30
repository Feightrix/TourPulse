const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'renderer.js'),'utf8');
class Node{
  constructor(value=''){this.value=value;this.disabled=false;this.placeholder='';this.textContent='';this.selectionStart=0;this.selectionEnd=0;this.events={};this.hidden=false;this.classList={toggle:(cls,on)=>{if(cls==='hidden')this.hidden=on;}};}
  addEventListener(name,cb){this.events[name]=cb}
  focus(){this.focused=true}
  removeAttribute(){}
  setAttribute(){}
}
function fixture({remembered=null,linked=false}={}){
  const ids=['message','employee','name','connection','entry','link','disconnect','demo','emp','pin','linkBtn','reservation','counter','submitBtn','reservationForm','hide'];
  const dom=Object.fromEntries(ids.map(id=>[id,new Node()]));
  const calls=[];
  const api={initialize:async()=>({ok:true,employeeId:remembered,linked,site:null,demo:false}),
    authenticate:async(emp,pin)=>{calls.push({emp,pin});return{ok:true,employeeId:emp,linked:true,site:'myrtle-beach-oceanfront'}},
    disconnect:async()=>({ok:true}),minimize:async()=>({ok:true})};
  vm.runInNewContext(source,{window:{tracker:api},document:{getElementById:id=>dom[id],querySelectorAll:()=>[]},confirm:()=>true,crypto:{randomUUID:()=>''}});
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
