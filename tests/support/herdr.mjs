// A stand-in for Herdr's `herdr` module, enough for platform.js under Node:
// exec runs real programs, the window is absent (as during `herdr-app check`).
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

export function exec(command, args = [], { cwd, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, timeout, maxBuffer: 8 << 20, encoding: "utf8", windowsHide: true }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") {
        reject(new Error(error.code === "ENOENT" ? `cannot start ${command}: program not found` : String(error.message)));
        return;
      }
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}
export const window = () => null;
export const appHome = () => process.env.FX_APP_HOME;
export async function readTextFile(path) { try { return readFileSync(path, "utf8"); } catch { return null; } }
export async function writeTextFile(path, text) { writeFileSync(path, text); return null; }
