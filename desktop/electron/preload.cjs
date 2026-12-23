const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("douk", {
  getConfig: () => ipcRenderer.invoke("douk:config"),
  openPath: (p) => ipcRenderer.invoke("douk:openPath", p),
  showItemInFolder: (p) => ipcRenderer.invoke("douk:showItemInFolder", p),
  copyText: (text) => ipcRenderer.invoke("douk:copyText", text),
  readClipboard: () => ipcRenderer.invoke("douk:readClipboard"),
});
