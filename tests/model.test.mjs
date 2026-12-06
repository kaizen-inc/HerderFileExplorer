import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import {
  ancestors, buildRows, changeRows, describeStatus, extOf, fitInside, fuzzyScore, hunksOf, iconFor, ignoredTester, imageSize,
  languageOf, matchedIndices, nameProblem, parseLog, parseStatus, rollUp, searchPaths, sortEntries, summarize, timeAgo, humanSize,
  uniqueName, webUrl, diffRows,
} from "../mods/file-explorer/model.js";

const porcelain = [
  "# branch.oid 1234567890abcdef",
  "# branch.head feature/explorer",
  "# branch.upstream origin/feature/explorer",
  "# branch.ab +2 -1",
  "1 .M N... 100644 100644 100644 aaa bbb src/app.js",
  "1 A. N... 000000 100644 100644 000 ccc src/new file.ts",
  "1 MM N... 100644 100644 100644 aaa bbb README.md",
  "1 .D N... 100644 100644 000000 aaa aaa docs/old.md",
  "2 R. N... 100644 100644 100644 aaa aaa R100 lib/renamed.js",
  "lib/original.js",
  "u UU N... 100644 100644 100644 100644 a b c conflict.txt",
  "? notes/todo.txt",
  "! node_modules/",
  "! debug.log",
  "",
].join("\0");

test("parses porcelain v2 branch and entries, including spaces and renames", () => {
  const { branch, files, ignored } = parseStatus(porcelain);
  assert.deepEqual(branch, { oid: "1234567890abcdef", head: "feature/explorer", upstream: "origin/feature/explorer", ahead: 2, behind: 1 });
  assert.deepEqual(files.get("src/app.js"), { code: "M", staged: false, unstaged: true });
  assert.deepEqual(files.get("src/new file.ts"), { code: "A", staged: true, unstaged: false });
  assert.deepEqual(files.get("README.md"), { code: "M", staged: true, unstaged: true });
  assert.equal(files.get("docs/old.md").code, "D");
  assert.deepEqual(files.get("lib/renamed.js"), { code: "R", staged: true, unstaged: false, orig: "lib/original.js" });
  assert.equal(files.get("conflict.txt").code, "U");
  assert.equal(files.get("notes/todo.txt").code, "?");
  assert.equal(files.has("lib/original.js"), false);
  assert.deepEqual(ignored, ["node_modules/", "debug.log"]);
});

test("detached heads and initial commits parse to null", () => {
  const { branch } = parseStatus("# branch.oid (initial)\0# branch.head (detached)\0");
  assert.equal(branch.oid, null);
  assert.equal(branch.head, null);
});

test("folders roll up counts and their weightiest change", () => {
  const { files } = parseStatus(porcelain);
  const folders = rollUp(files);
  assert.deepEqual(folders.get("src"), { count: 2, code: "M", staged: 1 });
  assert.equal(folders.get("docs").code, "D");
  assert.equal(folders.get("notes").code, "?");
  assert.equal(folders.has(""), false);
  assert.deepEqual(summarize(files), { changed: 6, staged: 3, untracked: 1, conflicts: 1, total: 7 });
  assert.equal(describeStatus(files.get("README.md")), "Modified (partly staged)");
  assert.equal(describeStatus(null), "Unchanged");
});

test("ignored paths cover their folders' contents", () => {
  const isIgnored = ignoredTester(["node_modules/", "debug.log", "build/out/"]);
  assert.ok(isIgnored("node_modules"));
  assert.ok(isIgnored("node_modules/react/index.js"));
  assert.ok(isIgnored("debug.log"));
  assert.ok(isIgnored("build/out"));
  assert.ok(!isIgnored("build"));
  assert.ok(!isIgnored("node_modules2"));
});

