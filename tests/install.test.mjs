import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bindKey, block, dock, strip, unbindKey } from "../scripts/setup.mjs";
import { explorerId, dockedCopy } from "../mods/file-explorer/dock.js";

// The stock "main"-style tree: a sidebar, then tabs over a row of terminals and a hidden panel.
const layout = () => ({
  id: "root", type: "row", titlebar: "none",
  children: [
    { id: "sidebar", type: "column", children: [{ id: "spaces", type: "block", content: { mod: "spaces" } }] },
    { id: "work", type: "column", children: [
      { id: "tabs", type: "block", content: { mod: "tabs" } },
      { id: "work-body", type: "row", children: [{ id: "main", type: "block", content: { tab: "active" } }, { id: "panel", type: "column", hidden: true, children: [] }] },
    ] },
    { id: "b123", type: "block", size: { px: 340 }, content: { mod: "file-explorer" } },
  ],
});

test("docks on the right of the terminals, replacing Herdr's own auto-dock", () => {
  const next = dock(layout(), 360);
  assert.deepEqual(next.children.map(c => c.id), ["sidebar", "work"]);
  const body = next.children[1].children[1];
  assert.deepEqual(body.children.map(c => c.id), ["main", "panel", "file-explorer"]);
  assert.deepEqual(body.children[2], { ...block(360) });
  assert.deepEqual(dock(next), dock(layout()), "docking twice changes nothing more");
  assert.equal(JSON.stringify(strip(structuredClone(next))).includes("file-explorer"), false);
});

test("docks beside the active tab, or at a row root, and refuses otherwise", () => {
  const plain = { id: "root", type: "column", children: [{ id: "r", type: "row", children: [{ id: "m", type: "block", content: { tab: "active" } }] }] };
  assert.deepEqual(dock(plain).children[0].children.map(c => c.id), ["m", "file-explorer"]);
  const row = { id: "root", type: "row", children: [{ id: "m", type: "column", children: [] }] };
  assert.deepEqual(dock(row).children.map(c => c.id), ["m", "file-explorer"]);
  assert.throws(() => dock({ id: "root", type: "column", children: [{ id: "m", type: "block", content: { tab: "active" } }] }));
});

test("binds the toggle key only where it is free", () => {
  const keys = { global: { "ctrl-shift-b": "layout.toggle:sidebar" } };
  const bound = bindKey(keys);
  assert.equal(bound.keys.global["ctrl-shift-j"], "mod.open:file-explorer");
  assert.equal(bindKey(bound.keys).result, "already bound");
  const taken = bindKey({ global: { "ctrl-shift-j": "tab.new" } });
  assert.equal(taken.keys.global["ctrl-shift-j"], "tab.new");
  assert.match(taken.result, /not replaced/);
  assert.deepEqual(unbindKey(bound.keys), keys);
  const old = bindKey({ global: { "ctrl-shift-j": "layout.toggle:file-explorer" } });
  assert.deepEqual(old.keys.global, { "ctrl-shift-j": "mod.open:file-explorer" }, "an earlier install's key moves to the docking toggle");
  assert.deepEqual(unbindKey({ global: { "ctrl-shift-j": "layout.toggle:file-explorer" } }).global, {});
});

// grouped-spaces (a community layout) is Herdr's main with another sidebar mod.
const grouped = () => {
  const tree = layout();
  tree.children.pop();
  tree.children[0].children[0].content.mod = "grouped-spaces";
  return tree;
};

test("the explorer needs no other layout, and joins one installed before or after it", () => {
  // Alone, on Herdr's own (read-only) layout: a personal copy holds it.
  const copy = dockedCopy({ ...grouped(), cloned_from: { name: "main", version: "x" } });
  assert.equal(explorerId(copy), "file-explorer");
  assert.equal(copy.cloned_from, undefined, "no half-filled clone marker");
  // grouped-spaces first, then the explorer; or the explorer first, then the toggle in grouped-spaces:
  // both are the same dock of the same tree, and they leave the grouping sidebar as it was.
  const docked = dock(grouped());
  assert.equal(explorerId(docked), "file-explorer");
  assert.deepEqual(docked.children[0], grouped().children[0]);
  assert.deepEqual(dock(docked), docked);
  assert.equal(explorerId(grouped()), null);
  // A block placed by hand under another id is the explorer too (the toggle shows or hides that one).
  const own = grouped();
  own.children.push({ id: "mine", type: "block", content: { mod: "file-explorer" } });
  assert.equal(explorerId(own), "mine");
  own.children.push({ id: "v", type: "block", content: { mod: "file-explorer", props: { role: "viewer" } } });
  assert.equal(explorerId({ id: "r", type: "row", children: [own.children.at(-1)] }), null, "a viewer is not the explorer");
});

