const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createIdentityStore}=require('./identity-store');
const {employeeId,verifiedEmployee}=require('./validation');
// Test adapter only: production uses Electron safeStorage on Windows.
const mockProtectedStorage={
  isEncryptionAvailable:()=>true,
  encryptString:value=>Buffer.from('protected:'+value),
  decryptString:value=>value.toString().replace(/^protected:/,'')
};
function profile(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tourpulse-identity-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test('remembers a verified six-digit ID, preserving zeros across process restarts',t=>{
  const dir=profile(t);
  const a=createIdentityStore(dir,mockProtectedStorage);
  assert.equal(a.readEmployee(),null);
  assert.equal(a.rememberEmployee('001234'),true);
  const b=createIdentityStore(dir,mockProtectedStorage);
  assert.equal(b.readEmployee(),'001234');
  assert.equal(b.readSession(),null);
});
test('excludes letters, whitespace, numeric coercion and non-six-digit IDs',t=>{
  const store=createIdentityStore(profile(t),mockProtectedStorage);
  for(const id of ['A12345','1234567',' 123456','12345','12345 ',123456, null]){
    assert.equal(employeeId(id),null);
    assert.equal(store.rememberEmployee(id),false);
  }
  assert.equal(store.readEmployee(),null);
  assert.equal(verifiedEmployee({id:'demo',email:'001234@f8.local'},'001234'),true);
  assert.equal(verifiedEmployee({id:'demo',email:'001234@f8.local'},'001235'),false);
});
test('stores session in protected storage and never stores the PIN',t=>{
  const dir=profile(t),store=createIdentityStore(dir,mockProtectedStorage);
  assert.equal(store.rememberEmployee('000321'),true);
  assert.equal(store.rememberSession('000321','mock-refresh-token'),true);
  assert.deepEqual(createIdentityStore(dir,mockProtectedStorage).readSession(),{emp:'000321',refresh:'mock-refresh-token'});
  assert.equal(fs.readFileSync(path.join(dir,'employee-id.txt'),'utf8'),'000321');
  assert.equal(Object.hasOwn(createIdentityStore(dir,mockProtectedStorage).readSession(),'pin'),false);
});
test('ID remains remembered when the token expires; change employee removes both',t=>{
  const dir=profile(t),store=createIdentityStore(dir,mockProtectedStorage);
  assert.equal(store.rememberEmployee('000123'),true);
  assert.equal(store.rememberSession('000123','demo-token'),true);
  assert.equal(store.forgetSession(),true);
  assert.equal(store.readEmployee(),'000123');
  assert.equal(store.readSession(),null);
  assert.equal(store.forgetIdentity(),true);
  assert.equal(createIdentityStore(dir,mockProtectedStorage).readEmployee(),null);
});
test('separate Windows profile directories do not share identity',t=>{
  const a=createIdentityStore(profile(t),mockProtectedStorage),b=createIdentityStore(profile(t),mockProtectedStorage);
  a.rememberEmployee('000123');
  assert.equal(b.readEmployee(),null);
});
test('ID stays remembered if protected token storage is unavailable',t=>{
  const dir=profile(t),store=createIdentityStore(dir,null);
  assert.equal(store.rememberEmployee('000123'),true);
  assert.equal(store.rememberSession('000123','demo-token'),false);
  assert.equal(createIdentityStore(dir,null).readEmployee(),'000123');
  assert.equal(store.readSession(),null);
});
