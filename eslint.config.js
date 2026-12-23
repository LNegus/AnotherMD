import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default defineConfig([
  // This config covers the app, its tests and its scripts. ESLint lints a
  // folder with an eslint.config.js of its own by that config instead.
  // spike/ and vendor/ held Muya, an earlier engine, and are gone, but
  // a checkout that had them can still hold their gitignored files, a
  // node_modules and a MarkText clone, which ESLint would otherwise read.
  globalIgnores(["dist", "src-tauri", "spike", "vendor"]),
  {
    files: ["**/*.{js,ts,tsx}"],
    extends: [js.configs.recommended],
  },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      tseslint.configs.recommendedTypeChecked,
      reactHooks.configs.flat.recommended,
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // Editor-specific code stays in one module so the engine can be swapped.
    // Only src/editor/ may import the engine: CodeMirror 6 and the Lezer
    // parsers under it.
    files: ["**/*.{js,ts,tsx}"],
    ignores: ["src/editor/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@codemirror/*", "@lezer/*", "codemirror"],
              message: "Only src/editor/ may import the editor engine.",
            },
          ],
        },
      ],
    },
  },
]);
