// SPDX-License-Identifier: GPL-3.0-only
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('saveFrameBurst', (episode, frames) =>
  ipcRenderer.invoke('save-frame-burst', episode, frames));
