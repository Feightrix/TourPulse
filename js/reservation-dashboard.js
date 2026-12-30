'use strict';
// Public client credentials are identical to existing TourPulse browser pages.
const SUPABASE_URL = 'https://mqiofvksgipmowyfjqjn.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1xaW9mdmtzZ2lwbW93eWZqcWpuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjgwOTI1NTcsImV4cCI6MjA4MzY2ODU1N30.SRXzBegzmjvXcJHxIwH8sBSlWO6A2tsTC274wR-Ioe8';
const sb = window.supabase?.createClient(SUPABASE_URL,SUPABASE_ANON_KEY);
const $ = id => document.getElementById(id);
const PAGE_SIZE = 50;
const fmt = new Intl.NumberFormat('en-US');
const timeFormatter = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'});
const clockFormatter = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',second:'2-digit'});
let offset=0, sites=[], totalFiltered=0, generation=0, debounce=null, poll=null, loading=false, exporting=false;

function etDate(){
  const parts = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));
  return p.year+'-'+p.month+'-'+p.day;
}
function setStatus(text,kind=''){
  $('statusText').textContent=text;
  $('status').className='status'+(kind?' '+kind:'');
}
function notice(text=''){
  $('notice').textContent=text;
  $('notice').classList.toggle('hidden',!text);
}
function el(tag,text='',cls=''){
  const node=document.createElement(tag);
  if(text!==undefined&&text!==null)node.textContent=String(text);
  if(cls)node.className=cls;return node;
}
function clearData(msg='Loading…'){
  for(const id of ['total','active','filtered'])$(id).textContent='—';
  $('ranking').replaceChildren(el('div',msg,'empty'));
  const tr=el('tr'),td=el('td',msg,'empty');td.colSpan=3;tr.append(td);$('rows').replaceChildren(tr);
  $('pageInfo').textContent='—';$('prev').disabled=true;$('next').disabled=true;
}
function setRange(month){
  const today=etDate();
  $('start').value=month?today.slice(0,8)+'01':today;$('end').value=today;
}
function validateFilters(){
  const start=$('start').value,end=$('end').value,search=$('search').value.trim();
  if(!start||!end||start>end||(Date.parse(end)-Date.parse(start))/86400000>366)throw Error('Choose a valid date range of up to 367 days.');
  if(search&&!/^\d{1,7}$/.test(search))throw Error('Search using up to seven reservation digits.');
  return {p_site_key:$('site').value,p_start:start,p_end:end,p_employee_id:$('marketer').value||null,p_search:search||null,p_offset:offset,p_limit:PAGE_SIZE};
}
function render(data){
  $('total').textContent=fmt.format(data.total||0);$('active').textContent=fmt.format(data.active_marketers||0);
  totalFiltered=Number(data.filtered_total||0);$('filtered').textContent=fmt.format(totalFiltered);
  const marketers=Array.isArray(data.marketers)?data.marketers:[];
  const ranking=$('ranking');ranking.replaceChildren();
  const current=$('marketer').value;
  const options=[new Option('All marketers','')];
  const peak=Math.max(1,...marketers.map(x=>Number(x.reservation_count)));
  for(const item of marketers){
    const name=String(item.marketer_name||'Marketer'),emp=String(item.employee_id||'');
    const row=el('div','','rank'),title=el('div','','rank-title'),left=el('div');
    left.append(el('div',name),el('div','#'+emp,'rank-id'));
    title.append(left,el('span',fmt.format(item.reservation_count)));
    const bar=el('div','','bar'),fill=el('i');fill.style.width=(Math.min(100,Math.max(0,Number(item.reservation_count)/peak*100)))+'%';bar.append(fill);
    row.append(title,bar);ranking.append(row);options.push(new Option(name+' · #'+emp,emp));
  }
  if(!marketers.length)ranking.append(el('div','No reservations for these dates.','empty'));
  // Preserve an explicitly selected marketer during auto-refresh even if no row matches.
  if(current&&!options.some(o=>o.value===current))options.push(new Option('#'+current,current));
  $('marketer').replaceChildren(...options);$('marketer').value=current;
  const entries=Array.isArray(data.entries)?data.entries:[];
  const table=$('rows');table.replaceChildren();
  for(const row of entries){
    const tr=el('tr'), res=el('td',row.reservation_number,'res'),marketer=el('td');
    marketer.append(el('div',row.marketer_name,'name'),el('div','#'+row.employee_id,'emp'));
    let time='—';try{time=timeFormatter.format(new Date(row.logged_at))}catch{}
    tr.append(res,marketer,el('td',time));table.append(tr);
  }
  if(!entries.length){const tr=el('tr'),td=el('td',totalFiltered?'No entries on this page.':'No matching reservations.','empty');td.colSpan=3;tr.append(td);table.append(tr);}
  const endAt=Math.min(offset+entries.length,totalFiltered);
  $('pageInfo').textContent=totalFiltered&&entries.length?(offset+1)+'–'+endAt+' of '+fmt.format(totalFiltered):'0 matching records';
  $('prev').disabled=!offset;$('next').disabled=offset+PAGE_SIZE>=totalFiltered;
}
async function load({clear=true}={}){
  if(!sites.length||!$('site').value)return;
  const request=++generation;loading=true;
  if(clear)clearData();
  notice();setStatus('Refreshing…');$('refresh').disabled=true;
  try{
    const params=validateFilters();
    const {data,error}=await sb.rpc('tp_get_reservation_tracker_dashboard_v1',params);
    if(request!==generation)return;
    if(error)throw error;
    if(!data||data.site_key!==params.p_site_key)throw Error('TourPulse returned an unexpected response.');
    render(data);setStatus('Updated '+clockFormatter.format(new Date())+' ET','live');
  }catch(e){
    if(request!==generation)return;
    clearData('Reservation data unavailable.');
    notice(e.message||'Could not connect to TourPulse.');setStatus('Not synced','error');
  }finally{if(request===generation){loading=false;$('refresh').disabled=false;}}
}
function exportStatus(message,kind=''){
  $('exportStatus').textContent=message;
  $('exportStatus').className='export-note'+(kind?' '+kind:'');
}
async function exportExcel(){
  if(exporting||!sites.length)return;
  const site=$('site').value,start=$('start').value,end=$('end').value;
  if(!sites.some(s=>s.site_key===site)||!start||!end||start>end||(Date.parse(end)-Date.parse(start))/86400000>366){
    exportStatus('Choose a valid site and date range of up to 367 days.','error');return;
  }
  exporting=true;$('exportExcel').disabled=true;exportStatus('Preparing the full reservation log…');
  try{
    const {data,error}=await sb.rpc('tp_export_reservation_tracker_v1',{p_site_key:site,p_start:start,p_end:end});
    if(!sites.length)return;
    if(error)throw error;
    if(!data||data.site_key!==site||data.start_date!==start||data.end_date!==end)throw Error('TourPulse returned an unexpected export.');
    if(!window.TourPulseReservationXlsx)throw Error('Excel exporter is not available. Reload TourPulse and try again.');
    const count=window.TourPulseReservationXlsx.download(data);
    const code=site==='south-beach'?'SBR':'MBO';
    exportStatus(fmt.format(count)+' '+code+' reservation'+(count===1?'':'s')+' exported for '+start+(start===end?'':' through '+end)+'.','success');
  }catch(e){exportStatus(e.message||'Could not export reservations. Please try again.','error');}
  finally{exporting=false;$('exportExcel').disabled=false;}
}
function filtersChanged({resetMarketer=false}={}){
  offset=0;if(resetMarketer)$('marketer').replaceChildren(new Option('All marketers',''));
  clearTimeout(debounce);debounce=null;load();
}
function handleSignOut(){
  generation++;clearInterval(poll);clearTimeout(debounce);sites=[];
  clearData();$('workspace').classList.add('hidden');location.replace('signin.html');
}
async function boot(){
  if(!sb){notice('TourPulse could not load. Reload the page when connected.');setStatus('Offline','error');return;}
  const result=await sb.auth.getSession();
  if(result.error||!result.data.session){handleSignOut();return;}
  sb.auth.onAuthStateChange((event,session)=>{if(event==='SIGNED_OUT'||(event==='TOKEN_REFRESHED'&&!session))handleSignOut();});
  const {data,error}=await sb.rpc('tp_get_reservation_tracker_sites_v1');
  if(error||!Array.isArray(data)||!data.length){notice(error?.message||'No Reservation Tracker sites are assigned to your account.');setStatus('Access restricted','error');return;}
  sites=data;
  $('site').replaceChildren(...sites.map(x=>new Option(x.site_name,x.site_key)));
  try{const last=localStorage.getItem('tp_reservation_dashboard_site');if(sites.some(s=>s.site_key===last))$('site').value=last;}catch{}
  setRange(false);$('workspace').classList.remove('hidden');
  $('site').addEventListener('change',()=>{try{localStorage.setItem('tp_reservation_dashboard_site',$('site').value)}catch{}$('search').value='';filtersChanged({resetMarketer:true});});
  for(const id of ['start','end'])$(id).addEventListener('change',()=>filtersChanged({resetMarketer:true}));
  $('marketer').addEventListener('change',()=>filtersChanged());
  $('search').addEventListener('input',()=>{offset=0;generation++;loading=false;clearData('Filtering…');clearTimeout(debounce);debounce=setTimeout(()=>{debounce=null;load()},300)});
  $('today').addEventListener('click',()=>{setRange(false);filtersChanged({resetMarketer:true})});
  $('month').addEventListener('click',()=>{setRange(true);filtersChanged({resetMarketer:true})});
  $('refresh').addEventListener('click',()=>load());
  $('exportExcel').addEventListener('click',exportExcel);
  $('prev').addEventListener('click',()=>{offset=Math.max(0,offset-PAGE_SIZE);load()});
  $('next').addEventListener('click',()=>{if(offset+PAGE_SIZE<totalFiltered){offset+=PAGE_SIZE;load()}});
  await load();
  poll=setInterval(()=>{if(!document.hidden&&!loading&&!debounce)load({clear:false})},15000);
}
boot().catch(e=>{notice(e.message||'Could not initialize dashboard.');setStatus('Not synced','error');});
