'use strict';

/**
 * renderer.js — UI logic for the Image & Caption Organizer.
 * Talks to the main process exclusively through window.api (preload bridge).
 */

const bridge = window.api;

const state = {
  folder: null,
  scan: null,        // latest scan result from main
  order: [],         // image filenames in current display order
  selected: null,    // image filename currently selected
  editorToken: 0,    // stale-guard for async editor loads
  draggedFilename: null,
  modalResolver: null,  // resolve fn for the open modal
  tab: 'preview',    // 'preview' | 'raw'
  mediaVersion: 0,   // bumped on refresh so renamed images bypass the cache
};

/* ---------- tiny helpers ---------- */

const $ = (id) => document.getElementById(String(id).replace(/^#/, ''));

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function fileStem(filename) {
  const dot = filename.lastIndexOf('.');
  return dot > 0 ? filename.slice(0, dot) : filename;
}

// A filename can point at different bytes after a rename (e.g. 02.jpg is
// replaced by the image that used to be 03.jpg). Cache-bust the media URL so
// the grid never shows the thumbnail that was cached for the old file.
function mediaUrl(filename) {
  return `app-media://images/${encodeURIComponent(filename)}?v=${state.mediaVersion}`;
}

function currentCaptionFilename() {
  const info = state.scan?.images?.find((i) => i.filename === state.selected);
  if (!info) return null;
  return info.hasCaption ? info.captionFilename : `${fileStem(info.filename)}.txt`;
}

/* ---------- toasts ---------- */

function toast(message, kind = 'info', ms = 4200) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  $('#toasts').appendChild(el);
  window.setTimeout(() => {
    el.classList.add('out');
    window.setTimeout(() => el.remove(), 320);
  }, ms);
}

/* ---------- folder ---------- */

async function chooseFolder() {
  try {
    const result = await bridge.openFolder();
    if (result.cancelled) return;
    state.folder = result.mainFolder;
    state.selected = null;
    state.order = [];
    await refresh();
  } catch (err) {
    toast(`Folder selection failed: ${err.message}`, 'error');
  }
}

function renderFolder() {
  $('#folderPath').textContent = state.folder || 'No folder selected';
  $('#folderPath').title = state.folder || '';
}

/* ---------- data loading / refresh ---------- */

async function refresh() {
  let scan;
  try {
    scan = await bridge.scan();
  } catch (err) {
    if (err && err.message && err.message.includes('No main folder')) {
      state.folder = null;
      renderFolder();
      renderGrid();
      return;
    }
    toast(`Scan failed: ${err && err.message ? err.message : err}`, 'error');
    return;
  }

  state.scan = scan;
  state.mediaVersion += 1;
  state.order = scan.images.map((i) => i.filename);
  if (!state.order.includes(state.selected)) state.selected = state.order[0] || null;

  renderFolder();
  renderGrid();
  renderEditor();
  syncUndoButton();
}

/* ---------- image grid (tiled view) ---------- */

function currentFileOrder() {
  return state.scan ? state.scan.images.map((i) => i.filename) : [];
}

function orderChanged() {
  return state.order.join('|') !== currentFileOrder().join('|');
}

function renderGrid() {
  const grid = $('#imageList');
  const empty = $('#emptyFolder');
  const footer = $('#listFooter');

  if (!state.folder) {
    empty.classList.remove('hidden');
    $('#emptyTitle').textContent = 'No main folder selected';
    $('#emptySub').innerHTML = 'The app manages a folder containing <strong>Images/</strong> and <strong>Captions/</strong> subfolders.';
    $('#chooseFolderBtn').classList.remove('hidden');
    grid.classList.add('hidden');
    footer.classList.add('hidden');
    return;
  }

  const images = state.scan ? state.scan.images : [];
  if (images.length === 0) {
    empty.classList.remove('hidden');
    $('#emptyTitle').textContent = 'No images found';
    $('#emptySub').innerHTML = `Add image files to the <strong>Images/</strong> subfolder in this folder.<br>Undo is available if a previous rename needs reverting.`;
    $('#chooseFolderBtn').classList.remove('hidden');
    $('#chooseFolderBtn').textContent = 'Choose a different folder…';
    grid.classList.add('hidden');
    footer.classList.add('hidden');
    return;
  }

  empty.classList.add('hidden');
  grid.classList.remove('hidden');
  footer.classList.remove('hidden');
  $('#chooseFolderBtn').classList.add('hidden');

  grid.innerHTML = '';
  state.order.forEach((filename, idx) => {
    const info = state.scan.images.find((i) => i.filename === filename);
    if (!info) return;
    const li = document.createElement('li');
    li.className = 'image-tile' + (filename === state.selected ? ' selected' : '');
    li.draggable = true;
    li.tabIndex = 0;
    li.dataset.filename = filename;
    li.dataset.index = idx;
    li.innerHTML = `
      <div class="thumb-wrap"><img class="thumb" src="${mediaUrl(filename)}" alt="${escapeHtml(filename)}" draggable="false" loading="lazy"></div>
      <div class="tile-index" title="Position ${idx + 1} in the reorder queue">#${idx + 1}</div>
      <div class="tile-meta">
        <div class="tile-name" title="${escapeHtml(filename)}">${escapeHtml(filename)}</div>
        <span class="badge ${info.hasCaption ? 'ok' : 'warn'}">${info.hasCaption ? 'caption ✓' : 'no caption'}</span>
      </div>
      <div class="tile-controls">
        <button class="mini-btn" data-act="up" title="Move earlier" type="button" ${idx === 0 ? 'disabled' : ''}>&#8593;</button>
        <button class="mini-btn" data-act="down" title="Move later" type="button" ${idx === state.order.length - 1 ? 'disabled' : ''}>&#8595;</button>
      </div>
    `;
    li.querySelector('.thumb').addEventListener('error', () => {
      console.error('image failed to load:', filename);
    });
    grid.appendChild(li);
  });

  syncApplyButton();
}

function syncApplyButton() {
  const changed = orderChanged();
  $('#applyRenameBtn').disabled = !changed;
  $('#orderBadge').classList.toggle('hidden', !changed);
  $('#applyHint').textContent = changed ? 'Order changed — click to rename' : '';
}

function syncUndoButton() {
  $('#undoBtn').disabled = !(state.scan && state.scan.backupExists);
}

/* ---------- drag & drop ---------- */

function clearDropIndicators() {
  document.querySelectorAll('.image-tile.drop-target').forEach((c) => c.classList.remove('drop-target'));
}

function clearDraggingState() {
  const dragged = document.querySelector('.image-tile.dragging');
  if (dragged) dragged.classList.remove('dragging');
}

function commitDrop(targetIndex) {
  const from = state.order.indexOf(state.draggedFilename);
  if (from < 0) return;
  const [item] = state.order.splice(from, 1);
  if (targetIndex > from) targetIndex -= 1;
  state.order.splice(Math.max(0, targetIndex), 0, item);
  state.draggedFilename = null;
  clearDropIndicators();
  clearDraggingState();
  renderGrid();
}

// Returns the target index (in the current full order, dragged item included)
// where the dragged tile should be inserted for the given pointer position.
function insertionIndexAt(e) {
  const tiles = Array.from($('#imageList').querySelectorAll('.image-tile'));
  for (const li of tiles) {
    if (li.dataset.filename === state.draggedFilename) continue;
    const r = li.getBoundingClientRect();
    if (e.clientY < r.top) return Number(li.dataset.index);
    if (e.clientY < r.bottom && e.clientX < r.left + r.width / 2) return Number(li.dataset.index);
  }
  return state.order.length;
}

function highlightDropTarget(targetIndex) {
  clearDropIndicators();
  const grid = $('#imageList');
  if (targetIndex >= state.order.length) {
    const tiles = grid.querySelectorAll('.image-tile:not(.dragging)');
    const last = tiles[tiles.length - 1];
    if (last) last.classList.add('drop-target');
    return;
  }
  const tile = grid.querySelector(`.image-tile[data-index="${targetIndex}"]`);
  if (tile && tile.dataset.filename !== state.draggedFilename) tile.classList.add('drop-target');
}

function attachGridEvents() {
  const grid = $('#imageList');

  grid.addEventListener('click', (e) => {
    const btn = e.target.closest('.mini-btn');
    const tile = e.target.closest('.image-tile');
    if (btn && tile) {
      e.stopPropagation();
      const idx = state.order.indexOf(tile.dataset.filename);
      if (btn.dataset.act === 'up' && idx > 0) {
        const tmp = state.order[idx];
        state.order[idx] = state.order[idx - 1];
        state.order[idx - 1] = tmp;
        renderGrid();
      } else if (btn.dataset.act === 'down' && idx < state.order.length - 1) {
        const tmp = state.order[idx];
        state.order[idx] = state.order[idx + 1];
        state.order[idx + 1] = tmp;
        renderGrid();
      }
      return;
    }
    if (tile) selectImage(tile.dataset.filename);
  });

  grid.addEventListener('keydown', (e) => {
    if (e.target.closest('.tile-controls')) return;
    const tile = e.target.closest('.image-tile');
    if (!tile) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      selectImage(tile.dataset.filename);
    }
  });

  grid.addEventListener('dragstart', (e) => {
    const tile = e.target.closest('.image-tile');
    if (!tile) return;
    state.draggedFilename = tile.dataset.filename;
    tile.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', tile.dataset.filename);
  });

  grid.addEventListener('dragover', (e) => {
    if (!state.draggedFilename) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    highlightDropTarget(insertionIndexAt(e));
  });

  grid.addEventListener('dragleave', (e) => {
    if (!grid.contains(e.relatedTarget)) clearDropIndicators();
  });

  grid.addEventListener('drop', (e) => {
    e.preventDefault();
    if (!state.draggedFilename) return;
    commitDrop(insertionIndexAt(e));
  });

  grid.addEventListener('dragend', () => {
    clearDropIndicators();
    clearDraggingState();
    state.draggedFilename = null;
  });
}

