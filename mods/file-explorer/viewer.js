// "Open in pane": one file beside the terminals, with the explorer's preview
// tabs. Props: { role: "viewer", file, on, top?, rel? }. Follows changes on disk.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, theme, settings, watchFolder, checking } from "herdr";
import * as M from "./model.js";
import * as P from "./platform.js";
import { Preview, previewTabs, previewBody } from "./preview.js";
import { iconView, iconButton, statusColor } from "./ui.js";

export class Viewer {
  init(cx) {
    this.preview = new Preview();
    this.box = { width: 600, height: 400 };
    const p = props() ?? {};
    this.file = (p.file ?? "").replace(/\\/g, "/");
    this.on = p.on ?? null;
    this.load(cx, p);
  }

  close() { this.watch?.cancel(); this.preview.release(); }

  load(cx, p) {
    cx.spawn(async cx => {
      const dir = M.parentOf(this.file) || this.file;
      const top = p.top ?? (await P.repoTop(dir, this.on));
      this.windows = (await P.shellOf(this.on)) === "ps";
      const rel = top && this.file.toLowerCase().startsWith(`${top.toLowerCase()}/`) ? this.file.slice(top.length + 1) : M.baseName(this.file);
      this.top = top; this.rel = rel;
      await this.status();
      this.preview.show(this.target(), cx);
      cx.notify();
      if (!this.on && !checking()) this.follow(dir, cx);
    });
  }

  async status() {
    if (!this.top) { this.state = null; return; }
    const r = await P.git(["status", "--porcelain=v2", "-z", "--untracked-files=all", "--", this.rel], this.top, this.on).catch(() => null);
    this.state = r?.code === 0 ? M.parseStatus(r.stdout).files.get(this.rel) ?? null : null;
  }

  target() {
    return {
      abs: this.file, rel: this.rel, repoRel: this.rel, name: M.baseName(this.file), dir: false, on: this.on, top: this.top,
      status: this.state, display: M.nativePath(this.file, this.windows),
    };
  }

  /** Reloads when the file changes on disk. */
  follow(dir, cx) {
    cx.spawn(async cx => {
      try {
        for (;;) {
          this.watch = watchFolder(dir);
          const paths = await this.watch;
          if (!paths.some(p => p.replace(/\\/g, "/").toLowerCase() === this.file.toLowerCase() || p.replace(/\\/g, "/") === dir)) continue;
          await cx.sleep(250);
          await this.status();
          this.preview.target = this.target();
          this.preview.refresh(cx);
          cx.notify();
        }
      } catch { /* the pane closed */ }
    });
  }

  render(cx) {
    const t = theme(), p = this.preview, target = p.target;
    const name = M.baseName(this.file);
    const tools = h_flex().gap(1).items_center()
      .when(M.isMarkdown(name) && p.tab === "preview", el => el.child(iconButton("fxv-md", p.markdownSource ? "eye" : "file-code", p.markdownSource ? "Show rendered" : "Show source", t, (_e, cx) => { p.markdownSource = !p.markdownSource; if (!p.markdownSource) { p.code?.release(); p.code = null; } cx.notify(); }, { size: 13 })))
      .child(iconButton("fxv-refresh", "refresh", "Reload", t, async (_e, cx) => { await this.status(); p.target = this.target(); p.refresh(cx); cx.notify(); }, { size: 13 }))
      .child(iconButton("fxv-copy", "copy", "Copy path", t, (_e, cx) => cx.write_to_clipboard(M.nativePath(this.file, this.windows)), { size: 13 }))
      .when(!this.on, el => el.child(iconButton("fxv-open", "external-link", "Open with default app", t, () => P.openDefault(this.file).catch(() => null), { size: 13 })));
    return v_flex().id("fxv-root").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .child(h_flex().h(34).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(iconView(M.iconFor(name), 16, t))
        .child(div().min_w(0).font_semibold().truncate().text_color(target?.status ? statusColor(target.status.code, t) : t.foreground).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(this.top ? M.parentOf(this.rel) : M.nativePath(M.parentOf(this.file), this.windows)))
        .when(Boolean(target?.status), el => el.child(div().text_size(11).text_color(statusColor(target.status.code, t)).child(M.describeStatus(target.status)))))
      .child(previewTabs(p, t, cx, tools))
      .child(v_flex().id("fxv-body").flex_1().min_h(0)
        .on_size_change((size, cx) => { const z = Number(settings().zoom) || 1; this.box = { width: size.width / z, height: size.height / z }; cx.notify(); })
        .child(previewBody(p, t, cx, this.box)));
  }
}
