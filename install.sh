#!/usr/bin/env bash
# Installs the File Explorer mod into the Herdr app home and docks it on the
# right of the shown layout. Usage:
#   bash install.sh                 install, dock into the shown layout, bind ctrl-shift-j
#   bash install.sh --update        replace the mod's files only (layout and keys untouched)
#   bash install.sh --uninstall     remove the block (from every personal layout), the key and the mod
# Options: --layout NAME (dock into another layout), --no-dock, --no-key, --key CHORD
set -euo pipefail
cd -- "$(dirname -- "$0")"
app_home=${HERDR_APP_HOME:-"$HOME/.config/herdr-app"}
mod=file-explorer
dest="$app_home/mods/$mod"

mode=install dock=true key=true layout_args=() key_args=()
while [[ $# -gt 0 ]]; do
  case $1 in
    --update) mode=update ;;
    --uninstall) mode=uninstall ;;
    --no-dock) dock=false ;;
    --no-key) key=false ;;
    --layout) layout_args=(--layout "$2"); shift ;;
    --key) key_args=(--key "$2"); shift ;;
    *) printf 'Usage: bash install.sh [--update | --uninstall] [--layout NAME] [--no-dock] [--no-key] [--key CHORD]\n' >&2; exit 1 ;;
  esac
  shift
done

have_node() { command -v node >/dev/null 2>&1; }
setup() { node scripts/setup.mjs "$@" --home "$app_home"; }

if [[ $mode == uninstall ]]; then
  if have_node; then setup undock "${layout_args[@]}" || true; setup unkeys || true; fi
  if [[ -d $dest && ! -L $dest ]]; then rm -rf -- "$dest"; fi
  printf 'Removed the File Explorer from %s.\n' "$app_home"
  exit 0
fi

if [[ $mode == update ]]; then
  if [[ ! -f "$dest/mod.json" || -L "$dest" ]]; then
    printf 'Expected an installed mod directory: %s\n' "$dest" >&2
    exit 1
  fi
else
  if [[ -e "$dest" || -L "$dest" ]]; then
    printf 'Already exists; not overwriting: %s (use --update)\n' "$dest" >&2
    exit 1
  fi
  mkdir -p -- "$app_home/mods"
  mkdir -- "$dest"
fi

mkdir -p -- "$dest/icons"
copy_file() {
  local source=$1 destination=$2
  if [[ -L "$destination" || ( -e "$destination" && ! -f "$destination" ) ]]; then
    printf 'Not a regular file; not overwriting: %s\n' "$destination" >&2
    exit 1
  fi
  cp -- "$source" "$destination"
}
# Every save hot-reloads the mod: icons first, main.js last, so the last reload sees it whole.
for icon in "mods/$mod/icons/"*.svg; do copy_file "$icon" "$dest/icons/${icon##*/}"; done
copy_file LICENSE-Lucide.txt "$dest/icons/LICENSE-Lucide.txt"
for file in "mods/$mod/"*.js "mods/$mod/mod.json"; do
  [[ ${file##*/} == main.js ]] || copy_file "$file" "$dest/${file##*/}"
done
copy_file "mods/$mod/main.js" "$dest/main.js"

if [[ $mode == update ]]; then
  printf 'Updated the File Explorer in %s.\n' "$dest"
  exit 0
fi

if ! have_node; then
  printf 'Installed in %s.\nNode.js was not found, so the layout and keys were left alone: see "Install by hand" in the README to dock it.\n' "$dest"
  exit 0
fi
if $dock; then setup dock "${layout_args[@]}" || printf 'Not docked; see the README to place it.\n'; fi
if $key; then setup keys "${key_args[@]}" || true; fi
printf 'Installed in %s. Toggle it from the palette (File Explorer: Show or hide) or with the key above; in a layout without it, that docks it there.\n' "$dest"
