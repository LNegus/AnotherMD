import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { blockBrowserKeys } from "./browserKeys.ts";
import { DocumentController, useDocumentState } from "./document.ts";
import { FileNotice } from "./FileNotice.tsx";
import { FormatBar } from "./FormatBar.tsx";
import { detectHost } from "./host.ts";
import { Prompt } from "./Prompt.tsx";
import { Settings, settingsScreen } from "./Settings.tsx";
import { shortcutFor } from "./shortcuts.ts";
import { focusWasInTabs, StartPage } from "./StartPage.tsx";
import { StatusBar } from "./StatusBar.tsx";
import { TabBar } from "./TabBar.tsx";
import { TitleRow } from "./TitleRow.tsx";
import { connectUpdates, startUpdates } from "./update.ts";

const host = detectHost();

export default function App() {
  // The element the tabs' editors are mounted in, one element each.
  const editorHost = useRef<HTMLDivElement>(null);
  // The tabs, their editors, and New, Open, Save, Save As and closing
  // (src/document.ts).
  const [controller] = useState(() => new DocumentController(editorHost));
  const { shown, notice } = useDocumentState(controller);
  // Whether the start has opened what it opens (`start()`, below): until
  // then the window with no file open is empty, so a start with files to
  // open never shows it on the way (src/StartPage.tsx).
  const [ready, setReady] = useState(host !== "tauri");
  // Its New tab, and whether a tab has been open, so the focus can move
  // there as the last one closes.
  const newTab = useRef<HTMLButtonElement>(null);
  const hadTab = useRef(false);

  // The keyboard shortcuts (src/shortcuts.ts). A layout effect, so they
  // work once the window's controls are drawn: React runs a plain effect after the
  // browser paints, which left a moment where the buttons showed but the
  // keys did nothing.
  useLayoutEffect(() => {
    if (host !== "tauri") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const shortcut = shortcutFor(e);
      if (!shortcut) return;
      e.preventDefault();
      // Not while a question is asked, or the settings screen is open: the
      // prompt and the screen are modal. And once per press, unless it is
      // one that repeats, as going along the tabs does.
      if (controller.getState().question || settingsScreen.isOpen()) return;
      if (e.repeat && !shortcut.repeats) return;
      void shortcut.run(controller);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [controller]);

  // The webview's own keys, such as reload, find, print and the developer
  // tools, never act on the page (src/browserKeys.ts): a reload would close
  // every tab. From the same moment as the shortcuts.
  useLayoutEffect(() => (host === "tauri" ? blockBrowserKeys() : undefined), []);

  // The editors' container is hidden while no tab is open, so the first
  // tab's editor can't take the focus as it mounts, as every other tab's
  // does: give it the focus once the container is shown, if nothing else
  // has it. A layout effect, so it has it before the first key after the
  // tabs appear, such as those restored as the app starts. And as the
  // last tab closes, if the focus went with it, give it to the window
  // with no file open's New tab, so it isn't lost; not at the
  // start, which leaves the focus where it was.
  useLayoutEffect(() => {
    if (shown) {
      hadTab.current = true;
      controller.focusActive();
    } else if (hadTab.current && focusWasInTabs()) {
      newTab.current?.focus({ preventScroll: true });
    }
  }, [controller, shown]);

  // Take Rust's notices (requests to close the window with unsaved
  // changes, and files passed to the app), and start: offer to restore
  // what a save the app didn't finish left behind, reopen the tabs from
  // last time, then open the file the app was started with, if any, and
  // from then on check the tabs' files for changes other programs make
  // (src/document.ts, `listen()` and `start()`, which each run once).
  // Only then, the question whether to check for updates automatically,
  // if it is still to be asked, and the quiet check, if its setting is on
  // and a week has passed since a check answered (src/update.ts): never
  // before the tabs, and never again while the app stays open.
  // `start()` called again resolves at once, so it is called once here,
  // for StrictMode's second run of the effect to wait for the first's.
  const starting = useRef<Promise<void> | null>(null);
  useEffect(() => {
    if (host !== "tauri") return;
    connectUpdates({
      say: (message) => {
        // After what the status line says, such as the session's tabs
        // that didn't come back, rather than in place of it.
        const before = controller.getState().status.trim();
        const end = /[.!?…]$/.test(before) ? "" : ".";
        controller.say(before ? `${before}${end} ${message}` : message);
      },
      askIfFree: (question, free) => controller.askIfFree(question, free),
      dialogsDone: () => controller.dialogsDone(),
      settingsClosed: () =>
        new Promise<void>((resolve) => {
          if (!settingsScreen.isOpen()) return resolve();
          const stop = settingsScreen.subscribe(() => {
            if (settingsScreen.isOpen()) return;
            stop();
            resolve();
          });
        }),
      settingsOpen: settingsScreen.isOpen,
      closeSettings: settingsScreen.close,
      openSettingsAtInstall: settingsScreen.openAtInstall,
    });
    void controller.listen();
    starting.current ??= controller.start();
    void starting.current.catch(() => {}).then(() => setReady(true));
    void starting.current.catch(() => {}).then(startUpdates);
  }, [controller]);

  // Destroy the editors when App unmounts, but not in StrictMode's rehearsal
  // (src/main.tsx). In development, React runs this cleanup and then the
  // effect again just after the first paint, when the window's controls and its keys
  // already work: closing then destroyed a document opened in between,
  // leaving the editor empty under its file's name. The rehearsal runs the
  // effect again before any microtask, so `mounts` is back to 1 by the
  // check. In a build, App unmounts only with the page.
  const mounts = useRef(0);
  useEffect(() => {
    mounts.current += 1;
    return () => {
      mounts.current -= 1;
      queueMicrotask(() => {
        if (mounts.current === 0) controller.close();
      });
    };
  }, [controller]);

  // Where the menus give the focus back to (src/MenuBar.tsx), as they
  // close: to what had it before they took it. The text, in an editor's
  // shadow root or its host, through the controller, which puts the
  // active tab's caret and selection back as they were without scrolling
  // (Editor.show()); another element, such as the find panel's field or a
  // tab, directly. With nothing that can take it, the active tab's text.
  const giveBack = useCallback(
    (before: Element | null) => {
      const element =
        before instanceof HTMLElement && before.isConnected && before !== document.body
          ? before
          : null;
      if (element && !element.closest(".cm-content") && !element.closest(".editors")) {
        element.focus({ preventScroll: true });
        return;
      }
      if (controller.getState().shown) controller.focusEditor();
      else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    },
    [controller],
  );

  // Dev-only. `__MD_TEST_BRIDGE__` is false in every build, so everything
  // after its check, the import included, is dead code there (see
  // vite.config.ts).
  useEffect(() => {
    if (!__MD_TEST_BRIDGE__) return;
    let live = true;
    let uninstall: (() => void) | undefined;
    void import("./testBridge.ts").then(({ installTestBridge }) => {
      const element = editorHost.current;
      if (!live || !element) return;
      uninstall = installTestBridge({
        host: element,
        // In a tab of its own, which each call replaces.
        show: (markdown, imageURL) => controller.showBridge(markdown, imageURL),
        // In a new tab, as every open (the tabs' benchmarks).
        open: (load) => controller.openWith(load, "Open"),
        activeEditor: () => controller.activeEditor(),
        keeping: controller.bridgeKeeping(),
      });
    });
    return () => {
      live = false;
      uninstall?.();
    };
  }, [controller]);

  return (
    <main className="app" data-host={host}>
      {/* The top of the window: the title row with the menus, then
          the tab strip. */}
      {host === "tauri" && <TitleRow controller={controller} giveBack={giveBack} />}
      {host === "tauri" && <TabBar controller={controller} />}
      {/* Under the tabs, over the active tab's editor, while a tab is
          open: the formatting toolbar. */}
      {host === "tauri" && <FormatBar controller={controller} />}
      {host === "tauri" && (
        <Settings controller={controller} editors={editorHost} />
      )}
      {host === "tauri" && <Prompt controller={controller} />}
      {/* The active tab's notice that its file changed on disk, or went:
          above the editor, and not a dialog. */}
      {host === "tauri" && (
        <FileNotice
          notice={notice}
          onAction={(action) => void controller.fileAction(action)}
        />
      )}
      {/* While no tab is open: a way to start, and the recent
          files. */}
      {!shown && <StartPage controller={controller} host={host} ready={ready} newTab={newTab} />}
      <div ref={editorHost} className="editors" hidden={!shown} />
      {/* Under the editor, while a tab is open: the status
          messages, and the caret's place and the counts. */}
      {host === "tauri" && <StatusBar controller={controller} />}
    </main>
  );
}
