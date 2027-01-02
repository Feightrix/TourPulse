const {test}=require('node:test');
const assert=require('node:assert/strict');
const xlsx=require('../js/reservation-xlsx.js');
function fixture(n=121){
  const site='myrtle-beach-oceanfront';
  return {site_key:site,start_date:'2026-12-29',end_date:'2026-12-29',total:n,entries:Array.from({length:n},(_,i)=>({site_key:site,reservation_number:String(i).padStart(6,'0'),employee_id:'000123',marketer_name:'=1+1 & <Example>',logged_at:'2026-12-30T04:59:59Z'}))};
}
function contents(data){
  const b=Buffer.from(xlsx.workbook(data)),files={};
  let o=0;
  while(b.readUInt32LE(o)===0x04034b50){
    assert.equal(b.readUInt16LE(o+8),0);
    const size=b.readUInt32LE(o+18),n=b.readUInt16LE(o+26),x=b.readUInt16LE(o+28);
    const start=o+30+n+x;
    files[b.toString('utf8',o+30,o+30+n)]=b.toString('utf8',start,start+size);
    o=start+size;
  }
  assert.equal(b.readUInt32LE(o),0x02014b50);
  return files;
}
test('actual OOXML export preserves identifiers, all rows, text safety, and Excel formatting',()=>{
  const data=fixture(),files=contents(data);
  assert.ok(files['[Content_Types].xml']);
  const sheet=files['xl/worksheets/sheet1.xml'];
  assert.match(sheet,/A1:H122/);
  assert.match(sheet,/r="A2" s="2" t="inlineStr"><is><t xml:space="preserve">000000</);
  assert.match(sheet,/000123/);
  assert.match(sheet,/=1\+1 &amp; &lt;Example&gt;/);
  assert.doesNotMatch(sheet,/<f>/);
  assert.match(sheet,/state="frozen"/);
  assert.match(sheet,/<autoFilter ref="A1:H122"/);
  assert.match(files['xl/styles.xml'],/FF117D8C/);
  assert.equal(xlsx.filename(data),'TourPulse_Reservations_MBO_2026-12-29.xlsx');
});
test('empty workbook works; incomplete, wrong-site, duplicates, and out-of-range entries fail',()=>{
  assert.match(contents(fixture(0))['xl/worksheets/sheet1.xml'],/A1:H1/);
  for(const tweak of [
    d=>d.total++,d=>d.entries[0].site_key='south-beach',
    d=>d.entries[1].reservation_number=d.entries[0].reservation_number,
    d=>d.entries[0].logged_at='2026-12-30T05:00:00Z',
  ]){const d=fixture();tweak(d);assert.throws(()=>xlsx.workbook(d));}
});

test('Control workbook has Booked and TID columns, keeps leading zeroes, and labels legacy entries honestly',()=>{
  const data=fixture(3);
  data.entries[0].booked=true;data.entries[0].tour_id='00007891';
  data.entries[1].booked=false;data.entries[1].tour_id=null;
  const sheet=contents(data)['xl/worksheets/sheet1.xml'];
  assert.match(sheet,/Booked/);assert.match(sheet,/>TID</);
  assert.match(sheet,/r="G2"[^>]*><is><t[^>]*>Yes</);
  assert.match(sheet,/r="H2"[^>]*><is><t[^>]*>00007891</);
  assert.match(sheet,/r="G3"[^>]*><is><t[^>]*>No</);
  assert.match(sheet,/r="G4"[^>]*><is><t[^>]*>Not recorded</);
  data.entries[0].tour_id='';assert.throws(()=>xlsx.workbook(data));
});
