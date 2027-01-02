const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../js/reservation-dashboard.js'),'utf8');
class Node {
  constructor(tag='div',text='',value=''){this.tag=tag;this.textContent=text;this.value=value;this.children=[];this.disabled=false;this.style={};this.events={};this.className='';this.classList={toggle:()=>{},add:()=>{},remove:()=>{}}}
  append(...xs){this.children.push(...xs)}
  replaceChildren(...xs){this.children=xs;if(this.tag==='select')this.value=xs[0]?.value||''}
  addEventListener(name,cb){this.events[name]=cb}
  setAttribute(name,value){this[name]=value}
  showModal(){this.open=true}
  close(){this.open=false}
}
function fixture({denied=false,manageError=false,many=1,noTid=false}={}){
  const ids=['statusText','status','notice','total','active','filtered','ranking','rows','pageInfo','prev','next','start','end','site','search','marketer','refresh','workspace','today','month','exportExcel','exportStatus','clearPeriod','managementStatus','manageDialog','manageTitle','manageDetails','manageReassign','manageEmployee','manageWarning','manageClear','manageClearText','manageError','manageCancel','manageConfirm','selectionCount','selectMatching','clearSelection','bulkReassign','selectionNote','selectPage'];
  const dom=Object.fromEntries(ids.map(i=>[i,new Node(['site','marketer','manageEmployee'].includes(i)?'select':'div')]));
  const calls=[],downloads=[];
  const data={site_key:'myrtle-beach-oceanfront',total:1,active_marketers:1,filtered_total:1,marketers:[{employee_id:'000123',marketer_name:'Demo Marketer',reservation_count:1}],entries:[{reservation_number:'001234',employee_id:'000123',marketer_name:'Demo Marketer',logged_at:'2026-12-29T16:30:00Z',id:'test',revision:0,booked:true,tour_id:'00001234'}]};
  if(noTid){data.entries[0].booked=false;data.entries[0].tour_id=null;}
  if(many>1){
    data.entries=Array.from({length:many},(_,i)=>({...data.entries[0],id:'test-'+i,reservation_number:String(i).padStart(6,'0')}));
    data.total=data.filtered_total=many;data.marketers[0].reservation_count=many;
  }
  const sb={auth:{getSession:async()=>({data:{session:{user:{id:'test',revision:0}}}}),onAuthStateChange:()=>{}},rpc:async(name,args)=>{
    calls.push({name,args});
    if(name==='tp_get_reservation_tracker_sites_v1')return denied?{error:{message:'Manager access required'}}:{data:[{site_key:'myrtle-beach-oceanfront',site_name:'Myrtle Beach Oceanfront'},{site_key:'south-beach',site_name:'South Beach Resort'}]};
    if(name==='tp_export_reservation_tracker_v1')return {data:{site_key:args.p_site_key,start_date:args.p_start,end_date:args.p_end,total:121,entries:Array.from({length:121},(_,i)=>({...data.entries[0],reservation_number:String(i).padStart(6,'0'),site_key:args.p_site_key}))}};
    if(name==='tp_select_reservation_tracker_v1')return {data:{site_key:args.p_site_key,count:data.entries.length,entries:data.entries.map(r=>({id:r.id,revision:r.revision,employee_id:r.employee_id,reservation_number:r.reservation_number}))}};
    if(name==='tp_bulk_reassign_reservation_tracker_v1'){
      if(manageError)return {error:{message:'One or more selected reservations changed.'}};
      let count=0;
      for(const r of data.entries){if(args.p_entries.some(e=>e.id===r.id)&&r.employee_id!==args.p_employee_id){r.employee_id=args.p_employee_id;r.marketer_name='Another Marketer';r.revision++;count++;}}
      return {data:{ok:true,count,unchanged:args.p_entries.length-count,selected:args.p_entries.length}};
    }
    if(name==='tp_manage_reservation_tracker_v1'){
      if(args.p_action==='roster')return {data:{site_key:args.p_site_key,marketers:[{employee_id:'000123',marketer_name:'Demo Marketer'},{employee_id:'000456',marketer_name:'Another Marketer'}]}};
      if(args.p_action==='preview_clear')return {data:{site_key:args.p_site_key,start_date:args.p_start,end_date:args.p_end,count:121,token:'test-snapshot'}};
      if(manageError)return {error:{message:'Reservation changed.'}};
      if(args.p_action==='reassign'){data.entries[0].employee_id=args.p_employee_id;data.entries[0].marketer_name='Another Marketer';data.entries[0].revision++;}
      else{data.entries=[];data.total=0;data.active_marketers=0;data.filtered_total=0;data.marketers=[];}
      return {data:{ok:true,count:args.p_action==='clear'?121:1}};
    }
    return {data:{...data,site_key:args.p_site_key,entries:data.entries.slice(args.p_offset||0,(args.p_offset||0)+(args.p_limit||50))}};
  }};
  const ctx={window:{supabase:{createClient:()=>sb},TourPulseReservationXlsx:{download:data=>{downloads.push(data);return data.total}}},document:{getElementById:i=>dom[i],createElement:t=>new Node(t),hidden:false},localStorage:{getItem:()=>null,setItem:()=>{}},location:{replace:()=>{}},Option:function(text,value){return new Node('option',text,value)},Intl,Date,console,setTimeout,clearTimeout,setInterval:()=>1,clearInterval:()=>{}};
  vm.runInNewContext(source,ctx);
  return {dom,calls,downloads};
}
const wait=()=>new Promise(r=>setImmediate(r));
test('dashboard loads permitted sites and renders attributed reservation including leading zeros',async()=>{
  const {dom,calls}=fixture();await wait();
  assert.equal(calls[0].name,'tp_get_reservation_tracker_sites_v1');
  assert.equal(calls[1].args.p_site_key,'myrtle-beach-oceanfront');
  assert.equal(dom.total.textContent,'1');
  assert.equal(dom.rows.children[0].children[1].textContent,'001234');
  assert.equal(dom.rows.children[0].children[2].children[1].textContent,'#000123');
  assert.equal(dom.marketer.children.length,2);
});
test('changing site requests only that site and clears other site filters',async()=>{
  const {dom,calls}=fixture();await wait();
  dom.site.value='south-beach';dom.search.value='001234';dom.site.events.change();await wait();
  assert.equal(dom.search.value,'');
  assert.equal(calls.at(-1).args.p_site_key,'south-beach');
  assert.equal(calls.at(-1).args.p_search,null);
});
test('unauthorized manager page does not request reservation records',async()=>{
  const {dom,calls}=fixture({denied:true});await wait();
  assert.equal(calls.length,1);
  assert.equal(dom.notice.textContent,'Manager access required');
});

