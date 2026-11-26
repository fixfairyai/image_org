'use strict';

/**
 * preload.js — narrow, explicit bridge between the renderer and the main process.
 * The renderer sees only window.api; no Node access.
 */

const { contextBridge, ipcRenderer } = require('electron');

const api = {
  getFolder: () => ipcRenderer.invoke('folder:get'),
  openFolder: () => ipcRenderer.invoke('folder:open'),
  scan: () => ipcRenderer.invoke('project:list'),

  readCaption: (filename) => ipcRenderer.invoke('caption:read', filename),
  saveCaption: (filename, content) => ipcRenderer.invoke('caption:save', { filename, content }),
  createCaption: (imageFilename) => ipcRenderer.invoke('caption:create', imageFilename),
  deleteCaption: (filename) => ipcRenderer.invoke('caption:delete', filename),

  renamePlan: (ordered) => ipcRenderer.invoke('rename:plan', ordered),
  renameApply: (ordered) => ipcRenderer.invoke('rename:apply', ordered),
  renameUndo: () => ipcRenderer.invoke('rename:undo'),

  reveal: (kind, filename) => ipcRenderer.invoke('file:reveal', { kind, filename }),
};

contextBridge.exposeInMainWorld('api', api);
