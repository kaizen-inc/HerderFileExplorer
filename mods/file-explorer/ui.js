// Small drawing helpers shared by the explorer, its menu and dialogs, and the viewer.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";

/** A theme color by name, or a "#rrggbb" as is. */
export const colorOf = (color, t) => (color?.startsWith("#") ? color : t[color] ?? t.muted);

/** One of this mod's Lucide glyphs, tinted. */
export const icon = (name, size, color) => svg(`mods/file-explorer/icons/${name}.svg`).size(size).flex_none().text_color(color);

/** Draws an icon description from model.iconFor at `size` px. */
export function iconView(desc, size, t) {
  if (desc.kind === "badge") {
    const long = desc.label.length > 2;
    return div().w(size).h(size).flex_none().rounded(Math.max(2, size / 5)).bg(desc.bg)
      .flex().items_center().justify_center().overflow_hidden()
      .text_size(size * (long ? 0.4 : 0.52)).font_bold().text_color(desc.fg).whitespace_nowrap()
      .child(desc.label);
  }
  // Brand marks fill their box; Lucide strokes read lighter, so they get a bit more.
  const inner = desc.kind === "brand" ? Math.round(size * 0.86) : size;
  return div().w(size).h(size).flex_none().flex().items_center().justify_center()
    .child(svg(desc.path).size(inner).text_color(colorOf(desc.color, t)));
}

/** Git status code -> the theme color it is drawn in. */
export function statusColor(code, t) {
  switch (code) {
    case "M": return t.ansi3;
    case "A": case "?": return t.ansi2;
    case "D": case "U": return t.ansi1;
    case "R": return t.ansi4;
    default: return t.muted;
  }
}

/** The letter shown at a row's end. */
export const statusLetter = code => (code === "?" ? "U" : code === "U" ? "!" : code);

/** A small icon button with a tooltip. */
export function iconButton(id, glyph, tip, t, onClick, { active = false, disabled = false, size = 14 } = {}) {
  return h_flex().id(id).w(24).h(24).flex_none().items_center().justify_center().rounded(5)
    .when(active, el => el.bg(t.selected))
    .when(!disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click(onClick))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .tooltip(tip)
    .child(icon(glyph, size, disabled ? t.dim : active ? t.accent : t.muted));
}
