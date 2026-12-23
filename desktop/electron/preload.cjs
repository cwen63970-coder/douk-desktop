const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("douk", {
  getConfig: () => ipcRenderer.invoke("douk:config"),
  openPath: (p) => ipcRenderer.invoke("douk:openPath", p),
  showItemInFolder: (p) => ipcRenderer.invoke("douk:showItemInFolder", p),
  copyText: (text) => ipcRenderer.invoke("douk:copyText", text),
  readClipboard: () => ipcRenderer.invoke("douk:readClipboard"),
  login: (platform) => ipcRenderer.invoke("douk:login", platform),
  chooseDirectory: () => ipcRenderer.invoke("douk:chooseDirectory"),
  diagnostics: (options) => ipcRenderer.invoke("douk:diagnostics", options),
  runtimeInfo: () => ipcRenderer.invoke("douk:runtimeInfo"),
  restartSidecar: () => ipcRenderer.invoke("douk:restartSidecar"),
});
