// Reuse TourPulse's existing public client configuration at build time.
// Never include a service-role key or user credentials in this app.
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '../desktop/main.js'), 'utf8');
function get(name) {
  const m = src.match(new RegExp('const\\s+' + name + '\\s*=\\s*["\\\']([^"\\\']+)["\\\']'));
  if (!m) throw Error('Missing TourPulse public client configuration: ' + name);
  return m[1];
}
const url = get('SUPABASE_URL');
const key = get('SUPABASE_ANON_KEY');
if (!/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(url)) throw Error('Unexpected TourPulse URL');
if (!key.startsWith('sb_publishable_')) {
  const payload = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'));
  if (payload.role !== 'anon') throw Error('Only an anon/publishable key is allowed');
}
fs.writeFileSync(path.join(__dirname, 'config.json'), JSON.stringify({url: url.replace(/\/$/,''), key}));

// Use the exact same compass logo as the TourPulse web dashboard.
fs.copyFileSync(path.join(__dirname,'../images/MTK-logo.png'),path.join(__dirname,'logo.png'));
