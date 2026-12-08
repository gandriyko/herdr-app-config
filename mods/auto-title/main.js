// Auto Title: turns the tab-naming service (./service, Rust) on and off from the
// layout option `auto_title` (Settings > Look, off by default). The view is an
// empty 0-px block: it only has to be in the layout to run.
//
// On: build the service with cargo (a no-op when nothing changed) and have the
// built binary install itself as a launchd agent (a no-op when the same binary
// already runs). Off: have the installed copy uninstall itself.

import { View, div } from "gpui-kit";
import { platform } from "os";
import { appHome, checking, exec, home, layoutOptions, notify } from "herdr";

const OPTION = "auto_title";
// ponytail: layoutOptions() changes reach render(), which cannot start work, so a
// 2 s timer reads the option. It only compares a boolean; nothing redraws.
const CHECK_MS = 2000;
const BUILD_TIMEOUT_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 30 * 1000;

const SERVICE = () => `${appHome()}/mods/auto-title/service`;
const TARGET = () => `${home()}/Library/Caches/herdr-app-auto-title/target`;
const INSTALLED = () => `${home()}/Library/Application Support/herdr-app-auto-title/herdr-auto-title`;
const CARGO = () => [`${home()}/.cargo/bin/cargo`, "/opt/homebrew/bin/cargo", "/usr/local/bin/cargo"];

/** @param {string} path */
const executable = async (path) => (await exec("test", ["-x", path])).code === 0;

/** @param {{ code: number | null, stdout: string, stderr: string }} r @param {string} step */
function check(r, step) {
  if (r.code !== 0) throw new Error(`${step}: ${(r.stderr || r.stdout).trim().split("\n").slice(-3).join(" ") || `exit ${r.code}`}`);
  return r.stdout;
}

async function cargo() {
  for (const path of CARGO()) if (await executable(path)) return path;
  // A login shell knows a PATH the app was not started with.
  const r = await exec("/bin/zsh", ["-lc", "command -v cargo"], { timeout: TIMEOUT_MS });
  const found = r.stdout.trim();
  if (r.code === 0 && found) return found;
  throw new Error("cargo not found: install Rust (https://rustup.rs) to build the service");
}

/** Builds and installs the service; true when it was (re)started. */
async function enable() {
  const build = await exec(await cargo(), ["build", "--release", "--quiet", "--manifest-path", `${SERVICE()}/Cargo.toml`, "--target-dir", TARGET()], { timeout: BUILD_TIMEOUT_MS });
  check(build, "cargo build");
  const out = check(await exec(`${TARGET()}/release/herdr-auto-title`, ["install"], { timeout: TIMEOUT_MS }), "install");
  return JSON.parse(out).changed === true;
}

/** Uninstalls the service; true when there was one. */
async function disable() {
  if (!(await executable(INSTALLED()))) return false;
  check(await exec(INSTALLED(), ["uninstall"], { timeout: TIMEOUT_MS }), "uninstall");
  return true;
}

export default class AutoTitle extends View {
  /** @param {unknown} _props @param {import("gpui-kit").AsyncContext} cx */
  init(_props, cx) {
    /** @type {boolean | null} the state last applied (or failed to apply) */
    this.applied = null;
    this.busy = false;
    // Herdr reports macOS as "macos"; Node-style hosts say "darwin".
    if (checking() || !["macos", "darwin"].includes(platform())) return;
    this.tick(cx);
    cx.timer.every(CHECK_MS, (cx) => this.tick(cx));
  }

  /** @param {import("gpui-kit").AsyncContext} cx */
  tick(cx) {
    const want = layoutOptions()?.[OPTION];
    // No option in this layout: leave the service as it is.
    if (typeof want !== "boolean" || want === this.applied || this.busy) return;
    this.busy = true;
    cx.spawn(async () => {
      try {
        const changed = await (want ? enable() : disable());
        if (changed) notify({ title: "Auto Title", body: want ? "On: tabs are named from what they are doing." : "Off: the service is removed.", level: "info", timeout: 4000 });
      } catch (e) {
        // Not retried every tick: turn the option off and on again to retry.
        notify({ title: "Auto Title", body: e instanceof Error ? e.message : String(e), level: "error" });
      }
      this.applied = want;
      this.busy = false;
    });
  }

  render() {
    return div().id("root").size_0();
  }
}
