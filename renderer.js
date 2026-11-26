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
      renderList();
      return;
    }
    toast(`Scan failed: ${err && err.message ? err.message : err}`, 'error');
    return;
  }

  state.scan = scan;
  state.order = scan.images.map((i) => i.filename);
  if (!state.order.includes(state.selected)) state.selected = state.order[0] || null;

  renderFolder();
  renderList();
  renderEditor();
  syncUndoButton();
}

/* ---------- image list ---------- */

function currentFileOrder() {
  return state.scan ? state.scan.images.map((i) => i.filename) : [];
}

function orderChanged() {
  return state.order.join('|') !== currentFileOrder().join('|');
}

function renderList() {
  const ul = $('#imageList');
  const empty = $('#emptyFolder');
  const footer = $('#listFooter');

  if (!state.folder) {
    empty.classList.remove('hidden');
    $('#emptyTitle').textContent = 'No main folder selected';
    $('#emptySub').innerHTML = 'The app manages a folder containing <strong>Images/</strong> and <strong>Captions/</strong> subfolders.';
    $('#chooseFolderBtn').classList.remove('hidden');
    ul.classList.add('hidden');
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
    ul.classList.add('hidden');
    footer.classList.add('hidden');
    return;
  }

  empty.classList.add('hidden');
  ul.classList.remove('hidden');
  footer.classList.remove('hidden');
  $('#chooseFolderBtn').classList.add('hidden');

  ul.innerHTML = '';
  state.order.forEach((filename, idx) => {
    const info = state.scan.images.find((i) => i.filename === filename);
    if (!info) return;
    const li = document.createElement('li');
    li.className = 'image-card' + (filename === state.selected ? ' selected' : '');
    li.draggable = true;
    li.tabIndex = 0;
    li.dataset.filename = filename;
    li.dataset.index = idx;
    li.innerHTML = `
      <div class="thumb-wrap"><img class="thumb" src="app-media://images/${encodeURIComponent(filename)}" alt="${escapeHtml(filename)}" draggable="false" loading="lazy"></div>
      <div class="card-meta">
        <div class="card-name" title="${escapeHtml(filename)}">${escapeHtml(filename)}</div>
        <span class="badge ${info.hasCaption ? 'ok' : 'warn'}">${info.hasCaption ? 'caption ✓' : 'no caption'}</span>
      </div>
      <div class="card-controls">
        <button class="mini-btn" data-act="up" title="Move up" type="button" ${idx === 0 ? 'disabled' : ''}>&#8593;</button>
        <button class="mini-btn" data-act="down" title="Move down" type="button" ${idx === state.order.length - 1 ? 'disabled' : ''}>&#8595;</button>
      </div>
    `;
    li.querySelector('.thumb').addEventListener('error', () => {
      console.error('image failed to load:', filename);
    });
    ul.appendChild(li);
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
  document.querySelectorAll('.image-card.drop-before, .image-card.drop-after').forEach((c) => {
    c.classList.remove('drop-before', 'drop-after');
  });
}

function clearDraggingState() {
  const dragged = document.querySelector('.image-card.dragging');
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
  renderList();
}

function attachListEvents() {
  const ul = $('#imageList');

  ul.addEventListener('click', (e) => {
    const btn = e.target.closest('.mini-btn');
    const card = e.target.closest('.image-card');
    if (btn && card) {
      e.stopPropagation();
      const idx = state.order.indexOf(card.dataset.filename);
      if (btn.dataset.act === 'up' && idx > 0) {
        const tmp = state.order[idx];
        state.order[idx] = state.order[idx - 1];
        state.order[idx - 1] = tmp;
        renderList();
      } else if (btn.dataset.act === 'down' && idx < state.order.length - 1) {
        const tmp = state.order[idx];
        state.order[idx] = state.order[idx + 1];
        state.order[idx + 1] = tmp;
        renderList();
      }
      return;
    }
    if (card) selectImage(card.dataset.filename);
  });

  ul.addEventListener('keydown', (e) => {
    const card = e.target.closest('.image-card');
    if (!card) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      selectImage(card.dataset.filename);
    }
  });

  ul.addEventListener('dragstart', (e) => {
    const card = e.target.closest('.image-card');
    if (!card) return;
    state.draggedFilename = card.dataset.filename;
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', card.dataset.filename);
  });

  ul.addEventListener('dragover', (e) => {
    if (!state.draggedFilename) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearDropIndicators();
    const card = e.target.closest('.image-card');
    if (card) {
      const rect = card.getBoundingClientRect();
      card.classList.add(e.clientY < rect.top + rect.height / 2 ? 'drop-before' : 'drop-after');
    } else {
      const last = ul.querySelector('.image-card:last-child');
      if (last) last.classList.add('drop-after');
    }
  });

  ul.addEventListener('dragleave', (e) => {
    if (!ul.contains(e.relatedTarget)) clearDropIndicators();
  });

  ul.addEventListener('drop', (e) => {
    e.preventDefault();
    if (!state.draggedFilename) return;
    const card = e.target.closest('.image-card');
    let targetIndex;
    if (card) {
      const rect = card.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      targetIndex = before ? Number(card.dataset.index) : Number(card.dataset.index) + 1;
    } else {
      targetIndex = state.order.length;
    }
    commitDrop(targetIndex);
  });

  ul.addEventListener('dragend', () => {
    clearDropIndicators();
    clearDraggingState();
    state.draggedFilename = null;
  });
}

/* ---------- editor ---------- */

function selectImage(filename) {
  if (state.selected === filename) return;
  state.selected = filename;
  renderList();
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
    return;
  }

  const captionFilename = `${fileStem(info.filename)}.txt`;
  title.textContent = info.filename;
  subtitle.textContent = `Captions/${captionFilename}`;
  badge.textContent = info.hasCaption ? 'caption ✓' : 'no caption yet';
  badge.className = 'badge ' + (info.hasCaption ? 'ok' : 'warn');
  $('#editorBody').classList.remove('hidden');
  footer.classList.remove('hidden');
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
  const iframe = $('#captionPreview');
  if (!content || !content.trim()) {
    iframe.srcdoc = '<!doctype html><body style="font-family:inherit;color:#8b98a8;text-align:center;padding:48px 16px;">Empty caption</body>';
    return;
  }
  let safe = content;
  try {
    if (window.DOMPurify) safe = window.DOMPurify.sanitize(content, { USE_PROFILES: { html: true } });
  } catch { /* fall back to raw */ }
  iframe.srcdoc = `<!doctype html><html><head><style>
    body { margin: 0; padding: 12px; color: #2a3340; background: #ffffff; font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    img { max-width: 100%; }
    table { border-collapse: collapse; } th, td { border: 1px solid #ddd; padding: 4px 8px; }
    pre, code { font-family: "SF Mono", ui-monospace, Menlo, Consolas, monospace; }
  </style></head><body>${safe}</body></html>`;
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

  attachListEvents();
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
    renderList();
    return;
  }
  await refresh();
}

init().catch((err) => {
  console.error('init failed:', err && err.stack ? err.stack : err);
});