test("rows: folders first, natural order, hidden and ignored filters, ghosts for deleted files", () => {
  const { files, ignored } = parseStatus(porcelain);
  const git = { files, folders: rollUp(files), isIgnored: ignoredTester(ignored) };
  const listing = new Map([
    ["", [{ name: "src", dir: true }, { name: "file10.txt", dir: false }, { name: "file2.txt", dir: false }, { name: ".env", dir: false }, { name: "node_modules", dir: true }, { name: "docs", dir: true }]],
    ["docs", [{ name: "guide.md", dir: false }]],
  ]);
  let { rows } = buildRows(listing, new Set(["docs", "src"]), git);
  assert.deepEqual(rows.map(r => r.path), ["docs", "docs/guide.md", "docs/old.md", "node_modules", "src", ".env", "file2.txt", "file10.txt"]);
  assert.ok(rows.find(r => r.path === "docs/old.md").ghost);
  assert.ok(rows.find(r => r.path === "src").loading);
  assert.equal(rows.find(r => r.path === "docs").folder.code, "D");
  ({ rows } = buildRows(listing, new Set(), git, { hidden: false, ignored: false }));
  assert.deepEqual(rows.map(r => r.path), ["docs", "src", "file2.txt", "file10.txt"]);
  ({ rows } = buildRows(listing, new Set(["docs"]), git, { limit: 2 }));
  assert.equal(rows.length, 2);
});

test("the changes view builds a tree from Git alone", () => {
  const { files } = parseStatus(porcelain);
  const { rows } = changeRows(files);
  assert.deepEqual(rows.map(r => r.path), ["docs", "docs/old.md", "lib", "lib/renamed.js", "notes", "notes/todo.txt", "src", "src/app.js", "src/new file.ts", "conflict.txt", "README.md"]);
  assert.ok(rows.find(r => r.path === "docs/old.md").ghost);
  const folded = changeRows(files, new Set(["src"])).rows;
  assert.ok(!folded.some(r => r.path === "src/app.js"));
});

test("fuzzy search prefers file-name and word-start matches", () => {
  const paths = ["src/components/Button.tsx", "src/utils/strings.ts", "docs/build-notes.md", "lib/bundle.js"];
  assert.equal(searchPaths("btn", paths)[0], "src/components/Button.tsx");
  assert.equal(searchPaths("strings", paths)[0], "src/utils/strings.ts");
  assert.equal(fuzzyScore("zzz", "src/app.js"), -1);
  assert.deepEqual(searchPaths("", paths), []);
  assert.deepEqual(matchedIndices("ab", "xaxb"), [1, 3]);
});

test("ancestors, sorting and names", () => {
  assert.deepEqual(ancestors("a/b/c.txt"), ["a", "a/b"]);
  assert.deepEqual(sortEntries([{ name: "b", dir: false }, { name: "a", dir: true }, { name: "A2", dir: false }, { name: "a10", dir: false }]).map(e => e.name), ["a", "A2", "a10", "b"]);
  assert.equal(extOf(".env"), "");
  assert.equal(extOf("x.TAR.GZ"), "gz");
  assert.equal(uniqueName("a.txt", new Set(["a.txt"])), "a copy.txt");
  assert.equal(uniqueName("a.txt", new Set(["a.txt", "a copy.txt"])), "a copy 2.txt");
  assert.equal(uniqueName("dir", new Set(["dir"])), "dir copy");
  assert.equal(nameProblem("ok.txt"), null);
  assert.equal(nameProblem("sub/ok.txt"), null);
  assert.ok(nameProblem(""));
  assert.ok(nameProblem("../x"));
  assert.ok(nameProblem("a:b", true));
  assert.ok(nameProblem("con.txt", true));
  assert.equal(nameProblem("a:b", false), null);
});

