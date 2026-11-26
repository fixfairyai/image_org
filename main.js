'use strict';

/**
 * main.js — Electron main process for the Image & Caption Organizer.
 *
 * Owns all file I/O:
 *   - opens/validates a main folder (Images/ + Captions/ subfolders)
 *   - serves image thumbnails over a custom "app-media://" protocol
 *   - exposes a narrow IPC API to the renderer via preload.js
 */

const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, dialog, ipcMain, protocol, shell } = require('electron');
const organizer = require('./lib/organizer');

const LAST_FOLDER_FILE = 'last-folder.json';

let currentMainDir = null;
let mainWindow = null;

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
};

function userDataFile() {
  return path.join(app.getPath('userData'), LAST_FOLDER_FILE);
}

function readLastFolder() {
  try {
    const data = JSON.parse(fs.readFileSync(userDataFile(), 'utf8'));
    if (data && typeof data.mainFolder === 'string' && fs.existsSync(data.mainFolder)) {
      return data.mainFolder;
    }
  } catch { /* fall through */ }
  return null;
}

function writeLastFolder(dir) {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(userDataFile(), JSON.stringify({ mainFolder: dir }, null, 2));
}

function requireFolder() {
  if (!currentMainDir) throw new Error('No main folder selected');
}

/* ---------- app-media protocol: safe, image-only file serving ---------- */

function registerMediaProtocol() {
  protocol.handle('app-media', (request) => {
    const raw = request.url;
    const rest = raw.replace(/^app-media:\/\//i, '');
    const segments = rest.split('/');
    const kind = segments.shift();
    const filename = decodeURIComponent(segments.join('/'));

    const fail = () => new Response('Not found', { status: 404 });
    if (kind !== 'images') return fail();
    if (!currentMainDir) return fail();
    if (!filename || path.basename(filename) !== filename) return fail();
    if (!organizer.isImageFile(filename)) return fail();

    const imagesDir = organizer.imagesDir(currentMainDir);
    const full = path.join(imagesDir, filename);
    if (!full.startsWith(imagesDir + path.sep)) return fail();
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return fail();

    const mime = MIME_BY_EXT[path.extname(filename).toLowerCase()] || 'application/octet-stream';
    const data = fs.readFileSync(full);
    return new Response(new Uint8Array(data), {
      headers: { 'Content-Type': mime, 'Cache-Control': 'no-cache' },
    });
  });
}

/* ---------- window ---------- */

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 900,
    minHeight: 600,
    title: 'Image & Caption Organizer',
    backgroundColor: '#0b0f14',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.on('console-message', (details) => {
    const lvl = (details && details.level) || 'info';
    const msg = (details && details.message) || String(details);
    if (lvl === 'error' || lvl === 'warning') {
      console[lvl === 'error' ? 'error' : 'warn']('[renderer]', msg);
    }
  });
  mainWindow.loadFile('index.html');
  return mainWindow;
}

/* ---------- IPC ---------- */

function registerIpcHandlers() {
  ipcMain.handle('folder:get', () => ({ mainFolder: currentMainDir }));

  ipcMain.handle('folder:open', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select the main folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths.length) return { cancelled: true };
    currentMainDir = result.filePaths[0];
    try { writeLastFolder(currentMainDir); } catch { /* non-fatal */ }
    return { cancelled: false, mainFolder: currentMainDir };
  });

  ipcMain.handle('project:list', () => {
    requireFolder();
    return organizer.scan(currentMainDir);
  });

  ipcMain.handle('caption:read', (_event, filename) => {
    requireFolder();
    try {
      const content = organizer.readCaption(currentMainDir, filename);
      return { exists: true, content };
    } catch (err) {
      if (err && err.code === 'ENOENT') return { exists: false, content: '' };
      throw err;
    }
  });

  ipcMain.handle('caption:save', (_event, payload) => {
    requireFolder();
    organizer.saveCaption(currentMainDir, payload.filename, payload.content ?? '');
    return { ok: true };
  });

  ipcMain.handle('caption:create', (_event, imageFilename) => {
    requireFolder();
    const filename = organizer.createCaption(currentMainDir, imageFilename);
    return { ok: true, filename };
  });

  ipcMain.handle('caption:delete', (_event, filename) => {
    requireFolder();
    organizer.deleteCaption(currentMainDir, filename);
    return { ok: true };
  });

  ipcMain.handle('rename:plan', (_event, ordered) => {
    requireFolder();
    const plan = organizer.planRename(currentMainDir, ordered);
    const scan = organizer.scan(currentMainDir);
    return {
      imageRenames: plan.imageRenames,
      captionRenames: plan.captionRenames,
      pairs: plan.pairs,
      hasChanges: plan.hasChanges,
      orphans: scan.orphans,
      missingCaptions: scan.missingCaptions,
      otherImageFiles: scan.otherImageFiles,
      otherCaptionFiles: scan.otherCaptionFiles,
      backupExists: scan.backupExists,
    };
  });

  ipcMain.handle('rename:apply', (_event, ordered) => {
    requireFolder();
    const result = organizer.executeRename(currentMainDir, ordered);
    return { ok: true, applied: result.applied, pairs: result.pairs || [] };
  });

  ipcMain.handle('rename:undo', () => {
    requireFolder();
    const result = organizer.undoRename(currentMainDir, currentMainDir);
    return { ok: true, undone: result.undone, count: result.count };
  });

  ipcMain.handle('file:reveal', (_event, payload) => {
    requireFolder();
    const dir = payload.kind === 'caption' ? organizer.captionsDir(currentMainDir) : organizer.imagesDir(currentMainDir);
    const full = path.join(dir, payload.filename);
    if (!full.startsWith(dir + path.sep) || !fs.existsSync(full)) throw new Error('File not found');
    shell.showItemInFolder(full);
    return { ok: true };
  });
}

/* ---------- boot ---------- */

app.whenReady().then(() => {
  currentMainDir = readLastFolder();
  registerMediaProtocol();
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
