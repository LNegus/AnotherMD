// Not part of the app: e2e/harness.ts loads this for
// e2e/markdownKeys.spec.ts, and it is here, not in e2e/, because only
// src/editor/ may import CodeMirror (eslint.config.js).
//
// Enter and Backspace run on a tree parsed from near the caret
// (markdownKeys.ts, nearCaret) against the same commands on a tree parsed
// from the top of the document, over generated documents. No view: both
// are worked out on states, so one page compares hundreds of keys in a few
// seconds. What a key press does in the editor is the spec's other tests.
import { insertNewlineAndIndent } from "@codemirror/commands";
import {
  deleteMarkupBackward,
  insertNewlineContinueMarkup,
} from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  EditorState,
  type Extension,
  type StateCommand,
  Transaction,
} from "@codemirror/state";

import { nearCaret } from "./markdownKeys.ts";

/**
 * Lines that open, carry on, close or look like the blocks the scan for a
 * boundary has to tell apart (markdownKeys.ts, boundaryAbove): quotes and
 * lists, fences and HTML blocks at each indentation and after each marker,
 * and text that could be mistaken for any of them.
 */
const LINES = [
  ...["", "", "", "", "", "", " ", "  ", "\t", "    "],
  ...["text", "more text", "text `code` and *emphasis*", "   text", "2020 was"],
  ...["- item", "- ", "-", "* item", "+ item", "- [ ] task", "- [x] done"],
  ...["1. one", "2. two", "3) three", "10. ten", "1.", "-item", "+plus"],
  ...["  - sub", "    - deep", "   - three in", "  continued", "    indented"],
  ...["\ttabbed", " \t- tab item", "      six in", "  1. sub one"],
  ...["> quote", "> ", ">", ">no space", "> - quoted item", "  > indented quote"],
  ...["> > nested", "- > quote in item", "> 1. quoted number"],
  ...["```", "```js", "~~~", "~~~~", "`````", "``` `not a fence`", "~~~ info"],
  // A language that isn't loaded: its block's text is left unparsed.
  ...["```python", "   ```python"],
  ...[" ```", "  ```js", "   ~~~", "    ```", "\t```", "> ```", "- ```", "  ~~~"],
  ...["> ```js", "1. ```", "- ~~~", "    ~~~"],
  ...["<!-- comment", "-->", "<!-- one line -->", " <!-- one in", "  -->"],
  ...["<script>", "</script>", "<pre>", "</pre>", "<style>", "</style>"],
  ...["<textarea>", "</textarea>", "<?php", "?>", "<!DOCTYPE html>"],
  ...["<![CDATA[", "]]>", "<div>", "</div>", "<b>inline</b> text", "- <!--"],
  ...["> <pre>", "  <script>", "   <!-- three in", "<PRE>", "</PRE> after"],
  ...["# Heading", "## Heading 2", "---", "===", "***", "- - -", "___"],
  ...["| a | b |", "|---|---|", "| 1 | 2 |", "[ref]: /url", "[ref]: /url 'title'"],
  ...["function f() {", "  return [1,", "}", "const a = {", "};", "if (a) {"],
];

/** mulberry32: the same numbers for the same seed, in every browser. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A document of `LINES`, long enough that a new state's own parse, which
 * stops near 3,000 characters (@codemirror/language, LanguageState.init),
 * leaves most of it unparsed.
 */
function generate(next: () => number): string {
  const lines: string[] = [];
  for (let length = 0; length < 7_000; ) {
    const line = LINES[Math.floor(next() * LINES.length)];
    lines.push(line);
    length += line.length + 1;
  }
  return lines.join("\n");
}

const KEYS: Record<string, readonly StateCommand[]> = {
  Enter: [insertNewlineContinueMarkup, insertNewlineAndIndent],
  Backspace: [deleteMarkupBackward],
};

/** What the first of `commands` not to decline does to `state`. */
function run(state: EditorState, commands: readonly StateCommand[]): string {
  let dispatched: Transaction | null = null;
  const target = {
    state,
    dispatch(transaction: Transaction) {
      dispatched = transaction;
    },
  };
  commands.some((command) => command(target));
  const transaction = dispatched as Transaction | null;
  return transaction ? outcome(transaction) : "declined";
}

