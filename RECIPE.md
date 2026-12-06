# File Explorer

A Git-aware file explorer docked on the right of the terminals: the focused terminal's repository as a tree with colored file-type icons, Git status on every row, a Changes view, fuzzy and text search, and a preview of code, Markdown, pictures, diffs and history below the tree.

![File Explorer](preview.png)

## What you see

A 340 px block (240–900, resizable) to the right of the terminals, inside the row that holds them (`work-body`), under the tab bar and above the status bar. Its card: `background`, 1 px `border`, 10 px corners, 13 px text in the UI font.

- **Header, 40 px**: Git's mark in `#f05032` (a folder glyph outside a repository), the folder's name in semibold, a branch pill (`raised`, 10 px radius, 11 px `muted` text, branch glyph, `↑n` in ansi2, `↓n` in ansi3), then icon buttons: New file, New folder, Collapse all, Refresh (spins in `accent` while loading). A pin button shows when pinned.
- **View bar, 34 px**: segmented **Files** / **Changes n** (selected: `selected` background, `accent` glyph); on the right toggles for dotfiles (eye), Git-ignored files, Reveal (locate), Preview (panel), and **⋯**.
- **Search, 28 px field**: search glyph, input ("Go to file… ( / )"), a **Name** / **Text** switch.
- **Tree**: 24 px rows, 14 px indent per level, chevron, a 16 px icon, the name colored by Git state (M ansi3, A and untracked ansi2, D and conflicts ansi1, R ansi4; ignored `dim`; deleted struck through and italic), then at the right a staged dot (5 px, ansi2) and the state letter (M, A, U, R, D, !), or for folders the number of changes inside and a 6 px dot in the weightiest state's color. Renames show `← old-name` in `dim`.
- **Preview** (when a file is selected): a 5 px drag line, a 28 px title (icon, name in its state color, folder in `dim`), tabs **Preview · Changes +a −d · History · Info** (inactive tabs show only their glyph below 430 px), and the body.
- **Footer, 26 px**: Clean, or `n changed`, `n staged`, `n new`, `n conflicts` with colored dots; messages from actions replace it for a few seconds (errors in ansi1).

Icons: Herdr's own Simple Icons (`icons/<name>.svg`) tinted in brand colors for tools and languages (Python `#3776ab`, Go `#00add8`, Rust `#dea584`, Docker `#2496ed`, npm `#cb3837`, Git `#f05032`…); 16 px colored badges with white or dark letters (TS `#3178c6`, JS `#f7df1e`, `{}` JSON `#cbcb41`, M↓ Markdown `#519aba`…); Lucide glyphs for kinds (image, archive, lock, key, database, sheet, font, film, music, cpu); folders tinted by name (src `#42a5f5`, tests `#66bb6a`, docs `#26a69a`, assets `#ab47bc`, scripts `#ffca28`, dist/build `#8d6e63`, node_modules `#689f38`, others `#90a4ae`), open folders with the open glyph.

## How it behaves

- It shows the focused terminal's repository from its top folder (Git's paths), or the terminal's folder outside one; moving within that folder changes nothing; switching to another repository remembers open folders and the selection per repository (40 kept). Pinning (⋯ → Pin, or Open folder…) keeps it on one folder. A block or pane given `props: { root, on? }` stays on that folder.
- Click a folder to open or close it; click a file to preview it; double-click a file to open it in a pane beside the terminals (`pane.split` with this mod as a viewer). Right-click opens the menu as a pointer popup (264 px wide, grouped, destructive items in ansi1). Rows drag their path onto terminals; files dropped on a folder are copied into it (never replacing).
- The menu's dialogs (new, rename, delete, discard) are this mod opened as a 440 px dialog; they act, then send a shared signal (`file-explorer.signal`: `{ seq, root, on, refresh?, select?, tab?, message?, level?, view?, query?, mode?, pin?, collapse? }`) that the explorer showing that root acts on.
- Keys while the tree has focus: arrows, Enter, Ctrl+Enter, Space, `/`, Ctrl+P, Ctrl+Shift+F, N, Shift+N, F2, Delete, Ctrl+C, Alt+C, S, G, `.`, I, L, R, F5, Shift+F10, Escape.
- Updates: `watchFolder` on the root (local), events batched for 350 ms, only the folders that changed reloaded; `git status` again on changes outside ignored paths, on `.git/HEAD`, index or refs changes, and every 15 s (10 s for remote roots, which are polled), backing off to six times a slow status's duration. A load that has not finished after 15 s starts over.

## Built from

