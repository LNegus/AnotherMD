// The editor engine this run tests: ANOTHERMD_ENGINE, read the way
// vite.config.ts reads it, so the dev servers Playwright starts and the specs
// agree (playwright.shared.ts passes it on explicitly). CodeMirror 6 is the
// only engine, so unset means it, and any other name, `muya` included,
// stops the run (src/editor/engines.ts). e2e/engine.spec.ts checks the page
// against it.
import {
  ENGINE_ENV,
  type EngineId,
  engineFromEnv,
} from "../src/editor/engines.ts";

export const ENGINE: EngineId = engineFromEnv(process.env[ENGINE_ENV]);

/**
 * The App's editor's lines, the first of them to click into: the active
 * tab's. Every other tab's editor is hidden (src/document.ts).
 */
export const FIRST_BLOCK = ".editor-host:visible .cm-content .cm-line";

/** The App's editor's content: the active tab's, as FIRST_BLOCK. */
export const EDITOR_CONTENT = ".editor-host:visible .cm-content";
