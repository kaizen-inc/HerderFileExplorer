// Pure logic for the File Explorer: Git status, the tree, search, icons and
// formats. Nothing here imports gpui-kit or herdr, so `node --test` loads it.

export const MAX_ROWS = 5000;
export const PER_FOLDER = 1000;

/** Joins a folder's relative path and a name with "/". */
export const join = (dir, name) => (dir ? `${dir}/${name}` : name);
/** The parent folder of a relative path ("" for the root). */
export const parentOf = path => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
/** The last part of a path, whichever separator it uses. */
export const baseName = path => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
/** Every ancestor folder of a relative path, nearest last: "a/b/c" -> ["a", "a/b"]. */
export function ancestors(path) {
  const parts = path.split("/"), out = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}
/** A native path for showing and copying: backslashes on Windows. */
export const nativePath = (path, windows) => (windows ? path.replace(/\//g, "\\") : path);
/** Absolute path of a relative one under a root, with forward slashes. */
export const absolute = (root, rel) => (rel ? `${root.replace(/[\\/]+$/, "")}/${rel}` : root);

/**
 * Natural, case-insensitive order: "file2" before "file10".
 * Written out by hand: Herdr's script runtime has no Intl.
 */
export function compareNames(a, b) {
  const x = a.toLowerCase().match(/\d+|\D+/g) ?? [], y = b.toLowerCase().match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i], q = y[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = p.charCodeAt(0) >= 48 && p.charCodeAt(0) <= 57, qn = q.charCodeAt(0) >= 48 && q.charCodeAt(0) <= 57;
    if (pn && qn) {
      const pt = p.replace(/^0+(?=\d)/, ""), qt = q.replace(/^0+(?=\d)/, "");
      if (pt.length !== qt.length) return pt.length - qt.length;
      if (pt !== qt) return pt < qt ? -1 : 1;
      if (p.length !== q.length) return p.length - q.length;
    } else if (p !== q) return p < q ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 1234567 -> "1,234,567" (no Intl here). */
export const formatCount = n => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** A local date and time: "2026-11-28 20:15". */
export function formatDate(ms) {
  const d = new Date(ms), two = v => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Folders first, then names in natural order. */
export function sortEntries(entries) {
  return [...entries].sort((a, b) => Number(b.dir) - Number(a.dir) || compareNames(a.name, b.name));
}

// ---------------------------------------------------------------------------
// Git status: `git status --porcelain=v2 --branch -z [--ignored=matching]`.

/** The text after the first `count` space-separated fields of a line. */
function afterFields(line, count) {
  let at = 0;
  for (let i = 0; i < count; i++) {
    at = line.indexOf(" ", at);
    if (at < 0) return "";
    at++;
  }
  return line.slice(at);
}

/** One letter for an X or Y status character: the dominant change. */
function letter(xy) {
  if (xy.includes("D")) return "D";
  if (xy.includes("A")) return "A";
  if (xy.includes("R") || xy.includes("C")) return "R";
  return "M";
}

/**
 * Parses porcelain v2 output. Returns the branch and a Map of repo-relative
 * paths to `{ code, staged, unstaged, orig? }`, plus the ignored paths
 * (folders end with "/").
 * Codes: M modified, A added, D deleted, R renamed, U conflict, ? untracked.
 */
export function parseStatus(stdout) {
  const branch = { oid: null, head: null, upstream: null, ahead: 0, behind: 0 };
  const files = new Map(), ignored = [];
  const fields = stdout.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const line = fields[i];
    if (!line) continue;
    if (line.startsWith("# ")) {
      const [, key, ...rest] = line.split(" "), value = rest.join(" ");
      if (key === "branch.oid") branch.oid = value === "(initial)" ? null : value;
      else if (key === "branch.head") branch.head = value === "(detached)" ? null : value;
      else if (key === "branch.upstream") branch.upstream = value;
      else if (key === "branch.ab") {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) { branch.ahead = Number(m[1]); branch.behind = Number(m[2]); }
      }
      continue;
    }
    const kind = line[0];
    if (kind === "1") {
      const xy = line.slice(2, 4), path = afterFields(line, 8);
      files.set(path, { code: letter(xy.replace(/\./g, "")), staged: xy[0] !== ".", unstaged: xy[1] !== "." });
    } else if (kind === "2") {
      const xy = line.slice(2, 4), path = afterFields(line, 9), orig = fields[++i] ?? "";
      files.set(path, { code: "R", staged: xy[0] !== ".", unstaged: xy[1] !== ".", orig });
    } else if (kind === "u") {
      files.set(afterFields(line, 10), { code: "U", staged: false, unstaged: true });
    } else if (kind === "?") {
      files.set(line.slice(2), { code: "?", staged: false, unstaged: true });
    } else if (kind === "!") {
      ignored.push(line.slice(2));
    }
  }
  return { branch, files, ignored };
}

/** How strongly a code colors the folders above it. */
const WEIGHT = { U: 6, D: 5, M: 4, R: 3, A: 2, "?": 1 };

/**
 * Folder roll-ups: each ancestor folder of a changed path gets how many
 * changes are beneath it and the weightiest code among them.
 */
export function rollUp(files) {
  const folders = new Map();
  for (const [path, entry] of files) {
    for (const dir of ancestors(path)) {
      const folder = folders.get(dir) ?? { count: 0, code: null, staged: 0 };
      folder.count++;
      if (entry.staged) folder.staged++;
      if (!folder.code || WEIGHT[entry.code] > WEIGHT[folder.code]) folder.code = entry.code;
      folders.set(dir, folder);
    }
  }
  return folders;
}

/** Whether a path is ignored: listed itself, or under an ignored folder. */
export function ignoredTester(ignored) {
  const files = new Set(), dirs = [];
  for (const path of ignored) {
    if (path.endsWith("/")) dirs.push(path);
    else files.add(path);
  }
  return path => files.has(path) || files.has(path + "/") || dirs.some(dir => (path + "/").startsWith(dir));
}

/** Totals for the footer: changed, staged, untracked, conflicts. */
export function summarize(files) {
  let changed = 0, staged = 0, untracked = 0, conflicts = 0;
  for (const entry of files.values()) {
    if (entry.code === "?") untracked++;
    else changed++;
    if (entry.staged) staged++;
    if (entry.code === "U") conflicts++;
  }
  return { changed, staged, untracked, conflicts, total: files.size };
}

/** Human words for a status, for tooltips and the Info tab. */
export function describeStatus(entry) {
  if (!entry) return "Unchanged";
  const what = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", U: "Conflict", "?": "Untracked" }[entry.code] ?? "Changed";
  if (entry.code === "?" || entry.code === "U") return what;
  if (entry.staged && entry.unstaged) return `${what} (partly staged)`;
  return entry.staged ? `${what} (staged)` : what;
}

// ---------------------------------------------------------------------------
// The tree as rows.

/**
 * Flattens the loaded folders into rows, in display order.
 * `listing`: Map of folder path ("" for the root) -> entries `{ name, dir, link? }`.
 * `open`: Set of expanded folder paths. `git`: `{ files, folders, isIgnored }` or null.
 * Options: `hidden` shows dotfiles, `ignored` shows Git-ignored paths.
 * Deleted files Git still tracks show as `ghost` rows in their folder.
 */
export function buildRows(listing, open, git, { hidden = true, ignored = true, limit = MAX_ROWS } = {}) {
  const rows = [];
  let truncated = false;
  const ghostsByFolder = new Map();
  if (git) {
    for (const [path, entry] of git.files) {
      if (entry.code !== "D" || entry.unstaged === false && entry.staged === false) continue;
      const dir = parentOf(path);
      if (!ghostsByFolder.has(dir)) ghostsByFolder.set(dir, []);
      ghostsByFolder.get(dir).push(path.slice(dir ? dir.length + 1 : 0));
    }
  }
  const walk = (dir, depth) => {
    const entries = listing.get(dir);
    if (!entries) return;
    const names = new Set(entries.map(e => e.name));
    const ghosts = (ghostsByFolder.get(dir) ?? []).filter(name => !names.has(name)).map(name => ({ name, dir: false, ghost: true }));
    for (const entry of sortEntries([...entries, ...ghosts])) {
      if (rows.length >= limit) { truncated = true; return; }
      if (!hidden && entry.name.startsWith(".") && !entry.ghost) continue;
      const path = join(dir, entry.name);
      const isIgnored = git ? git.isIgnored(path) : false;
      if (!ignored && isIgnored) continue;
      const status = git?.files.get(path) ?? null;
      const folder = entry.dir ? git?.folders.get(path) ?? null : null;
      const isOpen = entry.dir && open.has(path);
      rows.push({ path, name: entry.name, depth, dir: entry.dir, link: Boolean(entry.link), open: isOpen, status, folder, ignored: isIgnored, ghost: Boolean(entry.ghost), loading: isOpen && !listing.has(path) });
      if (isOpen) walk(path, depth + 1);
    }
  };
  walk("", 0);
  return { rows, truncated };
}

/**
 * The Changes view: only changed paths, as a tree built from Git alone
 * (no disk listing). Folders are open unless in `closed`.
 */
export function changeRows(files, closed = new Set()) {
  const listing = new Map([["", []]]);
  const add = (dir, entry) => {
    if (!listing.has(dir)) listing.set(dir, []);
    const list = listing.get(dir);
    if (!list.some(e => e.name === entry.name)) list.push(entry);
  };
  for (const path of files.keys()) {
    const parts = path.replace(/\/$/, "").split("/");
    for (let i = 0; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/"), isDir = i < parts.length - 1 || path.endsWith("/");
      add(dir, { name: parts[i], dir: isDir });
    }
  }
  const open = new Set([...listing.keys()].filter(dir => dir && !closed.has(dir)));
  const git = { files, folders: rollUp(files), isIgnored: () => false };
  // Ghost rows are unnecessary here: deleted files are listed by Git itself.
  const { rows, truncated } = buildRows(listing, open, { ...git, files: new Map([...files].filter(([, e]) => e.code !== "D")) }, { hidden: true, ignored: true });
  for (const row of rows) {
    row.status = files.get(row.path) ?? null;
    row.folder = row.dir ? git.folders.get(row.path) ?? null : null;
    row.ghost = row.status?.code === "D" && !row.status.staged;
  }
  return { rows, truncated };
}

// ---------------------------------------------------------------------------
// Search.

/**
 * Scores how well `query` matches `path` as a subsequence, or -1 for no match.
 * Matches in the file name, at word starts and in runs score higher.
 */
export function fuzzyScore(query, path) {
  const q = query.toLowerCase().replace(/\s+/g, ""), p = path.toLowerCase();
  if (!q) return 0;
  const nameStart = p.lastIndexOf("/") + 1;
  let score = 0, at = 0, run = 0, first = -1;
  for (const ch of q) {
    const found = p.indexOf(ch, at);
    if (found < 0) return -1;
    if (first < 0) first = found;
    const boundary = found === 0 || "/._- ".includes(p[found - 1]) || (path[found] !== p[found] && path[found - 1] === p[found - 1]);
    run = found === at ? run + 1 : 1;
    score += 1 + (boundary ? 6 : 0) + (found >= nameStart ? 4 : 0) + run * 2;
    at = found + 1;
  }
  if (p.slice(nameStart).includes(q)) score += 40;
  if (p.slice(nameStart).startsWith(q)) score += 25;
  return score - first * 0.05 - path.length * 0.02;
}

/** The best `limit` matches of `query` among `paths`, best first. */
export function searchPaths(query, paths, limit = 200) {
  if (!query.trim()) return [];
  const scored = [];
  for (const path of paths) {
    const score = fuzzyScore(query, path);
    if (score >= 0) scored.push({ path, score });
  }
  scored.sort((a, b) => b.score - a.score || compareNames(a.path, b.path));
  return scored.slice(0, limit).map(s => s.path);
}

/** Which characters of `path` the query matched, for highlighting. */
export function matchedIndices(query, path) {
  const q = query.toLowerCase().replace(/\s+/g, ""), p = path.toLowerCase(), out = [];
  let at = 0;
  for (const ch of q) {
    const found = p.indexOf(ch, at);
    if (found < 0) return [];
    out.push(found);
    at = found + 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Kinds of file.

export const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg", "avif", "tif", "tiff"]);
const BINARY_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "tif", "tiff", "psd", "heic",
  "zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "tar", "jar", "war", "zst",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods",
  "exe", "dll", "so", "dylib", "a", "lib", "o", "obj", "class", "pyc", "wasm", "bin", "dat", "node",
  "mp3", "wav", "flac", "ogg", "m4a", "aac", "mp4", "mov", "avi", "mkv", "webm",
  "ttf", "otf", "woff", "woff2", "eot", "sqlite", "db", "pdb", "iso", "dmg", "msi", "apk", "ipa", "keystore", "jks",
]);

/** The lowercased extension, or "" (dotfiles like ".env" have none). */
export function extOf(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}
export const isImage = name => IMAGE_EXT.has(extOf(name));
export const isBinaryName = name => BINARY_EXT.has(extOf(name));
export const isMarkdown = name => ["md", "markdown", "mdx"].includes(extOf(name));

// The grammars Herdr's code view has (checked against Herdr App 0.1.18): js,
// rust, python, go, bash, c, cpp, java, sql, ruby, lua, scala, r, json, yaml,
// html, css, markdown, make. Other languages borrow the nearest one, as
// Herdr's own Files panel shows TypeScript as js and TOML as yaml.
const LANGUAGE = {
  js: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", mts: "js", cts: "js", dart: "js",
  py: "python", pyw: "python", rs: "rust", go: "go", rb: "ruby", lua: "lua", scala: "scala", sc: "scala", r: "r", sql: "sql",
  c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", ino: "cpp",
  java: "java", kt: "java", kts: "java", groovy: "java", gradle: "java", cs: "java", swift: "java", php: "java",
  sh: "bash", bash: "bash", zsh: "bash", fish: "bash", ksh: "bash", env: "bash",
  json: "json", jsonc: "json", json5: "json", jsonl: "json", ipynb: "json", yml: "yaml", yaml: "yaml", toml: "yaml",
  html: "html", htm: "html", xml: "html", svg: "html", vue: "html", svelte: "html", xsd: "html", arxml: "html", plist: "html",
  css: "css", scss: "css", sass: "css", less: "css", md: "markdown", markdown: "markdown", mdx: "markdown",
  mk: "make", cmake: "make", dockerfile: "bash",
};

/** The highlighter language for a file name ("text" when it has none). */
export function languageOf(name) {
  const lower = name.toLowerCase();
  if (lower === "dockerfile" || lower.startsWith("dockerfile.") || lower === "containerfile") return "bash";
  if (lower === "makefile" || lower === "gnumakefile" || lower === "cmakelists.txt") return "make";
  if (lower.startsWith(".env") || lower === ".bashrc" || lower === ".zshrc" || lower === ".profile") return "bash";
  if (lower === ".gitignore" || lower === ".gitattributes" || lower === ".dockerignore") return "bash";
  return LANGUAGE[extOf(name)] ?? "text";
}

// ---------------------------------------------------------------------------
// Icons. Each is one of:
//   { kind: "brand", path, color }   a Simple Icons glyph Herdr ships, tinted
//   { kind: "glyph", path, color }   one of this mod's Lucide glyphs, tinted
//   { kind: "badge", label, bg, fg } a little colored tile with letters
// A color that does not start with "#" names a theme color.

const G = name => `mods/file-explorer/icons/${name}.svg`;
const brand = (name, color) => ({ kind: "brand", path: `icons/${name}.svg`, color });
const glyph = (name, color) => ({ kind: "glyph", path: G(name), color });
const badge = (label, bg, fg = "#ffffff") => ({ kind: "badge", label, bg, fg });

const BY_NAME = {
  "package.json": brand("npm", "#cb3837"), "package-lock.json": glyph("lock", "#cb3837"), "npm-shrinkwrap.json": glyph("lock", "#cb3837"),
  "yarn.lock": brand("yarn", "#2c8ebf"), "pnpm-lock.yaml": brand("pnpm", "#f69220"), "pnpm-workspace.yaml": brand("pnpm", "#f69220"),
  "bun.lockb": brand("bun", "#fbf0df"), "bun.lock": brand("bun", "#fbf0df"), "deno.json": brand("deno", "#70ffaf"), "deno.jsonc": brand("deno", "#70ffaf"),
  "tsconfig.json": brand("tsc", "#3178c6"), "jsconfig.json": badge("JS", "#f7df1e", "#1e1e1e"),
  "cargo.toml": brand("cargo", "#dea584"), "cargo.lock": glyph("lock", "#dea584"),
  "go.mod": brand("go", "#00add8"), "go.sum": glyph("lock", "#00add8"),
  "pyproject.toml": brand("python", "#3776ab"), "requirements.txt": brand("python", "#3776ab"), "pipfile": brand("python", "#3776ab"),
  "poetry.lock": brand("poetry", "#60a5fa"), "uv.lock": brand("uv", "#de5fe9"),
  "gemfile": brand("ruby", "#cc342d"), "gemfile.lock": glyph("lock", "#cc342d"), "composer.json": brand("composer", "#885630"), "composer.lock": glyph("lock", "#885630"),
  "pom.xml": brand("mvn", "#c71a36"), "build.gradle": brand("gradle", "#5aa0b4"), "build.gradle.kts": brand("gradle", "#5aa0b4"), "settings.gradle": brand("gradle", "#5aa0b4"), "settings.gradle.kts": brand("gradle", "#5aa0b4"), "gradlew": brand("gradle", "#5aa0b4"), "gradlew.bat": brand("gradle", "#5aa0b4"),
  "dockerfile": brand("docker", "#2496ed"), "docker-compose.yml": brand("docker", "#2496ed"), "docker-compose.yaml": brand("docker", "#2496ed"), "compose.yml": brand("docker", "#2496ed"), "compose.yaml": brand("docker", "#2496ed"), ".dockerignore": brand("docker", "#2496ed"),
  "makefile": brand("make", "#6d8086"), "gnumakefile": brand("make", "#6d8086"), "cmakelists.txt": brand("cmake", "#064f8c"),
  ".gitignore": brand("git", "#f05032"), ".gitattributes": brand("git", "#f05032"), ".gitmodules": brand("git", "#f05032"), ".gitkeep": brand("git", "#f05032"), ".mailmap": brand("git", "#f05032"),
  ".prettierrc": brand("prettier", "#f7b93e"), ".prettierrc.json": brand("prettier", "#f7b93e"), ".prettierignore": brand("prettier", "#f7b93e"), "prettier.config.js": brand("prettier", "#f7b93e"),
  ".eslintrc": brand("eslint", "#8080f2"), ".eslintrc.json": brand("eslint", "#8080f2"), ".eslintrc.js": brand("eslint", "#8080f2"), "eslint.config.js": brand("eslint", "#8080f2"), "eslint.config.mjs": brand("eslint", "#8080f2"),
  "vite.config.ts": brand("vite", "#646cff"), "vite.config.js": brand("vite", "#646cff"), "vitest.config.ts": brand("vitest", "#6e9f18"),
  "jest.config.js": brand("jest", "#c21325"), "jest.config.ts": brand("jest", "#c21325"), "webpack.config.js": brand("webpack", "#8dd6f9"),
  "next.config.js": brand("next", "#a3a3a3"), "next.config.mjs": brand("next", "#a3a3a3"), "nuxt.config.ts": brand("nuxt", "#00dc82"),
  "astro.config.mjs": brand("astro", "#bc52ee"), "tauri.conf.json": brand("tauri", "#24c8db"), "turbo.json": brand("turbo", "#ef4444"),
  "vercel.json": brand("vercel", "#a3a3a3"), "netlify.toml": brand("netlify", "#00c7b7"), "fly.toml": brand("fly", "#8b5cf6"), "wrangler.toml": brand("wrangler", "#f38020"),
  "flake.nix": brand("nix", "#7ebae4"), "flake.lock": glyph("lock", "#7ebae4"), "pubspec.yaml": brand("flutter", "#02569b"), "pubspec.lock": glyph("lock", "#02569b"),
  "biome.json": brand("biome", "#60a5fa"), "ruff.toml": brand("ruff", "#d7ff64"), "pytest.ini": brand("pytest", "#0a9edc"), "schema.prisma": brand("prisma", "#5a67d8"),
  "chart.yaml": brand("helm", "#0f1689"), ".env": glyph("key", "#e5c07b"), ".env.local": glyph("key", "#e5c07b"), ".env.example": glyph("key", "#a3a3a3"),
  ".editorconfig": glyph("settings", "muted"), ".npmrc": brand("npm", "#cb3837"), ".nvmrc": brand("node", "#5fa04e"), ".node-version": brand("node", "#5fa04e"),
  "license": glyph("scale", "#d4a72c"), "license.md": glyph("scale", "#d4a72c"), "license.txt": glyph("scale", "#d4a72c"), "copying": glyph("scale", "#d4a72c"), "notice": glyph("scale", "#d4a72c"),
  "readme.md": glyph("book-open", "#519aba"), "readme": glyph("book-open", "#519aba"), "readme.txt": glyph("book-open", "#519aba"),
  "changelog.md": glyph("history", "#8bc34a"), "contributing.md": glyph("book-open", "#8bc34a"), "agents.md": brand("claude", "#d97757"), "claude.md": brand("claude", "#d97757"),
  "recipe.md": glyph("book-open", "#d97757"), "mod.json": glyph("puzzle", "#d97757"), "version": glyph("tag", "muted"),
};

const BY_EXT = {
  ts: badge("TS", "#3178c6"), mts: badge("TS", "#3178c6"), cts: badge("TS", "#3178c6"), tsx: badge("TSX", "#3178c6"),
  js: badge("JS", "#f7df1e", "#1e1e1e"), mjs: badge("JS", "#f7df1e", "#1e1e1e"), cjs: badge("JS", "#f7df1e", "#1e1e1e"), jsx: badge("JSX", "#61dafb", "#1e1e1e"),
  "d.ts": badge("DTS", "#235a97"),
  py: brand("python", "#3776ab"), pyw: brand("python", "#3776ab"), ipynb: brand("jupyter", "#f37626"),
  rs: brand("cargo", "#dea584"), go: brand("go", "#00add8"), java: brand("java", "#ed8b00"), class: brand("java", "#ed8b00"), jar: brand("java", "#ed8b00"),
  kt: brand("kotlin", "#7f52ff"), kts: brand("kotlin", "#7f52ff"), scala: brand("scala", "#dc322f"), dart: brand("dart", "#0175c2"),
  swift: brand("swift", "#f05138"), rb: brand("ruby", "#cc342d"), php: brand("php", "#777bb4"), lua: brand("lua", "#6c78d0"),
  zig: brand("zig", "#f7a41d"), r: brand("r", "#276dc3"), jl: brand("julia", "#9558b2"), pl: brand("perl", "#39457e"), pm: brand("perl", "#39457e"),
  ml: brand("ocaml", "#ec6813"), ex: badge("EX", "#4b275f"), exs: badge("EX", "#4b275f"), erl: brand("erl", "#a90533"), hs: badge("HS", "#5e5086"),
  nix: brand("nix", "#7ebae4"), tf: brand("terraform", "#844fba"), tfvars: brand("terraform", "#844fba"), hcl: brand("terraform", "#844fba"),
  prisma: brand("prisma", "#5a67d8"), astro: brand("astro", "#bc52ee"),
  c: badge("C", "#5c6bc0"), h: badge("H", "#7e57c2"), cc: badge("C++", "#00599c"), cpp: badge("C++", "#00599c"), cxx: badge("C++", "#00599c"), hpp: badge("H++", "#7e57c2"),
  cs: badge("C#", "#68217a"), csproj: brand("dotnet", "#512bd4"), sln: brand("dotnet", "#512bd4"), fs: badge("F#", "#378bba"), vb: badge("VB", "#945db7"),
  html: badge("<>", "#e34f26"), htm: badge("<>", "#e34f26"), vue: badge("V", "#41b883"), svelte: badge("S", "#ff3e00"),
  css: badge("#", "#1572b6"), scss: badge("S", "#cd6799"), sass: badge("S", "#cd6799"), less: badge("L", "#1d365d"),
  json: badge("{}", "#cbcb41", "#1e1e1e"), jsonc: badge("{}", "#cbcb41", "#1e1e1e"), json5: badge("{}", "#cbcb41", "#1e1e1e"), jsonl: badge("{}", "#cbcb41", "#1e1e1e"),
  yml: badge("Y", "#cb171e"), yaml: badge("Y", "#cb171e"), toml: badge("T", "#9c4221"), ini: glyph("settings", "muted"), cfg: glyph("settings", "muted"), conf: glyph("settings", "muted"), properties: glyph("settings", "muted"), env: glyph("key", "#e5c07b"),
  xml: badge("XML", "#e37933"), xsd: badge("XSD", "#e37933"), arxml: badge("AR", "#00897b"), plist: badge("PL", "#a3a3a3"),
  md: badge("M↓", "#519aba"), markdown: badge("M↓", "#519aba"), mdx: badge("MDX", "#519aba"), rst: badge("RST", "#519aba"), txt: glyph("file-text", "muted"), log: glyph("scroll-text", "muted"), adoc: badge("AD", "#e40046"), tex: badge("TeX", "#3d6117"),
  sh: brand("shell", "#89e051"), bash: brand("shell", "#89e051"), zsh: brand("shell", "#89e051"), fish: brand("shell", "#89e051"),
  ps1: badge("PS", "#2671be"), psm1: badge("PS", "#2671be"), bat: badge("BAT", "#c1f12e", "#1e1e1e"), cmd: badge("CMD", "#c1f12e", "#1e1e1e"),
  sql: glyph("database", "#e38c00"), sqlite: brand("sqlite3", "#0f80cc"), db: glyph("database", "#e38c00"), graphql: badge("GQ", "#e10098"), gql: badge("GQ", "#e10098"), proto: badge("PB", "#6db33f"),
  csv: glyph("sheet", "#22a06b"), tsv: glyph("sheet", "#22a06b"), xls: glyph("sheet", "#21a366"), xlsx: glyph("sheet", "#21a366"), ods: glyph("sheet", "#21a366"),
  doc: badge("W", "#2b579a"), docx: badge("W", "#2b579a"), odt: badge("W", "#2b579a"), ppt: badge("P", "#d24726"), pptx: badge("P", "#d24726"), pdf: badge("PDF", "#e5252a"),
  png: glyph("image", "#a074c4"), jpg: glyph("image", "#a074c4"), jpeg: glyph("image", "#a074c4"), gif: glyph("image", "#a074c4"), webp: glyph("image", "#a074c4"), bmp: glyph("image", "#a074c4"), ico: glyph("image", "#a074c4"), avif: glyph("image", "#a074c4"), tif: glyph("image", "#a074c4"), tiff: glyph("image", "#a074c4"), psd: glyph("image", "#31a8ff"),
  svg: glyph("shapes", "#ffb13b"),
  mp4: glyph("film", "#fd971f"), mov: glyph("film", "#fd971f"), mkv: glyph("film", "#fd971f"), webm: glyph("film", "#fd971f"), avi: glyph("film", "#fd971f"),
  mp3: glyph("music", "#ec407a"), wav: glyph("music", "#ec407a"), flac: glyph("music", "#ec407a"), ogg: glyph("music", "#ec407a"), m4a: glyph("music", "#ec407a"),
  zip: glyph("archive", "#afb42b"), gz: glyph("archive", "#afb42b"), tgz: glyph("archive", "#afb42b"), "7z": glyph("archive", "#afb42b"), rar: glyph("archive", "#afb42b"), tar: glyph("archive", "#afb42b"), xz: glyph("archive", "#afb42b"), bz2: glyph("archive", "#afb42b"), zst: glyph("archive", "#afb42b"),
  ttf: glyph("type", "#ef5350"), otf: glyph("type", "#ef5350"), woff: glyph("type", "#ef5350"), woff2: glyph("type", "#ef5350"),
  exe: glyph("cpu", "muted"), dll: glyph("cpu", "muted"), so: glyph("cpu", "muted"), dylib: glyph("cpu", "muted"), bin: glyph("cpu", "muted"), o: glyph("cpu", "muted"), wasm: badge("WA", "#654ff0"), msi: glyph("package", "muted"), dmg: glyph("package", "muted"), deb: glyph("package", "muted"), rpm: glyph("package", "muted"), apk: glyph("package", "#3ddc84"),
  lock: glyph("lock", "muted"), pem: glyph("key", "#e5c07b"), key: glyph("key", "#e5c07b"), crt: glyph("key", "#e5c07b"), pub: glyph("key", "#e5c07b"),
  diff: glyph("diff", "#89e051"), patch: glyph("diff", "#89e051"), gradle: brand("gradle", "#5aa0b4"), groovy: badge("GR", "#4298b8"), cmake: brand("cmake", "#064f8c"), mk: brand("make", "#6d8086"),
  dockerfile: brand("docker", "#2496ed"),
};

const FOLDER_COLORS = {
  src: "#42a5f5", source: "#42a5f5", lib: "#7e57c2", libs: "#7e57c2", app: "#42a5f5", apps: "#42a5f5", packages: "#7e57c2", pkg: "#7e57c2", internal: "#7e57c2", cmd: "#26a69a",
  test: "#66bb6a", tests: "#66bb6a", __tests__: "#66bb6a", spec: "#66bb6a", specs: "#66bb6a", e2e: "#66bb6a", fixtures: "#9ccc65",
  docs: "#26a69a", doc: "#26a69a", examples: "#26c6da", example: "#26c6da", samples: "#26c6da",
  assets: "#ab47bc", images: "#ab47bc", img: "#ab47bc", icons: "#ab47bc", media: "#ab47bc", public: "#29b6f6", static: "#29b6f6", fonts: "#ef5350", styles: "#ec407a", css: "#ec407a",
  scripts: "#ffca28", script: "#ffca28", bin: "#ffca28", tools: "#ffa726", config: "#78909c", configs: "#78909c", ".config": "#78909c", settings: "#78909c",
  dist: "#8d6e63", build: "#8d6e63", out: "#8d6e63", target: "#8d6e63", release: "#8d6e63", node_modules: "#689f38", vendor: "#689f38", ".venv": "#689f38", venv: "#689f38",
  ".github": "#a3a3a3", ".gitlab": "#fc6d26", ".vscode": "#2196f3", ".idea": "#a3a3a3", ".claude": "#d97757", ".herdr": "#d97757",
  mods: "#d97757", layouts: "#d97757", components: "#ffa000", hooks: "#00bcd4", api: "#ff7043", server: "#ff7043", models: "#ef6c00", views: "#ffa000", pages: "#ffa000", routes: "#ff7043",
  migrations: "#8d6e63", db: "#e38c00", database: "#e38c00", i18n: "#26a69a", locales: "#26a69a", types: "#3178c6", typings: "#3178c6", utils: "#90a4ae", helpers: "#90a4ae", shared: "#90a4ae", common: "#90a4ae",
};

/** The icon for a file or folder name. */
export function iconFor(name, { dir = false, open = false } = {}) {
  const lower = name.toLowerCase();
  if (dir) {
    const color = FOLDER_COLORS[lower] ?? "#90a4ae";
    if (lower === ".git") return brand("git", "#f05032");
    return glyph(open ? "folder-open" : "folder", color);
  }
  if (BY_NAME[lower]) return BY_NAME[lower];
  if (lower.startsWith("dockerfile")) return BY_EXT.dockerfile;
  if (lower.startsWith(".env")) return BY_NAME[".env"];
  if (lower.startsWith("readme")) return BY_NAME["readme.md"];
  if (lower.startsWith("license")) return BY_NAME.license;
  if (lower.endsWith(".d.ts")) return BY_EXT["d.ts"];
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(lower)) return glyph("flask", "#66bb6a");
  const icon = BY_EXT[extOf(name)];
  return icon ?? glyph("file", "muted");
}

// ---------------------------------------------------------------------------
// Formats.

/** "1.4 KB", "12 MB". */
export function humanSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** "just now", "5 min ago", "3 days ago". */
export function timeAgo(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  const mo = Math.round(d / 30);
  if (mo < 12) return `${mo} month${mo === 1 ? "" : "s"} ago`;
  const y = Math.round(d / 365);
  return `${y} year${y === 1 ? "" : "s"} ago`;
}

/** Line count of a text. */
export const countLines = text => (text ? text.split("\n").length - Number(text.endsWith("\n")) : 0);

/** A name that is not taken: "a copy.txt", "a copy 2.txt". */
export function uniqueName(name, taken, suffix = " copy") {
  const dot = name.lastIndexOf("."), hasExt = dot > 0;
  const stem = hasExt ? name.slice(0, dot) : name, ext = hasExt ? name.slice(dot) : "";
  if (!taken.has(name)) return name;
  for (let i = 1; ; i++) {
    const candidate = `${stem}${suffix}${i > 1 ? ` ${i}` : ""}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Why a new name is not usable, or null. */
export function nameProblem(name, windows = false) {
  if (!name.trim()) return "Enter a name";
  if (name !== name.trim()) return "Names can't start or end with a space";
  if (name === "." || name === "..") return "That name is reserved";
  const parts = name.split(/[\\/]/);
  if (parts.some(p => !p || p === "." || p === "..")) return "Use folder/name, without empty parts or ..";
  if (/[\0]/.test(name)) return "Names can't contain that character";
  if (windows && /[<>:"|?*]/.test(name)) return 'Windows names can\'t contain < > : " | ? *';
  if (windows && parts.some(p => /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(p))) return "That name is reserved on Windows";
  return null;
}

// ---------------------------------------------------------------------------
// Diffs.

/** Numbers each diff line: `{ kind: "@" | "+" | "-" | " " | "", number?, text }`. */
export function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map(line => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = Number(match[1]); next = Number(match[2]); return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: line.slice(1) };
    if (kind === "+") return { kind, number: next++, text: line.slice(1) };
    if (kind === " ") { old++; return { kind, number: next++, text: line.slice(1) }; }
    return { kind: "", text: line };
  });
}

/** The hunks of a unified diff, from its first "@@". */
export function hunksOf(diff) {
  const all = diff.replace(/\n$/, "").split("\n"), first = all.findIndex(l => l.startsWith("@@"));
  return first < 0 ? [] : all.slice(first);
}

/** `git log --format=%H%x1f%h%x1f%an%x1f%at%x1f%s%x1e` parsed. */
export function parseLog(stdout) {
  return stdout.split("\x1e").map(s => s.trim()).filter(Boolean).map(record => {
    const [hash, short, author, at, subject] = record.split("\x1f");
    return { hash, short, author, at: Number(at) * 1000, subject: subject ?? "" };
  });
}

// ---------------------------------------------------------------------------
// Remotes.

/**
 * The web page of a file at a ref on its host, from a remote URL:
 * GitHub, GitLab, Bitbucket, Azure DevOps, or GitHub-style for others.
 */
export function webUrl(remote, ref, rel, line) {
  if (!remote) return null;
  let url = remote.trim();
  let m = /^[\w.-]+@([^:/]+):(.+)$/.exec(url);           // git@host:owner/repo.git
  if (m) url = `https://${m[1]}/${m[2]}`;
  m = /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(url); // ssh://git@host:22/owner/repo
  if (m) url = `https://${m[1]}/${m[2]}`;
  m = /^git:\/\/(.+)$/.exec(url);
  if (m) url = `https://${m[1]}`;
  if (!/^https?:\/\//.test(url)) return null;
  url = url.replace(/\/\/[^@/]+@/, "//").replace(/\.git$/, "").replace(/\/$/, "");
  const path = rel.split("/").map(encodeURIComponent).join("/");
  const r = encodeURIComponent(ref).replace(/%2F/g, "/");
  const host = new URL(url).host;
  if (host.includes("gitlab")) return `${url}/-/blob/${r}/${path}${line ? `#L${line}` : ""}`;
  if (host.includes("bitbucket")) return `${url}/src/${r}/${path}${line ? `#lines-${line}` : ""}`;
  if (host.includes("dev.azure.com") || host.includes("visualstudio.com")) return `${url}?path=/${path}&version=GB${r}`;
  return `${url}/${rel ? "blob" : "tree"}/${r}/${path}${line ? `#L${line}` : ""}`;
}

// ---------------------------------------------------------------------------
// Image sizes, from a file's first bytes (PNG, GIF, BMP, JPEG, WebP, ICO).

export function imageSize(bytes) {
  const b = bytes, u16be = i => (b[i] << 8) | b[i + 1], u16le = i => b[i] | (b[i + 1] << 8);
  const u32be = i => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
  const u32le = i => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + b[i + 3] * 0x1000000;
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { width: u32be(16), height: u32be(20) };
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { width: u16le(6), height: u16le(8) };
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d) return { width: u32le(18), height: Math.abs(u32le(22) | 0) };
  if (b.length >= 6 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return { width: b[6] || 256, height: b[7] || 256 };
  if (b.length >= 30 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") {
    const chunk = String.fromCharCode(...b.slice(12, 16));
    if (chunk === "VP8 ") return { width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff };
    if (chunk === "VP8L") { const v = u32le(21); return { width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 }; }
    if (chunk === "VP8X") return { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: u16be(i + 7), height: u16be(i + 5) };
      i += 2 + u16be(i + 2);
    }
  }
  return null;
}

/** Fits `size` inside a `box`, never enlarging past 2x. */
export function fitInside(size, box) {
  if (!size?.width || !size?.height) return { width: Math.max(1, box.width), height: Math.max(1, box.height) };
  const scale = Math.min(box.width / size.width, box.height / size.height, 2);
  return { width: Math.max(1, Math.floor(size.width * scale)), height: Math.max(1, Math.floor(size.height * scale)) };
}