test("icons map names, extensions and folders, and every glyph exists", () => {
  assert.deepEqual(iconFor("package.json"), { kind: "brand", path: "icons/npm.svg", color: "#cb3837" });
  assert.equal(iconFor("main.py").path, "icons/python.svg");
  assert.equal(iconFor("index.ts").label, "TS");
  assert.equal(iconFor("types.d.ts").label, "DTS");
  assert.equal(iconFor("app.test.ts").path, "mods/file-explorer/icons/flask.svg");
  assert.equal(iconFor("Dockerfile.dev").path, "icons/docker.svg");
  assert.equal(iconFor("src", { dir: true }).color, "#42a5f5");
  assert.equal(iconFor("src", { dir: true, open: true }).path, "mods/file-explorer/icons/folder-open.svg");
  assert.equal(iconFor("unknown.zzz").path, "mods/file-explorer/icons/file.svg");
  const shipped = new Set(readdirSync("mods/file-explorer/icons").map(f => f.replace(/\.svg$/, "")));
  const source = readFileSync("mods/file-explorer/model.js", "utf8");
  for (const [, name] of source.matchAll(/glyph\("([\w-]+)"/g)) assert.ok(shipped.has(name), `missing icon ${name}.svg`);
});

test("languages for the code view", () => {
  assert.equal(languageOf("a.tsx"), "js");
  assert.equal(languageOf("lib.rs"), "rust");
  assert.equal(languageOf("Build.kt"), "java");
  assert.equal(languageOf("Cargo.toml"), "yaml");
  assert.equal(languageOf("Dockerfile"), "bash");
  assert.equal(languageOf(".env.local"), "bash");
  assert.equal(languageOf("Makefile"), "make");
  assert.equal(languageOf("notes.weird"), "text");
});

test("formats", () => {
  assert.equal(humanSize(512), "512 B");
  assert.equal(humanSize(1536), "1.5 KB");
  assert.equal(humanSize(20 * 1024 * 1024), "20 MB");
  const now = Date.UTC(2026, 0, 10);
  assert.equal(timeAgo(now - 10_000, now), "just now");
  assert.equal(timeAgo(now - 5 * 60_000, now), "5 min ago");
  assert.equal(timeAgo(now - 3 * 86_400_000, now), "3 days ago");
});

test("diffs and logs", () => {
  const rows = diffRows(hunksOf("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-old\n+new\n same\n"));
  assert.deepEqual(rows, [
    { kind: "@", text: "@@ -1,2 +1,2 @@" },
    { kind: "-", number: 1, text: "old" },
    { kind: "+", number: 1, text: "new" },
    { kind: " ", number: 2, text: "same" },
  ]);
  const log = parseLog("abc\x1fa\x1fAda\x1f1700000000\x1fFix: it\x1e\ndef\x1fd\x1fBo\x1f1700000100\x1fAdd\x1e");
  assert.deepEqual(log[0], { hash: "abc", short: "a", author: "Ada", at: 1700000000000, subject: "Fix: it" });
  assert.equal(log.length, 2);
});

test("web links for common remotes", () => {
  assert.equal(webUrl("git@github.com:kaizen-inc/x.git", "main", "src/a b.js", 3), "https://github.com/kaizen-inc/x/blob/main/src/a%20b.js#L3");
  assert.equal(webUrl("https://token@github.com/o/r.git", "feat/x", "README.md"), "https://github.com/o/r/blob/feat/x/README.md");
  assert.equal(webUrl("ssh://git@gitlab.com:22/g/p.git", "dev", "a.txt"), "https://gitlab.com/g/p/-/blob/dev/a.txt");
  assert.equal(webUrl("https://bitbucket.org/o/r.git", "main", "a.txt", 2), "https://bitbucket.org/o/r/src/main/a.txt#lines-2");
  assert.equal(webUrl("https://github.com/o/r", "main", ""), "https://github.com/o/r/tree/main/");
  assert.equal(webUrl("/local/path/repo", "main", "a"), null);
  assert.equal(webUrl("", "main", "a"), null);
});

test("image sizes from headers, and fitting", () => {
  const png = new Uint8Array(24); png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); png.set([0, 0, 1, 0], 16); png.set([0, 0, 0, 200], 20);
  assert.deepEqual(imageSize(png), { width: 256, height: 200 });
  const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 10, 0, 20, 0]);
  assert.deepEqual(imageSize(gif), { width: 10, height: 20 });
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x01, 0x90, 0, 0, 0, 0]);
  assert.deepEqual(imageSize(jpeg), { width: 400, height: 300 });
  assert.equal(imageSize(new Uint8Array([1, 2, 3])), null);
  const preview = readFileSync("tests/fixtures/pixel.png");
  assert.deepEqual(imageSize(preview), { width: 3, height: 2 });
  assert.deepEqual(fitInside({ width: 400, height: 200 }, { width: 200, height: 200 }), { width: 200, height: 100 });
  assert.deepEqual(fitInside({ width: 10, height: 10 }, { width: 300, height: 300 }), { width: 20, height: 20 });
});
