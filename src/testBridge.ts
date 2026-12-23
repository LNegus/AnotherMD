// Dev-only test bridge: `window.__mdTest`, so Playwright can feed the real
// App a document and read it back in a plain browser, with no Tauri.
//
// It is an arbitrary-content injection point and must never ship. App.tsx
// imports this file only when `__MD_TEST_BRIDGE__` is true. vite.config.ts
// sets that only for the dev server in `--mode test-bridge`, and false for
// every `vite build`, so the import is dead code there and this file is not
// bundled. A plugin in vite.config.ts fails the build if it ever is.
//
// The bridge uses the editor module's public interface only. It is
// engine-agnostic: nothing here knows which engines exist. `engine` is
// index.ts's name for the one this build uses, passed on unread.
//
// Two ways to show documents:
// - One at a time, in a tab of the bridge's own (`loadMarkdown`), which
//   needs no Rust: each call replaces the last. The one-document benchmarks.
// - As the app's own tabs: `openTab` opens a file through
//   the App's Open, in a new tab, with Tauri's IPC replaced by the model of
//   the Rust commands (e2e/rust.ts), whose open dialog picks the file; and
//   `startSwitches` times each switch of tabs made by a click on the tab
//   bar, which the App draws only with that model in place. The tabs are
//   the App's, with ids Rust gave, so the App runs for them everything it
//   runs for a file's tab.
// `getMarkdown()`, `rendered()` and the keystroke recorder act on the
// active tab, whichever way it was shown.
import { flushSync } from "react-dom";
import { type Editor, engine, type ImageURL } from "./editor/index.ts";
import { type Loaded, openFile } from "./files.ts";
import { imageSource } from "./images.ts";
import type { KeepObserver } from "./keep.ts";

/** What App.tsx hands the bridge. */
export interface BridgeApp {
  /**
   * The element App mounts the tabs' editors in, each in an element of its
   * own inside it (src/document.ts).
   */
  host: HTMLElement;
  /**
   * Display `markdown` the way Open displays a file's contents, in a tab of
   * the bridge's own: destroy the editor the bridge's last call mounted,
   * mount a fresh one into a new element inside `host`, and update App's
   * state. `imageURL` says where its images load from, as tauriImageURL()
   * does for an opened file (src/images.ts).
   */
  show(markdown: string, imageURL: ImageURL): Editor | null;
  /**
   * Open the document `load` has Rust load in a new tab at the end, made
   * active, as every open does (DocumentController.openWith).
   */
  open(load: () => Promise<Loaded | null>): Promise<void>;
  /** The active tab's editor, or null with no tab. */
  activeEditor(): Editor | null;
  /**
   * Keeping each tab's unsaved text as it's typed, in a build that has
   * it: the bridge's keep calls need it.
   */
  keeping?: BridgeKeeping;
}

/**
 * What the App gives the bridge about keeping unsaved text as it's typed
 * (src/keep.ts), for the tabs' benchmarks.
 */
export interface BridgeKeeping {
  /**
   * Call `observer` at each step of each keep of a tab's text, from now
   * until the function returned is called.
   */
  observe(observer: KeepObserver): () => void;
  /**
   * Keep unsaved text as it's typed (true, as the app does), or not
   * (false): no tab's wait starts, so nothing is read, encoded or sent,
   * for the same measurement with keeping off.
   */
  setEnabled(on: boolean): void;
}

/**
 * Where images load from in a document at `path`, which is relative to the
 * dev server's root, the repository (`bench/feature.md`): the bridge's
 * ImageURL hook (src/editor/index.ts), standing in for the app's, which
 * needs Rust (src/images.ts). It lets through what the app's lets through
 * (imageSource()). A relative local path loads from the dev server,
 * relative to `path`, `../` included, and an absolute one through Vite's
 * `/@fs/`, which serves only files inside the repository. Without `path`,
 * no local image loads. Rust's checks aren't made: any file the dev server
 * serves is loaded, and a file that isn't an image fails as the browser
 * finds it isn't.
 */
