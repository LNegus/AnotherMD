import { keepUnsaved } from "./files.ts";

/**
 * When each tab's unsaved text is kept (decided on 2026-11-10 and
 * 2026-11-11): after a pause in typing, and all at once when
 * the window closes, so that a crash or a power cut loses at most the typing
 * since the last pause. Rust keeps the text where it keeps it
 * (`keepUnsaved`, src-tauri/src/keep.rs). One `Keeper` per window;
 * src/document.ts hooks it to each tab's edits, saves and closes.
 *
 * The pause. A tab's text is kept `delay(length)` after its last edit: 1 s
 * for a document up to 1 MiB, and 1 s per MiB above that, so about 5 s for
 * the 5 MB benchmark document. Each edit starts the wait again, so a tab is
 * written once per pause, never once per keystroke, and a large document
 * isn't rewritten at every short pause in typing.
 *
 * One write per tab at a time. A tab whose wait ends while its last write
 * is still on its way is written again as soon as that one has finished,
 * with its text as it is then, even if typing has started again since
 * (decided on 2026-11-23): edits made during a write wait for
 * it, and only the latest text is sent. Otherwise text typed before that
 * pause would stay in no copy for as long as typing went on, and a crash
 * would lose more than the typing since the last pause. This writes during
 * typing only when a write takes longer than the pause (a slow disk, a
 * virus scanner, a network folder). With no wait ended during the write,
 * an edit has a whole wait of its own, as ever: nothing is written as the
 * write on its way ends. A keep `keepNow()` asks for during a write goes
 * as soon as that write ends too.
 *
 * Nothing is kept for edits a save has written, nor for a tab with no
 * unsaved changes that has no copy; a save or a close stops the tab's
 * wait. A tab whose file has gone doesn't wait at all (`keepNow()`):
 * its text is nowhere else.
 *
 * A copy follows its tab (decided on 2026-11-16). Rust removes a
 * copy only when its tab is saved or closed, or, at the next start, when
 * its file holds its text: not when the tab stops having unsaved changes
 * some other way (an undo back to the saved text, a reload, a file that
 * went and came back). So once a keep has been sent for a tab, and until a
 * save has removed what it kept (`Followed.copy`), the tab's text is kept
 * after each pause whether it has unsaved changes or not. The copy then
 * never holds text the tab no longer has, for longer than a pause: after a
 * crash it brings back what the tab had, and after an undo it holds the
 * saved text again, which the next start finds in the file, and removes.
 * `protect()` asks for the same of a tab whose file has gone, or may
 * have: its text is then kept anew, whatever was settled before.
 *
 * Off the UI path. Nothing is read from the editor until a tab's wait ends
 * (`KeptTab.read`). The text is then encoded as UTF-8 in slices, with the
 * event loop let go between them, so a keystroke waits for one slice at
 * most, never for the whole document, and sent to Rust as raw bytes rather
 * than JSON. A tab whose text can be read in pieces (`Iterable<string>`)
 * never has its whole text built as one string: CodeMirror's document is
 * immutable, so the pieces can be taken at once and encoded later.
 *
 * Edit numbers. The keeper numbers each tab's edits. Edit 0 is the text
 * Rust gave for the document: its file's as opened, empty for a new one, or
 * the kept text it was restored with. Rust needs no keep of that, and drops
 * one. So a tab that is followed from other text than that (`modified`, and
 * not `kept`) starts at edit 1, which is kept after its first wait. A keep
 * carries the number of the last edit in its text, and so must the tab's
 * Save and Save As (`edit()`), so that Rust drops a keep that arrives
 * after newer text has been kept or saved.
 *
 * A save with edits since. Rust leaves the copy of a later edit in place
 * when a save of an earlier one ends, and writes it again for the file as
 * saved. If it can't, the copy goes. The webview isn't told which, so after
 * such a save the tab's latest text is sent again at its next pause, or by
 * `flush()`; Rust drops it if its copy is as it should be.
 *
 * The page going. When the page is loaded again (Ctrl+R or F5, or WebView2
 * starting its page again after its renderer crashed) or closed, a tab's
 * typing since its last keep is in no copy yet, and Rust, which keeps
 * running, brings the documents back from disk for the page loaded again
 * (src-tauri/src/session.rs). So as the page goes, every tab's text as it
 * is then is sent at once, without its pause (`leave()`), unsaved or not:
 * Rust keeps it in the tab's copy before the page loaded again gets its
 * tabs, even a tab's with nothing unsaved, whose file may be deleted
 * before the page loaded again reads it; and it holds text it couldn't
 * write, until it can. Best effort, as nothing that is going can wait for
 * Rust's reply. One that reaches Rust after the page loaded again has taken
 * the documents over is kept in a Recovered copy. A renderer that crashes
 * sends nothing, and loses at most the typing since the last pause, as a
 * crash of the app does.
 *
 * Reuse check (2026-11-12): @codemirror/state's `Text` is immutable, and
 * its `iter()` gives a document's text in pieces, which a tab's `read()`
 * can return as they are; nothing in @codemirror/* writes a document
 * anywhere. Tauri's plugins have nothing for this. MarkText's
 * packages/desktop (MIT, ce4fc73) keeps no unsaved text. VS Code (MIT)
 * backs up an unsaved editor after a short delay too, but its scheduler is
 * tied to its own services, so this is written afresh, in a few dozen
 * lines.
 */

