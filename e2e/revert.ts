import { expect, type Page } from "@playwright/test";
import { copies } from "./appKeep.ts";

// Shared by the specs of Revert to Saved (e2e/revert*.spec.ts, on
// e2e/appTabs.ts's App and e2e/rust.ts's model).

/** What the status line says once Revert to Saved has reverted a tab. */
export const REVERTED =
  "Reverted to the file on disk. Undo brings the unsaved changes back.";

/** What the status line says when Revert to Saved changed nothing, and why. */
export const revertFailed = (why: string) => `Revert failed: ${why}`;

/** Rust's reason when nothing is at `path`, for a reload asked for. */
export const NOTHING_THERE = (path: string) =>
  `${path}: No such file or directory (os error 2), so it wasn't reloaded, and nothing was changed`;

/** The File menu's Revert to saved, while File is open. */
export const revertItem = (page: Page) =>
  page.getByRole("menuitem", { name: "Revert to saved", exact: true });

/** Choose File, then Revert to saved, with the mouse. */
export async function revert(page: Page) {
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await revertItem(page).click();
  await expect(revertItem(page)).toBeHidden();
}

/**
 * Open File, check whether Revert to saved can run (waiting until it
 * does, or doesn't, as the menu is drawn again with the tab's state), and
 * close it again with Escape, which gives the focus back where it was.
 */
export async function expectRevertable(page: Page, can: boolean) {
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  if (can) await expect(revertItem(page)).not.toHaveAttribute("aria-disabled");
  else await expect(revertItem(page)).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await expect(revertItem(page)).toBeHidden();
}

/** The notice's text (src/FileNotice.tsx). */
export const alert = (page: Page) => page.getByRole("alert");

/** What the notice says of a tab whose file went. */
export const GONE = (name: string) =>
  `${name} was moved or deleted. Its text is only in this tab now.`;

/** Wait until the model's unsaved folder holds exactly `expected`. */
export async function expectCopies(
  page: Page,
  expected: { path: string | null; text: string }[],
) {
  await expect.poll(() => copies(page)).toEqual(expected);
}
