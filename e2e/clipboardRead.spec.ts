import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { expect, test } from "@playwright/test";
import { A, lines, openTab, start } from "./appTabs.ts";
import { clipboardModel, clipboardReads, setClipboard } from "./clipboardModel.ts";
import { choose, menuItem, menuTitle, openMenus } from "./menus.ts";

// The page reads the clipboard only for Edit > Paste (decided on
// 2026-12-07). The app turns on the webview's clipboard access for Paste
// (src-tauri/src/window.rs), which lets the page read the clipboard
// whenever it likes, with no prompt; so the one read is kept in one
// function (src/clipboard.ts, `readClipboardForPaste`), and these tests
// fail if anything else reads the clipboard or calls that function:
// - in the app's own code, read as text;
// - in every package the app ships (package.json's dependencies, and
//   theirs), read as text;
// - in the running App, through the clipboard and execCommand (the model,
//   e2e/clipboardModel.ts), after everything else that touches the
//   clipboard or the menus.

const ROOT = join(import.meta.dirname, "..");

/** Every way a page reads the clipboard, as code names it. */
const READS =
  /navigator\.clipboard|\.readText\s*\(|clipboard\.read\s*\(|execCommand\(\s*["'`]paste|clipboard-read/;

/** The files under `dir` whose names match `name`, outside node_modules. */
function filesIn(dir: string, name: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesIn(path, name);
    return name.test(entry.name) ? [path] : [];
  });
}

const count = (text: string, pattern: RegExp) =>
  [...text.matchAll(new RegExp(pattern.source, "g"))].length;

test("in the app's own code, only src/clipboard.ts reads the clipboard, and only Edit > Paste calls it", () => {
  const sources = filesIn(join(ROOT, "src"), /\.(ts|tsx)$/).map((path) => ({
    file: relative(ROOT, path),
    text: readFileSync(path, "utf8"),
  }));
  expect(sources.length).toBeGreaterThan(20);

  // One read, in one function.
  const reading = sources.filter(({ text }) => READS.test(text)).map(({ file }) => file);
  expect(reading).toEqual(["src/clipboard.ts"]);
  const own = sources.find(({ file }) => file === "src/clipboard.ts")!.text;
  expect(count(own, /navigator\.clipboard/)).toBe(1);
  expect(own).toMatch(
    /export function readClipboardForPaste\(\): Promise<string> \{\n\s*return navigator\.clipboard\.readText\(\);\n\}/,
  );

  // Called from src/AppMenus.tsx alone: imported, and called once, in
  // `paste()`, which Edit's Paste item alone runs.
  const calling = sources
    .filter(({ file, text }) => file !== "src/clipboard.ts" && text.includes("readClipboardForPaste"))
    .map(({ file }) => file);
  expect(calling).toEqual(["src/AppMenus.tsx"]);
  const menus = sources.find(({ file }) => file === "src/AppMenus.tsx")!.text;
  expect(count(menus, /readClipboardForPaste/)).toBe(2);
  expect(menus).toMatch(/import \{ readClipboardForPaste \} from "\.\/clipboard\.ts";/);
  const inPaste = /async function paste\(controller: DocumentController\) \{[^]*?\n\}\n/.exec(menus);
  expect(inPaste?.[0]).toContain("await readClipboardForPaste()");
  // `paste(` not after a `.` or a letter: its definition and one call,
  // the Paste item's.
  expect(count(menus, /(?<![.\w])paste\(/)).toBe(2);
  expect(menus).toMatch(/item\("Paste", \(\) => paste\(controller\), \{/);
});

test("nothing the app ships reads the clipboard", () => {
  // The packages the app's bundle can take code from: package.json's
  // dependencies, and theirs, as Node finds them.
  const found = new Set<string>();
  const packageAt = (from: string, name: string): string | null => {
    for (let dir = from; ; dir = dirname(dir)) {
      const candidate = join(dir, "node_modules", name);
      if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
      if (dirname(dir) === dir) return null;
    }
  };
  const walk = (dir: string) => {
    if (found.has(dir)) return;
    found.add(dir);
    const { dependencies = {}, optionalDependencies = {} } = JSON.parse(
      readFileSync(join(dir, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
    for (const name of Object.keys({ ...dependencies, ...optionalDependencies })) {
      const at = packageAt(dir, name);
      if (at) walk(at);
    }
  };
  const { dependencies } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    dependencies: Record<string, string>;
  };
  for (const name of Object.keys(dependencies)) {
    const at = packageAt(ROOT, name);
    expect(at, name).not.toBeNull();
    walk(at!);
  }
  expect(found.size).toBeGreaterThan(30);
  const code = [...found].flatMap((dir) => filesIn(dir, /\.(m?js|cjs)$/));
  expect(code.length).toBeGreaterThan(1000);
  const reading = code.filter((path) => READS.test(readFileSync(path, "utf8")));
  expect(reading).toEqual([]);
});

test("in the running App, the clipboard is read once Edit > Paste is chosen, and never before: not by the keys, the right-click menu, Cut, Copy or any menu", async ({
  page,
}) => {
  const errors = await start(page, { init: clipboardModel });
  await openTab(page, A);
  await setClipboard(page, "from the clipboard ");

  // The browser's own copy, cut and paste, from the keys and the
  // right-click menu.
  await lines(page).first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Control+Shift+ArrowRight");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+x");
  await page.keyboard.press("Control+v");
  await page.keyboard.press("Shift+Insert");
  await page.keyboard.press("Control+z");
  await lines(page).first().click({ button: "right" });
  await page.keyboard.press("Escape");

  // Every menu and submenu opened, and Edit's Cut and Copy.
  for (const title of ["File", "Edit", "View"]) {
    await menuTitle(page, title).click();
    for (const submenu of { File: ["Open recent", "Export"], Edit: [], View: ["Line width", "Theme"] }[
      title
    ]!)
      await menuItem(page, submenu).hover();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(openMenus(page)).toHaveCount(0);
  }
  await lines(page).first().click();
  await page.keyboard.press("Control+a");
  await choose(page, "Edit", "Copy");
  await choose(page, "Edit", "Cut");
  await page.keyboard.press("Control+z");
  // Find, and the settings screen.
  await page.keyboard.press("Control+f");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+,");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  expect(await clipboardReads(page)).toEqual([]);

  // Edit > Paste: one read.
  await lines(page).first().click();
  await page.keyboard.press("Control+Home");
  await choose(page, "Edit", "Paste");
  await expect(lines(page).first()).toHaveText(/^from the clipboard /);
  expect(await clipboardReads(page)).toEqual(["readText"]);
  expect(errors).toEqual([]);
});
