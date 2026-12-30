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
}
function fixture({denied=false}={}){
  const ids=['statusText','status','notice','total','active','filtered','ranking','rows','pageInfo','prev','next','start','end','site','search','marketer','refresh','workspace','today','month'];
  const dom=Object.fromEntries(ids.map(i=>[i,new Node(['site','marketer'].includes(i)?'select':'div')]));
  const calls=[];
  const data={site_key:'myrtle-beach-oceanfront',total:1,active_marketers:1,filtered_total:1,marketers:[{employee_id:'000123',marketer_name:'Demo Marketer',reservation_count:1}],entries:[{reservation_number:'001234',employee_id:'000123',marketer_name:'Demo Marketer',logged_at:'2026-12-29T16:30:00Z',id:'test'}]};
  const sb={auth:{getSession:async()=>({data:{session:{user:{id:'test'}}}}),onAuthStateChange:()=>{}},rpc:async(name,args)=>{
    calls.push({name,args});
    if(name==='tp_get_reservation_tracker_sites_v1')return denied?{error:{message:'Manager access required'}}:{data:[{site_key:'myrtle-beach-oceanfront',site_name:'Myrtle Beach Oceanfront'},{site_key:'south-beach',site_name:'South Beach Resort'}]};
    return {data:{...data,site_key:args.p_site_key}};
  }};
  const ctx={window:{supabase:{createClient:()=>sb}},document:{getElementById:i=>dom[i],createElement:t=>new Node(t),hidden:false},localStorage:{getItem:()=>null,setItem:()=>{}},location:{replace:()=>{}},Option:function(text,value){return new Node('option',text,value)},Intl,Date,console,setTimeout,clearTimeout,setInterval:()=>1,clearInterval:()=>{}};
  vm.runInNewContext(source,ctx);
  return {dom,calls};
}
const wait=()=>new Promise(r=>setImmediate(r));
test('dashboard loads permitted sites and renders attributed reservation including leading zeros',async()=>{
  const {dom,calls}=fixture();await wait();
  assert.equal(calls[0].name,'tp_get_reservation_tracker_sites_v1');
  assert.equal(calls[1].args.p_site_key,'myrtle-beach-oceanfront');
  assert.equal(dom.total.textContent,'1');
  assert.equal(dom.rows.children[0].children[0].textContent,'001234');
  assert.equal(dom.rows.children[0].children[1].children[1].textContent,'#000123');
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