/** The wait after a document's last edit, up to 1 MiB of text. */
export const PAUSE_MS = 1000;
/** A larger document waits `PAUSE_MS` for each of these, in proportion. */
const MIB = 1024 * 1024;
/**
 * How many UTF-16 code units are encoded between two lets-go of the event
 * loop: under a millisecond's work in Chromium and WebKit on the
 * development machine.
 */
export const SLICE = 128 * 1024;

/**
 * The wait before keeping a document of `length` UTF-16 code units (about
 * its size in bytes, for text that is mostly ASCII): `PAUSE_MS`, and in
 * proportion to its size above 1 MiB.
 */
export function delay(length: number): number {
  return Math.max(PAUSE_MS, Math.round((PAUSE_MS * length) / MIB));
}

/** A tab's text, as `KeptTab.read` gives it: whole, or in pieces in order. */
export type TabText = string | Iterable<string>;

/** What the keeper is told about a tab (`Keeper.add`). */
export interface KeptTab {
  /**
   * The tab's text now, exactly as Save would write it, line endings
   * included: whole, or in pieces in order. Called only when the tab's
   * wait ends, or by `flush()`, and never while the tab's last read is
   * still being encoded.
   */
  read: () => TabText | Promise<TabText>;
  /**
   * Its text now, as `read` gives it, without waiting: for a page that is
   * going (`leave()`), which can't wait for a promise. Without it, such a
   * page sends nothing for the tab.
   */
  readNow?: () => TabText;
  /** Its text's length now, in UTF-16 code units, for the first wait. */
  length: number;
  /** Whether it has unsaved changes now. */
  modified: boolean;
  /**
   * Whether its text now is kept already: a tab restored with its kept
   * text, whose copy is still Rust's.
   */
  kept?: boolean;
}

/** A tab whose text couldn't be kept, and why (`flush()`). */
export interface KeepFailure {
  id: number;
  error: unknown;
}

/**
 * How the keeper sends a tab's text: `leaving` as the page goes
 * (`Keeper.leave()`).
 */
export type Send = (
  id: number,
  edit: number,
  bytes: Uint8Array,
  leaving?: boolean,
) => Promise<boolean>;

/** A tab, as the keeper follows it. */
interface Followed {
  read: KeptTab["read"];
  readNow: KeptTab["readNow"];
  /** The number of its last edit. */
  edit: number;
  length: number;
  modified: boolean;
  /**
   * The last edit whose text needs no keeping: kept, saved, or the text as
   * opened.
   */
  settled: number;
  /** Its wait, while it waits. */
  timer: ReturnType<typeof setTimeout> | null;
  /** Its write, while it is on its way. */
  writing: Promise<void> | null;
  /**
   * A write owed as soon as the one on its way has ended: its wait ended
   * meanwhile, or `keepNow()` asked for one. Edits since don't put it off.
   */
  again: boolean;
  /** How many saves have ended with later edits still unsaved. */
  saves: number;
  /**
   * Whether its text is kept whether or not it has unsaved changes: a keep
   * of it has been sent since the last save that removed what was kept, so
   * Rust may hold a copy, which only a save, a close or the next start
   * removes; or one was asked for (`protect()`). See the top of this file.
   */
  copy: boolean;
  /** The last edit a keep of it was sent for; -1 if none has been. */
  sent: number;
  /** The edit whose text `leave()` sent as the page went; -1 if none. */
  left: number;
  /**
   * The last edit Rust keeps nothing at or below: the text as opened, or
   * the text its last save wrote.
   */
  floor: number;
  closed: boolean;
}