test("the mod's docking module is pure, so the mod and the installer share it", () => {
  const source = readFileSync("mods/file-explorer/dock.js", "utf8");
  assert.doesNotMatch(source, /^import /m);
  const mod = JSON.parse(readFileSync("mods/file-explorer/mod.json", "utf8"));
  assert.deepEqual(mod.palette[0], { ...mod.palette[0], command: "mod.open", args: { name: "file-explorer" } });
});

test("every brand icon the explorer uses ships with Herdr App 0.1.18", () => {
  const shipped = new Set("agent amp ansible antigravity apt astro biome brew bun caddy cargo claude cmake codex command-code composer copilot crush curl cursor dart deno django-admin dnf docker dotnet dsh-tui electron emacs erl esbuild eslint expo fastapi ffmpeg flask flutter fly gcloud gemini gh ghci git glab go goose gradle grok helm hermes htop hx iex java jest julia jupyter kimi kiro kotlin kubectl lazygit less lua make mastracode mongosh muse mvn mysql nano netlify next nginx nix node npm nuxt nvim ocaml ollama omp opencode pacman perl php pi pig pnpm podman poetry prettier prime-agent prisma program psql pytest python qoder r redis-cli rg ruby ruff scala shell sqlite3 ssh supabase swift tauri terraform tmux tsc turbo uv vercel vim vite vitest webpack wrangler yarn zig".split(" "));
  for (const file of readdirSync("mods/file-explorer").filter(f => f.endsWith(".js"))) {
    const source = readFileSync(join("mods/file-explorer", file), "utf8");
    for (const [, name] of source.matchAll(/brand\("([\w-]+)"/g)) assert.ok(shipped.has(name), `${file}: icons/${name}.svg is not shipped`);
    for (const [, name] of source.matchAll(/"icons\/([\w-]+)\.svg"/g)) assert.ok(shipped.has(name), `${file}: icons/${name}.svg is not shipped`);
  }
});

test("the installer copies the mod, docks it, binds the key, updates and uninstalls", t => {
  const home = mkdtempSync(join(tmpdir(), "fx-install-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "layouts"));
  writeFileSync(join(home, "layouts", "mine.json"), JSON.stringify(layout()));
  writeFileSync(join(home, "shared.json"), JSON.stringify({ layout: "mine" }));
  writeFileSync(join(home, "keys.json"), JSON.stringify({ global: {} }));
  const run = (...args) => spawnSync("bash", ["install.sh", ...args], { encoding: "utf8", env: { ...process.env, HERDR_APP_HOME: home } });

  let r = run();
  assert.equal(r.status, 0, r.stderr);
  const mod = join(home, "mods", "file-explorer");
  for (const f of ["main.js", "explorer.js", "model.js", "platform.js", "preview.js", "overlays.js", "viewer.js", "ui.js", "mod.json", "icons/folder.svg", "icons/LICENSE-Lucide.txt"]) assert.ok(existsSync(join(mod, f)), f);
  const docked = JSON.parse(readFileSync(join(home, "layouts", "mine.json"), "utf8"));
  assert.deepEqual(docked.children[1].children[1].children.map(c => c.id), ["main", "panel", "file-explorer"]);
  assert.ok(readdirSync(join(home, "layouts")).some(f => f.startsWith("mine.json.bak-")));
  assert.equal(JSON.parse(readFileSync(join(home, "keys.json"), "utf8")).global["ctrl-shift-j"], "mod.open:file-explorer");
  // Docked into a second layout later (by the toggle), it still leaves with the uninstall.
  writeFileSync(join(home, "layouts", "grouped-spaces.json"), JSON.stringify(dock(grouped())));

  assert.equal(run().status, 1, "a second install refuses to overwrite");
  writeFileSync(join(mod, "main.js"), "// old");
  r = run("--update");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(mod, "main.js"), "utf8"), readFileSync("mods/file-explorer/main.js", "utf8"));

  r = run("--uninstall");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(mod));
  assert.ok(!readFileSync(join(home, "layouts", "mine.json"), "utf8").includes("file-explorer"));
  assert.ok(!readFileSync(join(home, "layouts", "grouped-spaces.json"), "utf8").includes("file-explorer"));
  assert.equal(JSON.parse(readFileSync(join(home, "keys.json"), "utf8")).global["ctrl-shift-j"], undefined);
});

test("on Herdr's own layout it docks into a personal copy and leaves the original alone", t => {
  const home = mkdtempSync(join(tmpdir(), "fx-shipped-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "layouts"));
  const stock = grouped();
  writeFileSync(join(home, "layouts", "main.json"), JSON.stringify(stock));
  const dockMain = () => spawnSync("node", ["scripts/setup.mjs", "dock", "--home", home, "--layout", "main"], { encoding: "utf8" });
  let r = dockMain();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /main-explorer/);
  assert.deepEqual(JSON.parse(readFileSync(join(home, "layouts", "main.json"), "utf8")), stock);
  const copy = JSON.parse(readFileSync(join(home, "layouts", "main-explorer.json"), "utf8"));
  assert.equal(explorerId(copy), "file-explorer");
  r = dockMain();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /already has the explorer/);
});
