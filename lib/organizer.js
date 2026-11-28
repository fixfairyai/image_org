'use strict';

/**
 * organizer.js — pure Node logic for the Image & Caption Organizer.
 * No Electron imports: unit-testable in plain Node.
 *
 * Layout managed by this module:
 *   <mainDir>/Images/   — image files
 *   <mainDir>/Captions/ — plain-text caption files (HTML snippets)
 *
 * Rule: caption file base name == image file base name (01.jpg <-> 01.txt).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tif', '.tiff']);
const CAPTION_EXT = '.txt';
const IMAGES_DIR = 'Images';
const CAPTIONS_DIR = 'Captions';
const BACKUP_FILE = '.organizer-backup.json';

function imagesDir(mainDir) { return path.join(mainDir, IMAGES_DIR); }
function captionsDir(mainDir) { return path.join(mainDir, CAPTIONS_DIR); }

function fileStem(filename) {
  const ext = path.extname(filename);
  return ext ? filename.slice(0, -ext.length) : filename;
}

function ensureDirs(mainDir) {
  fs.mkdirSync(imagesDir(mainDir), { recursive: true });
  fs.mkdirSync(captionsDir(mainDir), { recursive: true });
}

function isImageFile(filename) {
  return IMAGE_EXTS.has(path.extname(filename).toLowerCase());
}

function isCaptionFile(filename) {
  return path.extname(filename).toLowerCase() === CAPTION_EXT;
}

/** Basic per-file listing, keeping track of non-image/non-caption files. */
function scan(mainDir) {
  ensureDirs(mainDir);

  const images = [];
  const otherImageFiles = [];
  for (const entry of fs.readdirSync(imagesDir(mainDir), { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (isImageFile(entry.name)) {
      images.push({
        filename: entry.name,
        base: fileStem(entry.name),
        ext: path.extname(entry.name).toLowerCase(),
      });
    } else {
      otherImageFiles.push(entry.name);
    }
  }

  const captions = [];
  const otherCaptionFiles = [];
  for (const entry of fs.readdirSync(captionsDir(mainDir), { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (isCaptionFile(entry.name)) {
      captions.push({ filename: entry.name, base: fileStem(entry.name) });
    } else {
      otherCaptionFiles.push(entry.name);
    }
  }

  images.sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
  captions.sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
  otherImageFiles.sort();
  otherCaptionFiles.sort();

  const captionByBase = new Map();
  for (const c of captions) captionByBase.set(c.base, c.filename);

  const baseCount = new Map();
  for (const i of images) baseCount.set(i.base, (baseCount.get(i.base) || 0) + 1);

  for (const i of images) {
    i.hasCaption = captionByBase.has(i.base);
    i.captionFilename = captionByBase.get(i.base) || null;
    i.baseConflict = (baseCount.get(i.base) || 0) > 1;
  }

  const imageBases = new Set(images.map((i) => i.base));
  const orphans = captions
    .filter((c) => !imageBases.has(c.base))
    .map((c) => ({ filename: c.filename, base: c.base }));

  const missingCaptions = images.filter((i) => !i.hasCaption).map((i) => i.filename);

  return {
    mainDir,
    images,
    captions,
    orphans,
    missingCaptions,
    otherImageFiles,
    otherCaptionFiles,
    backupExists: fs.existsSync(path.join(mainDir, BACKUP_FILE)),
  };
}

function orderValidation(existingFilenames, desiredOrder) {
  if (!Array.isArray(desiredOrder) || desiredOrder.length === 0) {
    throw new Error('Order must contain at least one image');
  }
  if (desiredOrder.length !== existingFilenames.length) {
    throw new Error('Order must contain every image exactly once');
  }
  const seen = new Set();
  for (const filename of desiredOrder) {
    if (typeof filename !== 'string' || !filename) throw new Error('Order contains an invalid image');
    if (seen.has(filename)) throw new Error(`Duplicate image in order: ${filename}`);
    seen.add(filename);
  }
  const existing = new Set(existingFilenames);
  for (const filename of desiredOrder) {
    if (!existing.has(filename)) throw new Error(`Unknown image in order: ${filename}`);
  }
}

/**
 * Compute the rename plan for a desired order.
 * Returns { pairs, imageRenames, captionRenames, hasChanges, pad }.
 */
function planRename(mainDir, desiredOrder) {
  ensureDirs(mainDir);
  const scanning = scan(mainDir);
  const imageNames = scanning.images.map((i) => i.filename);
  orderValidation(imageNames, desiredOrder);

  const captionByBase = new Map(scanning.captions.map((c) => [c.base, c.filename]));
  const pad = Math.max(2, String(desiredOrder.length).length);

  const pairs = [];
  desiredOrder.forEach((filename, idx) => {
    const ext = path.extname(filename).toLowerCase();
    const target = `${String(idx + 1).padStart(pad, '0')}${ext}`;
    const entry = { imageFrom: filename, imageTo: target, position: idx + 1 };
    const captionFilename = captionByBase.get(fileStem(filename));
    if (captionFilename) {
      entry.captionFrom = captionFilename;
      entry.captionTo = `${String(idx + 1).padStart(pad, '0')}${CAPTION_EXT}`;
    }
    pairs.push(entry);
  });

  const imageRenames = pairs
    .filter((p) => p.imageFrom !== p.imageTo)
    .map((p) => ({
      from: p.imageFrom,
      to: p.imageTo,
      captionFrom: p.captionFrom || null,
      captionTo: p.captionTo || null,
    }));
  const captionRenames = pairs
    .filter((p) => p.captionFrom && p.captionFrom !== p.captionTo)
    .map((p) => ({ from: p.captionFrom, to: p.captionTo }));

  return {
    pairs,
    imageRenames,
    captionRenames,
    hasChanges: imageRenames.length > 0 || captionRenames.length > 0,
    pad,
  };
}

/** Two-phase rename: move to unique temp names, then to final names. */
function twoPhaseRename(dir, renames) {
  if (!renames || renames.length === 0) return;

  const temps = [];
  const finalized = [];
  try {
    for (const [i, r] of renames.entries()) {
      const srcFull = path.join(dir, r.from);
      if (!fs.existsSync(srcFull)) throw new Error(`Missing file: ${r.from}`);
      const tmpFull = path.join(dir, `.tmp-organizer-${crypto.randomBytes(8).toString('hex')}-${i}`);
      fs.renameSync(srcFull, tmpFull);
      temps.push({ from: r.from, to: r.to, tmpFull, finalized: false });
    }
    for (const step of temps) {
      fs.renameSync(step.tmpFull, path.join(dir, step.to));
      step.finalized = true;
      finalized.push(step);
    }
  } catch (err) {
    // Best-effort rollback to original names.
    for (const step of temps) {
      try {
        if (step.finalized) {
          const finalPath = path.join(dir, step.to);
          if (fs.existsSync(finalPath)) fs.renameSync(finalPath, path.join(dir, step.from));
        } else if (fs.existsSync(step.tmpFull)) {
          fs.renameSync(step.tmpFull, path.join(dir, step.from));
        }
      } catch { /* leave whatever remains; caller reports the error */ }
    }
    throw err;
  }
  return finalized.length;
}

/**
 * Execute a rename for the desired order.
 * Writes a backup file first so the rename is reversible via undoRename().
 *
 * @param {string} mainDir
 * @param {string[]} desiredOrder — image filenames in desired order
 */
function executeRename(mainDir, desiredOrder) {
  ensureDirs(mainDir);
  const plan = planRename(mainDir, desiredOrder);
  if (!plan.hasChanges) {
    return { applied: false, reason: 'Order is already in place', pairs: plan.pairs };
  }

  const imagePairs = plan.pairs
    .filter((p) => p.imageFrom !== p.imageTo)
    .map((p) => ({ imageFrom: p.imageFrom, imageTo: p.imageTo }));

  // 1) rename images first
  twoPhaseRename(imagesDir(mainDir), plan.imageRenames);

  // 2) write the backup BEFORE captions move, recording only what happened
  //    (images). If captions then fail, the backup is still enough for Undo.
  const backupPath = path.join(mainDir, BACKUP_FILE);
  const backup = {
    version: 1,
    createdAt: new Date().toISOString(),
    mainDir,
    pairs: imagePairs,
  };
  fs.writeFileSync(backupPath, JSON.stringify(backup, null, 2));

  // 3) then captions (rollback restores captions on failure)
  try {
    twoPhaseRename(captionsDir(mainDir), plan.captionRenames);
  } catch (err) {
    throw new Error(`Images renamed, but captions failed: ${err.message}. A backup is saved recording the image renames — Undo will restore images only.`);
  }

  // 4) success: overwrite the backup with the complete mapping
  const fullPairs = plan.pairs
    .filter((p) => p.imageFrom !== p.imageTo || (p.captionFrom && p.captionFrom !== p.captionTo))
    .map((p) => ({
      imageFrom: p.imageFrom,
      imageTo: p.imageTo,
      ...(p.captionFrom && p.captionFrom !== p.captionTo
        ? { captionFrom: p.captionFrom, captionTo: p.captionTo }
        : {}),
    }));
  fs.writeFileSync(backupPath, JSON.stringify({ ...backup, pairs: fullPairs }, null, 2));

  return { applied: true, pairs: fullPairs, backupPath };
}

/** Undo the last rename. */
function undoRename(mainDir, expectedMainDir) {
  ensureDirs(mainDir);
  const backupPath = path.join(mainDir, BACKUP_FILE);
  if (!fs.existsSync(backupPath)) throw new Error('No backup found — nothing to undo.');
  const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
  if (expectedMainDir && backup.mainDir && path.resolve(backup.mainDir) !== path.resolve(expectedMainDir)) {
    throw new Error('Backup belongs to a different folder.');
  }

  const images = backup.pairs
    .filter((p) => p.imageTo !== p.imageFrom)
    .map((p) => ({ from: p.imageTo, to: p.imageFrom }));
  const captions = backup.pairs
    .filter((p) => p.captionFrom && p.captionTo && p.captionFrom !== p.captionTo)
    .map((p) => ({ from: p.captionTo, to: p.captionFrom }));

  twoPhaseRename(imagesDir(mainDir), images);
  twoPhaseRename(captionsDir(mainDir), captions);

  fs.rmSync(backupPath, { force: true });
  return { undone: true, count: backup.pairs.length, pairs: backup.pairs };
}

function captionPath(mainDir, captionFilename) {
  const base = path.basename(captionFilename);
  if (base !== captionFilename) throw new Error(`Invalid caption file name: ${captionFilename}`);
  if (!isCaptionFile(base)) throw new Error(`Not a caption file: ${captionFilename}`);
  return path.join(captionsDir(mainDir), base);
}

const STARTER_TEMPLATE = (imageFilename) => `<p>Caption for ${imageFilename}</p>\n`;

function createCaption(mainDir, imageFilename) {
  ensureDirs(mainDir);
  const base = fileStem(path.basename(imageFilename));
  if (!base) throw new Error('Invalid image file name');
  const target = path.join(captionsDir(mainDir), `${base}${CAPTION_EXT}`);
  if (fs.existsSync(target)) throw new Error(`Caption already exists: ${base}${CAPTION_EXT}`);
  fs.writeFileSync(target, STARTER_TEMPLATE(imageFilename));
  return base + CAPTION_EXT;
}

function readCaption(mainDir, captionFilename) {
  const target = captionPath(mainDir, captionFilename);
  if (!fs.existsSync(target)) throw new Error(`Caption not found: ${captionFilename}`);
  return fs.readFileSync(target, 'utf8');
}

function saveCaption(mainDir, captionFilename, content) {
  const target = captionPath(mainDir, captionFilename);
  fs.writeFileSync(target, content ?? '', 'utf8');
  return captionFilename;
}

function deleteCaption(mainDir, captionFilename) {
  const target = captionPath(mainDir, captionFilename);
  if (!fs.existsSync(target)) throw new Error(`Caption not found: ${captionFilename}`);
  fs.rmSync(target);
  return captionFilename;
}

module.exports = {
  IMAGE_EXTS,
  CAPTION_EXT,
  IMAGES_DIR,
  CAPTIONS_DIR,
  BACKUP_FILE,
  imagesDir,
  captionsDir,
  fileStem,
  isImageFile,
  isCaptionFile,
  ensureDirs,
  scan,
  orderValidation,
  planRename,
  executeRename,
  undoRename,
  twoPhaseRename,
  createCaption,
  readCaption,
  saveCaption,
  deleteCaption,
};
