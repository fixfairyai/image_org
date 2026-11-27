# Image & Caption Organizer — Design

A small desktop app for managing a "main folder" that holds images in one subfolder
and matching HTML-caption text files in a second subfolder.

## The folder it manages

```
MainFolder/
  Images/      # 01.jpg, 02.png, 03.webp, ...  (image files)
  Captions/    # 01.txt, 02.txt, 03.txt, ...   (HTML caption snippets)
```

**Rules**
- Caption file **base name** == image file **base name** (`01.jpg` ↔ `01.txt`).
- Caption files are plain text files; their content is an HTML snippet.
  Default caption extension: `.txt`.
- Only images in `Images/` and `.txt` caption files in `Captions/` are managed.
  Anything else found there is *flagged*, never silently touched.
- The app never deletes or modifies images.

## Core features

1. **Create** — pick an image that has no caption → tool creates `<same-name>.txt`
   in `Captions/` with a starter template.
2. **Edit** — select an image → right panel shows its caption text (monospace editor)
   and a live HTML preview (sandboxed iframe, no scripts). Save writes the file.
3. **Delete** — delete a caption behind an explicit confirmation dialog. Images are
   never touched.
4. **Reorder** — drag thumbnail tiles in the left panel (a tiled grid) into the
   desired order (drop-target highlight + earlier/later buttons for accessibility).
   Nothing is renamed until the user confirms.

### Renaming

- After reorder, **"Rename to order"** opens a summary modal showing every
  `old → new` rename (images **and** their captions), plus warnings for orphans
  (captions with no image) and images missing captions.
- Clicking **Apply** performs the rename.
- Rename is **two-phase**: all files are renamed to unique temp names first, then
  to final names — a collision mid-rename can never strand a file.
- Final numbering: zero-padded `01.<ext>`, `02.<ext>`, ... (pad ≥ 2 digits).
- A **backup file** (`.organizer-backup.json` in the main folder) records the
  original → final mapping. **Undo last rename** restores the original names
  from that backup.

## Safety model

- Only captions are created/edited/deleted. Images are read-only.
- Rename requires an explicit confirmation with the full change summary.
- Rename runs two-phase and leaves no half-renamed state on failure
  (temp names are cleaned up or reported).
- A backup file + undo button make renames reversible.
- Errors are surfaced as toasts/messages in the UI, never silent.

## Architecture

- `lib/organizer.js` — pure Node logic (no Electron imports): scan, plan, execute,
  undo, captions create/edit/delete. Unit-testable in plain Node.
- `main.js` — Electron main process: native window, native folder picker, a custom
  `app-media://` protocol that safely serves image files from `Images/`
  (path-traversal protected), IPC handlers.
- `preload.js` — narrow `window.api` bridge (contextIsolation on, nodeIntegration off).
- `index.html / styles.css / renderer.js` — the UI:
  - Left: image-tile grid (thumbnails, position badge #1…, filename, caption-status
    badge) with drag & drop reorder.
  - Right: caption editor (textarea + sandboxed live preview) with
    Save / Create / Delete / Reveal-in-Finder actions, then the selected image in a
    larger view below the actions.
  - Top bar: current main folder + change-folder button, undo-rename button.
- `test/` — headless test: builds a temp main folder and verifies
  scan → create → edit → delete → reorder → undo.

## Non-goals (v1)

- Adding/moving/deleting images.
- Batch editing captions.
- Multiple managed folders open in one session (one main folder per session,
  switchable via the folder picker).
- Caption extension other than `.txt`.
