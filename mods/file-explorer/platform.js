// Everything the explorer asks of the machine: listings, file operations, Git,
// the system's file manager. All of it goes through `exec`, so a space on
// another machine (`on`) works the same: PowerShell on Windows, sh elsewhere.
import { exec, appHome, window, readTextFile, writeTextFile } from "herdr";
import { platform as osPlatform } from "os";
import { createHash } from "crypto";
import { PER_FOLDER, extOf } from "./model.js";

// Reads write nothing under .git, so the folder watch does not wake itself.
export const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false", "-c", "core.quotepath=false"];

const shells = new Map(); // machine -> "ps" | "sh"

/** Whether this computer is Windows (also during `herdr-app check`). */
export function windowsHere() {
  const p = window()?.platform;
  if (p) return p === "windows";
  return String(osPlatform()).toLowerCase().startsWith("win");
}

/** Which shell lists and changes files on a machine. */
export async function shellOf(on) {
  if (!on) return windowsHere() ? "ps" : "sh";
  if (shells.has(on)) return shells.get(on);
  let kind = "sh";
  try { await exec("sh", ["-c", "true"], { on, timeout: 15000 }); }
  catch (e) { if (String(e).includes("not found")) kind = "ps"; else throw e; }
  shells.set(on, kind);
  return kind;
}

/** PowerShell reads curly single quotes as quotes too, so they're doubled like '. */
const psQuote = value => `'${String(value).replace(/['‘’‚‛]/g, "$&$&")}'`;