test('Control export ignores page, search and marketer filters and downloads the complete site range',async()=>{
  const {dom,calls,downloads}=fixture();await wait();
  dom.search.value='001234';dom.marketer.value='000123';
  await dom.exportExcel.events.click();
  const request=calls.at(-1);
  assert.equal(request.name,'tp_export_reservation_tracker_v1');
  assert.deepEqual(Object.keys(request.args).sort(),['p_end','p_site_key','p_start']);
  assert.equal(request.args.p_site_key,'myrtle-beach-oceanfront');
  assert.equal(downloads[0].entries.length,121);
  assert.match(dom.exportStatus.textContent,/121 MBO reservations exported/);
  assert.equal(dom.exportExcel.disabled,false);
});
test('invalid date range prevents export',async()=>{
  const {dom,calls,downloads}=fixture();await wait();
  dom.start.value='2099-01-02';dom.end.value='2099-01-01';
  await dom.exportExcel.events.click();
  assert.equal(calls.length,2);
  assert.equal(downloads.length,0);
  assert.match(dom.exportStatus.textContent,/valid site and date range/);
});

const actions=dom=>dom.rows.children[0].children[5].children[0].children;
test('reassign lists other active marketers, confirms exact entry and revision, then refreshes',async()=>{
  const {dom,calls}=fixture();await wait();
  await actions(dom)[0].events.click();
  assert.equal(dom.manageDialog.open,true);
  assert.equal(dom.manageEmployee.children.length,2);
  assert.equal(dom.manageConfirm.disabled,true);
  dom.manageEmployee.value='000456';dom.manageEmployee.events.change();
  assert.equal(dom.manageConfirm.disabled,false);
  await dom.manageConfirm.events.click();
  const mutation=calls.find(c=>c.args?.p_action==='reassign');
  assert.equal(mutation.args.p_entry_id,'test');
  assert.equal(mutation.args.p_expected_revision,0);
  assert.equal(mutation.args.p_employee_id,'000456');
  assert.equal(dom.manageDialog.open,false);
  assert.match(dom.managementStatus.textContent,/reassigned/);
  assert.equal(dom.rows.children[0].children[2].children[1].textContent,'#000456');
});
test('remove requires confirmation; cancel never mutates; confirmed removal refreshes totals',async()=>{
  const {dom,calls}=fixture();await wait();
  await actions(dom)[1].events.click();
  dom.manageCancel.events.click();
  assert.equal(calls.some(c=>c.args?.p_action==='remove'),false);
  await actions(dom)[1].events.click();
  assert.equal(dom.manageConfirm.disabled,false);
  await dom.manageConfirm.events.click();
  assert.equal(calls.find(c=>c.args?.p_action==='remove').args.p_entry_id,'test');
  assert.equal(dom.total.textContent,'0');
  assert.match(dom.managementStatus.textContent,/removed/);
});
test('clear date range previews all records and requires CLEAR plus exact snapshot',async()=>{
  const {dom,calls}=fixture();await wait();
  dom.search.value='001234';dom.marketer.value='000123';
  await dom.clearPeriod.events.click();
  assert.match(dom.manageWarning.textContent,/121 reservations/);
  assert.equal(dom.manageConfirm.disabled,true);
  dom.manageClearText.value='clear';dom.manageClearText.events.input();
  assert.equal(dom.manageConfirm.disabled,true);
  dom.manageClearText.value='CLEAR';dom.manageClearText.events.input();
  assert.equal(dom.manageConfirm.disabled,false);
  await dom.manageConfirm.events.click();
  const clear=calls.find(c=>c.args?.p_action==='clear');
  assert.deepEqual(Object.keys(clear.args).sort(),['p_action','p_end','p_site_key','p_start','p_token']);
  assert.equal(clear.args.p_token,'test-snapshot');
  assert.match(dom.managementStatus.textContent,/121 reservations cleared/);
});
test('server-side stale edit denial does not report success',async()=>{
  const {dom}=fixture({manageError:true});await wait();
  await actions(dom)[1].events.click();await dom.manageConfirm.events.click();
  assert.equal(dom.manageDialog.open,true);
  assert.match(dom.manageError.textContent,/Reservation changed/);
  assert.equal(dom.manageConfirm.disabled,true);
  assert.equal(dom.total.textContent,'1');
});

