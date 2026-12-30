const {app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, safeStorage} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {createIdentityStore} = require('./identity-store');
const {SITES, employeeId, reservationNumber, verifiedEmployee} = require('./validation');
const config = require('./config.json');
const iconData = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABpklEQVR4nO2bTXbCMAyERV8vUK4atmURtuWq6RHKyq8m8Y8cxxrZ0ezgEVvzZSSycIhMplPrUnPx1/fP31GF1Or3cdvlpfgiTaZjKoHB/mEPxtfigPjgLNSjeSJe3VkAvZp3ytWfBNC7eaeUjyiAUcw7xfwEAYxm3inkizUER9YGwKh332ntzxKALgCtNwCjx9/J92kJQGy6zBMt84TYeiNxAL5xDRDgLYCGIAoAbTYkeALQUgEAmQwxABrjT6QkAUgZAIlNOPFHtcjpE/CJLoCjknRc78+itZsnoDbarVsD1gKhO4WYAxAA3JhKAGkKQOvDjy+1QzAGr3TI5STeAkcbqNXuBBwR7+v9uVlnmacopBbwVD4ISc4OUQDa4k8kBOAI463giSVAsq9LtHsIShbeci+VQ1BSBgBdAFE64q1bTQUApFQDkBi0agD4ZiX/Yd5OUp7lfADR/ylSNQlAyQD4H/YeOe9Nvk9LALoAtDYARm+DtT9LQOjLUVMQ8hVNwGgQYn6SLTAKhJSP7AzoHUKuftYQ7BUCp257b7BmI00wek2pCa0XqiGOXBGt6i4AAAAASUVORK5CYII=';
let EMP = null, identityStore = null;
const DEMO = !app.isPackaged && process.argv.includes('--demo');
let win, tray, quitting = false, session = null, refreshing = null;
let selection = null;
const demoEntries = new Set();

