/**
 * The Tauri CLI refuses to bundle when an npm package and its Rust crate differ
 * in major or minor version. CI only compiles, so the mismatch stays invisible
 * until someone builds a release: a Dependabot cargo PR moved the crates to a
 * new minor while the npm side stayed behind, and main could no longer produce
 * an installer. This keeps the two lockfiles in step.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { describe, test } from "./runner.mjs";

const npm = JSON.parse(readFileSync("package-lock.json", "utf8")).packages;
const cargoLock = readFileSync("src-tauri/Cargo.lock", "utf8");

const npmVersion = (name) => npm[`node_modules/${name}`]?.version;

function crateVersion(name) {
  const match = new RegExp(`name = "${name}"\\r?\\nversion = "([^"]+)"`).exec(cargoLock);
  return match?.[1];
}

const minor = (version) => version.split(".").slice(0, 2).join(".");

describe("tauri npm packages match their crates", () => {
  const pairs = [
    ["@tauri-apps/api", "tauri"],
    ["@tauri-apps/plugin-dialog", "tauri-plugin-dialog"],
    ["@tauri-apps/plugin-opener", "tauri-plugin-opener"],
  ];
  for (const [pkg, crate] of pairs) {
    test(`${pkg} and ${crate} share a minor version`, () => {
      const js = npmVersion(pkg);
      const rs = crateVersion(crate);
      assert.ok(js, `${pkg} not found in package-lock.json`);
      assert.ok(rs, `${crate} not found in Cargo.lock`);
      assert.equal(
        minor(js),
        minor(rs),
        `${pkg} ${js} vs crate ${crate} ${rs}: the Tauri CLI will refuse to build. ` +
          `Update both together.`,
      );
    });
  }
});
