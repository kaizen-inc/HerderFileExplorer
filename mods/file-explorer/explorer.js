// The explorer panel: a Git-aware tree of the focused terminal's repository
// (or folder), with search, a Changes view and a preview below it.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import {
  spaces, panes, focused, theme, settings, window, watchFolder, openOverlay, shared, run, pickFolder, checking, exec, nextCommand, props,
} from "herdr";
import * as M from "./model.js";
import * as P from "./platform.js";
import { Preview, previewTabs, previewBody } from "./preview.js";
import { icon, iconView, statusColor, statusLetter, iconButton } from "./ui.js";
import { menuSize } from "./overlays.js";

export const SIGNAL = "file-explorer.signal";
const ROW = 24;
const OPTIONS = "fx.options", ROOTS = "fx.roots";

/** Forward slashes, no trailing slash (but keep "/" and "C:/"). */
const norm = path => {
  let s = (path ?? "").replace(/\\/g, "/");
  while (s.length > 1 && s.endsWith("/") && !/^[A-Za-z]:\/$/.test(s)) s = s.slice(0, -1);
  return s;
};

/** Where the focused terminal is: its folder and machine. */
function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on };
}

function readJson(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key) ?? "null"); return v && typeof v === "object" ? v : fallback; }
  catch { return fallback; }
}

export class Explorer {
  init(cx) {
    this.opts = { hidden: true, ignored: true, view: "tree", preview: true, follow: true, previewHeight: 260, ...readJson(OPTIONS, {}) };
    this.roots = readJson(ROOTS, {});
    this.pinned = this.opts.pinned ?? null;
    // An explorer opened for one folder (a pane, a layout block with props) stays there.
    const fixed = props()?.root;
    this.fixed = fixed ? { root: norm(fixed), on: props()?.on ?? null } : null;
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.results = ScrollHandle.new();
    this.preview = new Preview();
    this.search = InputState.new({ placeholder: "Go to file…  ( / )" });
    this.query = "";
    this.search.on("change", (_e, cx) => { this.query = this.search.value(); this.pick = 0; this.runSearch(cx); cx.notify(); });
    this.search.on("submit", (_e, cx) => this.openResult(this.pick ?? 0, cx));
    this.search.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.search.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.searchMode = "files";
    // Signals sent before this copy started are old news; one sent while a
    // reload was under way (a moment ago) still counts.
    const last = shared(SIGNAL);
    this.lastSeq = last && Date.now() - Number(String(last.seq).split("-")[0]) > 3000 ? last.seq : null;
    this.closedChanges = new Set();
    this.size = { width: 340, height: 700 };
    this.ctx = null;
    this.version = 0;
    if (!checking()) {
      cx.spawn(async () => P.clearImageCache());
      // Key and palette commands: "file-explorer.<name>" in keys.json or mod.json.
      cx.spawn(async cx => {
        for (;;) {
          const command = String(await nextCommand()).replace(/^file-explorer[.:]/, "");
          this.command(command, cx);
          cx.notify();
        }
      });
    }
    cx.timer.every(300, cx => this.tick(cx));
  }

  command(name, cx) {
    switch (name) {
      case "focus": this.handle.focus(); break;
      case "reveal": this.handle.focus(); this.revealActive(cx); break;
      case "search": this.searchMode = "files"; this.search.focus(); break;
      case "grep": this.searchMode = "text"; this.search.focus(); break;
      case "changes": if (this.ctx?.top) this.setOption("view", "changes", cx); this.handle.focus(); break;
      case "files": this.setOption("view", "tree", cx); this.handle.focus(); break;
      case "refresh": this.refresh(cx); break;
      case "preview": this.setOption("preview", !this.opts.preview, cx); break;
      case "new-file": this.dialog("new-file", this.newHome()); break;
      case "new-folder": this.dialog("new-folder", this.newHome()); break;
      default: break;
    }
  }

  close() {
    this.ctx?.watch?.cancel();
    this.preview.release();
  }

  // -------------------------------------------------------------------------
  // Where we are.

  wanted() {
    if (this.fixed) return { cwd: this.fixed.root, on: this.fixed.on, pinned: true };
    if (this.pinned) return { cwd: this.pinned.root, on: this.pinned.on ?? null, pinned: true };
    return location();
  }

  /** Switches to the folder the focused terminal is in (or the pinned one). */
  follow(cx) {
    const { cwd, on, pinned } = this.wanted();
    const key = JSON.stringify([on, norm(cwd)]);
    if (this.ctx?.key === key) return;
    if (this.ctx && !pinned && !this.opts.follow && this.ctx.root) return;
    // Moving around inside the shown folder keeps everything as it is.
    if (cwd && this.ctx?.root && (this.ctx.on ?? null) === (on ?? null) && this.relOf(cwd) !== null) {
      this.ctx.key = key;
      this.ctx.cwd = norm(cwd);
      return;
    }
    this.remember();
    this.ctx?.watch?.cancel();
    const ctx = { key, cwd: norm(cwd), on, root: null, top: null, ready: false, started: Date.now() };
    this.ctx = ctx;
    this.listing = new Map(); this.open = new Set(); this.truncated = new Set(); this.status = null; this.error = null;
    this.selected = null; this.fileList = null; this.textResults = null; this.dirty = true;
    this.preview.show(null, cx);
    if (!cwd) return;
    cx.spawn(async cx => {
      try {
        const top = await P.repoTop(ctx.cwd, on);
        if (this.ctx !== ctx) return;
        ctx.top = top;
        // A repository shows from its top, so the tree matches Git's paths.
        const root = top ?? ctx.cwd;
        ctx.root = root;
        ctx.windows = (await P.shellOf(on)) === "ps";
        const saved = this.roots[JSON.stringify([on, root])];
        this.open = new Set(saved?.open ?? []);
        this.selected = saved?.selected ?? null;
        // Open the way down to where the terminal is.
        const here = this.relOf(ctx.cwd);
        if (here) for (const dir of [...M.ancestors(here), here]) this.open.add(dir);
        ctx.ready = true;
        await this.reload(cx, ctx, { all: true });
        if (this.ctx !== ctx) return;
        if (here && !saved?.selected) this.select(here, cx, { preview: false });
        else if (this.selected) this.reveal(this.selected, cx, { preview: true, quiet: true });
        this.watch(ctx, cx);
      } catch (e) {
        if (this.ctx === ctx) this.error = String(e?.message ?? e);
      } finally { cx.notify(); }
    });
  }

  relOf(abs) {
    const root = this.ctx?.root;
    if (!root || !abs) return null;
    const a = norm(abs), r = norm(root);
    const same = this.ctx.windows ? (x, y) => x.toLowerCase() === y.toLowerCase() : (x, y) => x === y;
    if (same(a, r)) return "";
    const prefix = r.endsWith("/") ? r : `${r}/`;
    return same(a.slice(0, prefix.length), prefix) ? a.slice(prefix.length) : null;
  }

  abs(rel) { return M.absolute(this.ctx.root, rel); }
  display(rel) { return M.nativePath(this.abs(rel), this.ctx?.windows); }

