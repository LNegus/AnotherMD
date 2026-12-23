import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type DocumentController, SAVED, useDocumentState } from "./document.ts";
import type { Counts, Editor, TextCounts } from "./editor/index.ts";
import { useSetting } from "./settings.ts";

/**
 * The status bar: a strip along the bottom of the window, under the editor.
 * On the left, the status messages, moved here from the toolbar ("Saved
 * just now", "Reloaded: changed by another program."), with their text,
 * tooltip, `role="status"` and timing as they were. On the right, where the
 * active tab's caret is and how much text it has: `Ln 12, Col 5`,
 * `6,789 characters` and `1,234 words`, apart with no dots, and
 * `120 lines` in their tooltip; and with text selected the selection's
 * counts with the document's, as Word shows them: `45 of 6,789 characters`,
 * `12 of 1,234 words` and `3 of 120 lines`.
 *
 * When the status line says only that a save wrote its file (SAVED,
 * `Saved just now`, with the size in its tooltip), or says nothing, the
 * left says when the active tab was last saved while the app has been
 * open (DocumentState.savedAt): `Saved just
 * now`, then `Saved 2 min ago`, and from an hour on `Saved at 14:05`, in
 * the system's time format. A screen reader hears `Saved just now` once,
 * as the save says it in the `role="status"`; after the first minute
 * that element is emptied, which it doesn't announce, and the time is in
 * an element of its own beside it, which nothing announces as it
 * changes. The `role="status"` itself stays, for the next message.
 *
 * It shows while a tab is open and the Settings checkbox has it on, as it
 * is by default (src/settings.ts, `statusBar`) (useStatusBarShown()).
 * Otherwise the messages were once the toolbar's. Now
 * that it has gone, a message is still never lost: the bar shows for it
 * alone, with no place or counts, for FLASH_MS, and a failure
 * (`isFailure()`) stays until the next action says something else, or
 * another tab is shown (`MessageBar`).
 *
 * The caret's place follows every move, at most once a frame
 * (Editor.onSelectionChange()). The counts come PAUSE_MS after the last
 * change to the text or the selection, and at once when a tab is shown or
 * opened, or the bar is; until then the last counts stay. The counting is
 * the editor's, in slices of a few milliseconds that keep what they
 * counted (Editor.count(); src/editor/counts.ts, which says what counts),
 * and a change drops a count under way. Only the shown tab's editor is
 * counted, and nothing is while the bar is hidden. Both are written into
 * their elements as they come, not through React, so a keystroke costs a
 * line's worth of work here, whatever the document's size.
 *
 * The counts are in the system's number format (Intl.NumberFormat, in the
 * webview's own locale): `6,789` in English. The line and the column are
 * plain numbers, as VS Code shows them.
 */
export function StatusBar({ controller }: { controller: DocumentController }) {
  const shown = useStatusBarShown(controller);
  // The active tab's editor, which only changes with the active tab.
  const editor = useSyncExternalStore(controller.subscribe, () =>
    controller.activeEditor(),
  );
  const flashing = useNewMessage(controller);
  if (!shown || !editor) return <MessageBar controller={controller} shown={flashing} />;
  return <Bar controller={controller} editor={editor} />;
}

/** How long a message shows in the bar when the bar is hidden, in ms. */
export const FLASH_MS = 6000;

/**
 * Whether `status` tells of something that failed, or didn't happen, which
 * the bar keeps showing until the next action rather than for FLASH_MS:
 * `Save failed: …`, `Couldn't …`, `The unsaved changes aren't being kept:
 * …`, `Save cancelled: …`, `… no longer …`. By its words, as the status
 * lines are written (src/document.ts, src/update.ts): anything that says
 * something failed, couldn't, can't, isn't or wasn't, and the like, and a
 * save called off with nothing written. Not the user's own Cancel
 * (`Cancelled. The tab stays open…`), which is no failure.
 */