export function devServerImageURL(path?: string): ImageURL {
  return (src) => {
    const source = imageSource(src);
    if (!source) return Promise.resolve(null);
    if (source.kind === "remote") return Promise.resolve(source.url);
    if (path === undefined) return Promise.resolve(null);
    const local = source.path.replaceAll("\\", "/");
    const absolute = local.startsWith("/") || /^[A-Za-z]:\//.test(local);
    const url = absolute
      ? new URL(`/@fs/${local.replace(/^\//, "")}`, location.origin)
      : new URL(local, new URL(path, `${location.origin}/`));
    return Promise.resolve(url.href);
  };
}

/**
 * One `loadMarkdown` call. Times are `performance.now()` milliseconds, so
 * only differences between them mean anything.
 *
 * The timer starts once the string is already in the page. Reading the file
 * and sending the string from Playwright into the page happen before
 * `loadMarkdown` runs, so no field includes them. The bridge passes the
 * string straight to App, which passes it to the editor module's `mount()`:
 * no copy, no React state, no serialisation.
 */
export interface LoadTiming {
  /** `markdown.length` as received, in UTF-16 code units. */
  length: number;
  /** Just before App's `show()`. */
  start: number;
  /**
   * `show()` has returned: the previous editor, if any, is destroyed and
   * `mount()` has returned. CodeMirror parses the start of the markdown and
   * draws the lines in view inside `mount()` (src/editor/codemirror.ts).
   */
  mounted: number;
  /**
   * React has committed App's state, so the editor host is displayed. The
   * bridge commits synchronously (`flushSync`). A real Open leaves the commit
   * to React's scheduler, a task or more later.
   */
  shown: number;
  /**
   * Only with the `parseAll` option, and absent without it: the editor's
   * `parseAll()` has resolved, so its syntax tree covers the whole
   * document. Called just after `shown`, before the first frame. CodeMirror
   * parses everything its state didn't parse when `mount()` created it,
   * synchronously (src/editor/codemirror.ts).
   */
  parsed?: number;
  /**
   * Start of the first `requestAnimationFrame` callback requested after
   * `shown` (after `parsed`, if present). The browser has not yet run style,
   * layout or paint for the frame.
   */
  frame: number;
  /**
   * First task after that frame, so after its style, layout and paint on the
   * main thread. Compositing and display are not included.
   */
  painted: number;
  /**
   * After `painted`: the editor module's `rendered()` and
   * `document.fonts.ready` have both resolved, so the engine reports no
   * rendering in progress and no font is loading. For CodeMirror that means
   * the lines in view, and a margin around them, are drawn, measured and
   * highlighted, and their images loaded or failed; the rest of the
   * document may not be parsed (src/editor/codemirror.ts). Taken a task or
   * more after the DOM change that finished the rendering, which `settled`
   * records.
   */
  rendered: number;
  /**
   * Start of the first `requestAnimationFrame` callback requested after
   * `rendered`.
   */
  renderedFrame: number;
  /**
   * First task after that frame, so after style, layout and paint, on the
   * main thread, of the DOM as it stood at `rendered`, including the change
   * that finished the rendering. Compositing and display are not included.
   * The open-time benchmark stops here.
   */
  renderedPainted: number;
  /**
   * The last DOM change inside the host, or `painted` if there was none, once
   * `rendered` has passed and then `quietMs` have passed with no change. The
   * change that finishes the engine's rendering is normally the last, just
   * before `rendered`. The quiet period is a backstop for changes nothing
   * tracks. A
   * MutationObserver records the time, just after the change. Painting that
   * change isn't included.
   */
  settled: number;
  /** The quiet period `settled` waited for. */
  quietMs: number;
}

/**
 * One keystroke while recording. Times are `performance.now()` milliseconds.
 *
 * Only keystrokes whose keydown targets the editor are recorded. A keystroke
 * runs from its keydown to its last `input` event before the next keydown;
 * keyup is not part of it.
 */
