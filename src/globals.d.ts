/**
 * Whether App installs the dev-only test bridge (src/testBridge.ts). Set by
 * the `define` in vite.config.ts: true only for the dev server in
 * `--mode test-bridge`, false for every build.
 */
declare const __MD_TEST_BRIDGE__: boolean;
