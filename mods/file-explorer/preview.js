// The preview: a file's contents (code, Markdown, pictures), its Git diff,
// its history and its details. Used by the explorer's lower half and by the
// viewer pane ("Open in pane").
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, Scrollbar, v_virtual_list } from "gpui-base";
import { readTextFile, settings, appHome, theme as themeNow } from "herdr";
import * as fs from "fs/promises";
import {
  baseName, countLines, describeStatus, diffRows, extOf, fitInside, humanSize, hunksOf, imageSize, isBinaryName, isImage,
  isMarkdown, languageOf, parseLog, timeAgo, iconFor, formatCount, formatDate,
} from "./model.js";
import { cacheImage, git, stat, listDir } from "./platform.js";
import { iconView, icon } from "./ui.js";

const TEXT_LIMIT = 400000;

/** What a preview shows and how it loads. One per explorer or viewer. */
export class Preview {
  constructor() {
    this.target = null;   // { abs, rel, name, dir, on, top, repoRel, status, ghost }
    this.tab = "preview"; // preview | changes | history | info
    this.markdownSource = false;
    this.reset();
  }

  reset() {
    this.code?.release();
    this.code = null;
    this.content = null;   // { kind, text?, image?, size?, error? }
    this.diff = null;      // { rows, title, error?, longest, gutter }
    this.log = null;       // { entries, error? }
    this.info = null;      // { size, mtime, dir, lines?, entries? }
    this.commit = null;    // a history entry whose diff "changes" shows
    this.loading = new Set();
    this.version = (this.version ?? 0) + 1;
  }

  release() { this.code?.release(); this.code = null; }

  /** Shows another path; keeps the tab when it still applies. */
  show(target, cx) {
    const same = this.target && target && this.target.abs === target.abs && this.target.on === target.on;
    this.target = target;
    if (!same) {
      this.reset();
      this.markdownSource = false;
      if (target?.dir && this.tab === "changes" && !target.status) this.tab = "preview";
      if (!target?.status && !this.commit && this.tab === "changes") this.tab = "preview";
    }
    if (target) this.load(cx, !same);
  }

  /** Reloads what is shown (after a change on disk). */
  refresh(cx) {
    if (!this.target) return;
    const tab = this.tab, commit = this.commit;
    this.reset();
    this.tab = tab; this.commit = commit;
    this.load(cx, true);
  }

  setTab(tab, cx) {
    this.tab = tab;
    if (tab !== "changes") this.commit = null;
    this.load(cx, false);
    cx.notify();
  }

  /** Loads what the current tab needs, once. */
  load(cx, force) {
    const t = this.target, version = this.version;
    if (!t) return;
    const once = (key, body) => {
      if (this.loading.has(key) && !force) return;
      this.loading.add(key);
      cx.spawn(async cx => {
        try { await body(); } catch (e) { if (this.version === version) this.fail(key, e); }
        if (this.version === version) cx.notify();
      });
    };
    const need = this.tab;
    if (need === "preview" && !this.content) once("preview", () => this.loadContent(version));
    if ((need === "info" || need === "preview") && !this.info) once("info", () => this.loadInfo(version));
    if (need === "changes" && !this.diff) once("changes", () => this.loadDiff(version));
    if ((need === "history" || need === "info") && !this.log && t.top) once("history", () => this.loadLog(version));
  }

  fail(key, error) {
    const message = String(error?.message ?? error).replace(/^Error: /, "");
    if (key === "preview") this.content = { kind: "error", error: message };
    else if (key === "changes") this.diff = { rows: [], error: message };
    else if (key === "history") this.log = { entries: [], error: message };
    else if (key === "info") this.info = { error: message };
  }

  async loadInfo(version) {
    const t = this.target;
    if (t.ghost) { this.info = { deleted: true }; return; }
    const info = await stat(t.abs, t.on);
    if (t.dir) {
      const entries = await listDir(t.abs, t.on).catch(() => []);
      info.entries = entries.length;
      info.folders = entries.filter(e => e.dir).length;
    }
    if (this.version === version) this.info = { ...this.info, ...info };
  }