/* ---------- editor ---------- */

function selectImage(filename) {
  if (state.selected === filename) return;
  state.selected = filename;
  renderGrid();
  renderEditor();
}

async function renderEditor() {
  const token = ++state.editorToken;
  const imageFilename = state.selected;
  const info = imageFilename && state.scan?.images?.find((i) => i.filename === imageFilename);

  const title = $('#editorTitle');
  const subtitle = $('#editorSubtitle');
  const badge = $('#editorBadge');
  const footer = $('#editorFooter');
  const createBtn = $('#createBtn');
  const deleteBtn = $('#deleteBtn');

  if (!info) {
    title.textContent = 'No image selected';
    subtitle.textContent = 'Select an image to edit its caption';
    badge.textContent = '';
    badge.className = 'badge';
    $('#editorBody').classList.add('hidden');
    footer.classList.add('hidden');
    $('#imagePreview').classList.add('hidden');
    return;
  }

  const captionFilename = `${fileStem(info.filename)}.txt`;
  title.textContent = info.filename;
  subtitle.textContent = `Captions/${captionFilename}`;
  badge.textContent = info.hasCaption ? 'caption ✓' : 'no caption yet';
  badge.className = 'badge ' + (info.hasCaption ? 'ok' : 'warn');
  $('#editorBody').classList.remove('hidden');
  footer.classList.remove('hidden');

  // large image view at the bottom of the panel
  const previewWrap = $('#imagePreview');
  const previewImg = $('#imagePreviewImg');
  previewWrap.classList.remove('hidden');
  previewImg.src = mediaUrl(info.filename);
  previewImg.alt = info.filename;

  createBtn.classList.toggle('hidden', info.hasCaption);
  deleteBtn.classList.toggle('hidden', !info.hasCaption);
  $('#saveBtn').textContent = info.hasCaption ? 'Save caption' : 'Save & create';

  // load existing caption content (or empty when missing)
  let content = '';
  try {
    const result = await bridge.readCaption(captionFilename);
    if (token === state.editorToken && result.exists) content = result.content;
  } catch { /* treat as missing */ }
  if (token !== state.editorToken) return; // stale

  $('#captionEditor').value = content;
  renderPreview(content);
}

