// Runs in each window before the page. Must be CommonJS because the windows are sandboxed.
const { contextBridge, ipcRenderer } = require("electron");

/** Remembers the last value, because it can arrive before the page is ready to listen. */
function channel(name) {
  let latest;
  const listeners = new Set();
  ipcRenderer.on(name, (_event, ...values) => {
    latest = values;
    for (const listener of listeners) listener(...values);
  });
  return (listener) => {
    listeners.add(listener);
    if (latest) listener(...latest);
    return () => listeners.delete(listener);
  };
}

const label = process.argv.find((arg) => arg.startsWith("--shortcut="));
contextBridge.exposeInMainWorld("agent", {
  shortcut: label ? decodeURIComponent(label.slice("--shortcut=".length)) : "",
  onCopiedText: channel("copied-text"),
  onOpenTab: channel("open-tab"),
  onChange: channel("change"),
  onBlobState: channel("blob-state"),
  hidePanel: () => ipcRenderer.send("hide-panel"),
  asking: (asking) => ipcRenderer.send("asking", asking === true),
  readCopied: () => ipcRenderer.invoke("read-copied"),
  copy: (text) => ipcRenderer.invoke("copy", String(text)),
  copyText: (text) => ipcRenderer.invoke("copy-text", String(text)),
  openExternal: (url) => ipcRenderer.invoke("open-external", String(url)),
  copiedHere: (text) => ipcRenderer.send("copied-here", String(text)),
  connect: (key, provider = "claude") => ipcRenderer.invoke("connect", String(key), String(provider)),
  blob: {
    solid: (solid) => ipcRenderer.send("blob-solid", solid === true),
    down: () => ipcRenderer.send("blob-down"),
    up: () => ipcRenderer.send("blob-up"),
    menu: () => ipcRenderer.send("blob-menu"),
  },
});
