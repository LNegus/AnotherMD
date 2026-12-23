// The wait for the parser, for the CodeMirror engine: a
// key, or the table menu, waits for the parser to reach what it reads for
// no longer than MAX_KEY_WAIT_MS (limits.ts) in all. markdownKeys.ts and
// tableEdit.ts parse through here; what each does past the wait is in its
// own comments.
//
// The wait is counted here, with performance.now(), and the parse is asked
// for in slices of at most SLICE_MS (@codemirror/language's
// ensureSyntaxTree, which keeps what each slice parsed for the next), so
// that it stops at the key's deadline however CodeMirror times its own
// slices: each slice parses at least one step, then stops once its time
// is up by Date.now(). A key handled inside another (Enter's table key,
// then lang-markdown's) shares the outer one's time.
//
// Reuse check (2026-11-30): forceParsing and ensureSyntaxTree take a
// timeout per call and keep the parse made; neither counts one deadline
// across calls, so the keys' several parses (the caret's line, then the
// viewport; or the table's line, then its end) would each wait in full.
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

import { MAX_KEY_WAIT_MS } from "./limits.ts";

/** The longest one slice of a wait asks the parser for, in ms. */
const SLICE_MS = 10;

type Tree = ReturnType<typeof syntaxTree>;

/** When the key being handled must stop waiting; 0 outside a key. */
let deadline = 0;

/**
 * Run `act`, a key's handling, with MAX_KEY_WAIT_MS to wait for the parser
 * in all: the parses inside it share what is left of that.
 */
export function waitingAtMost<T>(act: () => T): T {
  if (deadline) return act();
  deadline = performance.now() + MAX_KEY_WAIT_MS;
  try {
    return act();
  } finally {
    deadline = 0;
  }
}

/**
 * `state`'s syntax tree parsed at least as far as `upto`, waiting for the
 * parser no longer than what is left of the key's time inside
 * waitingAtMost(), or MAX_KEY_WAIT_MS outside one; null if it didn't get
 * there in that time. The parse made is kept, for the next ask and for
 * the background parse to go on from.
 */
export function parsedWithin(state: EditorState, upto: number): Tree | null {
  const tree = syntaxTree(state);
  if (tree.length >= upto) return tree;
  const until = deadline || performance.now() + MAX_KEY_WAIT_MS;
  for (;;) {
    const left = until - performance.now();
    const parsed = ensureSyntaxTree(state, upto, Math.max(0, Math.min(SLICE_MS, left)));
    if (parsed) return parsed;
    if (left <= 0) return null;
  }
}

/**
 * parsedWithin() for `view`'s state, and the longer tree given to the
 * view, as forceParsing does: whether the tree now reaches `upto`.
 */
export function parseWithin(view: EditorView, upto: number): boolean {
  const parsed = parsedWithin(view.state, upto);
  if (parsed && parsed !== syntaxTree(view.state)) view.dispatch({});
  return parsed !== null;
}