export function isFailure(status: string): boolean {
  return /fail|n't\b|cannot|no longer|\bcancelled:/i.test(status);
}

/**
 * Whether the status line's message is new, and shown in a bar of its own
 * while the status bar is hidden: from the moment it is said (or its tab
 * is shown, if it was said while another was) for FLASH_MS, or, for a
 * failure, until something else is said or another tab is shown. Each
 * message shows once: shown again, a tab brings back its message without
 * showing it. Messages said while the status bar is shown count as shown.
 */
function useNewMessage(controller: DocumentController): boolean {
  const { status, statusSaid } = useDocumentState(controller);
  // Every message shown, by when it was said (DocumentState.statusSaid).
  const seen = useRef(new Set<number>());
  // The message shown, as `showing` has it, but at once: an effect run
  // twice (StrictMode's rehearsal) sees what the first run showed.
  const current = useRef<Shown | null>(null);
  const [showing, setShowing] = useState<Shown | null>(null);
  useEffect(() => {
    let next = current.current;
    if (status !== "" && !seen.current.has(statusSaid)) {
      seen.current.add(statusSaid);
      next = { said: statusSaid, failure: isFailure(status) };
    } else if (next?.said !== statusSaid) next = null;
    current.current = next;
    setShowing(next);
  }, [status, statusSaid]);
  useEffect(() => {
    if (!showing || showing.failure) return;
    const timer = setTimeout(() => {
      current.current = null;
      setShowing(null);
    }, FLASH_MS);
    return () => clearTimeout(timer);
  }, [showing]);
  return showing !== null && showing.said === statusSaid && status !== "";
}

/** A message the bar shows by itself: when it was said, and if it failed. */
interface Shown {
  readonly said: number;
  readonly failure: boolean;
}

/**
 * The status bar with only the message, while the bar is hidden (see
 * StatusBar): drawn while `shown`, and otherwise out of sight, but still
 * there, with the last message, for assistive technology, which hears a
 * new one from its `role="status"`.
 */
function MessageBar({ controller, shown }: { controller: DocumentController; shown: boolean }) {
  const { status, statusTip } = useDocumentState(controller);
  return (
    <footer className="status-message" data-shown={shown}>
      <span className="status" role="status" title={statusTip ?? (status || undefined)}>
        {status}
      </span>
    </footer>
  );
}

/**
 * Whether the status bar shows, with the caret's place and the counts:
 * while a tab is open and the setting is on.
 */
export function useStatusBarShown(controller: DocumentController): boolean {
  const { shown } = useDocumentState(controller);
  return useSetting("statusBar") && shown;
}

/** How long after the last change the counts are brought up to date, in ms. */
export const PAUSE_MS = 500;

function Bar({ controller, editor }: { controller: DocumentController; editor: Editor }) {
  const { status, statusTip, savedAt } = useDocumentState(controller);
  const place = useRef<HTMLSpanElement>(null);
  const counts = useRef<HTMLSpanElement>(null);
  // A layout effect, so a tab shown is drawn with its place, and with its
  // counts if they are kept already, in its first frame.
  useLayoutEffect(() => {
    const placeElement = place.current;
    const countsElement = counts.current;
    if (!placeElement || !countsElement) return;
    return follow(editor, placeElement, countsElement);
  }, [editor]);
  return (
    <footer className="status-bar">
      <Left status={status} tip={statusTip} savedAt={savedAt} />
      {/* Filled in by follow(), never by React: no children in the two
          spans, and no tooltip here. */}
      <span className="status-place" ref={place}>
        <span className="status-position" />
        <span className="status-counts" ref={counts} />
      </span>
    </footer>
  );
}

/**
 * The left of the bar: the status line, `status` with its tooltip `tip`,
 * and when it says only SAVED, or nothing, when the tab was saved,
 * `savedAt`. See StatusBar.
 */
