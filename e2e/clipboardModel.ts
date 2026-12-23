import type { Page } from "@playwright/test";

// A stand-in for the clipboard as the page reads it, for Edit > Paste's specs
// (src/clipboard.ts): `clipboardModel` runs in the page before the App starts
// (appTabs.ts's `start()`, `init`) and replaces every way a page can read the
// clipboard (`navigator.clipboard.readText` and `read`, and
// `document.execCommand("paste")`) with one that records the read. `readText`
// gives `text`, at once, or, while `hold` is set, once `release()` lets it
// through, each read on its own and in turn; it is refused once, as the
// webview would refuse it, after `refuse` is set. The real clipboard's own
// reads, in the browser, are e2e/menuPaste.spec.ts's last test. Ctrl+V and
// the right-click menu's Paste are the browser's, which reads no clipboard
// through the page, so they aren't recorded.

export interface ClipboardModel {
  /** What a read gives. */
  text: string;
  /** Each read the page made, by the call it made: `readText`, `read` or `execCommand paste`. */
  reads: string[];
  /** While set, each `readText` waits for `release()`. */
  hold: boolean;
  /** The reads waiting for `release()`. */
  waiting: number;
  /** Let the first waiting read through. */
  release: () => void;
  /** Set: the next `readText` is refused with this message (NotAllowedError). */
  refuse: string | null;
}

declare global {
  interface Window {
    clipboardModel: ClipboardModel;
  }
}

/** Put the model in place of the page's clipboard reads. Runs in the page. */
export function clipboardModel() {
  const waiting: (() => void)[] = [];
  const model: ClipboardModel = {
    text: "",
    reads: [],
    hold: false,
    waiting: 0,
    release: () => {
      const go = waiting.shift();
      model.waiting = waiting.length;
      go?.();
    },
    refuse: null,
  };
  window.clipboardModel = model;
  const clipboard = navigator.clipboard;
  clipboard.readText = () => {
    model.reads.push("readText");
    if (model.refuse !== null) {
      const why = model.refuse;
      model.refuse = null;
      return Promise.reject(new DOMException(why, "NotAllowedError"));
    }
    const text = model.text;
    if (!model.hold) return Promise.resolve(text);
    return new Promise<string>((resolve) => {
      waiting.push(() => resolve(text));
      model.waiting = waiting.length;
    });
  };
  clipboard.read = () => {
    model.reads.push("read");
    return Promise.reject(new DOMException("Not in the model", "NotAllowedError"));
  };
  const execCommand = document.execCommand.bind(document);
  document.execCommand = (command: string, showUI?: boolean, value?: string) => {
    if (command.toLowerCase() === "paste") model.reads.push("execCommand paste");
    return execCommand(command, showUI, value);
  };
}

/** What the clipboard gives the next reads. */
export const setClipboard = (page: Page, text: string) =>
  page.evaluate((text) => (window.clipboardModel.text = text), text);

/** The reads the page has made. */
export const clipboardReads = (page: Page) =>
  page.evaluate(() => window.clipboardModel.reads);