/** Let the event loop go: input and drawing that wait run first. */
function letGo(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

/** Whether UTF-16 code unit `unit` starts a surrogate pair. */
const highSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;

/**
 * `text` as UTF-8, encoded `SLICE` code units at a time, letting the event
 * loop go between slices. Pieces are gathered into slices, and a long one
 * cut into several; a surrogate pair split between two pieces or slices is
 * kept whole. `length` is the text's length in UTF-16 code units, if it
 * comes in pieces, for the buffer's first size.
 */
export async function encode(text: TabText, length = 0): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const total = typeof text === "string" ? text.length : length;
  // Room for mostly ASCII text; more is made as it is needed.
  let buffer = new Uint8Array(16 + Math.ceil(total * 1.25));
  let written = 0;
  const put = (part: string) => {
    // Room for its worst case, three bytes per code unit.
    if (buffer.length - written < part.length * 3) {
      const bigger = new Uint8Array(
        Math.max(buffer.length * 2, written + part.length * 3),
      );
      bigger.set(buffer.subarray(0, written));
      buffer = bigger;
    }
    written += encoder.encodeInto(part, buffer.subarray(written)).written;
  };
  let slice: string[] = [];
  let sliced = 0;
  /**
   * Encode the slice gathered so far, but for the first half of a pair at
   * its end, which waits for the rest of the pair in the next slice.
   */
  const encodeSlice = () => {
    let joined = slice.join("");
    slice = [];
    sliced = 0;
    if (joined.length > 0 && highSurrogate(joined.charCodeAt(joined.length - 1))) {
      slice = [joined.slice(-1)];
      sliced = 1;
      joined = joined.slice(0, -1);
    }
    put(joined);
  };
  for (const piece of typeof text === "string" ? [text] : text) {
    let at = 0;
    while (at < piece.length) {
      const end = Math.min(piece.length, at + SLICE - sliced);
      slice.push(at === 0 && end === piece.length ? piece : piece.slice(at, end));
      sliced += end - at;
      at = end;
      if (sliced >= SLICE) {
        encodeSlice();
        await letGo();
      }
    }
  }
  encodeSlice();
  // A first half with no second: the text ends with it.
  if (sliced > 0) put(slice.join(""));
  return buffer.subarray(0, written);
}

/**
 * Told each step of each keep of a tab's text, for the dev-only test
 * bridge's benchmarks (src/testBridge.ts). `Keeper.observe`.
 */
export interface KeepObserver {
  /**
   * A keep of document `id`'s text, as of edit `edit`, begins: its text is
   * about to be read.
   */
  begin(id: number, edit: number): void;
  /** Its text is read and encoded, `bytes` long, and about to be sent. */
  send(id: number, edit: number, bytes: number): void;
  /**
   * It has ended: Rust replied (`ok`), or the send failed, or nothing was
   * sent (its tab closed or was saved meanwhile).
   */
  end(id: number, edit: number, ok: boolean): void;
}

/**
 * Keeps each tab's unsaved text after a pause in typing, and every tab's
 * at once for a close (`flush()`). See the top of this file.
 */
export class Keeper {
  private readonly tabs = new Map<number, Followed>();
  private readonly send: Send;
  private readonly onError: (id: number, error: unknown) => void;
  /** The test bridge's, while it records (`observe`). */
  private observer: KeepObserver | null = null;
  /** False while the test bridge has keeping off (`setEnabled`). */
  private enabled = true;

