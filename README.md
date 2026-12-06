# Herdr File Explorer

A Git-aware file explorer for the Herdr desktop app, docked on the right of your terminals. It shows the repository your focused terminal is in, with colored file-type icons, Git status on every file and folder, a Changes view, fuzzy file search, text search, and a preview of code, Markdown, pictures, diffs and history. Right-click any file to open it beside your terminals, rename, duplicate, move it to the Recycle Bin, stage, unstage, discard, ignore it, or open it on GitHub.

![File Explorer on a demo repository](preview.png)

## Install

Tested with Herdr App **0.1.18** on Windows. Herdr mods run as trusted code: this one runs `git`, PowerShell (Windows) or `sh` (elsewhere) to list and change files, and reads files in the folders it shows. It never reaches the network.

Download the `herdr-file-explorer-v*.zip` asset and its checksum from the [latest stable release](https://github.com/kaizen-inc/HerderFileExplorer/releases/latest); the default branch is for development. This is an independent community mod, not part of Herdr; review the files before installing.

Extract the ZIP and, from the extracted folder, in Git Bash on Windows or any shell elsewhere:

```sh
bash install.sh
```

It copies the mod into `HERDR_APP_HOME` (`~/.config/herdr-app` by default), docks it on the right of the terminals in the layout you have shown (keeping a backup of that layout next to it as `<name>.json.bak-<time>`), and binds **Ctrl+Shift+J** to show or hide it if that key is free. It refuses to overwrite an existing install.

**It works on its own, with any layout.** It needs no other mod or layout. Herdr's own layouts (`main`, `terminals`, `win98`) are read-only, so on one of those it goes into a personal copy, `main-explorer` for `main`, and the original stays as Herdr ships it. In any other layout, a community one like [Space Grouping](https://github.com/kaizen-inc/HerdrSpaceGrouping) included, it docks in place. Order doesn't matter: if a layout has no explorer yet (one you installed afterwards, say), **Ctrl+Shift+J** or **File Explorer: Show or hide** docks it there the first time, then shows and hides it.

**With Space Grouping.** Both follow the focused terminal, so picking a space in the grouped sidebar moves the explorer to that space's repository, and both read the same Git state.

- `bash install.sh --update` replaces the mod's files and leaves your layout and keys alone.
- `bash install.sh --uninstall` removes the panel from every layout of yours, the key and the mod (a `main-explorer` copy stays, as a plain copy of Herdr's layout).
- `--layout NAME` docks into another layout, `--key CHORD` binds another key, `--no-key` and `--no-dock` skip those steps.

Docking and the key use Node.js. Without it, the mod is still installed; add this block yourself as the last child of the row that holds your terminals (`work-body` in Herdr's layouts):

```json
{ "id": "file-explorer", "type": "block", "size": { "px": 340 }, "min": 240, "max": 900, "content": { "mod": "file-explorer" } }
```

Writing to `keys.json` makes the file yours: Herdr stops adding new default shortcuts to an edited `keys.json`. Use `--no-key` to keep it untouched and toggle the panel from the command palette instead.

## Use it

Show or hide it with **Ctrl+Shift+J**, or **File Explorer: Show or hide** in the command palette (Ctrl+Shift+P); in a layout without it, that docks it first. Drag its left edge to resize it.

**What it shows.** The repository of the focused terminal, from its top folder, so paths match Git. It follows you as you switch terminals, keeps folders open per repository, and opens the way down to where the terminal is. Outside a repository it shows the terminal's folder. Pin it to stay on one folder, or **Open folder…** from the **⋯** menu. Spaces on other machines work too.

**Git at a glance.** The branch, with ahead/behind counts. Each file's state: **M** modified, **A** added, **U** untracked, **R** renamed (with the old name), **D** deleted (shown struck through, still in Git), **!** conflict. A green dot means staged. Folders show how many changes are inside, in the color of the most important one. Git-ignored files are dimmed. The footer sums it up. **Changes** shows only what Git sees as changed, as a tree.

**Icons.** Brand logos for languages and tools (Python, Go, Rust, Java, Docker, npm, Gradle, Git, Vite and many more), colored badges (TS, JS, JSON, MD, C#, HTML…), glyphs for pictures, archives, fonts, keys and data, and colored folders for `src`, `tests`, `docs`, `assets`, `.github` and others.

**Preview.** Click a file to preview it below the tree; drag the line above it to resize, or make it bigger.
- **Preview**: code with syntax colors, Markdown rendered (or its source), pictures (PNG, JPEG, GIF, WebP, SVG, BMP, ICO) with their size. A folder shows its README.
- **Changes**: the file's diff against HEAD, or the whole file when it is new.
- **History**: the commits that touched it; click one to see what it changed.
- **Info**: path, size, lines, picture size, dates, Git state, last commit.

**Search.** Type in the search box (**/** or **Ctrl+P**) to find files by name, fuzzily, across the whole repository. Switch to **Text** (**Ctrl+Shift+F**) to search inside files (Git's grep; ripgrep outside a repository). Enter or a click reveals the file; text matches open at the line.

**Right-click** a file or folder (or the empty space, or **⋯**):

| Group | Actions |
| --- | --- |
| Open | Open in pane (beside the terminals, follows changes), Open with default app, Open as explorer pane (folders), New terminal here (folders), Reveal in File Explorer / Finder |
| New | New file…, New folder… (names like `a/b/c.txt` make the folders too) |
| Edit | Rename… (tracked files move with `git mv`), Duplicate, Move to Recycle Bin / Trash… |
| Copy | Copy path, Copy relative path, Send path to terminal (pastes it, quoted, into the focused terminal) |
| Git | Stage, Unstage, Discard changes…, Show changes, Show history, Add to .gitignore, Open on remote, Copy remote link (GitHub, GitLab, Bitbucket, Azure DevOps) |
| View | Pin to this folder / Follow the focused terminal, Open folder…, Collapse all, Refresh |

Nothing is ever overwritten: new, rename, duplicate and dropped files refuse names that already exist, and deleting goes to the Recycle Bin (or Trash) unless there is none.

**Drag and drop.** Drag a file or folder onto a terminal to paste its path. Drop files from your system's file manager onto a folder to copy them in.

**Keys** (click the tree first):

| Key | Does |
| --- | --- |
| ↑ ↓, Page Up/Down, Home/End | Move |
| → ← | Open / close a folder, go to its first child / parent |
| Enter | Open a folder, or a file in a pane |
| Ctrl+Enter, O | Open with the default app |
| Space | Show or hide the preview |
| / , Ctrl+P | Find a file |
| Ctrl+Shift+F | Search text |
| N, Shift+N | New file, new folder |
| F2, Delete | Rename, delete |
| Ctrl+C, Alt+C | Copy path, relative path |
| S | Stage or unstage |
| G | Files / Changes |
| . , I | Show or hide dotfiles, Git-ignored files |
| L | Reveal the focused terminal's folder |
| R, F5 | Refresh |
| Shift+F10 | Menu |

It updates by itself: it watches the folder on this computer and asks Git again when something changes (and every 15 seconds, for commits made elsewhere). Folders on other machines are checked every 10 seconds while the window is active.

## Limits

- At most 1,000 entries per folder and 5,000 rows are drawn; search finds the rest.
- Previews show up to 400,000 characters; pictures preview for files on this computer only.
- Syntax colors use the grammars Herdr ships; other languages borrow the nearest one (TypeScript as JavaScript, Kotlin and C# as Java, TOML as YAML).
- On Linux, moving to Trash needs `gio` or `trash-cli`; without them the explorer asks before deleting for good.

## Developers

See [Contributing](CONTRIBUTING.md) and [the recipe](RECIPE.md). Lucide icons are ISC-licensed ([notice](LICENSE-Lucide.txt)); brand icons are Herdr's own copies of Simple Icons, used from Herdr's `icons/` folder. Parts of the folder listing and read-only Git calls are adapted from Herdr App (Apache-2.0); see [LICENSE](LICENSE).
