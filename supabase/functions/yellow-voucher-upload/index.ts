// TourPulse Yellow Voucher upload bridge. No booking data or files are stored here.
// The separate signed Power Automate flow must import ONLY into the Yellow worksheet.
const ORIGIN = "https://feightrix.github.io";
const KEY_DIGEST = "0382fc3c7fd988d7e6b79985ebc61dfb4cc6a153ccffefa476f4ea02a83728f3";
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 50 * 1024 * 1024;
function reply(status, message, extra = {}) {
  return new Response(JSON.stringify({success:status === 200, message, ...extra}), {
    status, headers: {
      "Content-Type": "application/json", "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": ORIGIN,
      "Access-Control-Allow-Headers": "apikey, content-type, x-tourpulse-booking-key, x-tourpulse-file-name",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Vary": "Origin"
    }
  });
}
async function authorized(key) {
  if (!key || !/^[0-9a-f]{64}$/.test(key)) return false;
  const result = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  const digest = Array.from(new Uint8Array(result), b => b.toString(16).padStart(2,"0")).join("");
  let diff = 0;
  for(let i=0;i<KEY_DIGEST.length;i++) diff |= digest.charCodeAt(i)^KEY_DIGEST.charCodeAt(i);
  return diff === 0;
}
function getFlow() {
  try {
    const url = new URL(Deno.env.get("TOUR_YELLOW_VOUCHER_FLOW_URL") || "");
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") ||
      !(host.endsWith(".api.powerplatform.com") || host.endsWith(".logic.azure.com")) || !url.searchParams.get("sig")) return null;
    // Never route a Yellow report into the single-booking flow.
    if (url.href === Deno.env.get("TOUR_BOOKING_FLOW_URL")) return null;
    return url;
  } catch { return null; }
}
async function readFile(req) {
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > MAX_BYTES) throw new Error("size");
  if (!req.body) throw new Error("empty");
  const reader = req.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while(true) {
      const {done,value} = await reader.read();
      if(done) break;
      length += value.byteLength;
      if(length > MAX_BYTES) { await reader.cancel(); throw new Error("size"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset=0;
  for(const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.byteLength; }
  return bytes;
}
// Check the ZIP directory before forwarding. Reject encrypted/macro-enabled or
// suspiciously large expanded archives; do not execute formulas or extract files.
function isXlsx(bytes) {
  if(bytes.length < 22) return false;
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16 = at => view.getUint16(at,true), u32 = at => view.getUint32(at,true);
  if(u32(0) !== 0x04034b50) return false;
  let end = -1;
  for(let pos=bytes.length-22;pos>=Math.max(0,bytes.length-65557);pos--) {
    if(u32(pos)===0x06054b50 && pos+22+u16(pos+20)===bytes.length){end=pos;break;}
  }
  if(end<0 || u16(end+4)!==0 || u16(end+6)!==0) return false;
  const count=u16(end+10), start=u32(end+16), size=u32(end+12);
  if(count<1 || count>4000 || u16(end+8)!==count || start+size!==end) return false;
  const names=new Set();
  let at=start, expanded=0;
  for(let n=0;n<count;n++){
    if(at+46>end || u32(at)!==0x02014b50 || (u16(at+8)&1)!==0) return false;
    expanded+=u32(at+24);
    if(expanded>MAX_EXPANDED_BYTES) return false;
    const nameLength=u16(at+28), next=at+46+nameLength+u16(at+30)+u16(at+32);
    if(next>end || !nameLength) return false;
    const name=new TextDecoder().decode(bytes.subarray(at+46,at+46+nameLength));
    if(name.startsWith("/") || name.includes("\\") || name.split("/").includes("..") || /vbaProject\.bin$/i.test(name) || names.has(name)) return false;
    names.add(name); at=next;
  }
  return at===end && names.has("[Content_Types].xml") && names.has("xl/workbook.xml") &&
    Array.from(names).some(name=>/^xl\/worksheets\/sheet[^/]*\.xml$/.test(name));
}
function base64(bytes) {
  let binary="";
  for(let i=0;i<bytes.length;i+=16384) binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(binary);
}
async function handle(req) {
  const requestOrigin=req.headers.get("origin");
  if(requestOrigin && requestOrigin!==ORIGIN) return reply(403,"Origin not allowed.");
  if(req.method==="OPTIONS") return reply(200,"Preflight");
  if(!await authorized(req.headers.get("x-tourpulse-booking-key"))) return reply(403,"Open the valid private TourPulse booking link.");
  const flow=getFlow();
  // Keep real uploads disabled until the user's source workbook has been mapped.
  const importEnabled = false;
  if(req.method==="GET") {
    const connected=!!flow;
    if(connected && !importEnabled && new URL(req.url).searchParams.get("verify")==="1") {
      try {
        // Synthetic connection check: does not contain a workbook or customer data.
        const r=await fetch(flow.href,{method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify({sheet:"Yellow",fileName:"connection-check.xlsx",fileContent:""}),redirect:"error",signal:AbortSignal.timeout(35000)});
        const result=await r.json().catch(()=>null);
        const verified=r.status===409&&result?.success===false&&result?.sheet==="Yellow"&&result?.rowsImported===0;
        return reply(200,verified?"Yellow connection verified; source mapping pending.":"Yellow workflow connection could not be verified.",{connected,verified,ready:false,sheet:"Yellow"});
      } catch {return reply(200,"Yellow workflow connection could not be verified.",{connected,verified:false,ready:false,sheet:"Yellow"});}
    }
    return reply(200,connected?"Yellow workflow configured; source mapping pending.":"Yellow upload connection is not configured.",{connected,ready:connected&&importEnabled,sheet:"Yellow"});
  }
  if(req.method!=="POST") return reply(405,"Method not allowed.");
  if(!flow) return reply(503,"The Yellow worksheet connection is not configured. No file was sent.");
  if(!importEnabled) return reply(409,"The Yellow import is awaiting source file mapping. No file was sent.");
  if(req.headers.get("content-type")!=="application/octet-stream") return reply(415,"Select an Excel .xlsx file.");
  let fileName;
  try { fileName=decodeURIComponent(req.headers.get("x-tourpulse-file-name")||""); } catch {return reply(400,"Invalid file name.");}
  if(!/\.xlsx$/i.test(fileName) || fileName.length>200 || /[\x00-\x1f\x7f/\\]/.test(fileName)) return reply(400,"Choose an Excel .xlsx file with a valid file name.");
  let bytes;
  try{bytes=await readFile(req);}catch(error){return reply(error.message==="size"?413:400,error.message==="size"?"The Excel file exceeds the 5 MB limit.":"The file could not be read.");}
  if(!isXlsx(bytes)) return reply(400,"Choose a valid, unencrypted .xlsx workbook without macros.");
  try{
    const r=await fetch(flow.href,{
      method:"POST", headers:{"Content-Type":"application/json","Accept":"application/json"},
      body:JSON.stringify({sheet:"Yellow",fileName,fileContent:base64(bytes)}),
      redirect:"error",signal:AbortSignal.timeout(105000)
    });
    if(r.status===401||r.status===403) return reply(502,"Power Automate rejected the upload connection. No import was confirmed.");
    if(r.status!==200) return reply(502,"The import was not confirmed. Check Yellow before retrying.",{uncertain:true});
    let result; try{result=await r.json();}catch{return reply(502,"The import was not confirmed. Check Yellow before retrying.",{uncertain:true});}
    if(result?.success!==true||result?.sheet!=="Yellow"||!Number.isSafeInteger(result.rowsImported)||result.rowsImported<1)
      return reply(502,"The import was not confirmed. Check Yellow before retrying.",{uncertain:true});
    return reply(200,"Yellow vouchers imported.",{sheet:"Yellow",rowsImported:result.rowsImported});
  }catch{return reply(502,"The import connection was interrupted. Check Yellow before retrying.",{uncertain:true});}
}
Deno.serve(handle);
