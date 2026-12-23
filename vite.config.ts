import { readFileSync } from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { listedPackages, NOTICES_FILE } from "./scripts/notices.ts";
import { ENGINE_ENV, engineFromEnv } from "./src/editor/engines.ts";

/** `pnpm dev --mode test-bridge` installs `window.__mdTest` (src/testBridge.ts). */
const TEST_BRIDGE_MODE = "test-bridge";

// ANOTHERMD_ENGINE names the editor engine. CodeMirror 6 is the only one
// (src/editor/engines.ts), so there is nothing to pass on, only a name to
// check: `muya`, an earlier engine that was removed, or any other
// unknown name fails here, before anything is served or built.
engineFromEnv(process.env[ENGINE_ENV]);

// The test bridge loads arbitrary documents into the app, so it must never
// ship. `__MD_TEST_BRIDGE__` is false in every build, whatever the mode, which
// makes App's import of it dead code. This fails the build if the bridge ends
// up in the bundle anyway.
function noTestBridgeInBuild(): Plugin {
  return {
    name: "anothermd:no-test-bridge-in-build",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type !== "chunk") continue;
        if (
          file.moduleIds.some((id) =>
            id.replaceAll("\\", "/").endsWith("/src/testBridge.ts"),
          ) ||
          file.code.includes("__mdTest")
        )
          this.error(`${file.fileName} contains the dev-only test bridge`);
      }
    },
  };
}

// The installers ship THIRD-PARTY-NOTICES.txt, the dependencies' licence
// notices, beside the app (scripts/licences.ts). This fails the build if the
// bundle has code from an npm package that file doesn't list, as after a
// dependency was added or updated without running `pnpm notices`, or when
// the app starts importing a dev dependency. Only the bundler knows what
// was bundled, so the check is here. The crates' is a Rust test
// (src-tauri/tests/licences.rs).
function bundledPackagesHaveNotices(): Plugin {
  const NODE_MODULES = "/node_modules/";
  return {
    name: "anothermd:bundled-packages-have-notices",
    apply: "build",
    generateBundle(_options, bundle) {
      const listed = listedPackages(
        readFileSync(path.join(import.meta.dirname, NOTICES_FILE), "utf8"),
        "npm",
      );
      // Each package folder met, and whether the file lists it.
      const seen = new Map<string, boolean>();
      const unlisted = new Set<string>();
      for (const file of Object.values(bundle)) {
        if (file.type !== "chunk") continue;
        for (const moduleId of file.moduleIds) {
          // A module's package is the folder after the last node_modules in
          // its path: `name`, or `@scope/name`. Ids that aren't files (a
          // plugin's own, which start with a NUL) belong to no package.
          const id = moduleId.replaceAll("\\", "/");
          const at = id.lastIndexOf(NODE_MODULES);
          if (id.startsWith("\0") || at < 0) continue;
          const [first, second] = id.slice(at + NODE_MODULES.length).split("/");
          const name = first.startsWith("@") ? `${first}/${second}` : first;
          const dir = id.slice(0, at + NODE_MODULES.length) + name;
          if (seen.has(dir)) continue;
          const manifest = JSON.parse(
            readFileSync(path.join(dir, "package.json"), "utf8"),
          ) as { name: string; version: string };
          const pkg = `${manifest.name} ${manifest.version}`;
          seen.set(dir, listed.has(pkg));
          if (!listed.has(pkg)) unlisted.add(pkg);
        }
      }
      if (unlisted.size > 0)
        this.error(
          `${NOTICES_FILE} doesn't list ${[...unlisted].sort().join(", ")}, which the bundle contains. Run 'pnpm notices' and commit the result.`,
        );
    },
  };
}

/**
 * `ANOTHERMD_PORT` if set, else 1420. Playwright sets it so each test run, in
 * any worktree, gets a dev server of its own (playwright.shared.ts). Not a
 * `VITE_` variable: Vite exposes those to client code.
 */
function devPort(): number {
  const raw = process.env.ANOTHERMD_PORT;
  if (raw === undefined || raw === "") return 1420;
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port < 1 || port > 65535)
    throw new Error(`ANOTHERMD_PORT=${raw} is not a port number (1-65535)`);
  return port;
}

// The packages Vite's dev server bundles when it starts, on top of the ones
// its scan finds. The scan follows imports from the HTML pages only, and
// the tests also import modules by URL (`import("/src/files.ts")`, a page
// helper such as e2e/htmlPage.ts), some of which no page imports. A package
// only those reach was found when a test first asked for it: Vite bundled
// it then and, if that changed a bundle the page already had, reloaded the
// page under the test. With a full cache nothing is found late, so only a
// run after a fresh `pnpm install` failed. Hence every dependency in
// package.json is listed, used by a page yet or not, and so are the dev
// dependencies a test page imports. The list is part of the cache's hash,
// so changing it rebuilds the cache at the next start.
function devBundledPackages(): string[] {
  const manifest = JSON.parse(
    readFileSync(path.join(import.meta.dirname, "package.json"), "utf8"),
  ) as { dependencies: Record<string, string> };
  return [
    ...Object.keys(manifest.dependencies),
    // e2e/themeVariablesPage.ts
    "@codemirror/theme-one-dark",
  ];
}

// Based on the create-tauri-app 4.7.5 react-ts template. The template's
// TAURI_DEV_HOST / HMR block is for mobile dev and is left out (the app has no
// mobile build).
export default defineConfig(({ command, mode }) => ({
  plugins: [react(), noTestBridgeInBuild(), bundledPackagesHaveNotices()],
  define: {
    __MD_TEST_BRIDGE__: JSON.stringify(
      command === "serve" && mode === TEST_BRIDGE_MODE,
    ),
  },
  // The dev server only: a build doesn't use it.
  optimizeDeps: { include: devBundledPackages() },
  // Keep Rust compiler errors visible when `pnpm tauri dev` runs Vite.
  clearScreen: false,
  server: {
    // tauri.conf.json `build.devUrl` points at 1420, so `pnpm tauri dev`
    // needs ANOTHERMD_PORT unset. Fail rather than drift to another port.
    port: devPort(),
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
