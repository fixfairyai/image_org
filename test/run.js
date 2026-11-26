'use strict';

/**
 * test/run.js — headless test of the pure Node core (lib/organizer.js).
 *
 * Builds a temporary main folder, performs the full lifecycle:
 * scan -> create -> edit -> plan -> execute rename -> undo -> delete,
 * plus collision-safety and validation errors.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const organizer = require('../lib/organizer');

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAihW8AAAABJRU5ErkJggg==',
  'base64'
);

let failures = 0;
let passes = 0;

function assert(condition, message) {
  if (condition) {
    passes += 1;
  } else {
    failures += 1;
    console.error(`  FAIL: ${message}`);
  }
}

function assertFileExists(filePath, label) {
  assert(fs.existsSync(filePath), `${label}: expected file to exist: ${filePath}`);
}

function assertFileMissing(filePath, label) {
  assert(!fs.existsSync(filePath), `${label}: expected file to be missing: ${filePath}`);
}

function freshMainDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oca-test-'));
  const main = path.join(root, 'main');
  fs.mkdirSync(main, { recursive: true });
  return { root, main };
}

function writeImage(main, name, bytes) {
  organizer.ensureDirs(main);
  fs.writeFileSync(path.join(organizer.imagesDir(main), name), bytes || PNG_BYTES);
}

function writeCaption(main, name, content) {
  organizer.ensureDirs(main);
  fs.writeFileSync(path.join(organizer.captionsDir(main), name), content, 'utf8');
}

function flushScan(scan) {
  return {
    images: scan.images.map((i) => i.filename),
    orphans: scan.orphans.map((o) => o.filename),
    missing: scan.missingCaptions,
    hasBackup: scan.backupExists,
  };
}

/* ---------------- tests ---------------- */

function testEmptyFolder() {
  const { main } = freshMainDir();
  const scan = organizer.scan(main);
  assert(scan.images.length === 0, 'empty folder: no images');
  assert(scan.captions.length === 0, 'empty folder: no captions');
  assert(scan.images.length === 0 && scan.captions.length === 0, 'empty folder: no missing captions');
  assert(fs.existsSync(organizer.imagesDir(main)), 'empty folder: Images dir created');
  assert(fs.existsSync(organizer.captionsDir(main)), 'empty folder: Captions dir created');
  console.log('  ok: empty folder');
}

function testScanLifecycle() {
  const { root, main } = freshMainDir();
  // write images in shuffled order; ensure sorted naming after creation
  writeImage(main, '03.png');
  writeImage(main, '01.jpg');
  writeImage(main, '02.gif');
  writeImage(main, '04.png');
  writeCaption(main, '03.txt', '<p>cap3</p>');
  writeCaption(main, '01.txt', '<p>cap1</p>');

  let scan = organizer.scan(main);
  assert(JSON.stringify(scan.images.map((i) => i.filename)) === JSON.stringify(['01.jpg', '02.gif', '03.png', '04.png']), 'scan: images sorted by filename');
  assert(scan.missingCaptions.length === 2, `scan: 2 missing captions (02.gif, 04.png): ${scan.missingCaptions}`);
  assert(scan.captions.length === 2, 'scan: 2 captions found');
  assert(scan.orphans.length === 0, 'scan: no orphans yet');

  // create caption for one image
  const created = organizer.createCaption(main, '02.gif');
  assert(created === '02.txt', 'createCaption: creates 02.txt');
  assertFileExists(path.join(organizer.captionsDir(main), '02.txt'), 'createCaption: file written');
  scan = organizer.scan(main);
  assert(scan.missingCaptions.length === 1, 'scan: only 04.png missing after create');

  // orphan caption
  writeCaption(main, '99.txt', '<p>orphan</p>');
  scan = organizer.scan(main);
  assert(scan.orphans.length === 1 && scan.orphans[0].filename === '99.txt', 'scan: detects orphan caption 99.txt');

  // edit caption
  organizer.saveCaption(main, '01.txt', '<p>EDITED</p>');
  assert(organizer.readCaption(main, '01.txt') === '<p>EDITED</p>', 'saveCaption/readCaption: round-trip content');

  console.log('  ok: scan + create + orphan + edit');
  fs.rmSync(root, { recursive: true, force: true });
}

