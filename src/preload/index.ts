import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { Bridge, OverlayEvent } from "../shared/types";

const bridge: Bridge = {
  getState: () => ipcRenderer.invoke("state:get"),
  onEvent(listener) {
    const handler = (_event: IpcRendererEvent, payload: OverlayEvent) => listener(payload);
    ipcRenderer.on("overlay:event", handler);
    return () => ipcRenderer.removeListener("overlay:event", handler);
  },
  setInteractive: (interactive) => ipcRenderer.send("overlay:interactive", interactive),
  runAction: (action) => ipcRenderer.send("overlay:action", action),
  copyText: (text) => ipcRenderer.send("overlay:copy", text),
  getSettings: () => ipcRenderer.invoke("settings:get"),
  saveSettings: (settings) => ipcRenderer.invoke("settings:save", settings),
  closeSettings: () => ipcRenderer.send("settings:close"),
  setEditing: (editing) => ipcRenderer.send("settings:editing", editing),
};

contextBridge.exposeInMainWorld("phoneai", bridge);
