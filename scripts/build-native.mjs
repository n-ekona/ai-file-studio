// Build native/aifs-core and copy the exe to native/bin.
// A missing Rust toolchain is not fatal: the app falls back to the JavaScript walk.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const manifest = path.join(root, "native", "aifs-core", "Cargo.toml");
const outDir = path.join(root, "native", "bin");
const exeName = process.platform === "win32" ? "aifs-core.exe" : "aifs-core";

function findCargo() {
  const candidates = [
    process.env.CARGO,
    "cargo",
    path.join(os.homedir(), ".cargo", "bin", process.platform === "win32" ? "cargo.exe" : "cargo"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (!probe.error && probe.status === 0) return candidate;
  }
  return null;
}

const cargo = findCargo();
if (!cargo) {
  console.log("[native] cargo not found - skipping aifs-core, the app will use the JS walk");
  process.exit(0);
}

console.log("[native] building aifs-core with", cargo);
const result = spawnSync(cargo, ["build", "--release", "--manifest-path", manifest], {
  stdio: "inherit",
});
if (result.status !== 0) {
  console.error("[native] cargo build failed");
  process.exit(result.status || 1);
}

const built = path.join(root, "native", "aifs-core", "target", "release", exeName);
fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(built, path.join(outDir, exeName));
console.log("[native] copied", path.join("native", "bin", exeName));
