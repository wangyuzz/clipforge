const { contextBridge, ipcRenderer } = require("electron");

function storageCall(operation, key, value) {
  const response = ipcRenderer.sendSync("clipforge:settings", operation, key, value);
  if (response.error) throw new Error(response.error);
  return response.value;
}

contextBridge.exposeInMainWorld("clipforgeStorage", {
  getItem: (key) => storageCall("getItem", key),
  setItem: (key, value) => storageCall("setItem", key, value),
  removeItem: (key) => storageCall("removeItem", key),
});

contextBridge.exposeInMainWorld("clipforgeUpdater", {
  getState: () => ipcRenderer.invoke("clipforge:updater:getState"),
  checkForUpdates: () => ipcRenderer.invoke("clipforge:updater:check"),
  downloadUpdate: () => ipcRenderer.invoke("clipforge:updater:download"),
  installUpdate: () => ipcRenderer.invoke("clipforge:updater:install"),
  onStateChange: (listener) => {
    if (typeof listener !== "function") return () => {};
    const handler = (_event, state) => listener(state);
    ipcRenderer.on("clipforge:updater:state", handler);
    return () => ipcRenderer.removeListener("clipforge:updater:state", handler);
  },
});
