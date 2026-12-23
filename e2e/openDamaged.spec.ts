import { expect, type Page, test } from "@playwright/test";
import {
  A,
  B,
  closeButton,
  emptyState,
  expectOffered,
  expectTabs,
  lines,
  open,
  openTab,
  prompt,
  reopen,
  settle,
  start,
  status,
  typeAtEnd,
} from "./appTabs.ts";
import { rust } from "./rust.ts";

// Open on a file that isn't valid UTF-8. A save cut off part-way,
// mid-character, can leave a file so: eight `é` with the first byte written
// over by `B` leaves the rest of the old character on its own. Rust looks
// for the file's recovery copies before it decodes it, so the copy of what
// it held before is offered, as for a readable file, and the status line
// says the file couldn't be read as text. Nothing is written until the user
// chooses; with no copy, the open still says it isn't UTF-8. The real App,
// on the model of the Rust commands (e2e/rust.ts), where `notUtf8` lists
// the files whose bytes aren't UTF-8.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** What A held before the save that was cut off. */
const INTACT = "éééééééé";
/** A as that save left it, as far as the model's text can say. */
const DAMAGED = "B\u{FFFD}ééééééé";
/** The save of A that AnotherMD didn't finish left a copy of what it held. */
const OFFER = {
  id: 7,
  path: A,
  savedAt: Date.UTC(2026, 10, 9),
  contents: INTACT,
};
const FILES = { [A]: DAMAGED, [B]: "Original B\n" };

/** In the page, before the App starts: A's bytes aren't UTF-8. */
function damageA() {
  window.rustModel.notUtf8.push("/fake/A.md");
}

const UTF8_ERROR =
  "not valid UTF-8 (invalid utf-8 sequence of 1 bytes from index 0)";
const NOTE = `${A} couldn't be read as text: ${UTF8_ERROR}, so it wasn't opened, and nothing was changed. A save AnotherMD didn't finish may have left it so: a recovery copy of what it held before is kept`;

const asked = (page: Page) => expectOffered(page, A);
const choose = (page: Page, choice: string) =>
  prompt(page).getByRole("button", { name: choice, exact: true }).click();

/** A as the model's disk has it, and the copies still on offer. */
async function disk(page: Page) {
  const model = await rust(page);
  return {
    a: model.files[A],
    offers: model.offers.map(({ id }) => id),
    documents: model.documents.map(({ path }) => path),
  };
}

/** Nothing written, nothing opened, and the copy still on offer. */
async function untouched(page: Page, documents: (string | null)[] = []) {
  expect(await disk(page)).toEqual({ a: DAMAGED, offers: [7], documents });
}

test("opened after Not now at the start, a file a save cut off mid-character has its recovery copy offered, and Restore opens it", async ({
  page,
}) => {
  errors = await start(page, {
    files: FILES,
    offers: [OFFER],
    init: damageA,
  });
  await asked(page);
  await choose(page, "Not now");
  await expect(prompt(page)).toBeHidden();
  await expect(emptyState(page)).toBeVisible();

  // Open: the copy is offered again, and the status line says why the
  // file didn't open. Nothing is written while the question is up.
  await open(page, A);
  await asked(page);
  await expect(status(page)).toHaveText(`Open: ${NOTE}`);
  await expect(page.locator('[role="tab"]')).toHaveCount(0);
  await untouched(page);

  await choose(page, "Restore");
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText(INTACT);
  expect(await disk(page)).toEqual({ a: INTACT, offers: [], documents: [A] });
  await settle(page);
  await expect(prompt(page)).toBeHidden();
});

test("Not now on the open leaves the file and the copy as they were, and the next open asks again; once the copy is deleted, the open says the file isn't UTF-8", async ({
  page,
}) => {
  errors = await start(page, {
    files: FILES,
    offers: [OFFER],
    init: damageA,
  });
  await asked(page);
  await choose(page, "Not now");
  await openTab(page, B);

  await open(page, A);
  await asked(page);
  await choose(page, "Not now");
  await expect(prompt(page)).toBeHidden();
  await expectTabs(page, ["[B.md]"]);
  await expect(status(page)).toHaveText(`Open: ${NOTE}`);
  await untouched(page, [B]);

  await open(page, A);
  await asked(page);
  await choose(page, "Delete the copy");
  await expect(status(page)).toHaveText(`Deleted the recovery copy of ${A}`);
  expect(await disk(page)).toEqual({ a: DAMAGED, offers: [], documents: [B] });

  await open(page, A);
  await expect(status(page)).toHaveText(
    `Open failed: ${A}: ${UTF8_ERROR}, so it wasn't opened, and nothing was changed`,
  );
  await settle(page);
  await expect(prompt(page)).toBeHidden();
  await expectTabs(page, ["[B.md]"]);
  expect((await rust(page)).files[A]).toBe(DAMAGED);
});