/** Runs a PowerShell block with string arguments, UTF-8 out. */
export async function ps(script, args = [], { on = null, timeout } = {}) {
  const params = args.map((_, i) => `$a${i}`).join(", ");
  const command = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; & { param(${params}) ${script} } ${args.map(psQuote).join(" ")}`;
  return exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", command], { on, timeout });
}

/** Runs an sh script with arguments ($1, $2, ...). */
export const sh = (script, args = [], { on = null, timeout } = {}) => exec("sh", ["-c", script, "file-explorer", ...args], { on, timeout });

const fail = (r, what) => { throw new Error((r.stderr || r.stdout || what).trim().split("\n").slice(-3).join(" ")); };

// ---------------------------------------------------------------------------
// Reading.

/** A folder's entries `{ name, dir, link }`, at most PER_FOLDER + 1, never `.git`. */
export async function listDir(path, on) {
  if (await shellOf(on) === "ps") {
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    const r = await ps(`@(Get-ChildItem -LiteralPath $a0 -Force | Where-Object Name -ne '.git' | Select-Object -First ${PER_FOLDER + 1} | ForEach-Object { @{ n = $_.Name; d = [bool]($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), [string]$_.Target[0])))))); l = [bool]$_.LinkType } }) | ConvertTo-Json -Compress`, [path], { on });
    if (r.code !== 0) fail(r, "Cannot list this folder");
    const parsed = JSON.parse(r.stdout || "[]");
    return (Array.isArray(parsed) ? parsed : [parsed]).map(e => ({ name: e.n, dir: Boolean(e.d), link: Boolean(e.l) }));
  }
  const script = `n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=\${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then k=d; else k=f; fi; [ -L "$p" ] && k="\${k}l"; printf '%s\\0%s\\0' "$k" "$name"; n=$((n+1)); [ "$n" -gt ${PER_FOLDER} ] && break; done; test -d "$1"`;
  const r = await sh(script, [path], { on });
  if (r.code !== 0) fail(r, "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i][0] === "d", link: fields[i].includes("l") });
  return out;
}

/** `{ size, mtime, dir }` of a path; mtime in ms. */
export async function stat(path, on) {
  if (await shellOf(on) === "ps") {
    const r = await ps("$i = Get-Item -LiteralPath $a0 -Force; @{ s = [int64]$(if ($i.PSIsContainer) { 0 } else { $i.Length }); m = [DateTimeOffset]::new($i.LastWriteTimeUtc).ToUnixTimeMilliseconds(); d = [bool]$i.PSIsContainer } | ConvertTo-Json -Compress", [path], { on });
    if (r.code !== 0) fail(r, "Not found");
    const v = JSON.parse(r.stdout);
    return { size: Number(v.s), mtime: Number(v.m), dir: Boolean(v.d) };
  }
  const r = await sh(`[ -e "$1" ] || exit 1; if [ -d "$1" ]; then d=1; else d=0; fi; s=$(stat -c '%s %Y' "$1" 2>/dev/null || stat -f '%z %m' "$1"); echo "$d $s"`, [path], { on });
  if (r.code !== 0) fail(r, "Not found");
  const [d, size, mtime] = r.stdout.trim().split(/\s+/).map(Number);
  return { size, mtime: mtime * 1000, dir: d === 1 };
}

/** Whether a path exists. */
export async function exists(path, on) {
  if (await shellOf(on) === "ps") {
    const r = await ps("if (Test-Path -LiteralPath $a0) { 'yes' } else { 'no' }", [path], { on });
    return r.stdout.trim() === "yes";
  }
  return (await sh('[ -e "$1" ] || [ -L "$1" ]', [path], { on })).code === 0;
}

/** All files under a folder that isn't a repository, relative, for search. */
export async function walkFiles(root, on, limit = 20000) {
  if (await shellOf(on) === "ps") {
    const r = await ps(`$base = (Resolve-Path -LiteralPath $a0).ProviderPath.TrimEnd('\\') + '\\'; Get-ChildItem -LiteralPath $a0 -Recurse -File -Force -Depth 12 -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '[\\\\/](\\.git|node_modules)[\\\\/]' } | Select-Object -First ${limit} | ForEach-Object { $_.FullName.Substring($base.Length).Replace('\\', '/') }`, [root], { on, timeout: 60000 });
    return r.stdout.split(/\r?\n/).filter(Boolean);
  }
  const r = await sh(`cd "$1" && find . -type d \\( -name .git -o -name node_modules \\) -prune -o -type f -print 2>/dev/null | head -n ${limit} | sed 's|^\\./||'`, [root], { on, timeout: 60000 });
  return r.stdout.split("\n").filter(Boolean);
}

// ---------------------------------------------------------------------------
// Changing files. Each refuses to replace something that exists.

export async function makeFolder(path, on) {
  const r = await shellOf(on) === "ps"
    ? await ps("if (Test-Path -LiteralPath $a0) { throw 'Something with that name already exists' }; New-Item -ItemType Directory -Path $a0 -Force | Out-Null", [path], { on })
    : await sh('[ -e "$1" ] && { echo "Something with that name already exists" >&2; exit 1; }; mkdir -p -- "$1"', [path], { on });
  if (r.code !== 0) fail(r, "Cannot create the folder");
}

export async function makeFile(path, on) {
  const r = await shellOf(on) === "ps"
    ? await ps("if (Test-Path -LiteralPath $a0) { throw 'Something with that name already exists' }; $d = [IO.Path]::GetDirectoryName($a0); if ($d) { New-Item -ItemType Directory -Path $d -Force | Out-Null }; [IO.File]::WriteAllText($a0, '')", [path], { on })
    : await sh('[ -e "$1" ] && { echo "Something with that name already exists" >&2; exit 1; }; mkdir -p -- "$(dirname -- "$1")" && : > "$1"', [path], { on });
  if (r.code !== 0) fail(r, "Cannot create the file");
}

/** Moves or renames. Tracked files move with `git mv`, so Git sees a rename. */
export async function move(from, to, on, { top = null, tracked = false } = {}) {
  if (top && tracked) {
    const r = await exec("git", ["mv", "-k", "--", from, to], { cwd: top, on });
    // -k skips errors silently: confirm the move happened, else fall through.
    if (r.code === 0 && await exists(to, on) && !await exists(from, on)) return;
  }
  const r = await shellOf(on) === "ps"
    ? await ps("if (Test-Path -LiteralPath $a1) { throw 'Something with that name already exists' }; $d = [IO.Path]::GetDirectoryName($a1); if ($d) { New-Item -ItemType Directory -Path $d -Force | Out-Null }; Move-Item -LiteralPath $a0 -Destination $a1", [from, to], { on })
    : await sh('[ -e "$2" ] && { echo "Something with that name already exists" >&2; exit 1; }; mkdir -p -- "$(dirname -- "$2")" && mv -- "$1" "$2"', [from, to], { on });
  if (r.code !== 0) fail(r, "Cannot move it");
}

/** Copies a file or folder (recursively). */
export async function copy(from, to, on) {
  const r = await shellOf(on) === "ps"
    ? await ps("if (Test-Path -LiteralPath $a1) { throw 'Something with that name already exists' }; Copy-Item -LiteralPath $a0 -Destination $a1 -Recurse", [from, to], { on })
    : await sh('[ -e "$2" ] && { echo "Something with that name already exists" >&2; exit 1; }; cp -R -- "$1" "$2"', [from, to], { on });
  if (r.code !== 0) fail(r, "Cannot copy it");
}

/**
 * Moves a path to the Recycle Bin / Trash where there is one, and says so;
 * `{ trashed: false }` means it was deleted for good (no trash available).
 */
export async function trash(path, on, { permanent = false } = {}) {
  const kind = await shellOf(on);
  if (kind === "ps") {
    const r = permanent
      ? await ps("Remove-Item -LiteralPath $a0 -Recurse -Force", [path], { on })
      : await ps("Add-Type -AssemblyName Microsoft.VisualBasic; if ((Get-Item -LiteralPath $a0 -Force).PSIsContainer) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($a0, 'OnlyErrorDialogs', 'SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($a0, 'OnlyErrorDialogs', 'SendToRecycleBin') }", [path], { on });
    if (r.code !== 0) fail(r, "Cannot delete it");
    return { trashed: !permanent };
  }
  if (!permanent) {
    const mac = !on && String(osPlatform()).toLowerCase() === "darwin";
    const r = mac
      ? await exec("osascript", ["-e", "on run argv", "-e", 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', "-e", "end run", path])
      : await sh('command -v gio >/dev/null 2>&1 && gio trash -- "$1" || { command -v trash-put >/dev/null 2>&1 && trash-put -- "$1"; } || exit 3', [path], { on });
    if (r.code === 0) return { trashed: true };
    if (r.code !== 3 && mac) fail(r, "Cannot move it to the Trash");
    return { trashed: false, unavailable: true };
  }
  const r = await sh('rm -rf -- "$1"', [path], { on });
  if (r.code !== 0) fail(r, "Cannot delete it");
  return { trashed: false };
}

/** Copies dropped files into a folder, skipping names already there. */
export async function copyInto(paths, folder, on) {
  const copied = [], skipped = [];
  for (const path of paths) {
    const name = path.split(/[\\/]/).filter(Boolean).pop();
    const target = `${folder.replace(/[\\/]+$/, "")}/${name}`;
    if (await exists(target, on)) { skipped.push(name); continue; }
    await copy(path, target, on);
    copied.push(name);
  }
  return { copied, skipped };
}

// ---------------------------------------------------------------------------
// The desktop around it (this machine only).

/** Opens a file with its default app, or a folder in the file manager. */
export async function openDefault(path) {
  if (windowsHere()) {
    const r = await ps("Invoke-Item -LiteralPath $a0", [path]);
    if (r.code !== 0) fail(r, "Cannot open it");
    return;
  }
  const mac = String(osPlatform()).toLowerCase() === "darwin";
  const r = await exec(mac ? "open" : "xdg-open", [path]);
  if (r.code !== 0) fail(r, "Cannot open it");
}

/** Shows a path selected in Explorer / Finder (or its folder elsewhere). */
export async function reveal(path, dir) {
  if (windowsHere()) {
    const native = path.replace(/\//g, "\\");
    const r = await ps("Start-Process -FilePath explorer.exe -ArgumentList ('/select,\"' + $a0 + '\"')", [native]);
    if (r.code !== 0) fail(r, "Cannot show it");
    return;
  }
  const mac = String(osPlatform()).toLowerCase() === "darwin";
  const r = mac ? await exec("open", ["-R", path]) : await exec("xdg-open", [dir ? path : path.replace(/\/[^/]*$/, "") || "/"]);
  if (r.code !== 0) fail(r, "Cannot show it");
}

// ---------------------------------------------------------------------------
// Image previews: GPUI draws pictures from the app's own folder only, so a
// copy goes into a hidden cache there (hidden: saving it reloads no mod).

export const CACHE = ".cache/file-explorer";

/** Copies a picture into the cache, returns its path relative to the app home, or null. */
export async function cacheImage(path, on, version) {
  if (on) return null;
  const ext = extOf(path) || "img";
  const name = `${createHash("sha1").update(`${path}\n${version}`).digest("hex").slice(0, 20)}.${ext}`;
  const dir = `${appHome().replace(/\\/g, "/")}/${CACHE}`;
  const r = windowsHere()
    ? await ps("New-Item -ItemType Directory -Path $a1 -Force | Out-Null; Copy-Item -LiteralPath $a0 -Destination (Join-Path $a1 $a2) -Force", [path, dir, name])
    : await sh('mkdir -p -- "$2" && cp -- "$1" "$2/$3"', [path, dir, name]);
  if (r.code !== 0) return null;
  return `${CACHE}/${name}`;
}

/** Empties the image cache (on start: old copies are never shown again). */
export async function clearImageCache() {
  const dir = `${appHome().replace(/\\/g, "/")}/${CACHE}`;
  try {
    if (windowsHere()) await ps("if (Test-Path -LiteralPath $a0) { Get-ChildItem -LiteralPath $a0 -File | Where-Object LastWriteTime -lt (Get-Date).AddHours(-1) | Remove-Item -Force }", [dir]);
    else await sh('[ -d "$1" ] && find "$1" -type f -mmin +60 -delete', [dir]);
  } catch { /* best effort */ }
}

// ---------------------------------------------------------------------------
// Git.

/** Runs a read-only Git command in a repository. */
export const git = (args, cwd, on, timeout) => exec("git", [...READ, ...args], { cwd, on, timeout });

/** The repository's top folder (forward slashes), or null. */
export async function repoTop(cwd, on) {
  const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on, timeout: 10000 }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim().replace(/\\/g, "/") : null;
}

/** Runs a Git command that changes things; throws its message. */
export async function gitDo(args, cwd, on) {
  const r = await exec("git", args, { cwd, on });
  if (r.code !== 0) fail(r, `git ${args[0]} failed`);
  return r.stdout;
}

/** Stages, unstages or discards one path (relative to the top). */
export async function stage(rel, top, on) { await gitDo(["add", "-A", "--", rel], top, on); }
export async function unstage(rel, top, on) {
  const head = await exec("git", ["rev-parse", "--verify", "-q", "HEAD"], { cwd: top, on });
  await gitDo(head.code === 0 ? ["restore", "--staged", "--", rel] : ["rm", "-r", "-q", "--cached", "--", rel], top, on);
}
export async function discard(rel, top, on) { await gitDo(["restore", "--worktree", "--", rel], top, on); }

/** Adds a line to the repository's .gitignore, keeping a final newline. */
export async function ignore(pattern, top, on) {
  const file = `${top}/.gitignore`;
  const old = await readTextFile(file, { on }).catch(() => null);
  if (old !== null && old.split(/\r?\n/).includes(pattern)) return;
  const text = `${old ?? ""}${old && !old.endsWith("\n") ? "\n" : ""}${pattern}\n`;
  if (!on) { await writeTextFile(file, text, old); return; }
  const r = await sh('printf "%s" "$2" > "$1"', [file, text], { on });
  if (r.code !== 0) fail(r, "Cannot write .gitignore");
}

/** The remote's URL and the ref to link to: the upstream branch, else the commit. */
export async function remoteInfo(top, on) {
  const remotes = (await git(["remote"], top, on)).stdout.split(/\s+/).filter(Boolean);
  if (!remotes.length) return null;
  const upstream = (await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], top, on)).stdout.trim();
  const remote = upstream.includes("/") && remotes.includes(upstream.split("/")[0]) ? upstream.split("/")[0] : remotes.includes("origin") ? "origin" : remotes[0];
  const url = (await git(["remote", "get-url", remote], top, on)).stdout.trim();
  const branch = upstream.startsWith(`${remote}/`) ? upstream.slice(remote.length + 1) : null;
  const commit = (await git(["rev-parse", "HEAD"], top, on)).stdout.trim();
  return { url, branch, commit };
}
