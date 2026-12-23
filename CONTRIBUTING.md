# Contributing to AnotherMD

Thank you for wanting to help. This file covers how a change gets in, building the app, the checks every change must pass, the commit style, running the app under Linux and WSL, and the dependencies' notices. Two more files hold the notes a change needs: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), how the code is laid out, the editor engine and the test bridge; and [docs/SECURITY-DESIGN.md](docs/SECURITY-DESIGN.md), the security design that every change must keep.

To report a security problem, don't open an issue or a pull request: follow [SECURITY.md](SECURITY.md).

## How a change gets in

- **A pull request is never merged on GitHub.** This repository is updated as a whole: each update arrives as one new commit, and nothing is merged into it directly. When a change is accepted, it's carried over and arrives with the next update of the repository, and its pull request is closed with a note saying so. The commit that brings it isn't in your name. Instead, an accepted change is credited to you, by name or by GitHub user name, in the notes of the release it arrives in.
- **Open an issue first** for anything bigger than a small fix, so that nobody spends time on a change that won't be taken. Some things are out of scope for now: sync, accounts, plugins, mobile and collaboration.
- **Your change is taken under the project's licence,** GPL-3.0-or-later ([LICENSE](LICENSE)).
- **Bugs:** say what you did, what you expected and what happened, with the app's version (Settings > Updates shows it) and a small file that shows the problem if one is needed. Check [docs/KNOWN-LIMITATIONS.md](docs/KNOWN-LIMITATIONS.md) first.

## Building