function renderPreview(content) {
  const preview = $('#captionPreview');
  if (!content || !content.trim()) {
    preview.innerHTML = '<div class="preview-empty">Empty caption</div>';
    return;
  }
  let safe = content;
  try {
    if (window.DOMPurify) safe = window.DOMPurify.sanitize(content, { USE_PROFILES: { html: true } });
  } catch { /* fall back to raw */ }
  preview.innerHTML = safe;
}

function setTab(name) {
  state.tab = name;
  $('#tabPreview').classList.toggle('active', name === 'preview');
  $('#tabRaw').classList.toggle('active', name === 'raw');
  $('#captionPreview').classList.toggle('hidden', name !== 'preview');
  $('#captionEditor').classList.toggle('hidden', name !== 'raw');
  if (name === 'preview') renderPreview($('#captionEditor').value);
}

function selectImageFromEditor(value) {
  if (state.tab === 'preview') {
    renderPreview(value);
  }
}

/* ---------- caption actions ---------- */

function currentEditorFilename() {
  return currentCaptionFilename();
}

async function saveCaption() {
  const filename = currentEditorFilename();
  if (!filename) return;
  const content = $('#captionEditor').value;
  $('#saveBtn').disabled = true;
  try {
    await bridge.saveCaption(filename, content);
    toast(`Saved ${filename}`, 'success');
    await refresh();
  } catch (err) {
    toast(`Save failed: ${err.message}`, 'error');
  } finally {
    $('#saveBtn').disabled = false;
  }
}