  remember() {
    const ctx = this.ctx;
    if (!ctx?.root) return;
    const key = JSON.stringify([ctx.on, ctx.root]);
    delete this.roots[key];
    this.roots[key] = { open: [...this.open].slice(0, 400), selected: this.selected };
    const keys = Object.keys(this.roots);
    for (const old of keys.slice(0, Math.max(0, keys.length - 40))) delete this.roots[old];
    try { localStorage.setItem(ROOTS, JSON.stringify(this.roots)); } catch { /* full */ }
  }

  saveOptions() {
    this.opts.pinned = this.pinned;
    try { localStorage.setItem(OPTIONS, JSON.stringify(this.opts)); } catch { /* full */ }
  }

  // -------------------------------------------------------------------------
  // Loading.

  /** Reloads folders (all loaded ones, or `dirs`) and Git status. */
  async reload(cx, ctx, { all = false, dirs = [], status = true } = {}) {
    if (this.ctx !== ctx || !ctx.root) return;
    const targets = all ? ["", ...[...this.open].filter(d => this.listing.has(d) || this.open.has(d))] : dirs;
    const unique = [...new Set(targets)];
    for (let i = 0; i < unique.length; i += 6) {
      await Promise.all(unique.slice(i, i + 6).map(dir => this.loadFolder(dir, ctx).catch(e => {
        if (dir === "") throw e;
        if (this.ctx === ctx) { this.listing.delete(dir); this.open.delete(dir); }
      })));
      if (this.ctx !== ctx) return;
    }
    if (status) await this.loadStatus(ctx);
    if (this.ctx === ctx) { this.dirty = true; ctx.loadedAt = Date.now(); }
  }

  async loadFolder(dir, ctx) {
    const entries = await P.listDir(this.abs(dir), ctx.on);
    if (this.ctx !== ctx) return;
    if (entries.length > M.PER_FOLDER) this.truncated.add(dir); else this.truncated.delete(dir);
    this.listing.set(dir, entries.slice(0, M.PER_FOLDER));
    this.dirty = true;
  }

  async loadStatus(ctx) {
    if (!ctx.top) { this.status = null; return; }
    const started = Date.now();
    const r = await P.git(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--ignored=matching"], ctx.top, ctx.on, 60000).catch(e => ({ code: 1, stderr: String(e) }));
    if (this.ctx !== ctx) return;
    const took = Date.now() - started;
    ctx.statusEvery = Math.min(120000, Math.max(ctx.on ? 10000 : 15000, took * 6));
    ctx.statusAt = Date.now() + ctx.statusEvery;
    if (r.code !== 0) { this.statusError = r.stderr.trim() || "git status failed"; return; }
    const parsed = M.parseStatus(r.stdout);
    this.status = { ...parsed, folders: M.rollUp(parsed.files), isIgnored: M.ignoredTester(parsed.ignored), summary: M.summarize(parsed.files), took };
    this.statusError = null;
    this.dirty = true;
    if (this.fileList) this.fileList.stale = true;
  }

  /** Watches the root (this machine); remote roots are polled in tick(). */
  watch(ctx, cx) {
    if (ctx.on || checking()) return;
    ctx.pendingDirs = new Set();
    cx.spawn(async cx => {
      try {
        while (this.ctx === ctx) {
          ctx.watch = watchFolder(ctx.root);
          const paths = await ctx.watch;
          if (this.ctx !== ctx) return;
          this.noteChanges(ctx, paths);
        }
      } catch { ctx.watchFailed = true; }
    });
  }

  /** Turns changed absolute paths into folders to reload, then waits a beat. */
  noteChanges(ctx, paths) {
    for (const path of paths) {
      const rel = this.relOf(path);
      if (rel === null || rel === "") { ctx.full = true; continue; }
      if (rel === ".git" || rel.startsWith(".git/")) {
        // HEAD, the index and refs: Git's view changed, not the tree.
        if (/^\.git\/(HEAD|index|refs\/|packed-refs|MERGE_HEAD|rebase)/.test(rel)) ctx.statusDue = true;
        continue;
      }
      const dir = M.parentOf(rel);
      if (this.listing.has(dir)) ctx.pendingDirs.add(dir);
      if (this.listing.has(rel)) ctx.pendingDirs.add(rel);
      if (!this.status?.isIgnored(rel)) ctx.statusDue = true;
      if (this.preview.target && norm(this.preview.target.abs) === norm(path)) ctx.previewDue = true;
    }
    ctx.dueAt = Date.now() + 350;
  }

  tick(cx) {
    const ctx = this.ctx, now = Date.now();
    // A load that never finished (a hot reload can strand its task): start over.
    if (ctx && ctx.cwd && !this.listing?.get("") && now - ctx.started > 15000) { this.ctx = null; this.follow(cx); cx.notify(); return; }
    if (!ctx?.ready || ctx.busy) return;
    const active = window()?.active !== false;
    const work = {};
    if (ctx.dueAt && now >= ctx.dueAt) {
      work.dirs = ctx.full ? null : [...(ctx.pendingDirs ?? [])];
      work.all = ctx.full;
      work.status = ctx.statusDue || ctx.full;
      work.preview = ctx.previewDue;
      ctx.full = false; ctx.statusDue = false; ctx.previewDue = false; ctx.pendingDirs?.clear(); ctx.dueAt = 0;
    }
    // Polling: remote roots, a failed watch, and Git's own changes (commits made elsewhere).
    if (active && (ctx.on || ctx.watchFailed) && now - (ctx.loadedAt ?? 0) > 10000) { work.all = true; work.status = true; }
    else if (active && ctx.top && ctx.statusAt && now >= ctx.statusAt) work.status = true;
    if (!work.all && !work.dirs?.length && !work.status && !work.preview) return;
    ctx.busy = true;
    cx.spawn(async cx => {
      try {
        await this.reload(cx, ctx, { all: work.all, dirs: work.dirs ?? [], status: work.status });
        if (work.preview || work.all) this.preview.refresh(cx);
      } catch (e) { if (this.ctx === ctx) this.flash(String(e?.message ?? e), "error"); }
      finally { ctx.busy = false; cx.notify(); }
    });
  }

  /** Reloads everything now. */
  refresh(cx) {
    const ctx = this.ctx;
    if (!ctx?.ready) { this.ctx = null; this.follow(cx); return; }
    ctx.busy = true;
    this.spinning = true;
    cx.spawn(async cx => {
      try { await this.reload(cx, ctx, { all: true }); this.preview.refresh(cx); if (this.fileList) this.fileList.stale = true; }
      catch (e) { if (this.ctx === ctx) this.error = String(e?.message ?? e); }
      finally { ctx.busy = false; this.spinning = false; cx.notify(); }
    });
    cx.notify();
  }

  flash(text, level = "info") {
    this.message = { text, level, until: Date.now() + (level === "error" ? 8000 : 3500) };
  }

  // -------------------------------------------------------------------------
  // The tree.

  rows() {
    if (!this.dirty && this.rowCache) return this.rowCache;
    const git = this.status ? { files: this.status.files, folders: this.status.folders, isIgnored: this.status.isIgnored } : null;
    const changes = this.opts.view === "changes" && this.status;
    this.rowCache = changes
      ? M.changeRows(new Map([...this.status.files].filter(([, e]) => e.code !== "!")), this.closedChanges)
      : M.buildRows(this.listing ?? new Map(), this.open ?? new Set(), git, { hidden: this.opts.hidden, ignored: this.opts.ignored });
    this.dirty = false;
    return this.rowCache;
  }

  toggle(row, cx) {
    if (!row.dir) return;
    if (this.opts.view === "changes" && this.status) {
      if (this.closedChanges.has(row.path)) this.closedChanges.delete(row.path); else this.closedChanges.add(row.path);
      this.dirty = true; cx.notify();
      return;
    }
    if (this.open.has(row.path)) {
      for (const dir of [...this.open]) if (dir === row.path || dir.startsWith(`${row.path}/`)) this.open.delete(dir);
    } else this.expand(row.path, cx);
    this.dirty = true; this.remember(); cx.notify();
  }

  expand(dir, cx) {
    this.open.add(dir);
    if (this.listing.has(dir)) return Promise.resolve();
    const ctx = this.ctx;
    return new Promise(resolve => cx.spawn(async cx => {
      try { await this.loadFolder(dir, ctx); }
      catch (e) { if (this.ctx === ctx) { this.open.delete(dir); this.flash(`Cannot open ${dir}: ${e?.message ?? e}`, "error"); } }
      finally { this.dirty = true; cx.notify(); resolve(); }
    }));
  }

  collapseAll(cx) { this.open.clear(); this.closedChanges = new Set(this.rows().rows.filter(r => r.dir).map(r => r.path)); this.dirty = true; this.remember(); cx.notify(); }

  /** The row data for a path, also for one not drawn. */
  rowFor(path) {
    const row = this.rows().rows.find(r => r.path === path);
    if (row) return row;
    const status = this.status?.files.get(path) ?? null;
    const dir = Boolean(this.listing.get(M.parentOf(path))?.find(e => e.name === M.baseName(path))?.dir) || this.listing.has(path);
    return { path, name: M.baseName(path) || M.baseName(this.ctx.root), dir: path === "" ? true : dir, status, folder: this.status?.folders.get(path) ?? null, ignored: this.status?.isIgnored(path) ?? false, ghost: status?.code === "D" };
  }

  select(path, cx, { preview = true, tab = null } = {}) {
    this.selected = path;
    const row = this.rowFor(path);
    if (tab) this.preview.tab = tab;
    if (preview && this.opts.preview) this.preview.show(this.targetOf(row), cx);
    if (tab && this.preview.tab !== tab) this.preview.setTab(tab, cx);
    const index = this.rows().rows.findIndex(r => r.path === path);
    if (index >= 0) this.scroll.scroll_to_item(index);
    this.remember();
    cx.notify();
  }

  /** Opens the folders down to a path, then selects it. */
  reveal(path, cx, { preview = true, quiet = false, tab = null } = {}) {
    const ctx = this.ctx;
    if (this.opts.view === "changes" && !this.status?.files.has(path)) { this.opts.view = "tree"; this.dirty = true; }
    cx.spawn(async cx => {
      for (const dir of M.ancestors(path)) {
        if (this.ctx !== ctx) return;
        this.open.add(dir);
        if (!this.listing.has(dir)) await this.loadFolder(dir, ctx).catch(() => null);
      }
      if (this.ctx !== ctx) return;
      this.dirty = true;
      if (!quiet || this.rowFor(path)) this.select(path, cx, { preview, tab });
      cx.notify();
    });
  }

  revealActive(cx) {
    const here = location();
    const rel = here.cwd && (here.on ?? null) === (this.ctx?.on ?? null) ? this.relOf(here.cwd) : null;
    if (rel === null) { this.flash("The focused terminal is outside this folder"); cx.notify(); return; }
    if (rel === "") { this.select("", cx); return; }
    this.open.add(rel);
    this.reveal(rel, cx);
  }

  /** What the preview, menu and dialogs need to know about a row. */
  targetOf(row) {
    const ctx = this.ctx;
    return {
      abs: this.abs(row.path), rel: row.path, name: row.name || M.baseName(ctx.root), dir: row.dir, on: ctx.on, top: ctx.top,
      repoRel: row.path, status: row.status, folder: row.folder, ignored: row.ignored, ghost: row.ghost, display: this.display(row.path),
    };
  }

  move(delta, cx) {
    const rows = this.rows().rows;
    if (!rows.length) return;
    let index = rows.findIndex(r => r.path === this.selected);
    index = index < 0 ? (delta > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, index + delta));
    this.select(rows[index].path, cx);
  }

