// Flags builder calls made with no arguments where gpui-kit requires some,
// e.g. `.flex_shrink()` (it takes a number): Herdr only reports those at run
// time as "expected a number, got nil".
// Usage: node scripts/lint-builders.mjs [path/to/gpui-kit.d.ts]
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const types = process.argv[2] ?? join(process.env.HERDR_APP_HOME ?? join(homedir(), ".config", "herdr-app"), "gpui-kit.d.ts");
if (!existsSync(types)) { console.log(`skipped: no ${types}`); process.exit(0); }
const dts = readFileSync(types, "utf8");

// Methods declared with `this: Self` and a required parameter, and those that take none.
const needsArgs = new Set(), noArgs = new Set();
for (const m of dts.matchAll(/^\s{4}(\w+)<Self extends Element>\(this: Self(.*?)\): Self;/gm)) {
  const rest = m[2].trim();
  if (!rest) noArgs.add(m[1]);
  else if (!/^,\s*\w+\?:/.test(rest)) needsArgs.add(m[1]);
}
// Names some other interface takes with no arguments (InputState.value(), FocusHandle.focus()).
for (const m of dts.matchAll(/^\s+(\w+)\(\):/gm)) noArgs.add(m[1]);
const ambiguous = new Set([...needsArgs].filter(n => noArgs.has(n)));

const dir = "mods/file-explorer";
let problems = 0;
for (const file of readdirSync(dir).filter(f => f.endsWith(".js"))) {
  const lines = readFileSync(join(dir, file), "utf8").split("\n");
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/\.(\w+)\(\)/g)) {
      if (needsArgs.has(m[1]) && !ambiguous.has(m[1])) {
        console.log(`${file}:${i + 1}: .${m[1]}() needs an argument`);
        problems++;
      }
    }
  });
}
console.log(problems ? `${problems} problem(s)` : "builder calls look right");
process.exit(problems ? 1 : 0);