function testRenamePlanAndExecution() {
  const { root, main } = freshMainDir();
  writeImage(main, '01.jpg', Buffer.from('jpg1-bytes'));
  writeImage(main, '02.jpg', Buffer.from('jpg2-bytes'));
  writeImage(main, '03.png', Buffer.from('png3-bytes'));
  writeCaption(main, '01.txt', '<p>cap1</p>');
  writeCaption(main, '02.txt', '<p>cap2</p>');
  writeCaption(main, '03.txt', '<p>cap3</p>');

  const desiredOrder = ['03.png', '01.jpg', '02.jpg'];
  const plan = organizer.planRename(main, desiredOrder);
  assert(plan.hasChanges, 'plan: changes detected');
  assert(plan.imageRenames.length === 3, `plan: 3 image renames: ${JSON.stringify(plan.imageRenames)}`);
  const byFrom = Object.fromEntries(plan.imageRenames.map((r) => [r.from, r.to]));
  assert(byFrom['03.png'] === '01.png', `plan: 03.png -> 01.png: ${byFrom['03.png']}`);
  assert(byFrom['01.jpg'] === '02.jpg', `plan: 01.jpg -> 02.jpg: ${byFrom['01.jpg']}`);
  assert(byFrom['02.jpg'] === '03.jpg', `plan: 02.jpg -> 03.jpg: ${byFrom['02.jpg']}`);
  const capByFrom = Object.fromEntries(plan.captionRenames.map((r) => [r.from, r.to]));
  assert(capByFrom['03.txt'] === '01.txt', `plan: 03.txt -> 01.txt: ${capByFrom['03.txt']}`);
  assert(capByFrom['01.txt'] === '02.txt', `plan: 01.txt -> 02.txt: ${capByFrom['01.txt']}`);
  assert(capByFrom['02.txt'] === '03.txt', `plan: 02.txt -> 03.txt: ${capByFrom['02.txt']}`);

  // execute rename — collisions here are covered by two-phase rename
  const result = organizer.executeRename(main, desiredOrder);
  assert(result.applied, 'executeRename: applied');

  assertFileExists(path.join(organizer.imagesDir(main), '01.png'), 'final: 01.png');
  assertFileExists(path.join(organizer.imagesDir(main), '02.jpg'), 'final: 02.jpg');
  assertFileExists(path.join(organizer.imagesDir(main), '03.jpg'), 'final: 03.jpg');
  assertFileMissing(path.join(organizer.imagesDir(main), '01.jpg'), 'old: 01.jpg gone');
  assertFileMissing(path.join(organizer.imagesDir(main), '03.png'), 'old: 03.png gone');
  // old 02.jpg moved to 03.jpg; final 02.jpg holds old 01.jpg bytes

  // old 01.jpg landed at 02.jpg; old 02.jpg landed at 03.jpg; old 03.png landed at 01.png
  const final02 = fs.readFileSync(path.join(organizer.imagesDir(main), '02.jpg'));
  const final03 = fs.readFileSync(path.join(organizer.imagesDir(main), '03.jpg'));
  const final01 = fs.readFileSync(path.join(organizer.imagesDir(main), '01.png'));
  assert(final02.equals(Buffer.from('jpg1-bytes')), 'content follows rename: 02.jpg holds old 01.jpg bytes');
  assert(final03.equals(Buffer.from('jpg2-bytes')), 'content follows rename: 03.jpg holds old 02.jpg bytes');
  assert(final01.equals(Buffer.from('png3-bytes')), 'content follows rename: 01.png holds old 03.png bytes');

  assertFileExists(path.join(organizer.captionsDir(main), '01.txt'), 'final: caption 01.txt');
  assertFileExists(path.join(organizer.captionsDir(main), '02.txt'), 'final: caption 02.txt');
  assertFileExists(path.join(organizer.captionsDir(main), '03.txt'), 'final: caption 03.txt');
  assert(fs.readFileSync(path.join(organizer.captionsDir(main), '01.txt'), 'utf8') === '<p>cap3</p>',
    'caption 01.txt holds old 03.txt content');
  assertFileExists(path.join(main, organizer.BACKUP_FILE), 'backup file written');

  // undo
  const undone = organizer.undoRename(main, main);
  assert(undone.undone, 'undo: applied');
  assertFileExists(path.join(organizer.imagesDir(main), '01.jpg'), 'undo: 01.jpg restored');
  assertFileExists(path.join(organizer.imagesDir(main), '02.jpg'), 'undo: 02.jpg restored');
  assertFileExists(path.join(organizer.imagesDir(main), '03.png'), 'undo: 03.png restored');
  assertFileMissing(path.join(main, organizer.BACKUP_FILE), 'undo: backup removed');
  assertFileExists(path.join(organizer.captionsDir(main), '01.txt'), 'undo: caption 01.txt restored');
  assert(fs.readFileSync(path.join(organizer.captionsDir(main), '01.txt'), 'utf8') === '<p>cap1</p>',
    'undo: caption 01.txt holds original cap1 content');

  // rename again with same order → no changes
  const scan = organizer.scan(main);
  const shouldNoop = organizer.executeRename(main, scan.images.map((i) => i.filename));
  assert(!shouldNoop.applied, 'executeRename: no-op when order already matches');

  console.log('  ok: rename plan/execution/collision-safety/undo');
  fs.rmSync(root, { recursive: true, force: true });
}

function testValidationErrors() {
  const { root, main } = freshMainDir();
  writeImage(main, '01.jpg');
  writeImage(main, '02.jpg');

  // duplicate in order
  let threw = false;
  try { organizer.planRename(main, ['01.jpg', '01.jpg']); } catch { threw = true; }
  assert(threw, 'validation: duplicate filename in order throws');

  // wrong length
  threw = false;
  try { organizer.planRename(main, ['01.jpg']); } catch { threw = true; }
  assert(threw, 'validation: incomplete order throws');

  // unknown filename
  threw = false;
  try { organizer.planRename(main, ['nope.jpg', '01.jpg']); } catch { threw = true; }
  assert(threw, 'validation: unknown image in order throws');

  console.log('  ok: validation errors');
  fs.rmSync(root, { recursive: true, force: true });
}

function testDeleteCaption() {
  const { root, main } = freshMainDir();
  writeImage(main, '01.jpg');
  writeCaption(main, '01.txt', '<p>cap1</p>');

  organizer.deleteCaption(main, '01.txt');
  assertFileMissing(path.join(organizer.captionsDir(main), '01.txt'), 'delete: caption removed');

  let threw = false;
  try { organizer.deleteCaption(main, '01.txt'); } catch { threw = true; }
  assert(threw, 'delete: deleting nonexistent caption throws');

  assertFileExists(path.join(organizer.imagesDir(main), '01.jpg'), 'delete: image untouched');

  // path traversal protection
  threw = false;
  try { organizer.deleteCaption(main, '../evil.txt'); } catch { threw = true; }
  assert(threw, 'delete: path traversal rejected');

  console.log('  ok: caption delete');
  fs.rmSync(root, { recursive: true, force: true });
}

/* ---------------- run ---------------- */

testEmptyFolder();
testScanLifecycle();
testRenamePlanAndExecution();
testValidationErrors();
testDeleteCaption();

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