You need:
- **Node.js 24** and **pnpm 12**;
- **Rust**, stable, 1.90 or later: the highest `rust-version` that a crate in `src-tauri/Cargo.lock` declares (Tauri's own crates), so an update to them can raise it;
- **Tauri 2's prerequisites** for your system, from [Tauri's guide](https://v2.tauri.app/start/prerequisites/): on Windows, the Microsoft C++ Build Tools and WebView2; on Debian or Ubuntu, `libwebkit2gtk-4.1-dev`, `build-essential`, `curl`, `wget`, `file`, `libxdo-dev`, `libssl-dev`, `libayatana-appindicator3-dev` and `librsvg2-dev`;
- for the end-to-end tests, Playwright's Chromium and WebKit: `pnpm exec playwright install chromium webkit` (add `--with-deps` on Linux to install the system libraries they need too, which takes sudo).

Then:

```sh
pnpm install
pnpm tauri dev     # the app in a window
```

On Windows, `pnpm tauri build` makes the installer, `src-tauri/target/release/bundle/nsis/AnotherMD_X.Y.Z_x64-setup.exe`.

### Commands

| Command | What it does |
|---|---|
| `pnpm install` | Install the frontend's dependencies. |
| `pnpm dev` | Vite's dev server on http://localhost:1420, or on `ANOTHERMD_PORT` if set. Works in an ordinary browser too: without Tauri's bridge the app stays in its no-file state. |
| `pnpm tauri dev` | The app in a desktop window. Starts `pnpm dev` itself. |
| `pnpm lint` | `tsc`'s typecheck, then ESLint. Any warning fails. |
| `pnpm clippy` | `cargo clippy --all-targets` on `src-tauri/`. Plain `cargo clippy` inside `src-tauri/` behaves the same: any warning fails, under Clippy only (see `src-tauri/src/main.rs`). |
| `pnpm dev --mode test-bridge` | The same dev server with the test bridge installed (below). |
| `pnpm test:e2e` | The Playwright specs in `e2e/`, in Chromium and WebKit, against `pnpm dev` and `pnpm dev --mode test-bridge`. Each run starts both servers itself, on free ports (`ANOTHERMD_PORT` and `ANOTHERMD_BRIDGE_PORT` pin them), so runs in different checkouts can overlap. |
| `pnpm build` | The production frontend build, into `dist/`. |
| `pnpm notices` | Writes `THIRD-PARTY-NOTICES.txt`, the dependencies' licence notices, from `src-tauri/Cargo.lock` and `pnpm-lock.yaml`. Run it after adding, removing or updating a crate or an npm package, and commit the result (see [The dependencies' notices](#the-dependencies-notices)). Not `pnpm licences`, which is pnpm's own command. |
| `pnpm notices:check` | Writes nothing. Fails if a dependency's licence isn't one the project takes, or if `THIRD-PARTY-NOTICES.txt` isn't what `pnpm notices` would write now. |
| `pnpm version:set X.Y.Z` | Writes the app's version, X.Y.Z, in the three places that hold it: `src-tauri/Cargo.toml` (the one Tauri reads), `src-tauri/Cargo.lock` and `package.json`. Refuses, writing nothing, a version that isn't MAJOR.MINOR.PATCH, numbers only (no `v`, `-beta` or `+build`), or isn't higher than the one there now. |
| `pnpm version:check` | Writes nothing. Passes only if the three agree and are well formed, and otherwise names the one that differs. When it passes, the last line it prints is the version alone, for the Release workflow to read. |
| `pnpm tauri build --debug --no-bundle` | A desktop binary that serves the built frontend. Use it to check how something behaves under the CSP (see [Security design](docs/SECURITY-DESIGN.md)). |
| `AnotherMD <file>` | Opens `<file>` as the app starts: a relative path is resolved from the working directory, arguments starting with `-` are ignored, and so is every file after the first. A file that can't be read opens nothing, and the status line says why. With a built binary: `src-tauri/target/debug/AnotherMD notes.md`. Under `pnpm tauri dev`, pass it after a second `--` (`pnpm tauri dev -- -- /path/to/notes.md`); the app runs in `src-tauri/` there, so a relative path is resolved from that folder. |

## The checks a change must pass

Run all of these before you open a pull request, and say in it what you ran:

- `pnpm lint`;
- `cargo fmt --check` and `cargo clippy --all-targets` (or `pnpm clippy`), in `src-tauri/`;
- `cargo test`, in `src-tauri/`;
- the end-to-end suite, `pnpm test:e2e`, in both browsers. On a machine short of memory, run one browser after the other: `pnpm test:e2e --project=chromium`, then `--project=webkit`;
- after a change to the dependencies, `pnpm notices`, then `pnpm notices:check`.

Cargo needs the frontend's `dist/` folder to exist, since the app embeds it: run `pnpm build` once first, or make an empty `dist/`. The Windows CI (`.github/workflows/windows-rust.yml`) runs `cargo clippy` and `cargo test` on Windows too.

**Tests for a change.** App behaviour is tested end to end, in Chromium and WebKit, on `e2e/rust.ts`, a model of the Rust commands that the real App runs on with only Tauri's IPC replaced. Rust has `cargo test` unit tests. The model can hold and release each command, reply and notice in any order, so a change to saving, closing, quitting, opening, New, tabs or the kept text should be tried with replies that come late, never come, fail, or come after the user has typed or switched tabs: typed text must never be lost, nothing must close or overwrite without asking, and no stale write may land after a newer one.

**A few rules the code keeps:**
- **Only `src/editor/` knows the editor engine.** ESLint rejects `@codemirror/*` and `@lezer/*` imports anywhere else.
- **Reuse before writing.** Look at CodeMirror's own packages (`@codemirror/*`, `@lezer/*`) and CodeMirror 6 extensions under a licence the project can take, before building something yourself, and say what you found.
- **Don't add a dependency where a few lines will do,** and give the reason for each new one. Its licence must be one the project takes (see [The dependencies' notices](#the-dependencies-notices)).
- **Keep Tauri's permissions as small as they are.** No new Rust command or permission without a reason, no shell, `fs` or opener plugin, and the webview never sends Rust a path to read or write ([Security design](docs/SECURITY-DESIGN.md)).
- **Keyboard shortcuts** follow the browser's and Word's or Google Docs' conventions, as [the table of shortcuts](docs/KEYBOARD-SHORTCUTS.md) does. `src/shortcuts.ts` holds the app's own keys in one table, and `src/editor/format.ts` the formatting keys. On macOS, Cmd takes Ctrl's place, never both, so CodeMirror's own macOS Ctrl keys keep working; Ctrl+Tab and Ctrl+Shift+Tab stay Ctrl there, where Cmd+Tab switches apps.

## Commit style

- **The subject** is `type(scope): summary`, for example `feat(editor): draw tables when the cursor is outside` or `fix(images): refuse paths under hidden folders`. The types are `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `build`, `chore` and `style`. Use the imperative ('Fix X', not 'Fixed X'), at most 72 characters, with no full stop at the end.
- **The body,** after a blank line, is prose wrapped at 72 characters, scaled to the change: a sentence or two for a small one. Say why, not what: the problem or the decision behind the change, and any side effect that isn't obvious. For a bug fix, say what went wrong and its real cause.

## Linux and WSL

`pnpm tauri dev` has been run under WSLg (Ubuntu 24.04, WebKitGTK 2.52.6):

- With `GDK_BACKEND=x11` the window rendered without `WEBKIT_DISABLE_DMABUF_RENDERER`.
- On the default Wayland backend the app started, but Mesa logged EGL errors, and the window's contents couldn't be captured from inside WSL.
- To drive the app from a script, run it on Xvfb: `Xvfb :99 &`, then `DISPLAY=:99 GDK_BACKEND=x11 pnpm tauri dev` with `WAYLAND_DISPLAY` unset. Under WSLg the X input focus is `None` whenever Windows has the focus elsewhere, and `XSetInputFocus` doesn't change that, so synthetic keystrokes go nowhere.

If the window is blank, try `WEBKIT_DISABLE_DMABUF_RENDERER=1 pnpm tauri dev` or `GDK_BACKEND=x11 pnpm tauri dev`.

## The dependencies' notices

The app is built from other people's Rust crates and npm packages, under licences that GPLv3 allows but that mostly ask for their own notice to travel with copies of the code. [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt) lists every one, with the licence it declares, where its source is, and the licence and notice files it comes with. The installers put it, and `LICENSE`, beside the app (`bundle.resources` in `src-tauri/tauri.conf.json`): in the app's folder on Windows, `/usr/lib/AnotherMD` in the Linux packages and the bundle's `Resources` on macOS.

- **The file is generated and committed.** `pnpm notices` (`scripts/licences.ts`) writes it, in under a second, from `cargo metadata --locked` and `pnpm licenses list --prod`. It needs the crates and `node_modules` to be there, as a build does, and no other tool.
- **What it lists.** Every crate in `Cargo.lock`, for every platform, with build and dev dependencies: more than any one build contains, so one file serves Windows, macOS and Linux. The npm packages are the production dependencies and theirs, plus `@codemirror/theme-one-dark`, which isn't bundled but which the dark theme's colours come from. It chooses between no package's licences: it carries every licence and notice file a package has, those in its folders too, where a crate keeps the licence of code or data it carries from another project (`regex-syntax`'s Unicode tables, `tracing-core`'s copy of `spin`), but not those in its tests, examples or benchmarks. Some of those are for code that no build of the app compiles, such as the D-Bus source `libdbus-sys` carries for builds that don't use the system's. A crate with no licence file at its root (no file at all, or only an `AUTHORS` or `COPYRIGHT` file, say) also gets the standard text of each allowed licence it declares, all of them where it offers a choice (`scripts/licence-texts/`, from SPDX's licence list 3.29.0), and its authors' names. So does `dunce`, whose own licence file is CC0's text, which isn't on the list: it's used under Apache-2.0, the one licence it offers that is (`OTHER_LICENCE_FILE` in the script).
- **Which licences pass.** `ALLOWED` in the script: MIT, Apache-2.0, the BSD licences, ISC, Zlib, MPL-2.0 and Unicode. A package offering several passes if those satisfy its expression. A package that needs anything else fails the command until it is looked at and added to `EXCEPTIONS` there, which has one entry (`target-lexicon`, a build dependency). It checks the licence a package declares, not what its code contains.
- **It can't go stale unnoticed.** `cargo test` fails if the file's crates aren't exactly `Cargo.lock`'s, or if it lacks the two folder licences named above or Apache-2.0's text for `dunce` (`src-tauri/tests/licences.rs`), and `pnpm build`, so every `pnpm tauri build`, fails if the bundle has code from an npm package the file doesn't list (`vite.config.ts`). `pnpm notices:check` compares the whole file.
- **Not covered:** the system webview the app runs in (WebView2, WebKitGTK, WKWebView), which isn't part of the app; and whatever an installer adds of its own. Nothing in the app shows the file yet.
