// Runs platform.js for real on this machine (PowerShell on Windows, sh elsewhere)
// against a scratch folder, with a stand-in for Herdr's `herdr` module.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

register("./support/hooks.mjs", import.meta.url);
const P = await import("../mods/file-explorer/platform.js");
const M = await import("../mods/file-explorer/model.js");

const slash = p => p.replace(/\\/g, "/");
let base;
before(() => {
  base = slash(mkdtempSync(join(tmpdir(), "fx-platform-")));
  process.env.FX_APP_HOME = `${base}/app-home`;
});
after(() => rmSync(base, { recursive: true, force: true }));

test("lists folders with hidden, unusual and Unicode names, never .git", async () => {
  const dir = `${base}/list`;
  for (const d of ["sub dir", ".git", "文件夹"]) mkdirSync(`${dir}/${d}`, { recursive: true });
  for (const f of ["a.txt", ".env", "it’s (1).md", "naïve.js"]) writeFileSync(`${dir}/${f}`, "x");
  const entries = await P.listDir(dir, null);
  const names = entries.map(e => e.name).sort();
  assert.deepEqual(names, [".env", "a.txt", "it’s (1).md", "naïve.js", "sub dir", "文件夹"].sort());
  assert.equal(entries.find(e => e.name === "sub dir").dir, true);
  assert.equal(entries.find(e => e.name === "a.txt").dir, false);
  await assert.rejects(P.listDir(`${dir}/missing`, null));
});

test("stat and exists", async () => {
  writeFileSync(`${base}/sized.bin`, Buffer.alloc(1234));
  const s = await P.stat(`${base}/sized.bin`, null);
  assert.equal(s.size, 1234);
  assert.equal(s.dir, false);
  assert.ok(Math.abs(s.mtime - Date.now()) < 120000);
  assert.equal((await P.stat(base, null)).dir, true);
  assert.equal(await P.exists(`${base}/sized.bin`, null), true);
  assert.equal(await P.exists(`${base}/nope`, null), false);
});

test("creates, moves and copies without replacing anything", async () => {
  const dir = `${base}/ops`;
  mkdirSync(dir);
  await P.makeFile(`${dir}/deep/new file.txt`, null);
  assert.equal(readFileSync(`${dir}/deep/new file.txt`, "utf8"), "");
  await assert.rejects(P.makeFile(`${dir}/deep/new file.txt`, null), /already exists/);
  await P.makeFolder(`${dir}/folder/inner`, null);
  assert.ok(existsSync(`${dir}/folder/inner`));
  await assert.rejects(P.makeFolder(`${dir}/folder`, null), /already exists/);
  writeFileSync(`${dir}/folder/inner/x.txt`, "x");
  await P.move(`${dir}/deep/new file.txt`, `${dir}/renamed.txt`, null);
  assert.ok(existsSync(`${dir}/renamed.txt`) && !existsSync(`${dir}/deep/new file.txt`));
  writeFileSync(`${dir}/taken.txt`, "keep");
  await assert.rejects(P.move(`${dir}/renamed.txt`, `${dir}/taken.txt`, null), /already exists/);
  assert.equal(readFileSync(`${dir}/taken.txt`, "utf8"), "keep");
  await P.copy(`${dir}/folder`, `${dir}/folder copy`, null);
  assert.equal(readFileSync(`${dir}/folder copy/inner/x.txt`, "utf8"), "x");
  await assert.rejects(P.copy(`${dir}/folder`, `${dir}/folder copy`, null), /already exists/);
  const { copied, skipped } = await P.copyInto([`${dir}/taken.txt`, `${dir}/renamed.txt`], `${dir}/folder`, null);
  assert.deepEqual([copied, skipped], [["taken.txt", "renamed.txt"], []]);
  const again = await P.copyInto([`${dir}/taken.txt`], `${dir}/folder`, null);
  assert.deepEqual(again.skipped, ["taken.txt"]);
  await P.trash(`${dir}/folder copy`, null, { permanent: true });
  assert.ok(!existsSync(`${dir}/folder copy`));
});

test("walks a plain folder for search, skipping node_modules", async () => {
  const dir = `${base}/walk`;
  mkdirSync(`${dir}/src/lib`, { recursive: true });
  mkdirSync(`${dir}/node_modules/x`, { recursive: true });
  writeFileSync(`${dir}/src/lib/a.js`, "");
  writeFileSync(`${dir}/README.md`, "");
  writeFileSync(`${dir}/node_modules/x/i.js`, "");
  assert.deepEqual((await P.walkFiles(dir, null)).sort(), ["README.md", "src/lib/a.js"]);
});

test("Git: top, status, stage, unstage, discard, rename with git mv, ignore", async () => {
  const repo = `${base}/repo`;
  mkdirSync(`${repo}/src`, { recursive: true });
  const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false"); // the explorer's own git calls read the repo's config
  writeFileSync(`${repo}/src/a.txt`, "one\n");
  writeFileSync(`${repo}/b.txt`, "bee\n");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  assert.equal(await P.repoTop(`${repo}/src`, null), repo.replace(/^([a-z]):/, (_, d) => `${d.toUpperCase()}:`));
  assert.equal(await P.repoTop(base, null), null);

  const status = async () => M.parseStatus((await P.git(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--ignored=matching"], repo, null)).stdout);
  writeFileSync(`${repo}/src/a.txt`, "two\n");
  assert.deepEqual((await status()).files.get("src/a.txt"), { code: "M", staged: false, unstaged: true });
  await P.stage("src/a.txt", repo, null);
  assert.equal((await status()).files.get("src/a.txt").staged, true);
  await P.unstage("src/a.txt", repo, null);
  assert.equal((await status()).files.get("src/a.txt").staged, false);
  await P.discard("src/a.txt", repo, null);
  assert.equal(readFileSync(`${repo}/src/a.txt`, "utf8"), "one\n");

  await P.move(`${repo}/b.txt`, `${repo}/src/bee.txt`, null, { top: repo, tracked: true });
  const renamed = (await status()).files.get("src/bee.txt");
  assert.equal(renamed.code, "R");
  assert.equal(renamed.orig, "b.txt");

  writeFileSync(`${repo}/debug.log`, "x");
  await P.ignore("/debug.log", repo, null);
  await P.ignore("/debug.log", repo, null);
  assert.equal(readFileSync(`${repo}/.gitignore`, "utf8"), "/debug.log\n");
  const s = await status();
  assert.ok(s.ignored.includes("debug.log"));
  assert.equal(s.branch.head, "main");

  const web = M.webUrl("git@github.com:o/r.git", "main", "src/bee.txt");
  assert.equal(web, "https://github.com/o/r/blob/main/src/bee.txt");
  git("remote", "add", "origin", "git@github.com:o/r.git");
  const info = await P.remoteInfo(repo, null);
  assert.equal(info.url, "git@github.com:o/r.git");
  assert.match(info.commit, /^[0-9a-f]{40}$/);
});

test("pictures are copied into the app's hidden cache", async () => {
  const picture = `${base}/pic.png`;
  writeFileSync(picture, readFileSync("tests/fixtures/pixel.png"));
  const rel = await P.cacheImage(picture, null, "v1");
  assert.match(rel, /^\.cache\/file-explorer\/[0-9a-f]{20}\.png$/);
  assert.deepEqual(M.imageSize(readFileSync(`${process.env.FX_APP_HOME}/${rel}`)), { width: 3, height: 2 });
  assert.equal(await P.cacheImage(picture, "remote-box", "v1"), null);
});