test("a file that isn't UTF-8 with no recovery copy still gives the UTF-8 error, and asks nothing", async ({
  page,
}) => {
  errors = await start(page, { files: FILES, init: damageA });
  await open(page, A);
  await expect(status(page)).toHaveText(
    `Open failed: ${A}: ${UTF8_ERROR}, so it wasn't opened, and nothing was changed`,
  );
  await settle(page);
  await expect(prompt(page)).toBeHidden();
  await expect(emptyState(page)).toBeVisible();
  expect(await disk(page)).toEqual({ a: DAMAGED, offers: [], documents: [] });
});

test("a damaged file passed on the command line is asked about once at the start, and Open asks again after Not now", async ({
  page,
}) => {
  errors = await start(page, {
    files: FILES,
    offers: [OFFER],
    passed: A,
    init: damageA,
  });
  await asked(page);
  await choose(page, "Not now");
  // The file passed in: the start has just asked, so no second question,
  // but the status line says why it didn't open.
  await expect(status(page)).toHaveText(`Open: ${NOTE}`);
  await settle(page);
  await expect(prompt(page)).toBeHidden();
  await untouched(page);

  await open(page, A);
  await asked(page);
  await choose(page, "Restore");
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText(INTACT);
});

test("a closed tab whose file a failed save left damaged, with its copy, is offered it on Reopen, and comes back in its place", async ({
  page,
}) => {
  errors = await start(page, {
    files: { [A]: INTACT, [B]: "Original B\n" },
  });
  await openTab(page, A);
  await openTab(page, B);
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md]"]);
  // A save that wrote part of A and couldn't put its earlier text back
  // keeps that text, to offer when the file is next opened.
  await page.evaluate(
    ({ path, damaged, offer }) => {
      const model = window.rustModel;
      model.files[path] = damaged;
      model.notUtf8.push(path);
      model.offers.push(offer);
    },
    { path: A, damaged: DAMAGED, offer: OFFER },
  );

  await reopen(page);
  await asked(page);
  await expect(status(page)).toHaveText(`Reopen: ${NOTE}`);
  await untouched(page, [B]);
  await choose(page, "Restore");
  await expectTabs(page, ["B.md", "[A.md]"]);
  await expect(lines(page).first()).toHaveText(INTACT);
  expect((await rust(page)).files[A]).toBe(INTACT);
});

test.describe("orders around the open of a damaged file", () => {
  test("the open's reply is slow, and the user types in another tab meanwhile: the typing stays, and the copy is still offered", async ({
    page,
  }) => {
    errors = await start(page, {
      files: FILES,
      offers: [OFFER],
      init: damageA,
    });
    await asked(page);
    await choose(page, "Not now");
    await openTab(page, B);
    await page.evaluate(() => (window.rustModel.hold = "open_file"));
    await open(page, A);
    await page.waitForFunction(() => window.rustModel.hold === null);
    await typeAtEnd(page, " typed");
    await page.evaluate(() => window.rustModel.release());
    await asked(page);
    await choose(page, "Not now");
    await expectTabs(page, ["[B.md •]"]);
    await expect(lines(page).first()).toHaveText("Original B typed");
    await untouched(page, [B]);
  });

  test("Restore is slow to reach Rust, and the user opens the file again meanwhile: nothing is asked twice, and one tab has the copy's text", async ({
    page,
  }) => {
    errors = await start(page, {
      files: FILES,
      offers: [OFFER],
      init: damageA,
    });
    await asked(page);
    await choose(page, "Not now");
    await open(page, A);
    await asked(page);
    await page.evaluate(() => (window.rustModel.defer = "resolve_recovery"));
    await choose(page, "Restore");
    await page.waitForFunction(() => window.rustModel.defer === null);
    // Still damaged: the open says so, and asks nothing, as the copy's
    // answer is on its way.
    await open(page, A);
    await settle(page);
    await expect(prompt(page)).toBeHidden();
    await untouched(page);
    await page.evaluate(() => window.rustModel.resume());
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText(INTACT);
    // A file opened once Restore has: its tab, no other.
    await open(page, A);
    await settle(page);
    await expectTabs(page, ["[A.md]"]);
    expect(await disk(page)).toEqual({ a: INTACT, offers: [], documents: [A] });
  });
});
