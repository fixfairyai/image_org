# Image & Caption Organizer

A small desktop app for managing a folder of images and their matching HTML-caption text files.

Designed for photo/post-processing pipelines where each image has a matching
caption: a plain-text file (`.txt`) whose base name is the same as the image
file — `01.jpg` ↔ `01.txt`. The caption content is an HTML snippet.

## What it does

- **Create** a caption for an image that has none (with a starter template).
- **Edit** a caption (monospace HTML editor with a live, sandboxed preview).
- **Delete** a caption behind an explicit confirmation (images are never touched).
- **Reorder** images by drag-and-drop. Nothing is renamed until you confirm:
  - a summary of every image **and** caption rename is shown first
  - renames happen **two-phase** (temp names, then final names) so a collision
    mid-rename can't strand files
  - final names are zero-padded by position: `01.jpg`, `02.png`, … and matching
    `01.txt`, `02.txt`, … captions
  - a backup file is written so an **Undo** restores the original names
- Flags **orphan captions** (no matching image — untouched, never deleted) and
  images missing captions.

## Folder layout

The app points at one main folder that looks like:

```
MyFolder/
  Images/      # image files (jpg, png, gif, webp, bmp, tif)
  Captions/    # .txt files containing HTML snippets
```

The app creates both subfolders if they are missing. Anything else found in
those folders is flagged and left untouched.

## Run it

```sh
npm install   # first run only (downloads Electron)
npm start     # launch the app
```

Open the app, choose the main folder, then drag images into the order you want
and click **Rename to order**. A confirmation summary appears before anything
is renamed; **Undo rename** reverts to the original names.

## Test it

```sh
npm test
```

Runs the pure-Node core (`lib/organizer.js`) against a temporary folder:
scan → create → edit → plan → execute rename (collision-safe) → undo, plus
invalid-order validation and caption deletion.

## Architecture

- `lib/organizer.js` — pure Node logic: scan, plan, execute, undo, captions.
  No Electron imports; fully unit-tested.
- `main.js` — Electron main: native window, folder picker, a custom
  `app-media://` protocol serving image thumbnails (path-traversal safe),
  IPC handlers.
- `preload.js` — narrow `window.api` bridge (contextIsolation on, sandboxed).
- `index.html` / `styles.css` / `renderer.js` — the UI.
- `test/run.js` — headless tests.
- `main.js` fails loudly on errors rather than silently guessing.

## Notes / v1 non-goals

- Only captions are created/edited/deleted — images are read-only.
- Adding/moving/deleting images is not supported.
- One main folder per session; switch it with the folder picker.
- Caption files are `.txt`. Any other file in either subfolder is flagged and left alone.
