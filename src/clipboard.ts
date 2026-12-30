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
// Writing the clipboard (decided on 2026-12-29).
//
// The tab menu's Copy path and Copy file name put text the page already
// holds on the clipboard: a tab's path, as its tooltip shows it, or the
// last part of it. Nothing is read for it, and it needs no permission,
// command or plugin. This is the one place the page writes the clipboard
// itself; Edit's Cut and Copy have the browser copy the selection
// (src/AppMenus.tsx).
//
// It writes with the clipboard API's `writeText`, the API Paste reads with,
// rather than Edit > Copy's `document.execCommand("copy")` with the text
// set on its `copy` event. That event goes to what has the focus, the
// active tab's text once the menu has given it back, whose own copy
// handler puts its selection, or its line, on the clipboard unless the
// event is stopped before it gets there; and with only a caret there,
// WebKit says the copy failed even when the event wrote the text, so a
// refusal couldn't be told from a copy. writeText writes just the text,
// sends no event through the page, leaves the focus and the selection
// alone, and rejects, saying why, if the webview refuses. Both webviews
// allow it: WebView2 asks the app about clipboard reads only (wry 0.57's
// permission handler), so it has no write permission to refuse, and
// WebKitGTK lets a page with the clipboard access the window has
// (src-tauri/src/window.rs; `javascript-can-access-clipboard`) write it.
// Tried 2026-12-29 in Playwright's Chromium and WebKit, from a click and
// from a key press: writeText wrote in WebKit, and in Chromium once the
// test granted the clipboard-write permission, which Playwright's headless
// Chromium otherwise refuses; execCommand("copy") wrote in both.
//
// The write starts while the page handles the click or key press that
// picked the item, before anything is awaited, as Paste's read does, so
// that a webview that wants one still has it.
//
// e2e/clipboardRead.spec.ts fails if anything else reads the clipboard, in
// the app or in what it ships, or if anything but Edit > Paste calls
// readClipboardForPaste(), or anything but Copy path and Copy file name
// calls writeClipboardForTabMenu(), and checks at run time that nothing
// else does.

/**
 * The clipboard's plain text, for Edit > Paste (src/AppMenus.tsx), its
 * only caller: the one place the page reads the clipboard. Rejects if the
 * webview refuses the read. A clipboard with no text gives `""`.
 */
export function readClipboardForPaste(): Promise<string> {
  return navigator.clipboard.readText();
}

/**
 * Put `text` on the clipboard, as plain text, for the tab menu's Copy path
 * and Copy file name (src/TabMenu.tsx), its only callers: the one place
 * the page writes the clipboard. Call it while the page handles the click
 * or key press that picked the item, before anything is awaited. Rejects if
 * the webview refuses the write.
 */
export function writeClipboardForTabMenu(text: string): Promise<void> {
  return navigator.clipboard.writeText(text);
}
