// File Explorer for Herdr: a Git-aware file tree with rich icons, search,
// a Changes view, previews and file operations, docked on the right.
//
// One mod, five roles, picked by props().role:
//   (none)  the explorer panel (layout block "file-explorer")
//   menu    its right-click menu (a popup)
//   dialog  new / rename / delete / discard (a dialog)
//   viewer  a file in a pane beside the terminals ("Open in pane")
// Opened with mod.open (the palette's Show or hide, or its key) it is the
// docker: it shows or hides the explorer, docking it into the shown layout
// first when that layout has none.
import { View } from "gpui-kit";
import { props } from "herdr";
import { Explorer } from "./explorer.js";
import { Menu, Dialog } from "./overlays.js";
import { Viewer } from "./viewer.js";
import { Docker } from "./docker.js";

const ROLES = { menu: Menu, dialog: Dialog, viewer: Viewer };

export default class FileExplorer extends View {
  init(_props, cx) {
    const p = props() ?? {};
    const Role = ROLES[p.role] ?? (p.overlay ? Docker : Explorer);
    this.part = new Role();
    this.part.init(cx);
  }

  render(cx) {
    return this.part.render(cx);
  }

  async close(cx) {
    await this.part.close?.(cx);
  }
}