  // -------------------------------------------------------------------------
  // Search: file names (Git's file list, or a walk), or text (git grep / ripgrep).

  runSearch(cx) {
    const ctx = this.ctx, query = this.query.trim();
    if (!query || !ctx?.root) { this.textResults = null; return; }
    if (this.searchMode === "text") {
      const seq = (this.textSeq = (this.textSeq ?? 0) + 1);
      this.textBusy = true;
      cx.spawn(async cx => {
        await cx.sleep(220);
        if (this.textSeq !== seq) return;
        try {
          const results = await this.grep(query, ctx);
          if (this.textSeq === seq && this.ctx === ctx) this.textResults = results;
        } catch (e) { if (this.textSeq === seq) this.textResults = { error: String(e?.message ?? e), files: [] }; }
        finally { if (this.textSeq === seq) { this.textBusy = false; cx.notify(); } }
      });
      return;
    }
    if (!this.fileList || this.fileList.stale) {
      if (this.fileList?.loading) return;
      this.fileList = { ...(this.fileList ?? { paths: [] }), loading: true, stale: false };
      cx.spawn(async cx => {
        try {
          let paths;
          if (ctx.top) {
            const r = await P.git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], ctx.top, ctx.on, 60000);
            paths = [...new Set(r.stdout.split("\0").filter(Boolean))];
            const gone = new Set([...(this.status?.files ?? [])].filter(([, e]) => e.code === "D" && !e.staged).map(([path]) => path));
            if (gone.size) paths = paths.filter(p => !gone.has(p));
          } else paths = await P.walkFiles(ctx.root, ctx.on);
          if (this.ctx === ctx) this.fileList = { paths, loading: false, stale: false };
        } catch (e) { if (this.ctx === ctx) this.fileList = { paths: [], loading: false, error: String(e) }; }
        cx.notify();
      });
    }
  }

  nameResults() {
    if (!this.query.trim() || !this.fileList) return [];
    const cache = this.nameCache;
    if (cache?.query === this.query && cache.list === this.fileList.paths) return cache.results;
    const results = M.searchPaths(this.query, this.fileList.paths, 300);
    this.nameCache = { query: this.query, list: this.fileList.paths, results };
    return results;
  }

  async grep(query, ctx) {
    const smart = query === query.toLowerCase() ? ["-i"] : [];
    let out;
    if (ctx.top) {
      const r = await P.git(["grep", "-n", "-I", "-z", "--untracked", "--exclude-standard", "--max-count=25", ...smart, "-F", "-e", query], ctx.top, ctx.on, 30000);
      if (r.code > 1) throw new Error(r.stderr.trim());
      out = r.stdout.split("\n").filter(Boolean).map(line => {
        const [path, rest = ""] = line.split("\0", 2), m = /^(\d+)[:\0]([\s\S]*)$/.exec(line.slice(path.length + 1));
        return m ? { path, line: Number(m[1]), text: m[2] } : { path, line: 0, text: rest };
      });
    } else {
      const r = await exec("rg", ["-n", "--no-heading", "--color=never", "-S", "-F", "-m", "25", "--max-columns", "400", "--", query, "."], { cwd: ctx.root, on: ctx.on, timeout: 30000 })
        .catch(() => { throw new Error("Text search outside Git needs ripgrep (rg)"); });
      if (r.code > 1) throw new Error(r.stderr.trim());
      out = r.stdout.split("\n").filter(Boolean).map(line => {
        const m = /^(.*?):(\d+):(.*)$/.exec(line.replace(/^\.\//, ""));
        return m ? { path: m[1].replace(/\\/g, "/"), line: Number(m[2]), text: m[3] } : null;
      }).filter(Boolean);
    }
    const files = new Map();
    for (const hit of out.slice(0, 800)) {
      if (!files.has(hit.path)) files.set(hit.path, []);
      files.get(hit.path).push(hit);
    }
    return { files: [...files].map(([path, hits]) => ({ path, hits })), count: out.length, capped: out.length > 800 };
  }

  /** Flat list of what Enter can open in the search view. */
  searchItems() {
    if (this.searchMode === "text") return (this.textResults?.files ?? []).flatMap(f => f.hits.map(h => ({ path: f.path, line: h.line })));
    return this.nameResults().map(path => ({ path }));
  }

  openResult(index, cx) {
    const item = this.searchItems()[index];
    if (!item) return;
    this.pendingLine = item.line ?? null;
    if (this.searchMode === "files") { this.search.set_value(""); this.query = ""; }
    this.preview.tab = "preview";
    this.reveal(item.path, cx);
    this.handle.focus();
    cx.notify();
  }

  // -------------------------------------------------------------------------
  // Actions.

  openMenu(row, cx) {
    if (!this.ctx?.root) return;
    if (row) this.select(row.path, cx, { preview: this.preview.target?.rel !== row.path });
    const target = this.targetOf(row ?? this.rowFor(""));
    const p = { role: "menu", ...target, windows: this.ctx.windows, root: this.ctx.root, view: this.opts.view, pinned: Boolean(this.pinned), fixed: Boolean(this.fixed) };
    const size = menuSize(p);
    openOverlay({ mod: "file-explorer", kind: "popup", at: "pointer", width: size.width, height: size.height, props: p });
  }

  dialog(mode, row) {
    if (!this.ctx?.root) return;
    const target = this.targetOf(row ?? this.rowFor(""));
    openOverlay({ mod: "file-explorer", kind: "dialog", width: 440, props: { role: "dialog", mode, ...target, windows: this.ctx.windows, root: this.ctx.root } });
  }

  /** The folder new things go in: the selected folder, or the selected file's. */
  newHome() {
    const sel = this.selected ?? "";
    const row = this.rowFor(sel);
    return row.dir ? row : this.rowFor(M.parentOf(sel));
  }

  openInPane(row) {
    if (!row || row.dir) return;
    run("pane.split", { direction: "right", mod: "file-explorer", props: { role: "viewer", file: this.abs(row.path), on: this.ctx.on, top: this.ctx.top, rel: row.path } });
  }

  async openDefault(row, cx) {
    if (!row) return;
    if (this.ctx.on) { this.flash("Opening apps works for this computer's files only"); cx.notify(); return; }
    try { await P.openDefault(this.abs(row.path)); }
    catch (e) { this.flash(String(e?.message ?? e), "error"); cx.notify(); }
  }

  copyPath(row, cx, relative = false) {
    if (!row) return;
    const text = relative ? row.path || "." : this.display(row.path);
    cx.write_to_clipboard(text);
    this.flash(`Copied ${text}`);
    cx.notify();
  }

  async toggleStage(row, cx) {
    const ctx = this.ctx;
    if (!row || !ctx?.top || (!row.status && !row.folder)) return;
    try {
      if (row.status?.staged && !row.status.unstaged) await P.unstage(row.path, ctx.top, ctx.on);
      else await P.stage(row.path, ctx.top, ctx.on);
      await this.loadStatus(ctx);
    } catch (e) { this.flash(String(e?.message ?? e), "error"); }
    this.preview.refresh(cx);
    cx.notify();
  }

  /** Files dropped from the system: copied into a folder (never replacing). */
  drop(paths, row, cx) {
    const ctx = this.ctx;
    if (!ctx?.root || !paths?.length) return;
    if (ctx.on) { this.flash("Drop files into folders on this computer only"); cx.notify(); return; }
    const dirRel = row ? (row.dir ? row.path : M.parentOf(row.path)) : "";
    cx.spawn(async cx => {
      try {
        const { copied, skipped } = await P.copyInto(paths, this.abs(dirRel), ctx.on);
        this.flash(`${copied.length ? `Copied ${copied.length} item${copied.length === 1 ? "" : "s"}` : "Nothing copied"}${skipped.length ? ` · skipped ${skipped.length} already there: ${skipped.slice(0, 3).join(", ")}` : ""}`, skipped.length ? "warning" : "info");
        if (dirRel) this.open.add(dirRel);
        await this.reload(cx, ctx, { dirs: [dirRel] });
        if (copied.length === 1) this.reveal(M.join(dirRel, copied[0]), cx);
      } catch (e) { this.flash(String(e?.message ?? e), "error"); }
      cx.notify();
    });
  }

  async pickRoot(cx) {
    const folder = await pickFolder({ prompt: "Show in Explorer" });
    if (!folder) return;
    this.pinned = { root: norm(folder), on: null };
    this.saveOptions();
    this.ctx = null;
    this.follow(cx);
    cx.notify();
  }

  togglePin(cx) {
    if (this.fixed) return;
    if (this.pinned) { this.pinned = null; this.ctx = null; }
    else if (this.ctx?.root) this.pinned = { root: this.ctx.root, on: this.ctx.on };
    this.saveOptions();
    this.follow(cx);
    cx.notify();
  }

  setOption(key, value, cx) {
    this.opts[key] = value;
    this.saveOptions();
    this.dirty = true;
    if (key === "preview" && value && this.selected !== null) this.preview.show(this.targetOf(this.rowFor(this.selected)), cx);
    cx.notify();
  }

  /** Messages from this mod's menu and dialogs (they run as overlays). */
  signals(cx) {
    const sig = shared(SIGNAL);
    if (!sig || sig.seq === this.lastSeq) return;
    const ctx = this.ctx;
    if (ctx && !ctx.ready && ctx.cwd) return; // still loading: look again on the next render
    this.lastSeq = sig.seq;
    if (!ctx?.root || norm(sig.root) !== norm(ctx.root) || (sig.on ?? null) !== (ctx.on ?? null)) return;
    // render() may not redraw itself, so the work runs in a task of its own,
    // after a yield: spawn runs its body at once, up to the first await.
    cx.spawn(async cx => { await cx.sleep(0); this.handleSignal(sig, ctx, cx); cx.notify(); });
  }

  handleSignal(sig, ctx, cx) {
    if (this.ctx !== ctx) return;
    if (sig.message) this.flash(sig.message, sig.level ?? "info");
    if (sig.pin === "toggle") { this.togglePin(cx); return; }
    if (typeof sig.pin === "string") { this.pinned = { root: norm(sig.pin), on: null }; this.saveOptions(); this.follow(cx); return; }
    if (sig.collapse) this.collapseAll(cx);
    if (sig.view) this.setOption("view", sig.view, cx);
    if (typeof sig.query === "string") {
      this.searchMode = sig.mode === "text" ? "text" : "files";
      this.search.set_value(sig.query);
      this.query = sig.query;
      this.pick = 0;
      this.runSearch(cx);
    }
    const after = () => {
      if (sig.select !== undefined && sig.select !== null) this.reveal(sig.select, cx, { preview: true, tab: sig.tab });
      else if (sig.tab) this.preview.setTab(sig.tab, cx);
      if (sig.openPane) this.openInPane(this.rowFor(sig.openPane));
    };
    if (sig.refresh) {
      ctx.busy = true;
      cx.spawn(async cx => {
        try { await this.reload(cx, ctx, { all: true }); this.preview.refresh(cx); if (this.fileList) this.fileList.stale = true; }
        finally { ctx.busy = false; after(); cx.notify(); }
      });
    } else after();
  }

  keyDown(e, cx) {
    const k = e.keystroke;
    if (this.typing) {
      if (k === "escape") {
        if (this.query) { this.search.set_value(""); this.query = ""; this.textResults = null; }
        else { this.search.blur(); this.handle.focus(); }
      } else if (k === "down" || k === "up") {
        const n = this.searchItems().length;
        if (n) { this.pick = Math.max(0, Math.min(n - 1, (this.pick ?? 0) + (k === "down" ? 1 : -1))); this.results.scroll_to_item(this.pick); }
      } else return;
      cx.stop_propagation(); cx.notify();
      return;
    }
    const row = this.selected !== null ? this.rowFor(this.selected) : null;
    const rows = this.rows().rows, page = Math.max(1, Math.floor((this.treeHeight ?? 300) / ROW) - 1);
    switch (k) {
      case "down": this.move(1, cx); break;
      case "up": this.move(-1, cx); break;
      case "pagedown": this.move(page, cx); break;
      case "pageup": this.move(-page, cx); break;
      case "home": if (rows.length) this.select(rows[0].path, cx); break;
      case "end": if (rows.length) this.select(rows[rows.length - 1].path, cx); break;
      case "right":
        if (row?.dir && !this.isOpen(row)) this.toggle(row, cx);
        else if (row?.dir) this.move(1, cx);
        break;
      case "left":
        if (row?.dir && this.isOpen(row)) this.toggle(row, cx);
        else if (row && row.path.includes("/")) this.select(M.parentOf(row.path), cx);
        break;
      case "enter": if (row?.dir) this.toggle(row, cx); else this.openInPane(row); break;
      case "ctrl-enter": case "cmd-enter": this.openDefault(row, cx); break;
      case "space": this.setOption("preview", !this.opts.preview, cx); break;
      case "f2": if (row?.path) this.dialog("rename", row); break;
      case "delete": case "cmd-backspace": if (row?.path && !row.ghost) this.dialog("delete", row); break;
      case "ctrl-c": case "cmd-c": this.copyPath(row, cx); break;
      case "ctrl-shift-c": case "cmd-shift-c": case "alt-c": this.copyPath(row, cx, true); break;
      case "/": case "ctrl-f": case "cmd-f": case "ctrl-p": case "cmd-p": this.searchMode = "files"; this.search.focus(); break;
      case "ctrl-shift-f": case "cmd-shift-f": this.searchMode = "text"; this.search.focus(); break;
      case "n": this.dialog("new-file", this.newHome()); break;
      case "shift-n": this.dialog("new-folder", this.newHome()); break;
      case "r": case "f5": this.refresh(cx); break;
      case ".": this.setOption("hidden", !this.opts.hidden, cx); break;
      case "i": this.setOption("ignored", !this.opts.ignored, cx); break;
      case "g": if (this.ctx?.top) this.setOption("view", this.opts.view === "changes" ? "tree" : "changes", cx); break;
      case "s": this.toggleStage(row, cx); break;
      case "o": this.openDefault(row, cx); break;
      case "l": this.revealActive(cx); break;
      case "escape": if (this.previewMax) { this.previewMax = false; cx.notify(); } else return; break;
      case "shift-f10": case "menu": this.openMenu(row, cx); break;
      default: return;
    }
    cx.stop_propagation();
  }

  isOpen(row) { return this.opts.view === "changes" && this.status ? !this.closedChanges.has(row.path) : this.open.has(row.path); }

  // -------------------------------------------------------------------------
  // Drawing.

  render(cx) {
    this.follow(cx);
    this.signals(cx);
    const t = theme();
    if (this.pendingLine && this.preview.code && this.preview.target?.rel === this.selected) this.gotoLine(this.pendingLine);
    const narrow = this.size.width < 300;
    return v_flex().id("fx-root").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => this.keyDown(e, cx))
      .on_size_change((size, cx) => { const z = Number(settings().zoom) || 1; this.size = { width: size.width / z, height: size.height / z }; cx.notify(); })
      .when(Boolean(this.drag), el => el
        .on_window_mouse_move((e, cx) => {
          const z = Number(settings().zoom) || 1;
          this.opts.previewHeight = Math.max(90, Math.min(this.size.height - 140, this.drag.height - (e.position.y - this.drag.y) / z));
          cx.notify();
        })
        .on_window_mouse_up("left", (_e, cx) => { this.drag = null; this.saveOptions(); cx.notify(); }))
      .child(this.header(t, narrow))
      .child(this.toolbar(t, narrow))
      .child(this.searchBar(t))
      .child(this.query.trim() ? this.searchView(t) : this.treeView(t))
      .when(this.opts.preview && Boolean(this.preview.target) && !this.query.trim(), el => el.child(this.previewPane(t, cx)))
      .child(this.footer(t));
  }

  gotoLine(line) {
    const text = this.preview.code.value();
    let at = 0;
    for (let i = 1; i < line && at >= 0; i++) at = text.indexOf("\n", at) + 1;
    if (at < 0) at = 0;
    const end = text.indexOf("\n", at);
    try { this.preview.code.set_selected_range({ start: at, end: end < 0 ? text.length : end }); } catch { /* best effort */ }
    this.pendingLine = null;
  }

  header(t, narrow) {
    const ctx = this.ctx, branch = this.status?.branch;
    const name = ctx?.root ? M.baseName(ctx.root) : "Explorer";
    return h_flex().h(40).flex_none().pl(12).pr(6).gap(7).items_center().border_b(1).border_color(t.border)
      .child(ctx?.top ? svg("icons/git.svg").size(15).flex_none().text_color("#f05032") : icon("folder", 15, t.muted))
      .child(div().min_w(0).font_semibold().truncate().tooltip(ctx?.root ? M.nativePath(ctx.root, ctx.windows) : "No folder").child(name))
      .when(Boolean(ctx?.on), el => el.child(div().px(5).rounded(4).bg(t.raised).text_size(10.5).text_color(t.muted).child(ctx.on)))
      .when(Boolean(ctx?.top), el => el.child(h_flex().min_w(0).flex_shrink_1().px(6).h(20).gap(4).items_center().rounded(10).bg(t.raised).text_size(11).text_color(t.muted)
        .tooltip(branch?.upstream ? `Tracking ${branch.upstream}` : branch?.head ? "No upstream branch" : "Detached HEAD")
        .child(icon("git-branch", 11, t.muted))
        .child(div().min_w(0).truncate().child(branch?.head ?? (branch?.oid ? branch.oid.slice(0, 7) : "…")))
        .when((branch?.ahead ?? 0) > 0, el => el.child(div().text_color(t.ansi2).child(`↑${branch.ahead}`)))
        .when((branch?.behind ?? 0) > 0, el => el.child(div().text_color(t.ansi3).child(`↓${branch.behind}`)))))
      .child(div().flex_1())
      .when(Boolean(this.pinned), el => el.child(iconButton("fx-unpin", "pin", "Pinned here · click to follow the focused terminal again", t, (_e, cx) => this.togglePin(cx), { active: true })))
      .child(iconButton("fx-new-file", "file-plus", "New file… (N)", t, () => this.dialog("new-file", this.newHome()), { disabled: !ctx?.root }))
      .child(iconButton("fx-new-folder", "folder-plus", "New folder… (Shift+N)", t, () => this.dialog("new-folder", this.newHome()), { disabled: !ctx?.root }))
      .when(!narrow, el => el.child(iconButton("fx-collapse", "chevrons-down-up", "Collapse all", t, (_e, cx) => this.collapseAll(cx), { disabled: !ctx?.root })))
      .child(h_flex().id("fx-refresh").w(24).h(24).flex_none().items_center().justify_center().rounded(5).cursor_pointer().hover(s => s.bg(t.hover))
        .tooltip("Refresh (R)").on_click((_e, cx) => this.refresh(cx))
        .child(this.spinning || (ctx && !ctx.ready) ? svg("mods/file-explorer/icons/refresh.svg").size(14).text_color(t.accent).spin(900) : icon("refresh", 14, t.muted)));
  }

  toolbar(t, narrow) {
    const ctx = this.ctx, s = this.status?.summary;
    const seg = (id, label, glyph, active, onClick, badge, tip) => h_flex().id(id).h(24).px(8).gap(5).items_center().rounded(6).cursor_pointer()
      .text_size(12).text_color(active ? t.foreground : t.dim).when(active, el => el.bg(t.selected)).hover(st => st.bg(t.hover))
      .tooltip(tip).on_click(onClick)
      .child(icon(glyph, 13, active ? t.accent : t.dim)).child(label)
      .when(Boolean(badge), el => el.child(div().px(5).rounded(8).bg(t.raised).text_size(10.5).text_color(t.muted).child(String(badge))));
    return h_flex().h(34).flex_none().px(6).gap(2).items_center().border_b(1).border_color(t.border)
      .child(seg("fx-view-tree", "Files", "folder", this.opts.view !== "changes" || !ctx?.top, (_e, cx) => this.setOption("view", "tree", cx), null, "All files"))
      .when(Boolean(ctx?.top), el => el.child(seg("fx-view-changes", "Changes", "git-compare", this.opts.view === "changes", (_e, cx) => this.setOption("view", "changes", cx), s?.total || null, "Only what Git sees as changed (G)")))
      .child(div().flex_1())
      .child(iconButton("fx-hidden", this.opts.hidden ? "eye" : "eye-off", this.opts.hidden ? "Hide dotfiles (.)" : "Show dotfiles (.)", t, (_e, cx) => this.setOption("hidden", !this.opts.hidden, cx), { active: !this.opts.hidden }))
      .when(Boolean(ctx?.top), el => el.child(iconButton("fx-ignored", "eye-ignored", this.opts.ignored ? "Hide Git-ignored files (I)" : "Show Git-ignored files (I)", t, (_e, cx) => this.setOption("ignored", !this.opts.ignored, cx), { active: !this.opts.ignored })))
      .child(iconButton("fx-locate", "locate", "Reveal the focused terminal's folder (L)", t, (_e, cx) => this.revealActive(cx), { disabled: !ctx?.root }))
      .when(!narrow, el => el.child(iconButton("fx-preview", "panel-right", this.opts.preview ? "Hide the preview (Space)" : "Show the preview (Space)", t, (_e, cx) => this.setOption("preview", !this.opts.preview, cx), { active: this.opts.preview })))
      .child(iconButton("fx-more", "ellipsis", "More", t, (_e, cx) => this.openMenu(null, cx), { disabled: !ctx?.root }));
  }

  searchBar(t) {
    const mode = (id, label, tip) => div().id(`fx-mode-${id}`).px(6).h(20).flex().items_center().rounded(4).cursor_pointer().text_size(10.5)
      .text_color(this.searchMode === id ? t.foreground : t.dim).when(this.searchMode === id, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .tooltip(tip).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        this.searchMode = id; this.search.set_value(this.query);
        this.search.focus();
        this.search.set_selected_range({ start: 0, end: this.query.length });
        this.pick = 0; this.runSearch(cx); cx.notify();
      })
      .child(label);
    return h_flex().flex_none().px(8).py(6).border_b(1).border_color(t.border)
      .child(h_flex().id("fx-search").flex_1().min_w(0).h(28).pl(8).pr(3).gap(6).items_center().rounded(7).border_1().border_color(this.typing ? t.accent : t.border).bg(t.surface ?? t.background)
        .cursor_text().on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.search.focus(); })
        .child(icon("search", 13, t.dim))
        .child(div().flex_1().min_w(0).child(Input.new(this.search).h(26).text_size(12.5).text_color(t.foreground)))
        .when(this.textBusy, el => el.child(svg("mods/file-explorer/icons/refresh.svg").size(11).text_color(t.dim).spin(900)))
        .child(mode("files", "Name", "Search file names (Ctrl+P)"))
        .child(mode("text", "Text", "Search inside files (Ctrl+Shift+F)")));
  }

  treeView(t) {
    const ctx = this.ctx;
    if (!ctx?.cwd) return this.empty(t, "folder-search", "No folder", "Focus a terminal, or open a folder to browse.", true);
    if (this.error && !this.listing.get("")) return this.empty(t, "info", "Cannot show this folder", this.error, true);
    const { rows, truncated } = this.rows();
    const changes = this.opts.view === "changes" && this.status;
    return div().id("fx-tree-box").flex_1().min_h(0).relative()
      .on_drop((e, cx) => this.drop(e.paths, null, cx))
      .on_mouse_down("right", (_e, cx) => this.openMenu(null, cx))
      .on_size_change((size, cx) => { this.treeHeight = size.height / (Number(settings().zoom) || 1); })
      .child(v_flex().id("fx-tree").absolute().inset_0().overflow_y_scrollbar().track_scroll(this.scroll).py(4).px(4)
        .children(rows.map(row => this.row(row, t)))
        .when(!rows.length && (ctx.ready || this.listing.get("")), el => el.child(changes
          ? this.emptyInline(t, "check", "No changes", "The working tree matches HEAD.")
          : this.emptyInline(t, "folder", "Empty folder", ctx.root)))
        .when(!rows.length && !ctx.ready && !this.listing.get(""), el => el.child(h_flex().p(10).gap(8).items_center().text_size(12).text_color(t.dim)
          .child(svg("mods/file-explorer/icons/refresh.svg").size(12).text_color(t.dim).spin(900)).child("Loading…")))
        .when(truncated || this.truncated.size > 0, el => el.child(div().px(8).py(6).text_size(11).text_color(t.dim)
          .child(`Showing at most ${M.formatCount(M.PER_FOLDER)} items per folder and ${M.formatCount(M.MAX_ROWS)} rows. Use search to find the rest.`))));
  }

  row(row, t) {
    const selected = row.path === this.selected, open = this.isOpen(row);
    const code = row.dir ? row.folder?.code : row.status?.code;
    const color = row.ghost ? t.ansi1 : row.ignored ? t.dim : code ? statusColor(code, t) : t.foreground;
    const pad = 4 + row.depth * 14;
    const tip = row.ghost ? "Deleted (still in Git)" : row.ignored ? "Ignored by Git" : row.status ? M.describeStatus(row.status) : row.folder ? `${row.folder.count} change${row.folder.count === 1 ? "" : "s"} inside` : null;
    return h_flex().id(`fx-row-${row.path}`).h(ROW).flex_none().pl(pad).pr(6).gap(5).items_center().rounded(5).cursor_pointer()
      .when(selected, el => el.bg(t.selected)).hover(s => s.bg(selected ? t.selected : t.hover))
      .on_mouse_down("left", (_e, cx) => this.handle.focus())
      .on_click((e, cx) => {
        if (e.click_count >= 2 && !row.dir) { this.openInPane(row); return; }
        if (row.dir) this.toggle(row, cx);
        this.select(row.path, cx);
      })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(row, cx); })
      .when(!row.ghost && Boolean(this.ctx?.root), el => el.drag_paths([this.display(row.path)], { on: this.ctx.on }))
      .when(row.dir && !this.ctx?.on, el => el.on_drop((e, cx) => { cx.stop_propagation(); this.drop(e.paths, row, cx); }))
      .when(Boolean(tip), el => el.tooltip(tip))
      .child(row.dir ? icon(open ? "chevron-down" : "chevron-right", 12, t.dim) : div().w(12).flex_none())
      .child(div().when(row.ignored || row.ghost, el => el.opacity(0.55)).child(iconView(M.iconFor(row.name, { dir: row.dir, open }), 16, t)))
      .child(div().flex_1().min_w(0).truncate().text_color(color)
        .when(row.ghost, el => el.line_through().italic())
        .when(row.link, el => el.italic())
        .child(row.name))
      .when(row.status?.code === "R" && Boolean(row.status.orig), el => el.child(div().max_w(90).truncate().text_size(10.5).text_color(t.dim).child(`← ${M.baseName(row.status.orig)}`)))
      .when(Boolean(row.loading), el => el.child(svg("mods/file-explorer/icons/refresh.svg").size(10).text_color(t.dim).spin(900)))
      .when(row.dir && Boolean(row.folder) && !row.ignored, el => el.child(h_flex().gap(4).items_center()
        .child(div().text_size(10.5).text_color(t.dim).child(String(row.folder.count)))
        .child(div().w(6).h(6).rounded_full().bg(statusColor(row.folder.code, t)))))
      .when(!row.dir && Boolean(row.status), el => el.child(h_flex().gap(3).items_center()
        .when(row.status.staged, el => el.child(div().w(5).h(5).rounded_full().bg(t.ansi2).tooltip("Staged")))
        .child(div().w(12).text_right().text_size(11).font_semibold().text_color(statusColor(row.status.code, t)).child(statusLetter(row.status.code)))));
  }

  searchView(t) {
    const text = this.searchMode === "text";
    const items = [];
    let index = 0;
    if (text) {
      const r = this.textResults;
      if (r?.error) items.push(div().p(10).text_size(12).text_color(t.ansi1).child(r.error));
      for (const file of r?.files ?? []) {
        items.push(h_flex().h(24).flex_none().px(6).gap(6).items_center().text_size(12)
          .child(iconView(M.iconFor(M.baseName(file.path)), 14, t))
          .child(div().min_w(0).truncate().font_medium().child(M.baseName(file.path)))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(M.parentOf(file.path)))
          .child(div().px(5).rounded(8).bg(t.raised).text_size(10.5).text_color(t.muted).child(String(file.hits.length))));
        for (const hit of file.hits) {
          const i = index++;
          items.push(h_flex().id(`fx-hit-${file.path}:${hit.line}`).h(22).flex_none().pl(26).pr(6).gap(8).items_center().rounded(5).cursor_pointer()
            .when(i === this.pick, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
            .on_click((_e, cx) => this.openResult(i, cx))
            .child(div().w(34).flex_none().text_right().text_size(10.5).text_color(t.dim).child(String(hit.line)))
            .child(this.highlighted(hit.text.trim().slice(0, 300), this.query, t, 11.5, true)));
        }
      }
      if (r && !r.error && !r.files.length && !this.textBusy) items.push(this.emptyInline(t, "search", "No matches", `Nothing contains “${this.query.trim()}”.`));
      if (r?.capped) items.push(div().p(8).text_size(11).text_color(t.dim).child("Showing the first 800 matches"));
    } else {
      const results = this.nameResults();
      for (const path of results) {
        const i = index++, name = M.baseName(path), dir = M.parentOf(path), status = this.status?.files.get(path);
        items.push(h_flex().id(`fx-res-${path}`).h(26).flex_none().px(6).gap(7).items_center().rounded(5).cursor_pointer()
          .when(i === this.pick, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.openResult(i, cx))
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(this.rowFor(path), cx); })
          .drag_paths([this.display(path)], { on: this.ctx?.on ?? null })
          .child(iconView(M.iconFor(name), 16, t))
          .child(this.highlighted(name, this.query, t, 12.5, false, status ? statusColor(status.code, t) : null))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir))
          .when(Boolean(status), el => el.child(div().text_size(11).font_semibold().text_color(statusColor(status.code, t)).child(statusLetter(status.code)))));
      }
      if (this.fileList?.loading && !results.length) items.push(h_flex().p(10).gap(8).items_center().text_size(12).text_color(t.dim)
        .child(svg("mods/file-explorer/icons/refresh.svg").size(12).text_color(t.dim).spin(900)).child("Indexing files…"));
      else if (!results.length) items.push(this.emptyInline(t, "search", "No files match", "Try fewer letters, or search text instead."));
    }
    return div().flex_1().min_h(0).relative()
      .child(v_flex().id("fx-results").absolute().inset_0().overflow_y_scrollbar().track_scroll(this.results).p(4).children(items));
  }

  /** Text with the query's matched characters emphasized. */
  highlighted(text, query, t, size, contains, color) {
    const marks = new Set();
    if (contains) {
      const at = text.toLowerCase().indexOf(query.trim().toLowerCase());
      if (at >= 0) for (let i = at; i < at + query.trim().length; i++) marks.add(i);
    } else for (const i of M.matchedIndices(query, text)) marks.add(i);
    const parts = [];
    let run = "", on = false;
    const flush = () => { if (run) parts.push(on ? div().text_color(t.accent).font_semibold().child(run) : div().child(run)); run = ""; };
    [...text].forEach((ch, i) => { const m = marks.has(i); if (m !== on) { flush(); on = m; } run += ch; });
    flush();
    return h_flex().min_w(0).flex_shrink_1().overflow_hidden().whitespace_nowrap().text_size(size).text_color(color ?? t.foreground).children(parts);
  }

  previewPane(t, cx) {
    const p = this.preview, target = p.target;
    const max = this.previewMax;
    const height = max ? Math.max(120, this.size.height - 150) : Math.max(90, Math.min(this.opts.previewHeight, this.size.height - 160));
    const tools = h_flex().gap(1).items_center()
      .when(target && M.isMarkdown(target.name) && p.tab === "preview", el => el.child(iconButton("fx-md-source", p.markdownSource ? "eye" : "file-code", p.markdownSource ? "Show rendered" : "Show source", t, (_e, cx) => { p.markdownSource = !p.markdownSource; if (!p.markdownSource) { p.code?.release(); p.code = null; } cx.notify(); }, { size: 13 })))
      .when(Boolean(target) && !target.dir && !target.ghost, el => el.child(iconButton("fx-open-pane", "panel-right", "Open in a pane beside the terminal (Enter)", t, () => this.openInPane(this.rowFor(target.rel)), { size: 13 })))
      .child(iconButton("fx-max", max ? "minimize" : "maximize", max ? "Restore (Esc)" : "Make bigger", t, (_e, cx) => { this.previewMax = !max; cx.notify(); }, { size: 13 }))
      .child(iconButton("fx-close-preview", "x", "Hide the preview (Space)", t, (_e, cx) => this.setOption("preview", false, cx), { size: 13 }));
    return v_flex().flex_none().h(height).min_h(0).border_t(1).border_color(t.border)
      .child(div().id("fx-split").h(5).flex_none().w_full().cursor_row_resize().hover(s => s.bg(t.accent)).when(Boolean(this.drag), el => el.bg(t.accent))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.drag = { y: e.position.y, height }; this.previewMax = false; cx.notify(); }))
      .child(h_flex().h(28).flex_none().px(10).gap(7).items_center()
        .child(target ? iconView(M.iconFor(target.name, { dir: target.dir }), 15, t) : div())
        .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(target?.status ? statusColor(target.status.code, t) : t.foreground).child(target?.name ?? ""))
        .child(div().max_w(150).truncate().text_size(10.5).text_color(t.dim).child(target?.rel?.includes("/") ? M.parentOf(target.rel) : "")))
      .child(previewTabs(p, t, cx, tools, this.size.width < 430))
      .child(v_flex().id("fx-preview-body").flex_1().min_h(0)
        .on_size_change((size, cx) => { const z = Number(settings().zoom) || 1; const box = { width: size.width / z, height: size.height / z }; if (Math.abs((this.box?.width ?? 0) - box.width) > 2 || Math.abs((this.box?.height ?? 0) - box.height) > 2) { this.box = box; cx.notify(); } })
        .child(previewBody(p, t, cx, this.box)));
  }

  footer(t) {
    const s = this.status?.summary, msg = this.message && Date.now() < this.message.until ? this.message : null;
    const chip = (color, text, tip) => h_flex().gap(4).items_center().tooltip(tip).child(div().w(6).h(6).rounded_full().bg(color)).child(div().child(text));
    return h_flex().h(26).flex_none().px(10).gap(10).items_center().border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
      .child(msg
        ? div().flex_1().min_w(0).truncate().text_color(msg.level === "error" ? t.ansi1 : msg.level === "warning" ? t.ansi3 : t.muted).child(msg.text)
        : h_flex().flex_1().min_w(0).gap(10).items_center().overflow_hidden()
          .when(!this.ctx?.top, el => el.child(div().truncate().child(this.ctx?.root ? "Not a Git repository" : "")))
          .when(Boolean(this.statusError), el => el.child(div().truncate().text_color(t.ansi1).child(this.statusError)))
          .when(Boolean(s) && s.total === 0, el => el.child(chip(t.ansi2, "Clean", "No uncommitted changes")))
          .when((s?.changed ?? 0) > 0, el => el.child(chip(t.ansi3, `${s.changed} changed`, "Tracked files with changes")))
          .when((s?.staged ?? 0) > 0, el => el.child(chip(t.ansi2, `${s.staged} staged`, "Ready to commit")))
          .when((s?.untracked ?? 0) > 0, el => el.child(chip(t.ansi4, `${s.untracked} new`, "Untracked files")))
          .when((s?.conflicts ?? 0) > 0, el => el.child(chip(t.ansi1, `${s.conflicts} conflict${s.conflicts === 1 ? "" : "s"}`, "Merge conflicts"))))
      .when(Boolean(this.ctx?.root), el => el.child(div().flex_none().truncate().max_w(120).child(this.pinned ? "Pinned" : this.ctx?.on ? this.ctx.on : "")));
  }

  empty(t, glyph, title, detail, offerFolder) {
    return v_flex().flex_1().min_h(0).items_center().justify_center().gap(8).p(20)
      .child(icon(glyph, 28, t.dim))
      .child(div().text_size(13).font_semibold().text_color(t.muted).child(title))
      .child(div().text_size(11.5).text_color(t.dim).text_center().child(detail))
      .when(offerFolder, el => el.child(h_flex().id("fx-pick-root").mt(6).h(28).px(12).items_center().rounded(7).border_1().border_color(t.input).bg(t.raised)
        .cursor_pointer().hover(s => s.bg(t.hover)).text_size(12).on_click((_e, cx) => this.pickRoot(cx)).child("Open folder…")));
  }

  emptyInline(t, glyph, title, detail) {
    return v_flex().items_center().gap(6).py(24).px(12)
      .child(icon(glyph, 22, t.dim))
      .child(div().text_size(12.5).text_color(t.muted).child(title))
      .child(div().text_size(11).text_color(t.dim).text_center().child(detail ?? ""));
  }
}
