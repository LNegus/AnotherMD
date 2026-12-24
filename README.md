<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="112" alt="AnotherMD's icon: a folded ribbon M, purple to pink">

# AnotherMD

A Markdown editor that formats as you type.

**[Download for Windows](https://github.com/LNegus/AnotherMD/releases/latest)**

[![Latest release](https://img.shields.io/github/v/release/LNegus/AnotherMD)](https://github.com/LNegus/AnotherMD/releases)
[![Licence: GPL-3.0-or-later](https://img.shields.io/badge/licence-GPL--3.0--or--later-blue)](LICENSE)
[![Windows Rust](https://github.com/LNegus/AnotherMD/actions/workflows/windows-rust.yml/badge.svg?branch=main)](https://github.com/LNegus/AnotherMD/actions/workflows/windows-rust.yml)

[Download](https://github.com/LNegus/AnotherMD/releases/latest) · [Install](#install) · [Features](#features) · [Shortcuts](#keyboard-shortcuts) · [Privacy](#privacy) · [Contributing](#contributing-and-security)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshot-dark.png">
  <img src="docs/images/screenshot-light.png" alt="AnotherMD's window with three documents open in tabs and the formatting toolbar above the text. The open tab, trip-notes.md, is drawn in live preview: headings, bold, italic, a link and inline code, a checklist with one task ticked and struck through, a quote, a table of three days' walks, and a block of Python with its syntax coloured. The status bar shows the cursor's line and column and the character and word counts.">
</picture>

**Status:** for 64-bit Windows 10 and 11. Version 0.1.0 is the first release.

## Features

- **Live preview.** Headings, emphasis, links, lists, tasks, quotes, tables, code and images are drawn in place as you type, and a line's Markdown shows only while the cursor is on it. The text itself is always kept exactly as you typed it.
- **Documents, each in a tab,** with its own text, undo history, cursor and scroll position. Tabs drag to reorder, and **Reopen closed tab** brings back the last file closed.
- **Unsaved text is kept** after a pause in typing, and all of it as the window closes. The next start brings back the tabs, with their kept text, still unsaved.
- **Saving safely.** Save first checks that the file still holds what was opened or last saved, and asks before writing over a change another program made. A tab with no unsaved changes reloads by itself when its file changes.
- **Find and replace,** with **Match case**, **Whole word** and **Regex**, over the whole document.
- **The formatting toolbar:** headings, bold, italic, strikethrough, code, links, lists, tasks and quotes, with the keys Word and Google Docs use.
- **Export** to one self-contained HTML file that looks like live preview, or to PDF, or print.
- **Light and dark,** following Windows or chosen in Settings, with the text size and the line width.

Everything it does, in full: [docs/FEATURES.md](docs/FEATURES.md).

## Install

1. Download `AnotherMD_X.Y.Z_x64-setup.exe`, where X.Y.Z is the version, from the **Assets** of the [newest release](https://github.com/LNegus/AnotherMD/releases/latest).
2. Run it. It installs AnotherMD for you alone, with no administrator prompt.
3. Open a `.md` or `.markdown` file from File Explorer with **Open with > AnotherMD**.

The installer isn't code-signed yet, so SmartScreen may say "Windows protected your PC" when you start it. Once you've [checked the download](docs/INSTALLING.md#checking-the-download), choose **More info**, then **Run anyway**.

[docs/INSTALLING.md](docs/INSTALLING.md) has the rest: checking the download, what to do if Defender warns, updates, installing a version by hand, and uninstalling.

## Keyboard shortcuts

| Action | Shortcut |
|---|---|
| New tab, Open…, Save, Save as… | Ctrl+N, Ctrl+O, Ctrl+S, Ctrl+Shift+S |
| Close the active tab | Ctrl+W |
| Next and previous tab | Ctrl+Tab and Ctrl+Shift+Tab |
| Reopen the last closed tab | Ctrl+Shift+T |
| Find, replace | Ctrl+F; Ctrl+H |
| Bold, italic, link | Ctrl+B, Ctrl+I, Ctrl+K |
| Heading 1 to 6, normal text | Ctrl+Alt+1 to Ctrl+Alt+6, Ctrl+Alt+0 |
| Open a link in the browser | Ctrl+click |

All of them, with the menus' keys and the notes: [docs/KEYBOARD-SHORTCUTS.md](docs/KEYBOARD-SHORTCUTS.md).

## Privacy

AnotherMD has no account, no usage tracking, no crash reports and no ads, and your documents, your settings and the text it keeps for you stay on your PC. It checks for updates only once you've said it may, and otherwise reaches the network only to load the `https:` images your documents link to: [docs/PRIVACY.md](docs/PRIVACY.md) lists every request.

## Help

- **A bug:** please [open an issue](https://github.com/LNegus/AnotherMD/issues), with the app's version (Settings > Updates shows it), what you did, what you expected and what happened.
- **Before you report one,** [docs/KNOWN-LIMITATIONS.md](docs/KNOWN-LIMITATIONS.md) lists the limits, where live preview draws differently from CommonMark, and what won't be fixed.

## Contributing and security

[CONTRIBUTING.md](CONTRIBUTING.md) says how a change gets in, how to build the app and the checks a change must pass.

To report a security problem, don't open an issue: follow [SECURITY.md](SECURITY.md).

## Licence

Copyright (C) 2026 LNegus

AnotherMD is free software, licensed under the GNU General Public License, version 3 or (at your option) any later version (`GPL-3.0-or-later`). The full text is in [LICENSE](LICENSE).

It comes with no warranty, to the extent the law permits.

**The dependencies' notices.** The app is built from other people's Rust crates and npm packages, whose licences and notices are in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt). The installer puts it, and `LICENSE`, in the app's folder. [CONTRIBUTING.md](CONTRIBUTING.md#the-dependencies-notices) says how the file is made and checked.
