import { defineConfig, devices } from "@playwright/test";
import { devServer, reservePorts, serverURL } from "./playwright.shared.ts";

// `pnpm test:e2e`, the specs in e2e/.
//
// Chromium is close to Windows' WebView2, and WebKit is what Tauri uses on
// macOS and Linux. Every spec runs in both.
//
// Two dev servers, each on a free port of its own per run (see
// playwright.shared.ts), so runs in other worktrees and `pnpm tauri dev` on
// 1420 never collide with them. Set either variable to pin its port.
//   ANOTHERMD_PORT         plain `pnpm dev`
//   ANOTHERMD_BRIDGE_PORT  the same app with the dev-only test bridge
//                          (src/testBridge.ts). e2e/bridge.spec.ts uses it;
//                          everything else gets the app without it.
await reservePorts(["ANOTHERMD_PORT", "ANOTHERMD_BRIDGE_PORT"]);

export default defineConfig({
  testDir: "./e2e",
  // Not plain test-results/: Playwright empties its output directory when a
  // run starts, which would delete the output of another config's run in
  // the same folder going at the same time.
  outputDir: "./test-results/e2e",
  reporter: [["list"]],
  retries: 0,
  workers: 1,
  // Twice and three times Playwright's defaults (30 s a test, 5 s for an
  // assertion that waits). With other builds and test runs on the same
  // machine, a run takes two or three times as long, with pauses of
  // seconds while memory is short: a wait for something that does come,
  // such as the keep a second after typing stops, ran out at 5 s though the
  // page was only late. A longer wait changes no result that holds: what
  // never comes still fails, 10 s later, and a check that something has
  // not happened (after a `settle`) waits no longer than it did.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL: serverURL("ANOTHERMD_PORT") },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: [
    devServer("ANOTHERMD_PORT", "/e2e/harness.html"),
    devServer("ANOTHERMD_BRIDGE_PORT", "/", "test-bridge"),
  ],
});
