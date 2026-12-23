import { expect, type Locator } from "@playwright/test";

// What the status line says after a save (src/document.ts, SAVED): `Saved
// just now`, with the size it wrote as its tooltip, `Saved 12 bytes`. It
// used to say `Saved 12 bytes` itself. The specs say what a save's status
// line is through here, so its words change in one place. How the status
// bar ages it, `Saved 2 min ago`, is e2e/statusBar.spec.ts's.

/** The status line of a save that wrote its file, with nothing else to say. */
export const SAVED = "Saved just now";

/** A save's tooltip: the size it wrote. */
export const savedTip = (bytes: number) => `Saved ${bytes} bytes`;

/**
 * Expect `status`, a status line, to say that a save wrote its file: with
 * `bytes` bytes, as its tooltip says, or any number if null; then `then`,
 * each after a full stop, as the status line joins what it says, whose
 * tooltip is then the status line's own, or the size before the same.
 */
export async function expectSaved(status: Locator, bytes: number | null, ...then: string[]) {
  const text = [SAVED, ...then].join(". ");
  await expect(status).toHaveText(text);
  const size = bytes === null ? String.raw`Saved \d+ bytes` : savedTip(bytes);
  const rest = then.map((part) => `. ${escape(part)}`).join("");
  await expect(status).toHaveAttribute(
    "title",
    then.length ? new RegExp(`^(?:${size}|${escape(SAVED)})${rest}$`) : new RegExp(`^${size}$`),
  );
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
