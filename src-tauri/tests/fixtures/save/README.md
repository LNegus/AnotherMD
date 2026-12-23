# Save / Save As test fixtures

Test cases for Save, Save As, New and the recovery copy. **Every case below is an automated test**: Rust tests for the file logic, and Playwright where the UI is involved. A case that can't be automated on Linux runs in the Windows CI job, or is marked manual, with the reason.

**The non-negotiables behind every expected result:**
- The user's text is never lost.
- Access is never widened.
- An outside change is never silently overwritten.
- Nothing is left behind next to the document.

> **Repository note.** The 250-byte name is kept here as `content/long-name.md`: a path that long breaks a checkout on Windows, where git refuses paths over 260 characters unless `core.longpaths` is set. The tests copy it to its 250-byte name (`long-` + 242 `n` + `.md`) in a folder of their own. Each case is automated in `src-tauri/src/save_fixtures.rs` (Rust) and `e2e/saveFixtures.spec.ts` (the editor), named by case.

## Content cases: `content/`, plus all 19 files in `bench/corpus/`

"Round-trip" means: open, then save without editing, and the bytes are identical. Then edit and save, and only the edited bytes change.

| # | File | Expected |
|---|---|---|
| C1 | `utf8-bom.md` | Round-trip keeps the BOM byte for byte. |
| C2 | `empty.md` | Opens. Saves as 0 bytes. After typing, Save writes exactly the new text. |
| C3 | `mixed-line-endings.md` (LF, CRLF and lone CR) | Unedited Save is byte-identical. |
| C4 | `invalid-utf8.md` | **Open refuses** with a clear message. The file is untouched and never decoded lossily. |
| C5 | `latin1.md` (Windows-1252) | **Open refuses**, as C4. |
| C6 | `long-line.md` (one 1 MiB line) | Round-trip identical. |
| C7 | `nul-byte.md` | Round-trip identical, or a clear refusal. Never altered. |
| C8 | `name with spaces.md`, `ünïcødé 名前.md`, the 250-byte name | Open, Save and Save As all work. The title shows the real name. Save As to these names works. |
| C9 | `bench/corpus/*.md` | Round-trip identical, CRLF included. |

## State cases: `./make-state-fixtures.sh <dir>` builds them (needs the `acl` and `attr` packages)

| # | Fixture / setup | Expected on Save |
|---|---|---|
| S1 | `plain.md` | Writes exactly the bytes. The recovery copy is deleted afterwards. **No files are left in the document's folder.** |
| S2 | `read-only.md` (0444) | Save **refuses** with a clear message. The file is unchanged. The editor keeps the text, marked unsaved. |
| S3 | `ro-folder/note.md` (folder 0555, file 0644) | Save **succeeds** in place. No files are created in the folder. |
| S4 | `acl.md` (`user:nobody:---`) | `getfacl` output is identical before and after. Same inode. |
| S5 | `xattr.md` (`user.anothermd-test=keep`) | The attribute is still there. |
| S6 | `hardlink-a.md` and `hardlink-b.md` | Saving through a: b shows the new text. Same inode, still 2 links. |
| S7 | `symlink.md` → `target.md` | `target.md` gets the text. `symlink.md` is still a symlink. |
| S8 | `link1.md` → `link2.md` → `chain-target.md` | The final target gets the text. Both links are still links. |
| S9 | `dangling.md` → `missing.md` | **Never replaced by a regular file.** Either a clear refusal, or the target is created through the link. |
| S10 | Changed after open: open `plain.md`, then change it on disk, then edit and save | **Ask before overwriting** (Overwrite or Cancel; Compare is optional). Cancel leaves the disk version untouched. |
| S11 | Deleted after open | Ask what to do: recreate, Save As or Cancel. Never fail silently and never lose the text. |
| S12 | Full disk (`ulimit -f` during the save, or a small tmpfs) | A clear error. **The original is byte-identical.** The recovery copy is cleaned up. The editor keeps the text, unsaved. |
| S13 | Killed mid-save (SIGKILL during the write, for example with the LD_PRELOAD write limiter in `src-tauri/tests/write-limiter.c`) | The next launch finds the recovery copy and **offers** to restore it. Restoring gives back the pre-save text byte for byte. |
| S14 | A leftover recovery copy identical to the file on disk | **Discarded silently.** No prompt. |
| S15 | The recovery folder can't be written | Save **aborts before touching the document**, with a clear error. |
| S16 | Recovery folder privacy | Unix: the folder is 0700 and the copy is 0600, both owned by the user. Windows: under the user's LocalAppData. Never next to the document. |
| S17 | A 5 MB file (`node bench/gen-large.mjs`) | Save completes. Report how long it takes. |

## Windows cases: the Windows CI job, or manual where noted

| # | Case | Expected |
|---|---|---|
| W1 | Read-only attribute | Save refuses, as S2. |
| W2 | Hidden attribute | Kept after Save. |
| W3 | A DACL with a deny entry | `icacls` output identical before and after. |
| W4 | A `Zone.Identifier` stream (a downloaded file) | The stream is kept. |
| W5 | File open in another process without write sharing | Retry briefly, then a clear error. Never a partial write. |
| W6 | A file in a OneDrive folder (**manual**) | Saves and syncs, with no duplicate conflict copies. |