function Left({
  status,
  tip,
  savedAt,
}: {
  status: string;
  tip: string | null;
  savedAt: number | null;
}) {
  const ages = savedAt !== null && (status === SAVED || status === "");
  const age = useSavedText(ages ? savedAt : null);
  // The save's own words in the status line for its first minute, then
  // the age beside it, unannounced.
  const aged = age !== null && (status === "" || age !== SAVED);
  const said = aged ? "" : status;
  return (
    <span className="status-left">
      <span className="status" role="status" title={said ? (tip ?? said) : undefined}>
        {said}
      </span>
      {aged && (
        <span className="status-saved" title={tip ?? undefined}>
          {age}
        </span>
      )}
    </span>
  );
}

/** How long ago a save at `at` was, at `now`, as the status bar says it. */
function savedText(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return SAVED;
  if (minutes < 60) return `Saved ${minutes} min ago`;
  return `Saved at ${clock.format(at)}`;
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/**
 * savedText() for a save at `at`, kept up to date as each whole minute
 * after it passes, until it says the time; null for no save.
 */
function useSavedText(at: number | null): string | null {
  const store = useMemo(() => savedClock(at), [at]);
  return useSyncExternalStore(store.subscribe, store.get);
}

/** useSavedText()'s store for a save at `at`. */
function savedClock(at: number | null) {
  const get = () => (at === null ? null : savedText(at, Date.now()));
  const subscribe = (changed: () => void) => {
    if (at === null) return () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      const since = Date.now() - at;
      if (since >= 60 * 60_000) return;
      // A moment after the next whole minute since the save, so it has
      // passed.
      const wait = (Math.floor(Math.max(0, since) / 60_000) + 1) * 60_000 - since + 50;
      timer = setTimeout(() => {
        changed();
        next();
      }, wait);
    };
    next();
    return () => clearTimeout(timer);
  };
  return { get, subscribe };
}

/**
 * Keep `place`, its position and the counts in it, up to date with
 * `editor` until the returned function is called. See StatusBar.
 */
function follow(editor: Editor, place: HTMLElement, counts: HTMLElement): () => void {
  let pause: ReturnType<typeof setTimeout> | undefined;
  let stopCount: (() => void) | null = null;
  const position = place.querySelector(".status-position") as HTMLElement;
  const showPlace = () => {
    const { line, column } = editor.position();
    position.textContent = `Ln ${line}, Col ${column}`;
  };
  const count = () => {
    stopCount?.();
    stopCount = editor.count((now) => {
      stopCount = null;
      showCounts(place, counts, now);
    });
  };
  showPlace();
  // Another tab's, until this one's are counted: none.
  counts.replaceChildren();
  place.removeAttribute("title");
  count();
  const unsubscribe = editor.onSelectionChange(() => {
    showPlace();
    // The editor drops a count under way itself; this one can't finish.
    stopCount?.();
    stopCount = null;
    clearTimeout(pause);
    pause = setTimeout(count, PAUSE_MS);
  });
  return () => {
    unsubscribe();
    clearTimeout(pause);
    stopCount?.();
  };
}

const numbers = new Intl.NumberFormat();

/**
 * Show `counts` in `element`, the characters and the words, each in an
 * element of its own, which a narrow window never breaks; and the lines
 * in `place`'s tooltip.
 */
function showCounts(place: HTMLElement, element: HTMLElement, { document, selection }: TextCounts) {
  const figure = (key: keyof Counts, one: string, many: string) => {
    const total = document[key];
    const noun = total === 1 ? one : many;
    return selection
      ? `${numbers.format(selection[key])} of ${numbers.format(total)} ${noun}`
      : `${numbers.format(total)} ${noun}`;
  };
  const span = (text: string) => {
    const made = window.document.createElement("span");
    made.textContent = text;
    return made;
  };
  element.replaceChildren(
    span(figure("characters", "character", "characters")),
    span(figure("words", "word", "words")),
  );
  place.title = figure("lines", "line", "lines");
}