export interface KeystrokeSample {
  /** `KeyboardEvent.key`. */
  key: string;
  /**
   * `InputEvent.inputType` of the keystroke's last `input` event, or `null`
   * if it had none, for example because the editor handled the key in
   * keydown and prevented the default.
   */
  inputType: string | null;
  /** The keydown's `event.timeStamp`: when the browser created the event. */
  dispatched: number;
  /** When the bridge's capture listener on `window` saw the keydown. */
  received: number;
  /**
   * When the last listener for the keystroke's last event (its last `input`,
   * otherwise its keydown) returned, the editor's own included.
   */
  handled: number;
  /**
   * Start of the first `requestAnimationFrame` callback requested after
   * `handled`. Frame callbacks the editor requested earlier have run too.
   * Style, layout and paint for the frame have not.
   */
  frame: number;
  /**
   * First task after that frame, so after its style, layout and paint on the
   * main thread. Compositing and display are not included.
   */
  afterFrame: number;
}

/**
 * One `openTab` call. Times are `performance.now()` milliseconds, as
 * `LoadTiming`'s, and from `start` on mean what its fields of the same names
 * mean, for the new tab's editor.
 */
export interface TabOpenTiming {
  /** The document's text's length, in UTF-16 code units. */
  length: number;
  /** Just before the App's Open asks Rust for the file (`open_file`). */
  requested: number;
  /**
   * Rust's reply is in the page, with the file's text: the App's Open has
   * it, and goes on to mount it in a new tab. `LoadTiming.start`'s point,
   * with the App's own Open in place of the bridge's `show()`.
   */
  start: number;
  /**
   * The App's Open has finished: the new tab is mounted, made active and
   * shown, and the App has asked about the file's recovery copies (there
   * are none in the benchmarks). React commits the tab bar in a microtask
   * of its own, which has normally run by then.
   */
  opened: number;
  frame: number;
  painted: number;
  rendered: number;
  renderedFrame: number;
  renderedPainted: number;
  settled: number;
  quietMs: number;
}

/**
 * One switch of tabs by a click on a tab in the tab bar, while recording
 * (`startSwitches`). Times are `performance.now()` milliseconds, as
 * `KeystrokeSample`'s.
 */
export interface SwitchSample {
  /** The clicked tab's name, as the tab bar shows it. */
  tab: string;
  /** The click's `event.timeStamp`: when the browser created the event. */
  dispatched: number;
  /** When the bridge's capture listener on `window` saw it. */
  received: number;
  /**
   * When the last listener for the click returned, the App's own included,
   * which switched the tab.
   */
  handled: number;
  /**
   * Start of the first `requestAnimationFrame` callback requested after
   * `handled`. The browser has not yet run style, layout or paint for the
   * frame.
   */
  frame: number;
  /**
   * First task after that frame, so after its style, layout and paint on
   * the main thread. Compositing and display are not included.
   */
  afterFrame: number;
  /**
   * After `afterFrame`: the active tab's editor's `rendered()` and
   * `document.fonts.ready`, asked for at `frame`, have both resolved: the
   * lines in view, and a margin around them, are drawn, measured and
   * highlighted, and their images loaded or failed.
   */
  rendered: number;
  /** Start of the first `requestAnimationFrame` callback after `rendered`. */
  renderedFrame: number;
  /** First task after that frame. */
  renderedPainted: number;
}

/**
 * One keep of a tab's unsaved text, while recording (`startKeeps`). Times
 * are `performance.now()` milliseconds.
 */
export interface KeepSample {
  /** The document whose text was kept, by the id Rust gave, and the edit. */
  id: number;
  edit: number;
  /** Its wait ended, and its text was about to be read. */
  begun: number;
  /** Read and encoded, about to be sent to Rust; NaN if it sent nothing. */
  sending: number;
  /** Rust replied, or it failed or sent nothing. */
  ended: number;
  ok: boolean;
  /** The bytes sent; 0 if nothing was. */
  bytes: number;
  /**
   * The keep's own tasks on the main thread between `begun` and `sending`,
   * in order, in ms: reading the text and encoding it, one per stretch
   * between two lets-go of the event loop (src/keep.ts, `encode`), each
   * from where it starts or resumes to where it lets go. Timed through the
   * MessageChannel each let-go makes. Empty if another keep was being
   * timed when it began.
   */
  tasks: number[];
}

