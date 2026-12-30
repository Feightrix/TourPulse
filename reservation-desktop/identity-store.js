// The identity is remembered in Electron's per-Windows-user application data.
// Only the verified ID is stored in text; the refresh token uses Windows DPAPI.
const fs = require('node:fs');
const path = require('node:path');
const {employeeId} = require('./validation');

function createIdentityStore(directory, protectedStorage) {
  const idFile=path.join(directory,'employee-id.txt');
  const sessionFile=path.join(directory,'session.bin');
  const safe=()=>!!protectedStorage && protectedStorage.isEncryptionAvailable();
  function readEmployee(){
    try{return employeeId(fs.readFileSync(idFile,'utf8'));}catch{return null;}
  }
  function readSession(){
    if(!safe())return null;
    try{
      const value=JSON.parse(protectedStorage.decryptString(fs.readFileSync(sessionFile)));
      const emp=employeeId(value.emp);
      return emp && typeof value.refresh==='string' && value.refresh ? {emp,refresh:value.refresh}:null;
    }catch{return null;}
  }
  function atomicWrite(file,value){
    const temporary=file+'.tmp';
    try{
      fs.mkdirSync(directory,{recursive:true});
      fs.writeFileSync(temporary,value,{mode:0o600});
      fs.renameSync(temporary,file);
      return true;
    }catch{
      try{fs.unlinkSync(temporary);}catch{}
      return false;
    }
  }
  function rememberEmployee(emp){
    return !!emp && employeeId(emp)===emp && atomicWrite(idFile,emp);
  }
  function rememberSession(emp,refresh){
    if(!emp || employeeId(emp)!==emp || !refresh || !safe())return false;
    try{return atomicWrite(sessionFile,protectedStorage.encryptString(JSON.stringify({emp,refresh})));}catch{return false;}
  }
  function remove(file){
    try{fs.unlinkSync(file);return true;}catch(e){return e.code==='ENOENT';}
  }
  function forgetSession(){return remove(sessionFile);}
  function forgetIdentity(){
    // Always attempt both removals; failure must not be represented as a successful unlink.
    const sessionRemoved=forgetSession(),idRemoved=remove(idFile);
    return sessionRemoved&&idRemoved;
  }
  return {readEmployee,readSession,rememberEmployee,rememberSession,forgetSession,forgetIdentity};
}
module.exports={createIdentityStore};
