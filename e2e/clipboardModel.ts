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
// And the writes the tab menu's Copy path and Copy file name make
// (`writeClipboardForTabMenu`): `navigator.clipboard.writeText` and `write`
// are replaced by ones that record the text and make it what a read gives.
// A write is refused once, after `refuseWrite` is set, and, while
// `holdWrites` is set, answers only once `releaseWrite()` lets it, each in
// turn. Edit's Cut and Copy, and Ctrl+C, are the browser's own, through no
// call of the page's, so they aren't recorded.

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
  /** Each write the page made: the text `writeText` was given, or `write` for a `write`. */
  writes: string[];
  /** Set: the next `writeText` is refused with this message (NotAllowedError). */
  refuseWrite: string | null;
  /** While set, each `writeText` answers only once `releaseWrite()` lets it. */
  holdWrites: boolean;
  /** The writes waiting for `releaseWrite()`. */
  writesWaiting: number;
  /** Let the first waiting write answer. */
  releaseWrite: () => void;
}

declare global {
  interface Window {
    clipboardModel: ClipboardModel;
  }
}

/** Put the model in place of the page's clipboard reads. Runs in the page. */
export function clipboardModel() {
  const waiting: (() => void)[] = [];
  const writesWaiting: (() => void)[] = [];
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
    writes: [],
    refuseWrite: null,
    holdWrites: false,
    writesWaiting: 0,
    releaseWrite: () => {
      const go = writesWaiting.shift();
      model.writesWaiting = writesWaiting.length;
      go?.();
    },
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
  clipboard.writeText = (text: string) => {
    model.writes.push(text);
    const refused = model.refuseWrite;
    model.refuseWrite = null;
    const answer = () => {
      if (refused !== null) throw new DOMException(refused, "NotAllowedError");
      model.text = text;
    };
    if (!model.holdWrites) return Promise.resolve().then(answer);
    return new Promise<void>((resolve) => {
      writesWaiting.push(resolve);
      model.writesWaiting = writesWaiting.length;
    }).then(answer);
  };
  clipboard.write = () => {
    model.writes.push("write");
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

/** The writes the page has made: each text written. */
export const clipboardWrites = (page: Page) =>
  page.evaluate(() => window.clipboardModel.writes);