function chooseRow(dom,i,checked=true){
  const checkbox=dom.rows.children[i].children[0].children[0];checkbox.checked=checked;checkbox.events.change();
}
test('select checkboxes across pages, cancel safely, confirm one bulk RPC with exact revisions',async()=>{
  const {dom,calls}=fixture({many:123});await wait();
  chooseRow(dom,0);chooseRow(dom,1);
  assert.equal(dom.selectionCount.textContent,'2 selected');
  assert.equal(dom.selectPage.indeterminate,true);
  dom.next.events.click();await wait();
  assert.equal(dom.selectionCount.textContent,'2 selected');
  chooseRow(dom,0);
  assert.equal(dom.selectionCount.textContent,'3 selected');
  await dom.bulkReassign.events.click();
  assert.match(dom.manageDetails.textContent,/3 selected reservations/);
  dom.manageCancel.events.click();
  assert.equal(calls.some(c=>c.name==='tp_bulk_reassign_reservation_tracker_v1'),false);
  await dom.bulkReassign.events.click();
  dom.manageEmployee.value='000456';dom.manageEmployee.events.change();
  await dom.manageConfirm.events.click();
  const mutations=calls.filter(c=>c.name==='tp_bulk_reassign_reservation_tracker_v1');
  assert.equal(mutations.length,1);
  assert.equal(mutations[0].args.p_employee_id,'000456');
  assert.equal(JSON.stringify(mutations[0].args.p_entries),JSON.stringify([{id:'test-0',revision:0},{id:'test-1',revision:0},{id:'test-50',revision:0}]));
  assert.match(dom.managementStatus.textContent,/3 reservations reassigned/);
  assert.equal(dom.selectionCount.textContent,'0 selected');
});
test('select page, all matching beyond page, then filter change resets selection',async()=>{
  const {dom,calls}=fixture({many:123});await wait();
  dom.selectPage.checked=true;dom.selectPage.events.change();
  assert.equal(dom.selectionCount.textContent,'50 selected');
  dom.selectPage.checked=false;dom.selectPage.events.change();
  assert.equal(dom.selectionCount.textContent,'0 selected');
  dom.marketer.value='000123';dom.search.value='001';
  await dom.selectMatching.events.click();
  assert.equal(dom.selectionCount.textContent,'123 selected');
  const request=calls.find(c=>c.name==='tp_select_reservation_tracker_v1');
  assert.equal(request.args.p_employee_id,'000123');
  assert.equal(request.args.p_search,'001');
  assert.equal('p_limit' in request.args,false);
  assert.equal('p_offset' in request.args,false);
  dom.marketer.value='';dom.marketer.events.change();await wait();
  assert.equal(dom.selectionCount.textContent,'0 selected');
  assert.equal(dom.bulkReassign.disabled,true);
});
test('bulk stale selection is not reported as success and remains selected for review',async()=>{
  const {dom}=fixture({many:3,manageError:true});await wait();
  dom.selectPage.checked=true;dom.selectPage.events.change();
  await dom.bulkReassign.events.click();
  dom.manageEmployee.value='000456';dom.manageEmployee.events.change();
  await dom.manageConfirm.events.click();
  assert.equal(dom.manageDialog.open,true);
  assert.match(dom.manageError.textContent,/selected reservations changed/);
  assert.equal(dom.selectionCount.textContent,'3 selected');
  assert.equal(dom.total.textContent,'3');
  assert.equal(dom.manageConfirm.disabled,true);
});

test('dashboard shows only the leading-zero TID, not booking status',async()=>{
  const {dom}=fixture();await wait();
  const cell=dom.rows.children[0].children[4];
  assert.equal(cell.textContent,'00001234');
  assert.equal(cell.children.length,0);
});

test('dashboard shows a dash for reservations without a TID',async()=>{
  const {dom}=fixture({noTid:true});await wait();
  assert.equal(dom.rows.children[0].children[4].textContent,'—');
});
