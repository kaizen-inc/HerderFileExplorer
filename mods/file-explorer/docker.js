// "File Explorer: Show or hide" (and its key) open this mod as an overlay
// (`mod.open`). That copy shows nothing: it hides or shows the explorer of
// the shown layout, or docks the explorer into a layout that has none yet,
// then closes. So the explorer works in any layout, Herdr's own or a
// community one, installed before or after it, without either knowing the
// other.
import { div } from "gpui-kit";
import { props, closeOverlay, layout, shared, run, appHome, readTextFile, writeTextFile, notify } from "herdr";
import { explorerId, dock, dockedCopy, isShipped, copyName } from "./dock.js";

const json = tree => `${JSON.stringify(tree, null, 2)}\n`;

export class Docker {
  init(cx) {
    cx.spawn(async cx => {
      await cx.sleep(0);
      try {
        await this.place();
      } catch (error) {
        notify({ title: "File Explorer", body: String(error?.message ?? error), level: "error" });
      } finally {
        closeOverlay(props().overlay);
      }
    });
  }

  async place() {
    const name = shared("layout");
    const tree = layout();
    const id = explorerId(tree);
    if (id) { run("layout.toggle", { id }); return; }
    if (!isShipped(name)) { run("layout.set", { layout: dock(tree) }); return; }

    // Herdr's own layouts are read-only: use (or make) a personal copy.
    const target = copyName(name);
    const folder = `${appHome().replace(/[\\/]+$/, "")}/layouts`;
    const existing = await readTextFile(`${folder}/${target}.json`);
    if (existing == null) {
      const source = await readTextFile(`${folder}/${name}.json`);
      await writeTextFile(`${folder}/${target}.json`, json(dockedCopy(source ? JSON.parse(source) : tree)), null);
    } else if (!explorerId(JSON.parse(existing))) {
      await writeTextFile(`${folder}/${target}.json`, json(dock(JSON.parse(existing))), existing);
    }
    run("layout.switch", { name: target });
    notify({
      title: "File Explorer",
      body: `Herdr's own "${name}" layout is read-only, so the explorer is in your copy "${target}". Ctrl+Shift+L switches layouts.`,
      level: "info",
    });
  }

  render() {
    return div();
  }
}