  async loadContent(version) {
    const t = this.target;
    if (t.ghost) { this.content = { kind: "gone" }; return; }
    if (t.dir) {
      // A folder previews its README when it has one.
      const entries = await listDir(t.abs, t.on).catch(() => []);
      const readme = entries.find(e => !e.dir && /^readme(\.(md|markdown|txt|rst))?$/i.test(e.name));
      if (!readme) { this.content = { kind: "folder", entries: entries.length }; return; }
      const text = await readTextFile(`${t.abs}/${readme.name}`, { on: t.on }).catch(() => null);
      if (this.version !== version) return;
      this.content = text === null ? { kind: "folder", entries: entries.length } : { kind: "markdown", text: text.slice(0, TEXT_LIMIT), readme: readme.name };
      return;
    }
    if (isImage(t.name) && !t.on) {
      const info = await stat(t.abs, t.on).catch(() => null);
      const rel = await cacheImage(t.abs, t.on, `${info?.mtime}:${info?.size}`);
      if (this.version !== version) return;
      if (rel) {
        let size = null;
        try {
          const bytes = await fs.readFile(`${appHomeOf()}/${rel}`);
          size = imageSize(bytes.subarray(0, 65536));
        } catch { /* the size is a nicety */ }
        this.content = { kind: "image", image: rel, size, bytes: info?.size };
        if (extOf(t.name) !== "svg") return;
        this.content.svg = true;
        return;
      }
    }
    if (isBinaryName(t.name)) { this.content = { kind: "binary" }; return; }
    const text = await readTextFile(t.abs, { on: t.on });
    if (this.version !== version) return;
    if (text === null) { this.content = { kind: "gone" }; return; }
    if (text.includes("\0")) { this.content = { kind: "binary" }; return; }
    const lines = countLines(text);
    this.info = { ...this.info, lines };
    if (isMarkdown(t.name)) { this.content = { kind: "markdown", text: text.slice(0, TEXT_LIMIT), full: text }; return; }
    this.makeEditor(text, languageOf(t.name));
    this.content = { kind: "text", lines, truncated: text.length > TEXT_LIMIT };
  }

