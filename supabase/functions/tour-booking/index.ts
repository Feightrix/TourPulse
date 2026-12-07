// TourPulse: private server-side bridge to Power Automate.
// Never expose the workflow URL or its signed query to a client.
const origin = "https://feightrix.github.io";
// Only the digest of the team link is stored in source. Rotate this digest to revoke the link.
const teamKeyDigest = "0382fc3c7fd988d7e6b79985ebc61dfb4cc6a153ccffefa476f4ea02a83728f3";
async function validTeamKey(key) {
  if (!/^[0-9a-f]{64}$/.test(key)) return false;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  const actual = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  let diff = 0;
  for (let i = 0; i < teamKeyDigest.length; i++) diff |= actual.charCodeAt(i) ^ teamKeyDigest.charCodeAt(i);
  return diff === 0;
}
const kinds = new Set(["Virtual", "Teleservice Tour", "Marketing Package", "Ineligible Owner"]);
const sites = new Set(["HHR", "MBO", "SBR", "SMR", "WBR"]);
const expectedKeys = ["res", "marketer", "bookedFor", "tourId", "email", "site"];
const limits = {res:64, marketer:100, bookedFor:40, tourId:64, email:254, site:3};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function reply(status, message, extra = {}) {
  return new Response(JSON.stringify({success:status===200,message,...extra}), {
    status,
    headers: {
      "Content-Type":"application/json",
      "Cache-Control":"no-store",
      "Access-Control-Allow-Origin":origin,
      "Access-Control-Allow-Headers":"authorization, apikey, x-client-info, content-type, x-tourpulse-booking-key",
      "Access-Control-Allow-Methods":"POST, OPTIONS",
      "Vary":"Origin"
    }
  });
}
async function handle(req) {
  const requestOrigin = req.headers.get("origin");
  if (requestOrigin && requestOrigin !== origin) return reply(403,"Origin not allowed.");
  if (req.method === "OPTIONS") return reply(200,"Preflight");
  if (req.method !== "POST") return reply(405,"POST required.");
  const teamKey = req.headers.get("x-tourpulse-booking-key");
  if (teamKey !== null) {
    if (!await validTeamKey(teamKey)) return reply(403,"Open the valid private TourPulse booking link.");
  } else {
    // Existing approved accounts continue to work for older cached pages.
  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer [A-Za-z0-9._-]+$/.test(auth)) return reply(401,"Open the private TourPulse booking link.");
  const base = Deno.env.get("SUPABASE_URL");
  const apiKey = Deno.env.get("SUPABASE_ANON_KEY") || (() => {
    try { return JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}").default; }
    catch { return undefined; }
  })();
  if (!base || !apiKey) return reply(503,"TourPulse authentication is not configured.");
  const headers = {Authorization:auth, apikey:apiKey};
  try {
    const userResponse = await fetch(base+"/auth/v1/user",{headers,signal:AbortSignal.timeout(10000)});
    if (!userResponse.ok) return reply(401,"Your session could not be verified. Sign in again.");
    const user = await userResponse.json();
    if (!uuid.test(user.id || "") || user.is_anonymous) return reply(401,"A valid employee account is required.");
    const access = await fetch(base+"/rest/v1/tp_virtual_booking_access?select=user_id&user_id=eq."+encodeURIComponent(user.id)+"&limit=1",{headers,signal:AbortSignal.timeout(10000)});
    if (!access.ok) return reply(503,"Unable to verify booking access.");
    const rows = await access.json();
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0].user_id !== user.id) return reply(403,"Your account is not approved to submit bookings.");
  } catch { return reply(503,"Unable to verify booking access. No booking was sent."); }
  }

  let data;
  try {
    const raw = await req.text();
    if (raw.length > 4096) return reply(413,"Booking is too large.");
    data = JSON.parse(raw);
  } catch { return reply(400,"Invalid booking information."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length !== expectedKeys.length) return reply(400,"All six booking fields are required. Refresh the form if Site is missing.");
  const booking = {};
  for (const key of expectedKeys) {
    if (typeof data[key] !== "string") return reply(400,"All six booking fields are required. Refresh the form if Site is missing.");
    const value = data[key].trim();
    // Reject formula prefixes and control characters to protect the Excel tracker.
    if (!value || value.length > limits[key] || /^[=+\-@]/.test(value) || /[\x00-\x1f\x7f]/.test(value)) return reply(400,"Invalid value in "+key+".");
    booking[key] = value;
  }
  if (!sites.has(booking.site)) return reply(400,"Choose a valid site.");
  if (!kinds.has(booking.bookedFor)) return reply(400,"Choose a valid booking type.");
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(booking.email)) return reply(400,"Enter a valid email address.");

  let flow;
  try {
    flow = new URL(Deno.env.get("TOUR_BOOKING_FLOW_URL") || "");
    const host = flow.hostname.toLowerCase();
    if (flow.protocol !== "https:" || flow.username || flow.password || (flow.port && flow.port !== "443") ||
      !(host.endsWith(".api.powerplatform.com") || host.endsWith(".logic.azure.com")) ||
      !flow.searchParams.get("sig")) throw new Error("invalid config");
  } catch { return reply(503,"The signed Power Automate URL is not configured. No booking was sent."); }
  try {
    const result = await fetch(flow.toString(),{
      method:"POST",
      headers:{"Content-Type":"application/json","Accept":"application/json"},
      body:JSON.stringify(booking),
      redirect:"error",
      signal:AbortSignal.timeout(105000)
    });
    if (result.status === 401 || result.status === 403) return reply(502,"Power Automate rejected authentication. No booking confirmation received.");
    if (result.status !== 200) return reply(502,"Excel did not confirm the booking. Check the workbook before retrying.",{uncertain:true});
    let outcome;
    try { outcome = await result.json(); } catch { return reply(502,"Excel did not return a valid confirmation. Check the workbook before retrying.",{uncertain:true}); }
    if (outcome?.success !== true) return reply(502,"Excel did not confirm the booking. Check the workbook before retrying.",{uncertain:true});
    return reply(200,"Booking successfully recorded in Excel.");
  } catch { return reply(502,"The connection was interrupted. Check the workbook before retrying.",{uncertain:true}); }
}
Deno.serve(handle);
