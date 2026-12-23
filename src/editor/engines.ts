// The editor engine the app is built with, and the switch that names it.
// Names and package lists only, no engine code: vite.config.ts, the
// Playwright configs and the specs import this in Node, and index.ts in the
// page. Only src/editor/ names the engine; everything else asks this file or
// index.ts.
//
// CodeMirror 6 is the only engine. Muya, the engine before it, was
// removed, with the benchmark code that ran it. The table stays so that
// benchmark result files, which record the engine and its packages, still
// name it as the earlier ones do.

/**
 * The environment variable that names the engine for `pnpm dev`,
 * `pnpm build`, `pnpm tauri dev` and both Playwright configs. Unset, empty
 * or `codemirror-6` means CodeMirror 6. Anything else, `muya` included,
 * stops the command (engineFromEnv), so it never runs CodeMirror while the
 * caller expects another engine.
 */
export const ENGINE_ENV = "ANOTHERMD_ENGINE";

export const ENGINES = {
  "codemirror-6": {
    /**
     * The npm packages, as named in package.json's dependencies, whose
     * code the engine's module (codemirror.ts, and what it imports under
     * src/editor/) imports. Bench result files record their versions.
     * At first the last was @codemirror/theme-one-dark, whose colours and
     * highlight rules are now the engine's own (theme.ts), on
     * @lezer/highlight's tags. @codemirror/search is for find and replace
     * (search.ts).
     */
    packages: [
      "@codemirror/view",
      "@codemirror/state",
      "@codemirror/language",
      "@codemirror/lang-markdown",
      "@codemirror/commands",
      "@codemirror/language-data",
      "@codemirror/search",
      "@lezer/highlight",
    ],
  },
} as const satisfies Record<string, { packages: readonly string[] }>;

export type EngineId = keyof typeof ENGINES;

/** The engine every command uses. */
export const DEFAULT_ENGINE: EngineId = "codemirror-6";

export const ENGINE_IDS = Object.keys(ENGINES) as EngineId[];

/** Engines the app had once, and what to say when one is named. */
const REMOVED: Record<string, string> = {
  muya: "Muya, an earlier engine, was removed and isn't part of this app any more.",
};

/** The engine `value` (ENGINE_ENV's value) names. Throws for any other. */
export function engineFromEnv(value: string | undefined): EngineId {
  if (value === undefined || value === "") return DEFAULT_ENGINE;
  if ((ENGINE_IDS as string[]).includes(value)) return value as EngineId;
  const why = Object.hasOwn(REMOVED, value)
    ? REMOVED[value]
    : "not an editor engine.";
  throw new Error(
    `${ENGINE_ENV}=${value}: ${why} Leave it unset, or use ${ENGINE_IDS.join(", ")}.`,
  );
}