function savedPath(name) { return path.join(app.getPath('userData'), name); }
function storedSite() {
  try { const s = fs.readFileSync(savedPath('site.txt'), 'utf8'); return SITES[s] ? s : null; } catch { return null; }
}
function deleteSession() {
  session = null;
  identityStore?.forgetSession();
}
function restoreToken() {
  const saved=identityStore?.readSession();
  return EMP && saved?.emp===EMP ? saved.refresh : null;
}
async function request(route, body, token) {
  const res = await fetch(config.url + route, {
    method:'POST', headers:{apikey:config.key, 'Content-Type':'application/json', ...(token ? {Authorization:'Bearer ' + token} : {})},
    body:JSON.stringify(body), signal:AbortSignal.timeout(12000)
  });
  const raw = await res.text();
  let data; try { data = JSON.parse(raw); } catch { data = raw; }
  if (!res.ok) {
    const e = new Error(typeof data === 'object' && data ? String(data.message || data.msg || data.error_description || 'TourPulse request failed.') : 'TourPulse request failed.');
    e.status = res.status; throw e;
  }
  return data;
}
function setSession(data, expectedEmployee = EMP) {
  if (!data?.access_token || !data?.refresh_token || !verifiedEmployee(data.user, expectedEmployee)) {
    deleteSession();
    throw Error('The verified TourPulse account does not match the entered employee ID.');
  }
  EMP=expectedEmployee;
  session = {...data, expiresAt: Date.now() + Number(data.expires_in || 3600)*1000};
  const rememberedId=identityStore?.rememberEmployee(EMP);
  const rememberedSession=identityStore?.rememberSession(EMP,session.refresh_token);
  return {rememberedId:!!rememberedId||!!rememberedSession,rememberedSession:!!rememberedSession};
}
function authenticatedInfo() {
  return {employeeId:EMP, linked: !!session, name: session?.user?.user_metadata?.first_name || null, site: selection, demo:false};
}
async function refresh(force = false) {
  if (!force && session && Date.now() < session.expiresAt - 60000) return;
  if (refreshing) return refreshing;
  const token = session?.refresh_token || restoreToken();
  if (!token) throw Error('Link your TourPulse account first.');
  refreshing = (async () => {
    try {
      const data = await request('/auth/v1/token?grant_type=refresh_token', {refresh_token:token});
      setSession(data);
    } catch (e) {
      if (e.status === 400 || e.status === 401 || e.status === 403) deleteSession();
      throw e;
    } finally { refreshing = null; }
  })();
  return refreshing;
}
function ensureLocal(event) {
  if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw Error('Unauthorized app request.');
}
function handle(channel, handler) {
  ipcMain.handle(channel, async (event, args) => {
    try { ensureLocal(event); return {ok:true, ...(await handler(args))}; }
    catch(e) {
      return {ok:false, error:e.name==='TimeoutError' || e.name==='AbortError' ? 'Connection timed out. Your reservation has not been confirmed.' :
        e.message === 'fetch failed' ? 'TourPulse is unreachable. Please retry.' : String(e.message || 'Unexpected error.'), linked:DEMO || !!session};
    }
  });
}
handle('tracker:initialize', async () => {
  if (DEMO) return {employeeId:'000123',linked:true,name:'Demo Marketer',site:selection,demo:true};
  if (restoreToken()) {
    try { await refresh(); } catch(e) { return {...authenticatedInfo(),warning:'Saved sign-in could not be restored. Link or retry when connected.'}; }
  }
  return authenticatedInfo();
});
handle('tracker:authenticate', async ({employeeId:enteredId,pin} = {}) => {
  const emp=employeeId(enteredId);
  if (!emp) throw Error('Enter your six-digit employee ID using numbers only.');
  if (!/^\d{4}$/.test(String(pin))) throw Error('Enter your four-digit TourPulse PIN.');
  if(session)throw Error('Change employee before linking another account.');
  const data = await request('/auth/v1/token?grant_type=password', {email:emp+'@f8.local', password:'F8-'+emp+'-'+pin});
  const remembered = setSession(data,emp);
  return {...authenticatedInfo(), warning: remembered.rememberedSession ? null :
    remembered.rememberedId ? 'Employee ID saved. You may need your PIN again after restarting.' :
    'This profile could not securely save your sign-in. Enter your employee ID again on restart.'};
});
handle('tracker:site', async site => {
  if (!SITES[site]) throw Error('Choose MBO or SBR.');
  selection = site;
  if (!DEMO) fs.writeFileSync(savedPath('site.txt'), site);
  return {site};
});
handle('tracker:submit', async ({site, reservation, requestId} = {}) => {
  const number = reservationNumber(site, reservation);
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(String(requestId))) throw Error('Invalid submission identifier.');
  if (DEMO) {
    const key = site+':'+number;
    const duplicate = demoEntries.has(key); demoEntries.add(key);
    return {duplicate, demo:true};
  }
  await refresh();
  if (!verifiedEmployee(session.user, EMP)) throw Error('Employee identity mismatch.');
  const body = {p_site_key:site, p_reservation_number:number, p_request_id:requestId};
  let result;
  try {
    result = await request('/rest/v1/rpc/tp_log_reservation_v1', body, session.access_token);
  } catch(e) {
    if (e.status !== 401) throw e;
    await refresh(true);
    result = await request('/rest/v1/rpc/tp_log_reservation_v1', body, session.access_token);
  }
  if (!result || result.ok !== true) throw Error('TourPulse did not confirm the reservation.');
  return {duplicate: !!result.duplicate, demo:false};
});
handle('tracker:disconnect', async () => {
  // Remove the locally remembered authentication token; don't change other devices.
  if(!identityStore?.forgetIdentity())throw Error('Could not remove the saved employee identity. Please retry.');
  session=null;
  EMP=null;
  return {linked:false,employeeId:null};
});
handle('tracker:hide', async () => { win.hide(); return {}; });

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
function createWindow() {
  win = new BrowserWindow({
    width:380, height:520, resizable:false, show:false, title:'TourPulse Reservation Tracker',
    icon:nativeImage.createFromBuffer(Buffer.from(iconData,'base64')), autoHideMenuBar:true,
    webPreferences:{preload:path.join(__dirname,'preload.js'), contextIsolation:true, nodeIntegration:false, sandbox:true}
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.on('close',e=>{ if (!quitting) { e.preventDefault(); win.hide(); } });
  win.loadFile('index.html');
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance',showWindow);
  app.on('before-quit',()=>{quitting=true});
  app.on('window-all-closed',()=>{});
  app.whenReady().then(()=>{
    identityStore=createIdentityStore(app.getPath('userData'),process.platform==='win32'?safeStorage:null);
    // Support upgrades from 1.0: a previously encrypted, verified employee ID can be restored.
    EMP=DEMO?null:(identityStore.readEmployee()||identityStore.readSession()?.emp||null);
    selection = DEMO ? null : storedSite();
    createWindow();
    tray = new Tray(nativeImage.createFromBuffer(Buffer.from(iconData,'base64')).resize({width:32,height:32}));
    tray.setToolTip('TourPulse Reservation Tracker');
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:'Open Reservation Tracker',click:showWindow},
      {label:'Exit Tracker',click:()=>{quitting=true; app.quit();}}
    ]));
    tray.on('click',showWindow);
    if (app.isPackaged && process.platform==='win32') {
      app.setLoginItemSettings({openAtLogin:true,path:process.execPath,args:['--autostart']});
    }
    if (!process.argv.includes('--autostart') || !restoreToken()) win.once('ready-to-show',showWindow);
  });
}