  /**
   * `send` keeps a tab's text (`keepUnsaved`, by default); `onError` hears
   * of each keep that fails, after a pause. A failed tab is tried again at
   * its next pause, and by `flush()`.
   */
  constructor(
    options: {
      send?: Send;
      onError?: (id: number, error: unknown) => void;
    } = {},
  ) {
    this.send = options.send ?? keepUnsaved;
    this.onError = options.onError ?? (() => {});
  }

  /**
   * Follow document `id`'s tab. Its text as Rust gave it (opened, started,
   * or restored with its kept text) is its edit 0, which needs no keeping:
   * a tab restored with unsaved text that Rust still keeps is `modified`
   * and `kept`, and nothing is kept for it until it is edited. A tab that
   * is `modified` and not `kept` holds other text than Rust gave, which no
   * copy has: that is its edit 1, kept after its first wait, or by
   * `flush()`.
   */
  add(id: number, tab: KeptTab): void {
    if (this.tabs.has(id)) throw new Error(`keep: tab ${id} is followed already`);
    const kept = !tab.modified || tab.kept === true;
    this.tabs.set(id, {
      read: tab.read,
      readNow: tab.readNow,
      edit: kept ? 0 : 1,
      length: tab.length,
      modified: tab.modified,
      settled: 0,
      timer: null,
      writing: null,
      again: false,
      saves: 0,
      copy: tab.kept === true,
      sent: tab.kept === true ? 0 : -1,
      left: -1,
      floor: 0,
      closed: false,
    });
    if (!kept) this.wait(id);
  }

  /**
   * An edit to document `id`'s tab: its text is now `length` UTF-16 code
   * units long, and has unsaved changes if `modified` (an undo back to the
   * saved text has none). Returns the edit's number. Starts the tab's wait
   * again, or, with no unsaved changes and no copy to follow them, stops
   * it.
   */
  edited(id: number, length: number, modified: boolean): number {
    const tab = this.followed(id);
    tab.edit += 1;
    tab.length = length;
    tab.modified = modified;
    // A write owed by a wait that ended during the write on its way still
    // goes as that write ends, with this edit's text in it.
    if (modified || tab.copy) this.wait(id);
    else this.stop(tab);
    return tab.edit;
  }

  /**
   * The number of document `id`'s last edit: what its Save and Save As
   * carry, read with the text they send.
   */
  edit(id: number): number {
    return this.followed(id).edit;
  }

  /**
   * Document `id`'s text as of edit `edit` is in its file now, written by
   * a Save or a Save As: nothing up to that edit needs keeping, and Rust
   * has removed its copy of anything up to it. With no edit since, the tab
   * has no unsaved changes, and its wait stops. With edits since, it has
   * some, unless the caller says they have brought its text back to what
   * was written (`modified` false). Its latest text is then kept after its
   * wait if it is unsaved, or if a keep of one of those edits was sent,
   * whose copy Rust still has (`Followed.copy`); again if it was kept
   * before the save ended: its copy was written for the file as it was
   * until then (see the top of this file).
   */
  saved(id: number, edit: number, modified = true): void {
    const tab = this.followed(id);
    tab.settled = edit;
    tab.floor = edit;
    tab.copy = tab.sent > edit;
    if (edit >= tab.edit) {
      tab.modified = false;
      this.stop(tab);
      return;
    }
    tab.modified = modified;
    if (!modified && !tab.copy) {
      // Edits since have brought the text back to what was written, and
      // nothing was kept of them.
      tab.settled = tab.edit;
      this.stop(tab);
      return;
    }
    tab.saves += 1;
    if (tab.timer === null) this.wait(id);
  }

  /**
   * Have document `id`'s text, now `length` UTF-16 code units long, kept
   * whether or not it has unsaved changes: its file has gone, or may have,
   * so that its text is nowhere else (src/document.ts). From now on
   * its text is kept as a tab's with a copy is (`Followed.copy`), until a
   * save.
   *
   * A keep of it is always owed after this, whatever was settled before
   * (decided on 2026-11-16): made at its next pause, by
   * `keepNow()` or by `flush()`. An edit counts as settled once a save has
   * written its text, or once edits after a save have brought the text
   * back to what was written, and then no copy holds it, since the file
   * did. With the file gone that is no longer enough. So unless a keep of
   * the latest edit is still owed or on its way, the text is kept as a new
   * edit: Rust keeps nothing numbered at or below the text as opened or
   * last saved, nor at or below what its copy has. Returns the edit's
   * number.
   */
  protect(id: number, length: number): number {
    const tab = this.followed(id);
    if (tab.settled >= tab.edit) tab.edit += 1;
    tab.length = length;
    tab.copy = true;
    if (tab.timer === null) this.wait(id);
    return tab.edit;
  }

