import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { serverURL } from "../playwright.shared.ts";
import { ENGINE_ENV, engineFromEnv } from "../src/editor/engines.ts";
import { ENGINE } from "./engine.ts";

// ANOTHERMD_ENGINE names the editor engine. There is one, CodeMirror 6:
// unset means it, and Muya, an earlier engine that was removed, is
// refused with a message that says so, rather than the command quietly
// running CodeMirror.

const ROOT = resolve(import.meta.dirname, "..");
const BRIDGE = serverURL("ANOTHERMD_BRIDGE_PORT");

/** What every command says, and stops with, for ANOTHERMD_ENGINE=muya. */
const MUYA_REFUSED =
  "ANOTHERMD_ENGINE=muya: Muya, an earlier engine, was removed and isn't part of this app any more. Leave it unset, or use codemirror-6.";

test("the page runs CodeMirror 6, the engine this run names", async ({
  page,
}, testInfo) => {
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  const harness = await page.evaluate(() => window.harness.engine);
  await page.goto(`${BRIDGE}/`);
  await page.waitForFunction(() => window.__mdTest !== undefined);
  const bridge = await page.evaluate(() => window.__mdTest!.engine);
  console.log(
    `[${testInfo.project.name}] runner ${ENGINE}, harness ${harness}, bridge ${bridge}`,
  );
  expect(ENGINE).toBe("codemirror-6");
  expect({ harness, bridge }).toEqual({ harness: ENGINE, bridge: ENGINE });
});

test("ANOTHERMD_ENGINE: unset, empty or codemirror-6 is CodeMirror; muya is refused as removed; anything else is refused", () => {
  for (const value of [undefined, "", "codemirror-6"])
    expect(engineFromEnv(value), String(value)).toBe("codemirror-6");
  expect(() => engineFromEnv("muya")).toThrow(MUYA_REFUSED);
  for (const value of ["Muya", "codemirror", "constructor"])
    expect(() => engineFromEnv(value), value).toThrow(
      `ANOTHERMD_ENGINE=${value}: not an editor engine. Leave it unset, or use codemirror-6.`,
    );
});

// vite.config.ts checks the variable when it loads, which `pnpm dev`,
// `pnpm build`, `pnpm tauri dev` and `pnpm tauri build` all do through Vite,
// and the Playwright configs check it before starting a dev server
// (playwright.shared.ts). Both are run here with ANOTHERMD_ENGINE=muya and
// must stop with the message, having built and run nothing.
test("with ANOTHERMD_ENGINE=muya, `vite build` and the Playwright config stop with the message", async () => {
  test.setTimeout(60_000);
  const env = { ...process.env, [ENGINE_ENV]: "muya" };
  const run = (args: string[]) =>
    promisify(execFile)(process.execPath, args, { cwd: ROOT, env }).then(
      ({ stdout, stderr }) => ({ code: 0, output: stdout + stderr }),
      (err: { code?: number; stdout?: string; stderr?: string }) => ({
        code: err.code ?? -1,
        output: `${err.stdout ?? ""}${err.stderr ?? ""}`,
      }),
    );
  const outDir = await mkdtemp(join(tmpdir(), "anothermd-engine-"));
  try {
    const vite = await run([
      join(ROOT, "node_modules", "vite", "bin", "vite.js"),
      "build",
      "--outDir",
      outDir,
    ]);
    expect(vite.code, vite.output).not.toBe(0);
    expect(vite.output).toContain(MUYA_REFUSED);
    expect(await readdir(outDir)).toEqual([]);

    // --list loads the config and the specs and runs nothing.
    const playwright = await run([
      join(ROOT, "node_modules", "@playwright", "test", "cli.js"),
      "test",
      "--list",
    ]);
    expect(playwright.code, playwright.output).not.toBe(0);
    expect(playwright.output).toContain(MUYA_REFUSED);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
