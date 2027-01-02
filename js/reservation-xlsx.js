/* TourPulse Control export. Dependency-free, local OOXML workbook generation.
   No guest names, tokens, or reservation data are sent to a conversion service. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.TourPulseReservationXlsx=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const xmlHeader='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const sheetNS='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const relNS='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const typesNS='http://schemas.openxmlformats.org/package/2006/content-types';
  const packageRelNS='http://schemas.openxmlformats.org/package/2006/relationships';
  const codes=Object.freeze({'myrtle-beach-oceanfront':'MBO','south-beach':'SBR'});
  const headers=['Reservation Number','Marketer','Employee ID','Site','Logged Date (ET)','Logged Time (ET)','Booked','TID'];
  const tz=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const bytes=new TextEncoder();

  function xmlText(value){
    return String(value??'').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,'')
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
  }
  // Explicit inline strings preserve leading zeroes and never execute formula-like text.
  function textCell(ref,value,style){
    return '<c r="'+ref+'" s="'+style+'" t="inlineStr"><is><t xml:space="preserve">'+xmlText(value)+'</t></is></c>';
  }
  function numberCell(ref,value,style){
    if(!Number.isFinite(value))throw Error('Invalid date or time in a reservation.');
    return '<c r="'+ref+'" s="'+style+'"><v>'+value+'</v></c>';
  }
  function dateParts(timestamp){
    const parts=Object.fromEntries(tz.formatToParts(new Date(timestamp)).map(p=>[p.type,p.value]));
    const day=parts.year+'-'+parts.month+'-'+parts.day;
    const date=Date.UTC(+parts.year,+parts.month-1,+parts.day)/86400000+25569;
    const time=(+parts.hour*3600 + +parts.minute*60 + +parts.second)/86400;
    return {day,date,time};
  }
  function validate(data){
    if(!data||!codes[data.site_key]||!Array.isArray(data.entries)||!Number.isInteger(data.total)||data.total!==data.entries.length||data.total>10000)
      throw Error('TourPulse did not return the complete export.');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(data.start_date)||!/^\d{4}-\d{2}-\d{2}$/.test(data.end_date)||data.start_date>data.end_date)
      throw Error('Invalid reservation report dates.');
    const seen=new Set();
    for(const row of data.entries){
      const n=row.reservation_number,emp=row.employee_id,site=row.site_key;
      const pattern=site==='south-beach'?/^\d{7}$/:/^\d{6}$/;
      if(typeof n!=='string'||!pattern.test(n)||typeof emp!=='string'||!/^\d{6}$/.test(emp)||site!==data.site_key||typeof row.marketer_name!=='string'||seen.has(n))
        throw Error('Invalid or duplicate reservation in the export.');
      if(row.booked===true){
        if(typeof row.tour_id!=='string'||!row.tour_id.trim()||row.tour_id.length>64||/[\x00-\x1f\x7f-\x9f]/.test(row.tour_id))
          throw Error('A booked reservation is missing a valid TID.');
      }else if(row.tour_id!=null&&row.tour_id!=='')throw Error('An unbooked reservation contains an unexpected TID.');
      seen.add(n);
      const {day}=dateParts(row.logged_at);
      if(day<data.start_date||day>data.end_date)throw Error('Reservation date is outside the selected range.');
    }
  }
  function worksheet(data){
    const last=data.entries.length+1;
    const row1='<row r="1" ht="21" customHeight="1">'+headers.map((item,i)=>textCell(String.fromCharCode(65+i)+'1',item,1)).join('')+'</row>';
    const rows=data.entries.map((row,i)=>{
      const r=i+2,{date,time}=dateParts(row.logged_at),band=i%2?1:0;
      return '<row r="'+r+'">'+textCell('A'+r,row.reservation_number,2+band)+textCell('B'+r,row.marketer_name,4+band)+
        textCell('C'+r,row.employee_id,2+band)+textCell('D'+r,codes[row.site_key],4+band)+numberCell('E'+r,date,6+band)+numberCell('F'+r,time,8+band)+textCell('G'+r,row.booked===true?'Yes':row.booked===false?'No':'Not recorded',4+band)+textCell('H'+r,row.booked===true?row.tour_id:'',2+band)+'</row>';
    });
    return xmlHeader+'<worksheet xmlns="'+sheetNS+'"><sheetPr><tabColor rgb="FF117D8C"/><pageSetUpPr fitToPage="1"/></sheetPr>'+
      '<dimension ref="A1:H'+last+'"/><sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>'+
      '<sheetFormatPr defaultRowHeight="14"/><cols><col min="1" max="1" width="23" customWidth="1"/><col min="2" max="2" width="32" customWidth="1"/><col min="3" max="3" width="16" customWidth="1"/><col min="4" max="4" width="11" customWidth="1"/><col min="5" max="5" width="23" customWidth="1"/><col min="6" max="6" width="23" customWidth="1"/><col min="7" max="7" width="15" customWidth="1"/><col min="8" max="8" width="23" customWidth="1"/></cols>'+
      '<sheetData>'+row1+rows.join('')+'</sheetData><autoFilter ref="A1:H'+last+'"/>'+
      '<pageMargins left="0.25" right="0.25" top="0.25" bottom="0.25" header="0.15" footer="0.15"/><pageSetup paperSize="1" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>';
  }
  function styles(){
    const font=(bold,color)=>'<font>'+(bold?'<b/>':'')+'<sz val="10"/><color rgb="'+color+'"/><name val="Segoe UI"/><family val="2"/></font>';
    const fill=color=>'<fill><patternFill patternType="solid"><fgColor rgb="'+color+'"/><bgColor indexed="64"/></patternFill></fill>';
    const xf=(num=0,fillId=0,fontId=0,center=false)=>'<xf numFmtId="'+num+'" fontId="'+fontId+'" fillId="'+fillId+'" borderId="0" xfId="0" applyAlignment="1" applyNumberFormat="1" applyFont="1" applyFill="1"><alignment vertical="center"'+(center?' horizontal="center"':'')+'/></xf>';
    return xmlHeader+'<styleSheet xmlns="'+sheetNS+'"><numFmts count="2"><numFmt numFmtId="164" formatCode="mm/dd/yyyy"/><numFmt numFmtId="165" formatCode="h:mm:ss AM/PM"/></numFmts>'+
      '<fonts count="2">'+font(false,'FF18354A')+font(true,'FFFFFFFF')+'</fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'+fill('FF117D8C')+fill('FFF0F8F9')+'</fills>'+
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+
      '<cellXfs count="10">'+xf()+xf(0,2,1,true)+xf(49)+xf(49,3)+xf()+xf(0,3)+xf(164)+xf(164,3)+xf(165)+xf(165,3)+'</cellXfs>'+
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  }
  const table=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let b=0;b<8;b++)c=c&1?0xEDB88320^(c>>>1):c>>>1;return c>>>0;});
  function crc32(data){let c=0xffffffff;for(const byte of data)c=table[(c^byte)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
  function concat(arrays){
    const out=new Uint8Array(arrays.reduce((n,b)=>n+b.length,0));let offset=0;
    for(const data of arrays){out.set(data,offset);offset+=data.length;}return out;
  }
  function zip(files){
    const locals=[],centrals=[];let offset=0;
    for(const [name,value] of Object.entries(files)){
      const n=bytes.encode(name),d=bytes.encode(value),crc=crc32(d);
      const h=new Uint8Array(30),v=new DataView(h.buffer);
      v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x0800,true);
      v.setUint16(12,0x0021,true);v.setUint32(14,crc,true);v.setUint32(18,d.length,true);v.setUint32(22,d.length,true);v.setUint16(26,n.length,true);
      locals.push(h,n,d);
      const c=new Uint8Array(46),cv=new DataView(c.buffer);
      cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x0800,true);
      cv.setUint16(14,0x0021,true);cv.setUint32(16,crc,true);cv.setUint32(20,d.length,true);cv.setUint32(24,d.length,true);cv.setUint16(28,n.length,true);cv.setUint32(42,offset,true);
      centrals.push(c,n);offset+=h.length+n.length+d.length;
    }
    const directory=concat(centrals),end=new Uint8Array(22),e=new DataView(end.buffer);
    e.setUint32(0,0x06054b50,true);e.setUint16(8,Object.keys(files).length,true);e.setUint16(10,Object.keys(files).length,true);
    e.setUint32(12,directory.length,true);e.setUint32(16,offset,true);
    return concat([...locals,directory,end]);
  }
  function workbook(data){
    validate(data);
    const relation=(id,type,target)=>'<Relationship Id="'+id+'" Type="'+relNS+'/'+type+'" Target="'+target+'"/>';
    const range="Reservations!$1:$1";
    const files={
      '[Content_Types].xml':xmlHeader+'<Types xmlns="'+typesNS+'"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
      '_rels/.rels':xmlHeader+'<Relationships xmlns="'+packageRelNS+'">'+relation('rId1','officeDocument','xl/workbook.xml')+'</Relationships>',
      'xl/workbook.xml':xmlHeader+'<workbook xmlns="'+sheetNS+'" xmlns:r="'+relNS+'"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="Reservations" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'+range+'</definedName></definedNames><calcPr calcMode="autoNoTable" iterate="1" iterateCount="100" iterateDelta="0.001"/></workbook>',
      'xl/_rels/workbook.xml.rels':xmlHeader+'<Relationships xmlns="'+packageRelNS+'">'+relation('rId1','worksheet','worksheets/sheet1.xml')+relation('rId2','styles','styles.xml')+'</Relationships>',
      'xl/styles.xml':styles(),'xl/worksheets/sheet1.xml':worksheet(data)
    };
    return zip(files);
  }
  function filename(data){
    return 'TourPulse_Reservations_'+codes[data.site_key]+'_'+data.start_date+(data.start_date!==data.end_date?'_to_'+data.end_date:'')+'.xlsx';
  }
  function download(data){
    const binary=workbook(data),blob=new Blob([binary],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=filename(data);
    document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
    return data.total;
  }
  return {workbook,filename,download};
});