async function createCaption() {
  if (!state.selected) return;
  $('#createBtn').disabled = true;
  try {
    const result = await bridge.createCaption(state.selected);
    toast(`Created ${result.filename}`, 'success');
    await refresh();
  } catch (err) {
    toast(`Create failed: ${err.message}`, 'error');
  } finally {
    $('#createBtn').disabled = false;
  }
}

async function deleteCaption() {
  const filename = currentEditorFilename();
  if (!filename) return;
  const result = await openModal({
    title: 'Delete caption?',
    bodyHtml: `<p>This will delete <code>${escapeHtml(filename)}</code> from the Captions folder.</p><p class="modal-note">The image itself is never deleted or modified.</p>`,
    confirmLabel: 'Delete caption',
    confirmClass: 'danger',
  });
  if (result !== 'confirm') return;
  try {
    await bridge.deleteCaption(filename);
    toast(`Deleted ${filename}`, 'success');
    await refresh();
  } catch (err) {
    toast(`Delete failed: ${err.message}`, 'error');
  }
}

async function revealFile() {
  if (!state.selected) return;
  try {
    await bridge.reveal('image', state.selected);
  } catch (err) {
    toast(`Reveal failed: ${err.message}`, 'error');
  }
}

/* ---------- rename modal ---------- */

function openModal({ title, bodyHtml, confirmLabel, confirmClass = 'accent' }) {
  return new Promise((resolve) => {
    state.modalResolver = resolve;
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = bodyHtml;
    const apply = $('#modalApply');
    apply.className = `btn ${confirmClass}`;
    apply.textContent = confirmLabel;
    $('#modal').classList.remove('hidden');
  });
}

function closeModal(result) {
  $('#modal').classList.add('hidden');
  if (state.modalResolver) {
    state.modalResolver(result);
    state.modalResolver = null;
  }
}

function buildRenameModal(plan) {
  const rows = [];
  for (const r of plan.imageRenames) {
    rows.push(`<div class="rename-row"><span class="old">${escapeHtml(r.from)}</span><span class="arrow">&rarr;</span><span class="new">${escapeHtml(r.to)}</span></div>`);
    if (r.captionFrom && r.captionFrom !== r.captionTo) {
      rows.push(`<div class="rename-row caption"><span class="old">${escapeHtml(r.captionFrom)}</span><span class="arrow">&rarr;</span><span class="new">${escapeHtml(r.captionTo)}</span></div>`);
    }
  }
  const imageCount = plan.imageRenames.length;
  const captionCount = plan.captionRenames.length;

  const warnings = [];
  if (plan.orphans.length) {
    warnings.push(`<li><strong>Orphan captions</strong> (no matching image) will be left untouched: ${plan.orphans.map((o) => `<code>${escapeHtml(o.filename)}</code>`).join(', ')}</li>`);
  }
  if (plan.missingCaptions.length) {
    warnings.push(`<li><strong>Missing captions</strong> for: ${plan.missingCaptions.map((f) => `<code>${escapeHtml(f)}</code>`).join(', ')}</li>`);
  }
  if (plan.otherImageFiles.length) {
    warnings.push(`<li>Skipped non-image file(s): ${plan.otherImageFiles.map((f) => `<code>${escapeHtml(f)}</code>`).join(', ')}</li>`);
  }

  const warningHtml = warnings.length
    ? `<div class="modal-note"><ul>${warnings.join('')}</ul></div>`
    : '';

  return `<p class="modal-note ok" style="color:#3fd48f">Rename ${imageCount} image${imageCount === 1 ? '' : 's'}${captionCount ? ` and ${captionCount} caption${captionCount === 1 ? '' : 's'}` : ''}:</p>
    <div class="rename-rows">${rows.join('')}</div>
    ${warningHtml}`;
}

