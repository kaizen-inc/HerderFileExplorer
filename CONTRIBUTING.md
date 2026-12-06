# Contributing

Open feature and fix PRs against **develop**.

Use Node.js 24, Python 3 (packaging only), Bash (Git Bash on Windows), Git, and Herdr App 0.1.18 for runtime checks. There are no dependencies and nothing to compile.

```sh
node --test                       # model, platform operations, installer
node scripts/lint-builders.mjs    # builder calls against your Herdr's gpui-kit.d.ts
python scripts/package.py         # the release ZIP, then an install from it
```

`tests/platform.test.mjs` runs `platform.js` for real (PowerShell on Windows, `sh` elsewhere) against a scratch folder, with `tests/support/herdr.mjs` standing in for Herdr's `herdr` module.

## Layout of the mod

| File | Role |
| --- | --- |
| `main.js` | Picks a role from `props().role` |
| `explorer.js` | The panel: tree, search, toolbar, footer, keys |
| `preview.js` | Preview, Changes, History and Info, shared with the viewer |
| `overlays.js` | Right-click menu and dialogs (they run as overlays of this mod) |
| `viewer.js` | "Open in pane" |
| `docker.js` | Show or hide (`mod.open`): docks the explorer into a layout without it |
| `dock.js` | Pure placement in a layout tree, shared with `scripts/setup.mjs` |
| `platform.js` | Every program the mod runs |
| `model.js` | Pure logic: Git parsing, rows, search, icons, formats |
| `ui.js` | Icon and button helpers |
| `icons/` | Lucide glyphs, written by `node scripts/make-icons.mjs` |

## Trying it in Herdr

Install into a separate app home, or your own:

```sh
bash install.sh            # first time (docks into the shown layout)
bash install.sh --update   # after each change; Herdr hot-reloads the mod
herdr-app check ~/.config/herdr-app/mods/file-explorer
herdr-app status           # errors from the mod, if any
herdr-app shot             # a picture of the window
```

The check loads an initial render only. Also try in the app: a repository with every kind of change, a plain folder, a folder on another machine, previews of code, Markdown and pictures, each menu action, both searches, the keys, a narrow and a wide panel, light and dark themes. Do not put real workspace names or files in public screenshots.

## Releases

`develop` → `testing` → `stable`. To release, bump `VERSION` on `develop`, fast-forward `testing` to it, and merge a pull request from `testing` into `stable` with a regular merge commit. The **Stable release** workflow then runs the tests, builds the ZIP, tags `v<VERSION>` and publishes a GitHub release with the ZIP and its SHA-256 checksum.
