// Retired at the owner's request. The separate Yellow import is no longer used.
// Do not forward requests to Power Automate or write to the workbook.
Deno.serve(req => new Response(
 JSON.stringify({success:false,connected:false,ready:false,message:"Yellow voucher upload has been retired."}),
 {status:req.method==="OPTIONS"?200:410,headers:{"Content-Type":"application/json","Cache-Control":"no-store","Access-Control-Allow-Origin":"https://feightrix.github.io","Access-Control-Allow-Headers":"apikey, content-type, x-tourpulse-booking-key, x-tourpulse-file-name","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Vary":"Origin"}}
));
