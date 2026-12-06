// The explorer's right-click menu and its dialogs (new, rename, delete,
// discard). Each runs as an overlay of this same mod: they act on the files
// themselves, then tell the explorer through a shared signal what to show.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, setShared, pickFolder, window } from "herdr";
import * as M from "./model.js";
import * as P from "./platform.js";
import { icon } from "./ui.js";

export const SIGNAL = "file-explorer.signal";

/** Tells the explorer showing `p.root` what happened. */
export function signal(p, body) {
  setShared(SIGNAL, { seq: `${Date.now()}-${Math.random().toString(36).slice(2)}`, root: p.root, on: p.on ?? null, ...body });
}

const mac = () => window()?.platform === "macos";
const trashName = p => (p.on ? null : p.windows ? "Recycle Bin" : mac() ? "Trash" : "Trash");
const revealLabel = p => (p.windows ? "Reveal in File Explorer" : mac() ? "Reveal in Finder" : "Open containing folder");
const isRoot = p => !p.rel;
const tracked = p => Boolean(p.top) && !p.ignored && p.status?.code !== "?";

/**
 * The menu's items for a target. Each: `{ id, label, glyph, hint?, danger?, group, act(p, cx) }`.
 * Groups are separated by a line.
 */
export function menuItems(p) {
  const items = [], add = (group, id, label, glyph, act, extra = {}) => items.push({ group, id, label, glyph, act, ...extra });
  const local = !p.on, file = !p.dir, root = isRoot(p);
  const home = p.dir ? p : { ...p, rel: M.parentOf(p.rel), dir: true };

  if (file && !p.ghost) add("open", "pane", "Open in pane", "panel-right", () => run("pane.split", { direction: "right", mod: "file-explorer", props: { role: "viewer", file: p.abs, on: p.on, top: p.top, rel: p.rel } }), { hint: "Enter" });
  if (file && !p.ghost && local) add("open", "default", "Open with default app", "external-link", async () => P.openDefault(p.abs), { hint: "Ctrl+Enter" });
  if (p.dir && !root) add("open", "explore", "Open as explorer pane", "folder-open", () => run("pane.split", { direction: "right", mod: "file-explorer", props: { root: p.abs, on: p.on } }));
  if (p.dir) add("open", "terminal", "New terminal here", "terminal", () => run("terminal.open", { folder: p.on ? p.abs : M.nativePath(p.abs, p.windows), place: "right" }));
  if (local && !p.ghost) add("open", "reveal", revealLabel(p), "folder-search", async () => P.reveal(p.abs, p.dir));

  add("new", "new-file", "New file…", "file-plus", () => dialog(home, "new-file"), { hint: "N" });
  add("new", "new-folder", "New folder…", "folder-plus", () => dialog(home, "new-folder"), { hint: "Shift+N" });

  if (!root && !p.ghost) {
    add("edit", "rename", "Rename…", "pencil", () => dialog(p, "rename"), { hint: "F2" });
    add("edit", "duplicate", "Duplicate", "copy", () => duplicate(p));
    add("edit", "delete", p.on ? "Delete…" : `Move to ${trashName(p)}…`, "trash", () => dialog(p, "delete"), { hint: "Del", danger: true });
  }

  add("copy", "copy-path", "Copy path", "copy", (_p, cx) => { cx.write_to_clipboard(p.display); signal(p, { message: `Copied ${p.display}` }); }, { hint: "Ctrl+C" });
  if (!root) add("copy", "copy-rel", "Copy relative path", "link", (_p, cx) => { cx.write_to_clipboard(p.rel); signal(p, { message: `Copied ${p.rel}` }); }, { hint: "Alt+C" });
  add("copy", "send", "Send path to terminal", "terminal", (_p, cx) => {
    const text = /[\s'"()&;$`]/.test(p.display) ? (p.windows ? `"${p.display}"` : `'${p.display.replace(/'/g, "'\\''")}'`) : p.display;
    cx.write_to_clipboard(`${text} `);
    run("terminal.paste", {});
  });

  if (p.top) {
    const changed = Boolean(p.status) || Boolean(p.folder);
    const staged = p.status?.staged || (p.folder?.staged ?? 0) > 0;
    const unstaged = p.status ? p.status.unstaged : p.folder ? p.folder.staged < p.folder.count : false;
    if (changed && unstaged) add("git", "stage", "Stage", "plus", async () => { await P.stage(p.rel || ".", p.top, p.on); signal(p, { refresh: true, message: `Staged ${p.rel || "everything"}` }); }, { hint: "S" });
    if (staged) add("git", "unstage", "Unstage", "minus", async () => { await P.unstage(p.rel || ".", p.top, p.on); signal(p, { refresh: true, message: `Unstaged ${p.rel || "everything"}` }); });
    if (p.status && p.status.unstaged && !["?", "A", "U"].includes(p.status.code)) add("git", "discard", "Discard changes…", "undo", () => dialog(p, "discard"), { danger: true });
    if (p.status || p.folder) add("git", "changes", "Show changes", "git-compare", () => signal(p, { select: p.rel, tab: "changes" }));
    add("git", "history", "Show history", "history", () => signal(p, { select: p.rel, tab: "history" }));
    if (!root && !p.ignored && (p.status?.code === "?" || (p.dir && !tracked({ ...p, status: p.folder ? { code: p.folder.code } : null })))) {
      add("git", "ignore", "Add to .gitignore", "eye-ignored", async () => { await P.ignore(`/${p.rel}${p.dir ? "/" : ""}`, p.top, p.on); signal(p, { refresh: true, message: `Ignoring /${p.rel}${p.dir ? "/" : ""}` }); });
    }
    add("git", "web", "Open on remote", "external-link", async (_p, cx) => { const url = await remoteUrl(p); cx.open_url(url); });
    add("git", "web-copy", "Copy remote link", "link", async (_p, cx) => { const url = await remoteUrl(p); cx.write_to_clipboard(url); signal(p, { message: "Copied the link" }); });
  }

  if (root && !p.fixed) {
    add("view", "pin", p.pinned ? "Follow the focused terminal" : "Pin to this folder", p.pinned ? "pin-off" : "pin", () => signal(p, { pin: "toggle" }));
  }
  if (root) {
    if (local && !p.fixed) add("view", "pick", "Open folder…", "folder-search", async () => { const folder = await pickFolder({ prompt: "Show in Explorer" }); if (folder) signal(p, { pin: folder }); });
    add("view", "collapse", "Collapse all", "chevrons-down-up", () => signal(p, { collapse: true }));
    add("view", "refresh", "Refresh", "refresh", () => signal(p, { refresh: true }), { hint: "R" });
  }
  return items;
}

/** The popup's size for a target's menu. */
export function menuSize(p) {
  const items = menuItems(p);
  const groups = new Set(items.map(i => i.group)).size;
  return { width: 264, height: 10 + items.length * 28 + Math.max(0, groups - 1) * 9 };
}

async function remoteUrl(p) {
  const info = await P.remoteInfo(p.top, p.on);
  if (!info) throw new Error("This repository has no remote");
  const url = M.webUrl(info.url, info.branch ?? info.commit, p.rel);
  if (!url) throw new Error(`Cannot make a web link from ${info.url}`);
  return url;
}

function dialog(p, mode) {
  openOverlay({ mod: "file-explorer", kind: "dialog", width: 440, props: { ...p, role: "dialog", mode } });
}

async function duplicate(p) {
  const parent = M.parentOf(p.rel);
  const siblings = await P.listDir(M.absolute(p.root, parent), p.on);
  const name = M.uniqueName(p.name, new Set(siblings.map(e => e.name)));
  await P.copy(p.abs, M.absolute(p.root, M.join(parent, name)), p.on);
  signal(p, { refresh: true, select: M.join(parent, name), message: `Made ${name}` });
}

// ---------------------------------------------------------------------------

export class Menu {
  init(cx) {
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choose(item, cx) {
    const p = props();
    closeOverlay(p.overlay);
    cx.spawn(async () => {
      try { await item.act(p, cx); }
      catch (e) { signal(p, { message: String(e?.message ?? e).replace(/^Error: /, ""), level: "error" }); }
    });
  }

  render(cx) {
    const t = theme(), p = props() ?? {}, items = menuItems(p);
    return v_flex().id("fx-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % items.length;
        else if (e.key === "up") this.at = (this.at + items.length - 1) % items.length;
        else if (e.key === "enter") { this.choose(items[this.at], cx); return; }
        else if (e.key === "escape") { closeOverlay(p.overlay); return; }
        else return;
        cx.notify();
      })
      .children(items.map((item, i) => v_flex()
        .when(i > 0 && items[i - 1].group !== item.group, el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`fx-mi-${item.id}`).h(28).px(8).gap(9).rounded(6).items_center().cursor_pointer()
          .text_color(item.danger ? t.ansi1 : t.foreground)
          .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.choose(item, cx))
          .child(icon(item.glyph, 14, item.danger ? t.ansi1 : t.muted))
          .child(div().flex_1().truncate().child(item.label))
          .child(div().text_size(11).text_color(t.dim).child(item.hint ?? "")))));
  }
}

// ---------------------------------------------------------------------------

const TITLES = { "new-file": "New file", "new-folder": "New folder", rename: "Rename", delete: "Delete", discard: "Discard changes" };

export class Dialog {
  init(cx) {
    const p = props() ?? {};
    this.handle = cx.focus_handle();
    this.asks = ["new-file", "new-folder", "rename"].includes(p.mode);
    this.error = null;
    this.busy = false;
    if (this.asks) {
      const value = p.mode === "rename" ? p.name : "";
      this.input = InputState.new({ value, placeholder: p.mode === "new-folder" ? "folder name, or a/b/c" : "file name, or folder/file.txt" });
      this.input.on("change", (_e, cx) => { this.error = null; cx.notify(); });
      this.input.on("submit", (_e, cx) => this.submit(cx));
      const focus = () => {
        this.input.focus();
        if (p.mode === "rename") {
          const dot = p.dir ? -1 : value.lastIndexOf(".");
          this.input.set_selected_range({ start: 0, end: dot > 0 ? dot : value.length });
        }
      };
      focus();
      cx.timer.after(300, focus);
    } else this.handle.focus();
  }

  close() { const p = props(); if (p?.overlay) closeOverlay(p.overlay); }

  submit(cx) {
    const p = props();
    if (this.busy) return;
    const name = this.asks ? this.input.value() : null;
    if (this.asks) {
      const problem = M.nameProblem(name, p.windows);
      if (problem) { this.error = problem; cx.notify(); return; }
      if (p.mode === "rename" && name === p.name) { this.close(); return; }
    }
    this.busy = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const result = await this.act(p, name);
        if (result?.again) { this.busy = false; this.permanent = true; cx.notify(); return; }
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e).replace(/^Error: /, "");
        this.busy = false;
        cx.notify();
      }
    });
  }

  async act(p, name) {
    const clean = name?.replace(/\\/g, "/");
    switch (p.mode) {
      case "new-file": case "new-folder": {
        const rel = M.join(p.rel, clean);
        if (p.mode === "new-file") await P.makeFile(M.absolute(p.root, rel), p.on);
        else await P.makeFolder(M.absolute(p.root, rel), p.on);
        signal(p, { refresh: true, select: rel, message: `Created ${rel}` });
        return null;
      }
      case "rename": {
        const rel = M.join(M.parentOf(p.rel), clean);
        await P.move(p.abs, M.absolute(p.root, rel), p.on, { top: p.top, tracked: tracked(p) });
        signal(p, { refresh: true, select: rel, message: `Renamed to ${rel}` });
        return null;
      }
      case "delete": {
        const result = await P.trash(p.abs, p.on, { permanent: Boolean(p.on) || this.permanent });
        if (result.unavailable) return { again: true };
        signal(p, { refresh: true, select: M.parentOf(p.rel) || null, message: result.trashed ? `Moved ${p.name} to the ${trashName(p) ?? "Trash"}` : `Deleted ${p.name}` });
        return null;
      }
      case "discard": {
        await P.discard(p.rel, p.top, p.on);
        signal(p, { refresh: true, select: p.rel, message: `Discarded changes to ${p.name}` });
        return null;
      }
      default: return null;
    }
  }

  render(cx) {
    const t = theme(), p = props() ?? {};
    const danger = p.mode === "delete" || p.mode === "discard";
    const button = (id, label, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? (danger ? t.ansi1 : t.solid) : t.input).bg(primary ? (danger ? t.ansi1 : t.solid) : t.raised)
      .text_color(primary ? (danger ? "#ffffff" : t.solid_foreground) : t.foreground).text_size(12.5).font_medium()
      .when(!this.busy, el => el.cursor_pointer().hover(s => s.opacity(0.88)).on_click(action))
      .when(this.busy && primary, el => el.opacity(0.6))
      .child(label);
    const where = p.mode === "rename" || danger ? M.parentOf(p.rel) : p.rel;
    let title = TITLES[p.mode] ?? "", detail = null, go = "OK";
    if (p.mode === "new-file") { title = "New file"; go = "Create"; }
    if (p.mode === "new-folder") { title = "New folder"; go = "Create"; }
    if (p.mode === "rename") { title = `Rename ${p.dir ? "folder" : "file"}`; go = "Rename"; }
    if (p.mode === "delete") {
      const bin = trashName(p);
      const permanent = !bin || this.permanent;
      title = permanent ? `Delete “${p.name}” for good?` : `Move “${p.name}” to the ${bin}?`;
      detail = [
        p.dir ? "The folder and everything in it." : null,
        this.permanent ? "There is no Trash here (install gio or trash-cli). This cannot be undone." : permanent ? "This cannot be undone." : "You can restore it from there.",
        (p.status && p.status.code !== "?") || p.folder ? "Uncommitted changes in it are lost from Git's view." : null,
      ].filter(Boolean).join(" ");
      go = permanent ? "Delete" : `Move to ${bin}`;
    }
    if (p.mode === "discard") {
      title = `Discard changes to “${p.name}”?`;
      detail = p.status?.staged ? "Unstaged edits go back to the staged version. Staged changes stay." : "The file goes back to its last committed version. This cannot be undone.";
      go = "Discard";
    }
    return v_flex().id("fx-dialog").track_focus(this.handle).w_full().min_h(0).p(18).gap(10).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { this.close(); cx.stop_propagation(); }
        else if (e.key === "enter" && !this.asks) { this.submit(cx); cx.stop_propagation(); }
      })
      .child(h_flex().gap(8).items_center()
        .child(icon(danger ? "trash" : p.mode === "rename" ? "pencil" : p.mode === "new-folder" ? "folder-plus" : "file-plus", 16, danger ? t.ansi1 : t.accent))
        .child(div().flex_1().min_w(0).text_size(14.5).font_semibold().truncate().child(title)))
      .child(div().text_size(11.5).text_color(t.dim).truncate().child(`In ${where ? `${M.baseName(p.root)}/${where}` : M.baseName(p.root)}`))
      .when(this.asks, el => el.child(div().h(34).px(10).flex().items_center().rounded(8).border_1().border_color(this.error ? t.ansi1 : t.accent).bg(t.background)
        .child(Input.new(this.input).w_full().text_size(13).text_color(t.foreground))))
      .when(Boolean(detail), el => el.child(div().text_size(12.5).text_color(t.muted).child(detail)))
      .when(Boolean(this.error), el => el.child(div().text_size(12).text_color(t.ansi1).child(this.error)))
      .child(h_flex().pt(4).gap(8).justify_end()
        .child(button("fx-cancel", "Cancel", false, () => this.close()))
        .child(button("fx-go", this.busy ? "Working…" : go, true, (_e, cx) => this.submit(cx))));
  }
}