async function confirmRename() {
  const btn = $('#applyRenameBtn');
  btn.disabled = true;
  try {
    const plan = await bridge.renamePlan(state.order);
    const bodyHtml = buildRenameModal(plan);
    const result = await openModal({
      title: 'Rename to this order?',
      bodyHtml,
      confirmLabel: 'Apply rename',
      confirmClass: 'accent',
    });
    if (result !== 'confirm') {
      syncApplyButton();
      return;
    }
    const res = await bridge.renameApply(state.order);
    if (res.applied) {
      // Keep the selected image pointed at the right file after the rename
      if (state.selected) {
        const pair = (res.pairs || []).find((p) => p.imageFrom === state.selected);
        if (pair && pair.imageTo) state.selected = pair.imageTo;
      }
      toast('Renamed ✅ — new order applied', 'success');
    } else {
      toast('Nothing to rename', 'info');
    }
    await refresh();
  } catch (err) {
    toast(`Rename failed: ${err.message}`, 'error');
    syncApplyButton();
  }
}

async function undoRename() {
  $('#undoBtn').disabled = true;
  try {
    const result = await bridge.renameUndo();
    if (result.undone && state.selected) {
      // Images moved back to their pre-rename names — follow the selected image
      const pair = (result.pairs || []).find((p) => p.imageTo === state.selected);
      if (pair && pair.imageFrom) state.selected = pair.imageFrom;
    }
    toast(`Undo complete — restored ${result.count} file${result.count === 1 ? '' : 's'}`, 'success');
    await refresh();
  } catch (err) {
    toast(`Undo failed: ${err.message}`, 'error');
    syncUndoButton();
  }
}

/* ---------- buttons & wiring ---------- */

function wireEvents() {
  $('#folderBtn').addEventListener('click', chooseFolder);
  $('#chooseFolderBtn').addEventListener('click', chooseFolder);

  $('#applyRenameBtn').addEventListener('click', confirmRename);
  $('#undoBtn').addEventListener('click', undoRename);
  $('#modalCancel').addEventListener('click', () => closeModal('cancel'));
  $('#modalApply').addEventListener('click', () => closeModal('confirm'));
  $('#modal').addEventListener('click', (e) => {
    if (e.target === $('#modal')) closeModal('cancel');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#modal').classList.contains('hidden')) closeModal('cancel');
  });

  $('#tabPreview').addEventListener('click', () => setTab('preview'));
  $('#tabRaw').addEventListener('click', () => setTab('raw'));
  $('#captionEditor').addEventListener('input', (e) => selectImageFromEditor(e.target.value));

  $('#saveBtn').addEventListener('click', saveCaption);
  $('#createBtn').addEventListener('click', createCaption);
  $('#deleteBtn').addEventListener('click', deleteCaption);
  $('#revealBtn').addEventListener('click', revealFile);

  $('#imagePreviewImg').addEventListener('error', () => {
    console.error('image preview failed to load:', $('#imagePreviewImg').alt || '(unknown)');
  });

  attachGridEvents();
}

/* ---------- boot ---------- */

async function init() {
  wireEvents();
  renderFolder();
  try {
    const { mainFolder } = await bridge.getFolder();
    state.folder = mainFolder || null;
  } catch {
    state.folder = null;
  }
  renderFolder();
  if (!state.folder) {
    renderGrid();
    return;
  }
  await refresh();
}

init().catch((err) => {
  console.error('init failed:', err && err.stack ? err.stack : err);
});