  makeEditor(text, language) {
    const s = settings();
    this.code?.release();
    this.code = EditorState.new({
      language, readonly: true, soft_wrap: false,
      font_family: s.font_family, font_size: Number(s.font_size) || 13,
      value: text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}\n… (file truncated for the preview)` : text,
      syntax: syntaxColors(),
    });
  }

  async loadDiff(version) {
    const t = this.target;
    let lines, title;
    if (this.commit) {
      const r = await git(["show", "--format=", "--no-ext-diff", "--no-color", this.commit.hash, "--", t.repoRel], t.top, t.on);
      if (r.code !== 0) throw new Error(r.stderr);
      lines = hunksOf(r.stdout);
      title = `${this.commit.short} · ${this.commit.subject}`;
    } else if (t.status?.code === "?" || (t.status?.code === "A" && !t.dir)) {
      const text = t.dir ? null : await readTextFile(t.abs, { on: t.on }).catch(() => null);
      if (text === null || text.includes("\0")) lines = ["New file · no text diff"];
      else {
        const body = text.slice(0, TEXT_LIMIT).replace(/\n$/, "").split("\n");
        lines = [`@@ -0,0 +1,${body.length} @@`, ...body.map(l => `+${l}`)];
      }
      title = "New file";
    } else {
      const head = await git(["rev-parse", "--verify", "-q", "HEAD"], t.top, t.on);
      const r = await git(["diff", ...(head.code === 0 ? ["HEAD"] : ["--cached"]), "--no-ext-diff", "--no-textconv", "--no-color", "--", t.repoRel], t.top, t.on);
      if (r.code !== 0) throw new Error(r.stderr);
      lines = hunksOf(r.stdout);
      if (!lines.length) lines = [r.stdout.includes("Binary files") ? "Binary file changed" : "No text changes"];
      title = "Working tree vs HEAD";
    }
    if (this.version !== version) return;
    const rows = diffRows(lines.slice(0, 5000).map(l => (l.length > 2000 ? `${l.slice(0, 2000)}…` : l)));
    const longest = Math.max(0, ...rows.map(r => r.text.length));
    const gutter = Math.max(3, String(Math.max(0, ...rows.map(r => r.number ?? 0))).length);
    const add = rows.filter(r => r.kind === "+").length, del = rows.filter(r => r.kind === "-").length;
    this.diff = { rows, title, longest, gutter, add, del };
  }

  async loadLog(version) {
    const t = this.target;
    const args = ["log", "-n", "60", "--format=%H%x1f%h%x1f%an%x1f%at%x1f%s%x1e", ...(t.dir || !t.repoRel ? [] : ["--follow"]), "--", t.repoRel || "."];
    const r = await git(args, t.top, t.on);
    if (this.version !== version) return;
    this.log = { entries: r.code === 0 ? parseLog(r.stdout) : [], error: r.code === 0 ? null : r.stderr.trim() };
  }

  /** Shows one commit's change to this path in the Changes tab. */
  showCommit(entry, cx) {
    this.commit = entry;
    this.diff = null;
    this.tab = "changes";
    this.load(cx, true);
    cx.notify();
  }
}

let appHomeCache = null;
const appHomeOf = () => (appHomeCache ??= appHome().replace(/\\/g, "/"));

function syntaxColors() {
  const t = themeNow();
  return { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, boolean: t.ansi6, heading: t.ansi4, link: t.ansi6 };
}

// ---------------------------------------------------------------------------
// Drawing.

const TABS = [["preview", "Preview", "eye"], ["changes", "Changes", "git-compare"], ["history", "History", "history"], ["info", "Info", "info"]];

/** The tab strip; `changes` only for changed paths (or a picked commit). */
export function previewTabs(p, t, cx, extra = null, compact = false) {
  const target = p.target;
  const tabs = TABS.filter(([id]) => (id === "changes" ? Boolean(target?.status || p.commit) : id === "history" ? Boolean(target?.top) : true));
  return h_flex().h(30).flex_none().px(6).gap(2).items_center().border_b(1).border_color(t.border)
    .children(tabs.map(([id, label, glyph]) => h_flex().id(`fx-tab-${id}`).h(22).px(7).gap(5).items_center().rounded(5).cursor_pointer()
      .text_size(11.5).text_color(p.tab === id ? t.foreground : t.dim).when(p.tab === id, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => p.setTab(id, cx))
      .tooltip(label)
      .child(icon(glyph, 12, p.tab === id ? t.accent : t.dim)).when(!compact || p.tab === id, el => el.child(label))
      .when(id === "changes" && Boolean(p.diff?.rows?.length) && !p.commit, el => el
        .child(div().text_size(10).text_color(t.ansi2).child(`+${p.diff.add}`)).child(div().text_size(10).text_color(t.ansi1).child(`−${p.diff.del}`)))))
    .child(div().flex_1())
    .when(Boolean(extra), el => el.child(extra));
}

/** The body for the current tab. `box`: the body's size in px, for pictures. */
export function previewBody(p, t, cx, box) {
  const target = p.target;
  if (!target) return note(t, "Select a file to preview it");
  if (p.tab === "changes") return diffView(p, t, cx);
  if (p.tab === "history") return historyView(p, t, cx);
  if (p.tab === "info") return infoView(p, t, cx);
  return contentView(p, t, cx, box);
}

const note = (t, text, color) => div().p(12).text_size(12).text_color(color ?? t.dim).child(text);
const loadingNote = t => h_flex().p(12).gap(8).items_center().text_size(12).text_color(t.dim)
  .child(svg("mods/file-explorer/icons/refresh.svg").size(12).text_color(t.dim).spin(900)).child("Loading…");

function contentView(p, t, cx, box) {
  const c = p.content;
  if (!c) return loadingNote(t);
  const s = settings();
  switch (c.kind) {
    case "text":
      return v_flex().flex_1().min_h(0)
        .child(Editor.new(p.code).font_family(s.font_family).text_size(Number(s.font_size) || 13).flex_1().min_h(0))
        .when(c.truncated, el => el.child(note(t, "Showing the first 400,000 characters")));
    case "markdown": {
      if (p.markdownSource) {
        if (!p.code) p.makeEditor(c.full ?? c.text, "markdown");
        return Editor.new(p.code).font_family(s.font_family).text_size(Number(s.font_size) || 13).flex_1().min_h(0);
      }
      return v_flex().id("fx-md").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).text_size(13).text_color(t.foreground)
        .when(Boolean(c.readme), el => el.child(h_flex().gap(6).pb(8).items_center().text_size(11).text_color(t.dim).child(icon("book-open", 12, t.dim)).child(c.readme)))
        .child(TextView.markdown(`fx-md-${p.version}`, c.text).selectable(true).raw_html(false));
    }
    case "image": {
      const area = { width: Math.max(40, (box?.width ?? 300) - 24), height: Math.max(40, (box?.height ?? 200) - 44) };
      const fit = fitInside(c.size ?? { width: area.width, height: area.height }, area);
      return v_flex().flex_1().min_h(0).items_center().justify_center().gap(8).p(12)
        .child(div().rounded(4).border_1().border_color(t.border).bg(checker(t)).child(image(c.image).w(fit.width).h(fit.height)))
        .child(div().text_size(11).text_color(t.dim).child([c.size ? `${c.size.width} × ${c.size.height} px` : null, humanSize(c.bytes)].filter(Boolean).join(" · ")));
    }
    case "binary": return v_flex().p(14).gap(6).child(div().text_color(t.muted).text_size(12.5).child("Binary file · no text preview"))
      .child(div().text_size(11.5).text_color(t.dim).child("Open it with its app from the menu (right-click), or see Info."));
    case "gone": return note(t, target(p).ghost ? "Deleted · only in Git now. The Changes tab shows what was removed." : "This file is no longer there");
    case "folder": return v_flex().p(14).gap(6).child(div().text_color(t.muted).text_size(12.5).child(`${c.entries} item${c.entries === 1 ? "" : "s"}`))
      .child(div().text_size(11.5).text_color(t.dim).child("A README in this folder would show here."));
    case "error": return note(t, `Cannot preview: ${c.error}`, t.ansi1);
    default: return note(t, "");
  }
}
const target = p => p.target ?? {};
const checker = t => t.raised;

const rowHeight = size => Math.ceil(size * 1.6), charWidth = size => size * 0.62;
const untab = text => text.replace(/[^\t]*\t/g, s => s.slice(0, -1).padEnd((s.length - 1) - ((s.length - 1) % 4) + 4));

function diffView(p, t, cx) {
  const d = p.diff;
  if (!d) return loadingNote(t);
  if (d.error) return note(t, `Cannot show the changes: ${d.error}`, t.ansi1);
  const s = settings(), size = Math.max(10, (Number(s.font_size) || 13) - 1.5);
  const gutter = Math.ceil(d.gutter * charWidth(size)) + 4, height = rowHeight(size);
  const row = r => {
    if (r.kind === "@") return div().w_full().px(10).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(r.text);
    if (r.kind === "") return div().w_full().px(10).h(height).flex_none().truncate().text_color(t.dim).child(r.text);
    return h_flex().w_full().h(height).flex_none().gap(8)
      .when(r.kind === "+", e => e.bg(`${t.ansi2}22`)).when(r.kind === "-", e => e.bg(`${t.ansi1}22`))
      .child(div().w(gutter).flex_none().text_right().text_color(t.dim).child(String(r.number)))
      .child(div().w(10).flex_none().text_color(r.kind === "+" ? t.ansi2 : r.kind === "-" ? t.ansi1 : t.dim).child(r.kind === " " ? "" : r.kind))
      .child(div().flex_1().whitespace_nowrap().child(untab(r.text) || " "));
  };
  return v_flex().flex_1().min_h(0)
    .child(h_flex().h(24).flex_none().px(10).gap(6).items_center().text_size(11).text_color(t.dim).border_b(1).border_color(t.border)
      .child(icon(p.commit ? "git-commit" : "git-compare", 12, t.dim)).child(div().flex_1().min_w(0).truncate().child(d.title ?? ""))
      .when(Boolean(p.commit), el => el.child(h_flex().id("fx-diff-back").px(6).rounded(4).cursor_pointer().hover(s => s.bg(t.hover)).text_color(t.accent)
        .on_click((_e, cx) => { p.commit = null; p.diff = null; p.load(cx, true); cx.notify(); }).child(p.target?.status ? "Show working tree" : "Close"))))
    .child(div().flex_1().min_h(0).relative().font_family(s.font_family ?? "JetBrains Mono").text_size(size)
      .child(div().id("fx-diff-x").size_full().overflow_x_scrollbar()
        .child(div().w_full().min_w(Math.max(240, d.longest * charWidth(size) + gutter + 40)).h_full()
          .child(v_virtual_list("fx-diff", d.rows.length, height, i => String(i), range => d.rows.slice(range.start, range.end).map(row)).size_full())))
      .child(Scrollbar.vertical("fx-diff").absolute().inset_0()));
}

function historyView(p, t, cx) {
  const l = p.log;
  if (!l) return loadingNote(t);
  if (l.error) return note(t, l.error, t.ansi1);
  if (!l.entries.length) return note(t, "No commits yet for this path");
  return v_flex().id("fx-history").flex_1().min_h(0).overflow_y_scrollbar().p(4)
    .children(l.entries.map(entry => v_flex().id(`fx-c-${entry.hash}`).flex_none().px(8).py(5).gap(2).rounded(6).cursor_pointer()
      .when(p.commit?.hash === entry.hash, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .tooltip("Show this commit's change to the file")
      .on_click((_e, cx) => p.showCommit(entry, cx))
      .child(div().text_size(12.5).truncate().child(entry.subject))
      .child(h_flex().gap(6).text_size(11).text_color(t.dim)
        .child(div().font_family(settings().font_family ?? "JetBrains Mono").text_color(t.accent).child(entry.short))
        .child(div().truncate().child(`${entry.author} · ${timeAgo(entry.at)}`)))));
}

function infoView(p, t, cx) {
  const target = p.target, info = p.info, last = p.log?.entries?.[0];
  const rows = [
    ["Name", target.name],
    ["Where", target.display ?? target.abs],
    ["Kind", target.dir ? "Folder" : kindName(target.name)],
    ...(info?.deleted ? [["On disk", "Deleted"]] : []),
    ...(info && !target.dir && info.size !== undefined ? [["Size", `${humanSize(info.size)}${info.size >= 1024 ? ` (${formatCount(info.size)} bytes)` : ""}`]] : []),
    ...(info?.lines !== undefined ? [["Lines", formatCount(info.lines)]] : []),
    ...(p.content?.size ? [["Dimensions", `${p.content.size.width} × ${p.content.size.height} px`]] : []),
    ...(target.dir && info?.entries !== undefined ? [["Contains", `${info.entries} item${info.entries === 1 ? "" : "s"} (${info.folders} folder${info.folders === 1 ? "" : "s"})`]] : []),
    ...(info?.mtime ? [["Modified", `${formatDate(info.mtime)} · ${timeAgo(info.mtime)}`]] : []),
    ...(target.top ? [["Git", target.ignored ? "Ignored" : target.dir ? (target.folder ? `${target.folder.count} change${target.folder.count === 1 ? "" : "s"} inside` : "No changes inside") : describeStatus(target.status)]] : [["Git", "Not in a repository"]]),
    ...(target.status?.orig ? [["Renamed from", target.status.orig]] : []),
    ...(last ? [["Last commit", `${last.short} ${last.subject}`], ["", `${last.author} · ${timeAgo(last.at)}`]] : []),
    ...(target.on ? [["Machine", target.on]] : []),
  ];
  return v_flex().id("fx-info").flex_1().min_h(0).overflow_y_scrollbar().p(10).gap(5).text_size(12)
    .child(h_flex().gap(10).pb(6).items_center().child(iconView(iconFor(target.name, { dir: target.dir }), 28, t)).child(div().text_size(14).font_semibold().truncate().child(target.name)))
    .children(rows.map(([k, v], i) => h_flex().gap(10).items_start()
      .child(div().w(86).flex_none().text_color(t.dim).child(k))
      .child(div().id(`fx-info-${i}`).flex_1().min_w(0).text_color(t.foreground).child(String(v ?? "")))))
    .when(Boolean(info?.error), el => el.child(note(t, info.error, t.ansi1)));
}

function kindName(name) {
  const ext = extOf(name);
  if (isImage(name)) return `${ext.toUpperCase()} image`;
  if (isMarkdown(name)) return "Markdown";
  const known = {
    ts: "TypeScript source", tsx: "TypeScript (React)", js: "JavaScript source", jsx: "JavaScript (React)", mjs: "JavaScript module",
    py: "Python source", rs: "Rust source", go: "Go source", java: "Java source", kt: "Kotlin source", rb: "Ruby source",
    cs: "C# source", c: "C source", cpp: "C++ source", h: "C header", sh: "Shell script", ps1: "PowerShell script",
    json: "JSON", yml: "YAML", yaml: "YAML", toml: "TOML", html: "HTML", css: "CSS", sql: "SQL", xml: "XML",
    swift: "Swift source", dart: "Dart source", php: "PHP source", lua: "Lua source", csv: "CSV table", txt: "Text",
  };
  if (known[ext]) return known[ext];
  return ext ? `${ext.toUpperCase()} file` : "File";
}