export interface MdTestBridge {
  /**
   * The editor engine the app was built with, as ANOTHERMD_ENGINE names it
   * (src/editor/index.ts, `engine`).
   */
  readonly engine: string;
  /**
   * Show `markdown` in a fresh editor, as Open does. Resolves once the
   * editor reports its rendering finished, fonts have loaded and then the DOM
   * has been quiet for `quietMs` (default 500). Rejects if another load is
   * still in progress, or if the editor is destroyed before then.
   *
   * With `parseAll`, the editor parses the whole document straight after
   * `mount()`, before the first frame, and the timing has `parsed`. Without
   * it (the default), the bridge makes no such call.
   *
   * `path` is where the document is, relative to the repository
   * (`bench/feature.md`): its local images load from the dev server,
   * relative to it (devServerImageURL). Without it, none does.
   */
  loadMarkdown(
    markdown: string,
    options?: { quietMs?: number; parseAll?: boolean; path?: string },
  ): Promise<LoadTiming>;
  /**
   * Open a file in a new tab at the end, made active, through the App's
   * own Open: with Tauri's IPC replaced by the model of the Rust commands
   * (e2e/rust.ts), the file is the one the spec has queued for its open
   * dialog (`rustModel.openPicks`). Resolves as `loadMarkdown` does, once
   * the new tab's editor reports its rendering finished, fonts have loaded
   * and the DOM has been quiet for `quietMs` (default 500). Rejects if
   * another load is in progress, if Rust has no IPC to answer, or if the
   * Open didn't show a new tab (cancelled, the file already open, or
   * refused: the status line says why).
   */
  openTab(options?: { quietMs?: number }): Promise<TabOpenTiming>;
  /** The active tab's document, serialised by the editor module. */
  getMarkdown(): Promise<string>;
  /**
   * Resolves once the active tab's editor's `rendered()` and
   * `document.fonts.ready` have both resolved, as `loadMarkdown` waits after
   * its first frame, with no quiet period. For a spec that scrolls after
   * loading: CodeMirror draws only the lines in view, so a scroll draws
   * lines it hadn't, with their highlighting and images to finish
   * (src/editor/codemirror.ts). Rejects if no tab is open.
   */
  rendered(): Promise<void>;
  /** Start recording keystrokes, discarding any earlier samples. */
  startKeystrokes(): void;
  /**
   * Stop recording. Resolves once every recorded keystroke has its frame,
   * with all samples in the order the keys were pressed.
   */
  stopKeystrokes(): Promise<KeystrokeSample[]>;
  /**
   * Start recording switches of tabs: each click on a tab in the tab bar
   * (`SwitchSample`). Discards any earlier samples.
   */
  startSwitches(): void;
  /**
   * Stop recording. Resolves once every recorded switch has reached
   * `renderedPainted`, with all samples in the order of the clicks.
   */
  stopSwitches(): Promise<SwitchSample[]>;
  /**
   * Whether this build keeps unsaved text as it's typed:
   * the keep calls below throw if not.
   */
  readonly keeping: boolean;
  /** Start recording keeps (`KeepSample`), discarding any earlier samples. */
  startKeeps(): void;
  /**
   * Stop recording. Resolves once every recorded keep has ended, with all
   * samples in the order they began.
   */
  stopKeeps(): Promise<KeepSample[]>;
  /**
   * Resolves when the next keep of a tab's text begins, with when, its
   * document's id and its edit. Needs `startKeeps`.
   */
  nextKeep(): Promise<{ at: number; id: number; edit: number }>;
  /** Keep unsaved text as it's typed, or not (`BridgeKeeping.setEnabled`). */
  setKeeping(on: boolean): void;
}

declare global {
  interface Window {
    /** Dev-only. See src/testBridge.ts. */
    __mdTest?: MdTestBridge;
  }
}

