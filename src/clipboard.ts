// Reading the clipboard (decided on 2026-12-07).
//
// Edit > Paste pastes as Ctrl+V does, and a page can paste only by reading
// the clipboard itself: `document.execCommand("paste")` does nothing in a
// page in WebView2, and reading the clipboard asks the user's permission,
// in WebView2's own prompt, unless the app has turned on clipboard access.
// So the app turns it on, for its one window (src-tauri/src/window.rs,
// Tauri's `enable_clipboard_access`): WebView2 then allows every clipboard
// read the page makes, with no prompt, and WebKitGTK lets the page read the
// clipboard (`javascript-can-access-clipboard`), with no prompt, while it
// handles the user's click or key press. The page can now read the
// clipboard whenever it likes (on Linux, at any click or key); this is the
// only place it does, and only for Edit > Paste.
//
// This was chosen over a Rust command that pastes for the page: the
// page could still have that paste into a field of its own and read the
// field, so it is little safer, and it would rest on a DevTools call a
// WebView2 update could change. The strict CSP keeps scripts out of the
// page, documents' included, as it did.
//
// The read must start while the page handles the click or key press that
// chose Paste, before anything is awaited: WebKitGTK 2.52.6 refuses
// (NotAllowedError) nearly every read that starts outside one. Tried in
// the app itself on Linux, 2026-12-08: a click on Paste, and Alt+E, P,
// Enter, each pasted; reads from a timer were refused, all of them on a
// display of their own and 18 of 20 on the desktop.
//
// e2e/clipboardRead.spec.ts fails if anything else reads the clipboard, in
// the app or in what it ships, or if anything but Edit > Paste calls
// readClipboardForPaste(), and checks at run time that nothing else does.

/**
 * The clipboard's plain text, for Edit > Paste (src/AppMenus.tsx), its
 * only caller: the one place the page reads the clipboard. Rejects if the
 * webview refuses the read. A clipboard with no text gives `""`.
 */
export function readClipboardForPaste(): Promise<string> {
  return navigator.clipboard.readText();
}