  /**
   * Keep document `id`'s text now, if it needs keeping, without waiting
   * for its pause to end: for a tab whose file another program has moved
   * or deleted (src/document.ts), whose text is then nowhere else.
   * After a write of it on its way, as ever. Nothing while keeping is off
   * (`setEnabled`), as for any wait. A keep that fails is told to
   * `onError`, and tried again at the tab's next pause, or by `flush()`.
   */
  keepNow(id: number): void {
    const tab = this.followed(id);
    if (!this.enabled) return;
    if (tab.timer !== null) clearTimeout(tab.timer);
    tab.timer = null;
    if (tab.writing) tab.again = true;
    else this.write(id, tab, false).catch(() => {});
  }

  /**
   * Stop following document `id`'s tab: it has closed. Its wait stops, and
   * a write on its way sends nothing more.
   */
  remove(id: number): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.closed = true;
    this.stop(tab);
    this.tabs.delete(id);
  }

  /**
   * Keep every tab with unsaved changes now, and every tab whose copy is
   * behind its text (`Followed.copy`), for a close: each one's text
   * as it is when its turn comes, after any write of it on its way.
   * Resolves once every copy is on disk or has failed, to the tabs that
   * failed, in the order they were added. Tabs whose latest text is kept
   * already are left as they are.
   */
  async flush(): Promise<KeepFailure[]> {
    const tabs = [...this.tabs];
    const results = await Promise.all(
      tabs.map(async ([id, tab]): Promise<KeepFailure | null> => {
        if (tab.timer !== null) {
          clearTimeout(tab.timer);
          tab.timer = null;
        }
        try {
          // A write on its way first, failed or not, then this one, if it
          // is still needed.
          while (tab.writing) await tab.writing.catch(() => {});
          await this.write(id, tab, true);
          return null;
        } catch (error) {
          return { id, error };
        }
      }),
    );
    return results.filter((failure) => failure !== null);
  }

  /**
   * The page is going (`beforeunload`, then `pagehide`): loaded again, as
   * Ctrl+R or F5 do, or closed. Send every tab's text as it is now, with
   * unsaved changes or not, now, without waiting for its pause or for a
   * promise, marked as sent as the page goes (`leaving`): Rust keeps it in
   * the tab's copy, even with nothing unsaved, before the page loaded again
   * takes the documents over (src-tauri/src/keep.rs, session.rs). So
   * nothing is lost because a keep failed before, is still waiting for its
   * pause or on its way, or because a save on its way fails once the page
   * has gone; nor because the file of a tab with nothing unsaved has gone,
   * which no check has found yet. Each tab's text is sent once for each
   * edit, however often the page says it is going.
   *
   * Best effort, as nothing that is going can wait: each text is read
   * (`KeptTab.readNow`), encoded and handed to Rust's IPC at once, and
   * whether a request handed over as the page goes reaches Rust is up to
   * the webview; the replies go nowhere.
   *
   * The page may not go after all: Rust refuses a reload of the app's page
   * once it has started (src-tauri/src/links.rs), and Chromium may say the
   * page is going (`beforeunload`) before it asks. So nothing else changes:
   * each tab's wait goes on, and its keep is sent after it as ever, and
   * says if it fails. A tab with nothing unsaved has a copy from then on,
   * which its text is kept in as it changes, as for any tab with a copy
   * (`Followed.copy`).
   */
  leave(): void {
    for (const [id, tab] of this.tabs) {
      if (tab.closed || !tab.readNow || tab.left >= tab.edit) continue;
      let bytes: Uint8Array;
      try {
        const text = tab.readNow();
        bytes = new TextEncoder().encode(
          typeof text === "string" ? text : [...text].join(""),
        );
      } catch {
        continue;
      }
      const edit = tab.edit;
      tab.left = edit;
      // Rust keeps it, unsaved or not.
      tab.sent = Math.max(tab.sent, edit);
      tab.copy = true;
      this.send(id, edit, bytes, true).catch(() => {});
    }
  }

  /**
   * Whether document `id`'s tab is waiting for its pause to end, and
   * whether a write of it is on its way.
   */
  busy(id: number): { waiting: boolean; writing: boolean } {
    const tab = this.followed(id);
    return { waiting: tab.timer !== null, writing: tab.writing !== null };
  }

  /**
   * For the dev-only test bridge: tell `observer` each step of each keep
   * from now until the function returned is called.
   */
  observe(observer: KeepObserver): () => void {
    this.observer = observer;
    return () => {
      if (this.observer === observer) this.observer = null;
    };
  }

  /**
   * For the dev-only test bridge, to time typing with keeping off: with
   * `false`, every wait stops and none starts again, so nothing is read,
   * encoded or sent after a pause, until `true`. A write on its way ends
   * as it would. `flush()` keeps every tab still. With `true` again, each
   * tab with edits not yet kept starts its wait, as if just edited.
   */
  setEnabled(on: boolean): void {
    const was = this.enabled;
    this.enabled = on;
    for (const [id, tab] of this.tabs) {
      if (!on) this.stop(tab);
      else if (!was && (tab.modified || tab.copy) && tab.settled < tab.edit)
        this.wait(id);
    }
  }

  private followed(id: number): Followed {
    const tab = this.tabs.get(id);
    if (!tab) throw new Error(`keep: tab ${id} isn't followed`);
    return tab;
  }

  private stop(tab: Followed) {
    if (tab.timer !== null) clearTimeout(tab.timer);
    tab.timer = null;
    tab.again = false;
  }

  /** Start document `id`'s wait again. */
  private wait(id: number) {
    const tab = this.followed(id);
    if (tab.timer !== null) clearTimeout(tab.timer);
    tab.timer = null;
    if (!this.enabled) return;
    tab.timer = setTimeout(() => {
      tab.timer = null;
      if (tab.writing) {
        tab.again = true;
        return;
      }
      this.write(id, tab, false).catch(() => {});
    }, delay(tab.length));
  }

  /**
   * Keep document `id`'s text now, if it needs keeping, as its one write
   * on its way. Rejects if it fails: through `onError` too, unless
   * `flushing`, whose caller hears of it.
   */
  private write(id: number, tab: Followed, flushing: boolean): Promise<void> {
    const needed = () => tab.modified || tab.copy;
    if (tab.closed || !needed() || tab.settled >= tab.edit)
      return Promise.resolve();
    let ok = false;
    const writing = (async () => {
      const edit = tab.edit;
      const observer = this.observer;
      observer?.begin(id, edit);
      try {
        const text = await tab.read();
        const bytes = await encode(text, tab.length);
        // Closed, or saved, meanwhile, or back to the saved text with no
        // copy to bring up to date: nothing to send.
        if (tab.closed || tab.settled >= edit || !needed()) return;
        const saves = tab.saves;
        observer?.send(id, edit, bytes.length);
        // Rust may have it from here on, whatever becomes of the reply.
        tab.sent = Math.max(tab.sent, edit);
        tab.copy = true;
        await this.send(id, edit, bytes);
        ok = true;
        // A save that ended while this was on its way may have found its
        // copy, written for the file as it was: this text isn't settled.
        if (tab.saves === saves) tab.settled = Math.max(tab.settled, edit);
      } finally {
        observer?.end(id, edit, ok);
      }
    })();
    tab.writing = writing;
    const done = writing.finally(() => {
      tab.writing = null;
      if (tab.closed) return;
      if (tab.again) {
        tab.again = false;
        this.write(id, tab, false).catch(() => {});
      } else if (ok && !tab.modified && tab.settled < tab.edit && tab.timer === null) {
        // Back to the saved text while this was on its way, with no wait
        // started, as it had no copy then: the copy now follows it.
        this.wait(id);
      }
    });
    return done.catch((error: unknown) => {
      if (!tab.closed && !flushing) this.onError(id, error);
      throw error;
    });
  }
}