/** Install `window.__mdTest`. Returns a function that removes it. */
export function installTestBridge(app: BridgeApp): () => void {
  const after = afterTaskQueue();
  let loading = false;
  let recorder: KeystrokeRecorder | null = null;
  let switches: SwitchRecorder | null = null;
  let keeps: KeepRecorder | null = null;
  const keeping = (): BridgeKeeping => {
    if (!app.keeping)
      throw new Error("__mdTest: this build doesn't keep unsaved text as it's typed");
    return app.keeping;
  };
  const nextFrame = () =>
    new Promise<number>((resolve) =>
      requestAnimationFrame(() => resolve(performance.now())),
    );
  const nextTask = () =>
    new Promise<number>((resolve) => after(() => resolve(performance.now())));
  const active = (): Editor => {
    const editor = app.activeEditor();
    if (!editor) throw new Error("__mdTest: no tab is open");
    return editor;
  };

  const bridge: MdTestBridge = {
    engine,
    async loadMarkdown(
      markdown,
      { quietMs = 500, parseAll = false, path } = {},
    ) {
      if (loading) throw new Error("__mdTest: a load is already in progress");
      loading = true;
      try {
        const start = performance.now();
        let mounted = NaN;
        const imageURL = devServerImageURL(path);
        const shownEditor = flushSync(() => {
          const next = app.show(markdown, imageURL);
          mounted = performance.now();
          return next;
        });
        const shown = performance.now();
        if (!shownEditor) throw new Error("__mdTest: App has no editor host");
        let parsed: number | undefined;
        if (parseAll) {
          await shownEditor.parseAll();
          parsed = performance.now();
        }
        // Watch only from here: observing the build inside mount() would
        // queue a record per node and slow the thing being timed.
        const changes = watchChanges(app.host);
        try {
          const frame = await nextFrame();
          const painted = await nextTask();
          // A quiet DOM alone doesn't show the engine is done: nothing
          // changes while it waits for a dynamic import. Ask the editor.
          await Promise.all([shownEditor.rendered(), document.fonts.ready]);
          const rendered = performance.now();
          const renderedFrame = await nextFrame();
          const renderedPainted = await nextTask();
          const settled = await changes.quiet(quietMs, painted);
          return {
            length: markdown.length,
            start,
            mounted,
            shown,
            ...(parsed === undefined ? {} : { parsed }),
            frame,
            painted,
            rendered,
            renderedFrame,
            renderedPainted,
            settled,
            quietMs,
          };
        } finally {
          changes.stop();
        }
      } finally {
        loading = false;
      }
    },
    async openTab({ quietMs = 500 } = {}) {
      if (loading) throw new Error("__mdTest: a load is already in progress");
      if (!("__TAURI_INTERNALS__" in window))
        throw new Error(
          "__mdTest: openTab needs the model of the Rust commands (e2e/rust.ts)",
        );
      loading = true;
      try {
        const before = app.activeEditor();
        let requested = NaN;
        let start = NaN;
        let length = NaN;
        await app.open(async () => {
          requested = performance.now();
          const loaded = await openFile();
          start = performance.now();
          if (loaded && "contents" in loaded) length = loaded.contents.length;
          return loaded;
        });
        const opened = performance.now();
        const shownEditor = app.activeEditor();
        if (!shownEditor || shownEditor === before || Number.isNaN(length))
          throw new Error(
            `__mdTest: Open showed no new tab; the status line says: ${document.querySelector('[role="status"]')?.textContent ?? "(none)"}`,
          );
        const changes = watchChanges(app.host);
        try {
          const frame = await nextFrame();
          const painted = await nextTask();
          await Promise.all([shownEditor.rendered(), document.fonts.ready]);
          const rendered = performance.now();
          const renderedFrame = await nextFrame();
          const renderedPainted = await nextTask();
          const settled = await changes.quiet(quietMs, painted);
          return {
            length,
            requested,
            start,
            opened,
            frame,
            painted,
            rendered,
            renderedFrame,
            renderedPainted,
            settled,
            quietMs,
          };
        } finally {
          changes.stop();
        }
      } finally {
        loading = false;
      }
    },
    async getMarkdown() {
      return active().getMarkdown();
    },
    async rendered() {
      await Promise.all([active().rendered(), document.fonts.ready]);
    },
    startKeystrokes() {
      recorder?.detach();
      recorder = recordKeystrokes(app.host, after);
    },
    async stopKeystrokes() {
      if (!recorder) throw new Error("__mdTest: not recording keystrokes");
      const stopping = recorder;
      recorder = null;
      return stopping.stop();
    },
    startSwitches() {
      switches?.detach();
      switches = recordSwitches(app, after);
    },
    async stopSwitches() {
      if (!switches) throw new Error("__mdTest: not recording switches");
      const stopping = switches;
      switches = null;
      return stopping.stop();
    },
    keeping: app.keeping !== undefined,
    startKeeps() {
      keeps?.detach();
      keeps = recordKeeps(keeping());
    },
    async stopKeeps() {
      if (!keeps) throw new Error("__mdTest: not recording keeps");
      const stopping = keeps;
      keeps = null;
      return stopping.stop();
    },
    nextKeep() {
      if (!keeps) return Promise.reject(new Error("__mdTest: not recording keeps"));
      return keeps.next();
    },
    setKeeping(on) {
      keeping().setEnabled(on);
    },
  };

  window.__mdTest = bridge;
  return () => {
    if (window.__mdTest === bridge) delete window.__mdTest;
    recorder?.detach();
    recorder = null;
    switches?.detach();
    switches = null;
    keeps?.detach();
    keeps = null;
    after.close();
  };
}

