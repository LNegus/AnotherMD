# The app's icon

A folded ribbon M, purple to pink, on a transparent background: the project's own drawing, final as it is. Every file here was drawn for the project and copied in byte for byte. Nothing in the repository makes or changes them.

**Never run `tauri icon` over these files,** and don't make them from one picture with any other tool. It makes every size from one drawing, so it would put shrunken copies of the main drawing where the small drawings are, and nothing would say so. To change the icon, replace the files with new drawings, one file for each, under the same names.

## Which drawing at which size

There are two drawings. At 16, 24 and 32 px the icon is a **separate drawing**, with stronger contrast so that its dark side still shows at those sizes. From 48 px up it is the **main drawing**.

| File | Size | Drawing | Used for |
|---|---|---|---|
| `16x16.png` | 16 px | small | The title row's icon at 100% (`src/TitleRow.tsx`); Linux |
| `24x24.png` | 24 px | small | The title row's icon at 150%; Linux |
| `32x32.png` | 32 px | small | The title row's icon at 200%; the window's icon on Linux, which is the first PNG `bundle.icon` lists, so it stays first; Linux |
| `48x48.png`, `64x64.png`, `128x128.png` | 48, 64, 128 px | main | Linux |
| `128x128@2x.png` | 256 px | main | Linux |
| `512x512.png` | 512 px | main | Linux |
| `icon.png` | 512 px | main | What Tauri's build falls back on if `bundle.icon` lists no PNG |
| `icon.ico` | 16, 24, 32, 48, 64, 128, 256 px | both | Windows: the program, its window and taskbar button, its shortcuts, the installed-apps list, `.md` files in Explorer, and the setup program and the uninstaller (`installerIcon` and `uninstallerIcon` in `tauri.windows.conf.json`) |
| `icon.icns` | | main | macOS |
| `source/icon-1024.png` | 1024 px | main | The main drawing's master |
| `source/anotherMD-purple-small-master-1024.png` | 1024 px | small | The small drawing's master, from which the 16, 24 and 32 px files were made |

Each picture inside `icon.ico` is the PNG file of its size here, byte for byte (the 256 px one is `128x128@2x.png`). `cargo test` checks that (`src-tauri/tests/packaging.rs`), so the small drawings can't be replaced unnoticed.

## Licence

The artwork was made for AnotherMD, and is under the project's own licence, GPL-3.0-or-later (`LICENSE`).