- Layout: one block `{ "id": "file-explorer", "type": "block", "size": { "px": 340 }, "min": 240, "max": 900, "content": { "mod": "file-explorer" } }` as the last child of `work-body` (`scripts/setup.mjs dock` puts it there; Herdr's auto-dock of `"place": "right"` would put it at the window's edge with a random id, so `mod.json` says `"place": "none"`). `keys.json`: `"ctrl-shift-j": "mod.open:file-explorer"`.
- Independence: the explorer needs no other layout or mod. `mod.open` (the palette entry and the key) opens a copy as an overlay (`props().overlay`, no role), the docker (`docker.js`): it toggles the explorer block when the shown layout has one; otherwise it docks one into a personal layout with `layout.set`, or, on Herdr's read-only `main`/`terminals`/`win98`, writes `layouts/<name>-explorer.json` docked and switches to it (with a notice); then it closes itself (`overlay` 1×1 in `mod.json`). The placement (`dock.js`) is pure and shared with `scripts/setup.mjs`. So a layout installed before or after it (grouped-spaces) gets it on the first toggle, with its sidebar untouched; the two meet only through the focused terminal.
- `mod.json`: `focusable`, palette entries for `mod.open {name: "file-explorer"}` (Show or hide, docking it where missing) and the mod's commands `reveal`, `search`, `grep`, `changes` (`nextCommand()`).
- `main.js` picks a role from `props().role`: the explorer (`explorer.js`), `menu` and `dialog` (`overlays.js`), `viewer` (`viewer.js`). `preview.js` draws the preview for the explorer and the viewer; `model.js` is pure (Git porcelain v2 parsing, roll-ups, rows, fuzzy search, icons, image sizes, web links) and is what `node --test` covers; `platform.js` is every program it runs.
- Programs: `git` (`status --porcelain=v2 --branch -z --untracked-files=all --ignored=matching`, `ls-files`, `grep`, `diff`, `show`, `log --follow`, `add`, `restore`, `rm --cached`, `mv`, `remote`, `rev-parse`; reads pass `--no-optional-locks -c core.fsmonitor=false`), PowerShell on Windows (listing, stat, create, move, copy, Recycle Bin through `Microsoft.VisualBasic.FileIO`, `Invoke-Item`, `explorer.exe /select`), `sh` elsewhere (`mv`, `cp`, `gio trash`/`trash-put`, `open`/`xdg-open`, Finder via `osascript`), `rg` for text search outside Git.
- `herdr`: `spaces`, `panes`, `focused`, `exec`, `readTextFile`, `writeTextFile`, `watchFolder`, `openOverlay`, `closeOverlay`, `shared`/`setShared`, `run` (`pane.split`, `terminal.open`, `terminal.paste`), `pickFolder`, `nextCommand`, `theme`, `settings`, `window`, `appHome`. gpui: `svg`, `image`, `Editor`/`EditorState` (readonly), `TextView.markdown`, `InputState`/`Input`, `v_virtual_list` (diffs), `ScrollHandle`, `drag_paths`, `on_drop`, `on_window_mouse_move` (the preview split).

## Watch out

- `image()` draws only files under the app home: pictures are copied into `.cache/file-explorer/` there (hidden, so the copy reloads no mod) under a name from the path, size and time.
- `fs/promises` cannot read outside the home folder; list and stat through `exec`.
- The script runtime has no `Intl`: natural sorting and number formats are written by hand; `toLocaleString` is not used.
- `cx.spawn` runs its body at once up to the first `await`: anything spawned from `render()` must await before calling `cx.notify()` or doing what notifies.
- Builders that take a value fail at run time as "expected a number, got nil" when called empty (`flex_shrink()`); `scripts/lint-builders.mjs` checks every call against `gpui-kit.d.ts`.
- Virtual list rows cannot have handlers, so the tree is a plain scroll list capped at 5,000 rows; only the diff uses a virtual list.
- The code view's grammars are a fixed set; map other languages to the nearest (see `model.js`).
- Every saved file hot-reloads the mod: the installer copies `main.js` last.

## Done when

- `node --test` passes (model, platform operations run for real, installer round trip), and `herdr-app check` passes.
- In a repository with modified, staged, renamed, deleted, untracked and ignored files, every row shows the right letter, color, dot and folder counts, the branch pill shows ahead/behind, and Changes lists only those paths.
- Selecting a TypeScript file shows colored code; a Markdown file renders; a PNG shows with its pixel size; Changes shows the diff with line numbers; History lists commits and a click shows that commit's change.
- Typing `btn` finds `Button.tsx`; Text search finds a word with its line; Enter reveals it.
- Rename, New, Duplicate, Delete, Stage, Unstage, Discard and Add to .gitignore change the files and the tree follows; nothing is ever overwritten.
- Ctrl+Shift+J hides and shows it; switching terminals follows the repository.
- With only Herdr's own layouts, Ctrl+Shift+J on `main` makes `main-explorer` with the explorer and switches to it; `main` is unchanged. In a layout without the explorer (grouped-spaces installed afterwards), the first Ctrl+Shift+J docks it, keeping that layout's sidebar.