interface KeepRecorder {
  stop(): Promise<KeepSample[]>;
  next(): Promise<{ at: number; id: number; edit: number }>;
  detach(): void;
}

/**
 * Record each keep (`KeepSample`). A keep's main-thread tasks are timed
 * through the MessageChannels made while it is being read and encoded:
 * src/keep.ts lets the event loop go through a new one between slices, so
 * a stretch ends where it posts its message and the next starts where that
 * message is handled. `window.MessageChannel` is a timing subclass only
 * from a keep's `begin` to its `send`, and only one keep is timed at a
 * time.
 */
function recordKeeps(keeping: BridgeKeeping): KeepRecorder {
  const samples: KeepSample[] = [];
  const open = new Map<string, KeepSample>();
  const waiting: ((next: { at: number; id: number; edit: number }) => void)[] = [];
  let onEnd: (() => void) | null = null;
  const Real = window.MessageChannel;
  const portHandler = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage");
  let timed: KeepSample | null = null;
  let stretch = NaN;
  const endStretch = () => {
    if (timed && !Number.isNaN(stretch)) timed.tasks.push(performance.now() - stretch);
    stretch = NaN;
  };
  class Timing extends Real {
    constructor() {
      super();
      const { port1, port2 } = this;
      const post = port2.postMessage.bind(port2) as (message: unknown) => void;
      port2.postMessage = (message: unknown) => {
        endStretch();
        post(message);
      };
      Object.defineProperty(port1, "onmessage", {
        configurable: true,
        set(handler: ((event: MessageEvent) => void) | null) {
          portHandler?.set?.call(
            port1,
            handler &&
              ((event: MessageEvent) => {
                if (timed) stretch = performance.now();
                handler(event);
              }),
          );
        },
      });
    }
  }
  const untime = () => {
    endStretch();
    timed = null;
    window.MessageChannel = Real;
  };
  const key = (id: number, edit: number) => `${id}:${edit}`;
  const stopObserving = keeping.observe({
    begin(id, edit) {
      const begun = performance.now();
      const sample: KeepSample = {
        id,
        edit,
        begun,
        sending: NaN,
        ended: NaN,
        ok: false,
        bytes: 0,
        tasks: [],
      };
      samples.push(sample);
      open.set(key(id, edit), sample);
      if (!timed) {
        timed = sample;
        stretch = begun;
        window.MessageChannel = Timing;
      }
      for (const resolve of waiting.splice(0)) resolve({ at: begun, id, edit });
    },
    send(id, edit, bytes) {
      const sample = open.get(key(id, edit));
      if (!sample) return;
      if (timed === sample) untime();
      sample.sending = performance.now();
      sample.bytes = bytes;
    },
    end(id, edit, ok) {
      const sample = open.get(key(id, edit));
      if (!sample) return;
      if (timed === sample) untime();
      sample.ended = performance.now();
      sample.ok = ok;
      open.delete(key(id, edit));
      onEnd?.();
    },
  });
  function detach() {
    stopObserving();
    if (timed) untime();
    onEnd = null;
  }
  return {
    detach,
    next: () => new Promise((resolve) => waiting.push(resolve)),
    async stop() {
      while (open.size > 0) await new Promise<void>((resolve) => (onEnd = resolve));
      detach();
      return samples.map((sample) => ({ ...sample, tasks: [...sample.tasks] }));
    },
  };
}