function outcome(transaction: Transaction): string {
  return JSON.stringify({
    doc: transaction.newDoc.toString(),
    selection: transaction.newSelection.ranges.map((r) => [r.anchor, r.head]),
    scroll: transaction.scrollIntoView,
    event: transaction.annotation(Transaction.userEvent),
  });
}

/** An outcome's text around `at`, and the rest of it, to read in a failure. */
function around(result: string, at: number): string {
  if (!result.startsWith("{")) return result;
  const { doc, ...rest } = JSON.parse(result) as { doc: string };
  const text = JSON.stringify(doc.slice(Math.max(0, at - 60), at + 60));
  return `${text} ${JSON.stringify(rest)}`;
}

/** One key at one place: what each parse gives, as text to compare. */
export interface Comparison {
  /** On a tree parsed from near the caret. */
  near: string;
  /** On a tree parsed from the top of the document. */
  whole: string;
  /** Whether the caret was past the end of the partial tree. */
  unparsed: boolean;
}

/**
 * `key` with the caret at `at` in `text`, both ways, each on a tree that
 * reaches the end of the document. (A parse stopped at the caret's line
 * also stops a code block's parse in its language there, and the second
 * state's first parse may go further than that, by the clock, so the
 * indentation Enter takes from that language couldn't be compared.) The
 * state the parse from near the caret starts from has a tree as far as a
 * new state parses, or to `parsed` if that is further: the scan for a
 * boundary starts at a block of that tree.
 */
export function compare(
  language: Extension,
  text: string,
  at: number,
  parsed: number,
  key: string,
): Comparison {
  const to = text.length;
  let state = EditorState.create({
    doc: text,
    selection: { anchor: at },
    extensions: language,
  });
  if (parsed > syntaxTree(state).length) {
    ensureSyntaxTree(state, parsed, Infinity);
    state = state.update({}).state;
  }
  let whole = EditorState.create({
    doc: state.doc,
    selection: { anchor: at },
    extensions: language,
  });
  ensureSyntaxTree(whole, to, Infinity);
  whole = whole.update({}).state;
  const edit = nearCaret(state, to, KEYS[key], language, Infinity);
  return {
    near:
      edit === null
        ? "no boundary"
        : edit === false
          ? "declined"
          : outcome(state.update(edit)),
    whole: run(whole, KEYS[key]),
    unparsed: at > syntaxTree(state).length,
  };
}

export interface CheckResult {
  /** Keys compared. */
  keys: number;
  /** Of those, the keys whose caret was past the end of the state's tree. */
  unparsed: number;
  /** Of `keys`, those a command edited the document for. */
  edits: number;
  /** The first few differences. Empty when all agree. */
  differences: Difference[];
}

/** A key the two parses disagree on: compare()'s arguments, and both. */
export interface Difference {
  text: string;
  at: number;
  parsed: number;
  key: string;
  described: string;
}

/**
 * Compare the two parses for Enter and Backspace at `places` places in each
 * of `documents` generated documents: the end of a line, or anywhere in it.
 * `language` is the editor's markdown() extension.
 */
export function check(
  language: Extension,
  seed: number,
  documents: number,
  places: number,
): CheckResult {
  const next = random(seed);
  const result: CheckResult = { keys: 0, unparsed: 0, edits: 0, differences: [] };
  for (let n = 0; n < documents; n += 1) {
    const text = generate(next);
    const lines = text.split("\n");
    const parsed = next() < 0.7 ? 0 : Math.floor(next() * text.length);
    for (let place = 0; place < places; place += 1) {
      const number = Math.floor(next() * lines.length);
      const from = lines.slice(0, number).join("\n").length + (number ? 1 : 0);
      const length = lines[number].length;
      const at = from + (next() < 0.6 ? length : Math.floor(next() * (length + 1)));
      for (const key of Object.keys(KEYS)) {
        const { near, whole, unparsed } = compare(language, text, at, parsed, key);
        result.keys += 1;
        if (unparsed) result.unparsed += 1;
        if (whole !== "declined") result.edits += 1;
        if (near !== whole && result.differences.length < 3)
          result.differences.push({
            text,
            at,
            parsed,
            key,
            described:
              `${key} at ${at} (line ${number + 1}) of document ${n}, seed ${seed}, ` +
              `tree to ${parsed}:\n` +
              `near the caret: ${around(near, at)}\n` +
              `from the top: ${around(whole, at)}`,
          });
      }
    }
  }
  return result;
}
