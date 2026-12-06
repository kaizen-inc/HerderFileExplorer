// Seats the File Explorer in a Herdr layout and binds its toggle key.
//
//   node scripts/setup.mjs dock   [--home DIR] [--layout NAME] [--width PX]
//   node scripts/setup.mjs undock [--home DIR] [--layout NAME]
//   node scripts/setup.mjs keys   [--home DIR] [--key CHORD]
//   node scripts/setup.mjs unkeys [--home DIR]
//
// dock puts a block `file-explorer` on the right of the terminals (inside
// `work-body` when the layout has one, as Herdr's own Files panel sits), after
// backing the layout up as <name>.json.bak-<time>. Herdr's own layouts are
// read-only, so for those it writes a personal copy, <name>-explorer, the
// same copy the mod makes when its toggle runs there. undock without
// --layout removes the explorer from every personal layout.
//
// The placement logic is the mod's own (mods/file-explorer/dock.js): the
// toggle docks the explorer into any layout it is missing from at run time,
// so installing a layout later (grouped-spaces, say) needs no step here.
import { existsSync, readFileSync, readdirSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BLOCK_ID, MOD, block, copyName, dock, dockedCopy, explorerId, isShipped, strip } from "../mods/file-explorer/dock.js";

export { BLOCK_ID, MOD, block, dock, strip };
export const DEFAULT_KEY = "ctrl-shift-j";
/** The toggle: shows or hides the explorer, docking it first where it is missing. */
export const TOGGLE = `mod.open:${MOD}`;
const OLD_TOGGLE = `layout.toggle:${BLOCK_ID}`;

/** Adds the toggle key to keys.json's global section unless that key is taken. */
export function bindKey(keys, chord = DEFAULT_KEY) {
  const next = structuredClone(keys ?? {});
  next.global ??= {};
  for (const [bound, action] of Object.entries(next.global)) if (action === OLD_TOGGLE) next.global[bound] = TOGGLE;
  if (Object.values(next.global).includes(TOGGLE)) return { keys: next, result: "already bound" };
  if (next.global[chord] !== undefined) return { keys: next, result: `${chord} is already ${JSON.stringify(next.global[chord])}; not replaced` };
  next.global[chord] = TOGGLE;
  return { keys: next, result: `bound ${chord}` };
}

export function unbindKey(keys) {
  const next = structuredClone(keys ?? {});
  for (const [chord, action] of Object.entries(next.global ?? {})) if (action === TOGGLE || action === OLD_TOGGLE) delete next.global[chord];
  return next;
}

/**
 * Plans a dock into the named layout: the file to write and its tree. A
 * shipped layout is copied to <name>-explorer (an existing copy is reused).
 */
export function planDock(home, name, width = 340) {
  const read = file => JSON.parse(readFileSync(file, "utf8"));
  const file = n => join(home, "layouts", `${n}.json`);
  if (isShipped(name)) {
    const target = copyName(name);
    if (existsSync(file(target))) {
      const tree = read(file(target));
      return { name: target, file: file(target), before: tree, after: explorerId(tree) ? tree : dock(tree, width), copied: false };
    }
    if (!existsSync(file(name))) throw new Error(`No layout ${file(name)}`);
    return { name: target, file: file(target), before: null, after: dockedCopy(read(file(name)), width), copied: true };
  }
  if (!existsSync(file(name))) throw new Error(`No layout ${file(name)}`);
  const tree = read(file(name));
  return { name, file: file(name), before: tree, after: dock(tree, width), copied: false };
}

function personalLayouts(home) {
  const folder = join(home, "layouts");
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter(f => f.endsWith(".json")).map(f => f.slice(0, -5)).filter(n => !isShipped(n));
}

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[i + 1]?.startsWith("--") ? true : argv[++i] ?? true;
    else out._.push(argv[i]);
  }
  return out;
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");
const write = (file, tree) => writeFileSync(file, `${JSON.stringify(tree, null, 2)}\n`);

function main() {
  const a = args(process.argv.slice(2));
  const home = a.home || process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app");
  const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback);
  const [command] = a._;
  if (command === "dock") {
    const name = a.layout || readJson(join(home, "shared.json"), {}).layout || "main";
    const plan = planDock(home, name, Number(a.width) || 340);
    if (plan.before && JSON.stringify(plan.before) === JSON.stringify(plan.after)) { console.log(`${plan.name}: already has the explorer`); return; }
    if (plan.before) {
      const backup = `${plan.file}.bak-${stamp()}`;
      copyFileSync(plan.file, backup);
      write(plan.file, plan.after);
      console.log(`${plan.name}: docked the explorer on the right (block "${BLOCK_ID}"); previous layout kept as ${backup}`);
    } else {
      write(plan.file, plan.after);
      console.log(`"${name}" is one of Herdr's own layouts, which are read-only, so the explorer is in a copy of it: "${plan.name}".\nSwitch to it with Ctrl+Shift+L, or: herdr-app do layout.switch '{"name":"${plan.name}"}'`);
    }
    if (isShipped(name) && !plan.copied) console.log(`Switch to "${plan.name}" with Ctrl+Shift+L to see it.`);
    return;
  }
  if (command === "undock") {
    const names = a.layout ? [a.layout] : personalLayouts(home);
    for (const name of names) {
      if (isShipped(name)) { console.log(`${name}: one of Herdr's own layouts; nothing to remove`); continue; }
      const file = join(home, "layouts", `${name}.json`);
      if (!existsSync(file)) continue;
      const layout = JSON.parse(readFileSync(file, "utf8"));
      const next = strip(structuredClone(layout));
      if (JSON.stringify(next) === JSON.stringify(layout)) continue;
      const backup = `${file}.bak-${stamp()}`;
      copyFileSync(file, backup);
      write(file, next);
      console.log(`${name}: removed the explorer; previous layout kept as ${backup}`);
    }
    return;
  }
  if (command === "keys" || command === "unkeys") {
    const file = join(home, "keys.json");
    const keys = readJson(file, null);
    if (!keys) { console.log("No keys.json yet; skipped the shortcut (use the palette: File Explorer: Show or hide)"); return; }
    if (command === "keys") {
      const { keys: next, result } = bindKey(keys, a.key || DEFAULT_KEY);
      if (JSON.stringify(next) !== JSON.stringify(keys)) writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
      console.log(`keys.json: ${result}`);
    } else {
      const next = unbindKey(keys);
      if (JSON.stringify(next) !== JSON.stringify(keys)) writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
      console.log("keys.json: toggle key removed");
    }
    return;
  }
  console.error("Usage: node scripts/setup.mjs dock|undock|keys|unkeys [--home DIR] [--layout NAME] [--key CHORD] [--width PX]");
  process.exit(1);
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/setup.mjs")) {
  try { main(); } catch (error) { console.error(error.message); process.exit(1); }
}