interface SwitchRecorder {
  stop(): Promise<SwitchSample[]>;
  detach(): void;
}

/**
 * Record each click on a tab in the tab bar (`SwitchSample`). As the
 * keystroke recorder does, `handled` is taken in a listener added to every
 * node the click passes through, so the last of them runs after the App's
 * own (React's, on its root). The active tab's editor is asked for
 * `rendered()` at `frame`, once the App's handler has certainly switched.
 */
function recordSwitches(app: BridgeApp, after: AfterTaskQueue): SwitchRecorder {
  interface Pending {
    sample: SwitchSample;
    gen: number;
    raf: number;
    done: Promise<void>;
    finish: () => void;
  }
  const pending: Pending[] = [];
  let watched: { nodes: EventTarget[]; listener: (e: Event) => void } | null = null;

  function unwatch() {
    if (!watched) return;
    for (const node of watched.nodes) node.removeEventListener("click", watched.listener);
    watched = null;
  }

  function watch(event: Event, entry: Pending) {
    unwatch();
    const { sample } = entry;
    const listener = (e: Event) => {
      if (e !== event) return;
      sample.handled = performance.now();
      const gen = ++entry.gen;
      cancelAnimationFrame(entry.raf);
      entry.raf = requestAnimationFrame(() => {
        if (entry.gen !== gen) return;
        sample.frame = performance.now();
        const editor = app.activeEditor();
        const rendered = editor
          ? Promise.all([editor.rendered(), document.fonts.ready])
          : Promise.reject(new Error("__mdTest: no tab is open after the click"));
        after(() => {
          if (entry.gen !== gen) return;
          sample.afterFrame = performance.now();
          void rendered
            .then(() => {
              sample.rendered = performance.now();
              return new Promise<void>((resolve) =>
                requestAnimationFrame(() => {
                  sample.renderedFrame = performance.now();
                  after(() => {
                    sample.renderedPainted = performance.now();
                    resolve();
                  });
                }),
              );
            })
            .finally(entry.finish);
        });
      });
    };
    const nodes = event.composedPath();
    for (const node of nodes) node.addEventListener("click", listener);
    watched = { nodes, listener };
    listener(event);
  }

  const onClick = (e: MouseEvent) => {
    const tab =
      e.target instanceof Element ? e.target.closest('[role="tab"]') : null;
    if (!tab) return;
    let finish = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    const entry: Pending = {
      sample: {
        tab: tab.querySelector(".tab-name")?.textContent ?? "",
        dispatched: e.timeStamp,
        received: performance.now(),
        handled: NaN,
        frame: NaN,
        afterFrame: NaN,
        rendered: NaN,
        renderedFrame: NaN,
        renderedPainted: NaN,
      },
      gen: 0,
      raf: 0,
      done,
      finish,
    };
    pending.push(entry);
    watch(e, entry);
  };
  window.addEventListener("click", onClick, true);

  function detach() {
    window.removeEventListener("click", onClick, true);
    unwatch();
  }

  return {
    detach,
    async stop() {
      window.removeEventListener("click", onClick, true);
      await Promise.all(pending.map((entry) => entry.done));
      detach();
      return pending.map((entry) => ({ ...entry.sample }));
    },
  };
}

interface KeystrokeRecorder {
  stop(): Promise<KeystrokeSample[]>;
  detach(): void;
}

