const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('tracker', Object.freeze({
  initialize: () => ipcRenderer.invoke('tracker:initialize'),
  authenticate: (employeeId,pin) => ipcRenderer.invoke('tracker:authenticate', {employeeId,pin}),
  submit: (site, reservation, requestId, booked, tid) => ipcRenderer.invoke('tracker:submit', {site, reservation, requestId, booked, tid}),
  selectSite: site => ipcRenderer.invoke('tracker:site', site),
  disconnect: () => ipcRenderer.invoke('tracker:disconnect'),
  minimize: () => ipcRenderer.invoke('tracker:hide')
}));