function recordKeystrokes(
  host: HTMLElement,
  after: AfterTaskQueue,
): KeystrokeRecorder {
  interface Pending extends KeystrokeSample {
    /** Bumped on every `handled`, so a superseded frame is ignored. */
    gen: number;
    raf: number;
  }
  const samples: Pending[] = [];
  let latest: Pending | null = null;
  let watched: {
    type: string;
    nodes: EventTarget[];
    listener: (e: Event) => void;
  } | null = null;
  let onComplete: (() => void) | null = null;

  function unwatch() {
    if (!watched) return;
    for (const node of watched.nodes)
      node.removeEventListener(watched.type, watched.listener);
    watched = null;
  }

  // `handled` has to be after the editor's own listeners. An editor listens
  // inside `host` and may stop the event there (Muya, which the first
  // benchmarks measured, called stopPropagation() on Enter), so a listener
  // on `window` might never run. Instead, add a listener to every node the
  // event will pass through. A listener added now runs after the ones
  // already on that node, so whichever of these runs last runs after the
  // editor's. Each one moves `handled` and the frame request later. Kept as
  // the first benchmarks measured, so typing results compare with theirs.
  function watch(event: Event, sample: Pending) {
    unwatch();
    const listener = (e: Event) => {
      if (e !== event) return;
      sample.handled = performance.now();
      sample.frame = NaN;
      sample.afterFrame = NaN;
      const gen = ++sample.gen;
      cancelAnimationFrame(sample.raf);
      sample.raf = requestAnimationFrame(() => {
        sample.frame = performance.now();
        after(() => {
          if (sample.gen !== gen) return;
          sample.afterFrame = performance.now();
          onComplete?.();
        });
      });
    };
    const nodes = event.composedPath();
    for (const node of nodes) node.addEventListener(event.type, listener);
    watched = { type: event.type, nodes, listener };
    // In case nothing later runs at all, e.g. a capture listener stopped it.
    listener(event);
  }

  const onKeydown = (e: KeyboardEvent) => {
    if (!(e.target instanceof Node) || !host.contains(e.target)) {
      latest = null;
      return;
    }
    latest = {
      key: e.key,
      inputType: null,
      dispatched: e.timeStamp,
      received: performance.now(),
      handled: NaN,
      frame: NaN,
      afterFrame: NaN,
      gen: 0,
      raf: 0,
    };
    samples.push(latest);
    watch(e, latest);
  };
  const onInput = (e: Event) => {
    if (!latest || !(e.target instanceof Node) || !host.contains(e.target))
      return;
    latest.inputType = e instanceof InputEvent ? e.inputType : null;
    watch(e, latest);
  };

  window.addEventListener("keydown", onKeydown, true);
  window.addEventListener("input", onInput, true);

  function detach() {
    window.removeEventListener("keydown", onKeydown, true);
    window.removeEventListener("input", onInput, true);
    unwatch();
    onComplete = null;
  }

  return {
    detach,
    async stop() {
      window.removeEventListener("keydown", onKeydown, true);
      window.removeEventListener("input", onInput, true);
      while (samples.some((s) => Number.isNaN(s.afterFrame)))
        await new Promise<void>((resolve) => (onComplete = resolve));
      detach();
      return samples.map(
        ({ key, inputType, dispatched, received, handled, frame, afterFrame }) => ({
          key,
          inputType,
          dispatched,
          received,
          handled,
          frame,
          afterFrame,
        }),
      );
    },
  };
}

interface AfterTaskQueue {
  /** Run `fn` in a new task, after the current one and any rendering due. */
  (fn: () => void): void;
  close(): void;
}

// A message task, because setTimeout(0) can be clamped or coalesced.
function afterTaskQueue(): AfterTaskQueue {
  const channel = new MessageChannel();
  const queue: (() => void)[] = [];
  channel.port1.onmessage = () => queue.shift()?.();
  const after = (fn: () => void) => {
    queue.push(fn);
    channel.port2.postMessage(null);
  };
  after.close = () => channel.port1.close();
  return after;
}

/** Track the last DOM change under `target`, until `stop()`. */
function watchChanges(target: Node) {
  let last = -Infinity;
  const observer = new MutationObserver(() => {
    last = performance.now();
  });
  observer.observe(target, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  return {
    /** Resolves with max(`from`, last change) once `quietMs` pass without one. */
    quiet(quietMs: number, from: number) {
      return new Promise<number>((resolve) => {
        const check = () => {
          const since = Math.max(from, last);
          const wait = since + quietMs - performance.now();
          if (wait > 0) {
            setTimeout(check, wait);
            return;
          }
          resolve(since);
        };
        check();
      });
    },
    stop() {
      observer.disconnect();
    },
  };
}
