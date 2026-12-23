// What the formatting commands (format.ts) have written,
// so that the same action again takes off exactly that.
//
// Why. A press puts marks in, and the next press has to find them to take
// them off. Read from the syntax tree alone, it can't always: CommonMark
// may read none at all (`a**(b)**c`, an empty pair, `- ` under a
// paragraph), or pair one with one of the user's own characters, which a
// press escapes against ("Escapes", below), but which a backslash typed
// later can bring back. Read from the
// text alone, a press takes the user's own `*`, `_`, `1999.` or `#` for
// marks and deletes them. So each mark a press writes is remembered, and
// a press counts a format as on where the tree reads it, or where a
// remembered mark is.
//
// What is remembered. Each mark one press put in, by kind: an inline
// format's pair (the opening and the closing mark, as one), a link's `[`
// and `]()` (as one), a fence's two lines (as one), a heading's `#`s, a
// list item's marker (with its task box), a box put on a list item, and a
// quote's `>`. Only as long as the
// mark is there as it was written: an edit that changes any of its
// characters forgets it, and so does one that takes them out (an undo of
// the press, say). Text typed beside it, or between a pair's two marks,
// leaves it. Taking off a remembered mark is never a loss, since every
// character of it is one a press wrote.
//
// Undo and redo. An edit that forgets marks says so to the undo history
// (`invertedEffects`), so that undoing the edit remembers them again: undo
// a press and redo it, and the next press still finds what it wrote.
//
// Escapes. A pair a press wrote can come with backslashes
// it put before the user's own `*` or `~` that its marks would pair with,
// or join into a fence at a line's start; an empty
// pair too, for a fence (formatInline.ts, "Escapes"). They are the
// press's too: remembered with the pair, and taken off with it, so that
// the next press gives back the text exactly as it was. An edit that
// changes one forgets that one alone, and the pair keeps the rest;
// undone, the edit remembers it again.
//
// The field holds no more than `LIMIT` marks, the last ones written; what
// it costs a transaction is a look at each of them.
import { invertedEffects } from "@codemirror/commands";
import {
  type ChangeDesc,
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
} from "@codemirror/state";

/** What a remembered mark is. */
export type WrittenKind =
  | "bold"
  | "italic"
  | "strikethrough"
  | "code"
  | "link"
  | "fence"
  | "heading"
  | "list"
  | "quote";

interface Span {
  from: number;
  to: number;
}

/** A mark a press wrote, still there as it wrote it. */
export interface Written {
  /** Which mark, through every edit that moves it. */
  id: number;
  kind: WrittenKind;
  /** Its characters; for a pair, the opening mark's. */
  from: number;
  to: number;
  /** A pair's closing mark: an inline format's, or a fence's last line. */
  close: Span | null;
  /**
   * The backslashes a pair's press put before the user's own marks its
   * marks would pair with, or join into a fence (formatInline.ts,
   * "Escapes"), each still there as it was written; taken off with the
   * pair.
   */
  escapes: readonly Span[];
}

/** The most marks remembered at once. */
const LIMIT = 64;

let lastId = 0;

/** A new mark to remember, in the document after the press. */
export function written(
  kind: WrittenKind,
  open: Span,
  close: Span | null = null,
  escapes: readonly Span[] = [],
): Written {
  lastId += 1;
  return { id: lastId, kind, from: open.from, to: open.to, close, escapes };
}

/**
 * `span` after `changes`, or null if they change any of its characters.
 * Text put in at either end is outside it.
 */
function mapSpan(span: Span, changes: ChangeDesc): Span | null {
  let touched = false;
  changes.iterChangedRanges((fromA, toA) => {
    if (fromA === toA ? span.from < fromA && fromA < span.to : fromA < span.to && toA > span.from)
      touched = true;
  });
  if (touched) return null;
  const from = changes.mapPos(span.from, 1);
  const to = changes.mapPos(span.to, -1);
  return to - from === span.to - span.from ? { from, to } : null;
}

/**
 * `marks` after `changes`, without those they change. A pair keeps its
 * escapes that are still there: one taken out or changed goes alone, and
 * the pair stays the press's to take off.
 */
export function mapWritten(marks: readonly Written[], changes: ChangeDesc): Written[] {
  if (changes.empty) return [...marks];
  const kept: Written[] = [];
  for (const mark of marks) {
    const open = mapSpan(mark, changes);
    if (!open) continue;
    let close: Span | null = null;
    if (mark.close) {
      close = mapSpan(mark.close, changes);
      if (!close) continue;
    }
    const escapes =
      mark.escapes.length === 0
        ? mark.escapes
        : mark.escapes.flatMap((escape) => mapSpan(escape, changes) ?? []);
    kept.push({ ...mark, from: open.from, to: open.to, close, escapes });
  }
  return kept;
}

/**
 * `marks` moved `by` characters, for a document `length` long: those that
 * fall outside it go. For the second state a long document's press runs on
 * (format.ts, "The parse"), which is the end of this one.
 */
export function shiftWritten(
  marks: readonly Written[],
  by: number,
  length: number,
): Written[] {
  const inside = (span: Span) => span.from + by >= 0 && span.to + by <= length;
  const moved = (span: Span) => ({ from: span.from + by, to: span.to + by });
  return marks
    .filter((mark) => inside(mark) && (!mark.close || inside(mark.close)))
    .map((mark) => ({
      ...mark,
      ...moved(mark),
      close: mark.close && moved(mark.close),
      escapes: mark.escapes.filter(inside).map(moved),
    }));
}

/** Marks to remember, in the document after the transaction they are on. */
export const remember = StateEffect.define<readonly Written[]>({
  map: (marks, changes) => {
    const kept = mapWritten(marks, changes);
    return kept.length > 0 ? kept : undefined;
  },
});

const writtenField = StateField.define<readonly Written[]>({
  create: () => [],
  update(marks, tr) {
    // The same array when there is nothing to move, as on every keystroke
    // in a document no press has written in.
    let next: readonly Written[] =
      tr.docChanged && marks.length > 0 ? mapWritten(marks, tr.changes) : marks;
    for (const effect of tr.effects) {
      if (!effect.is(remember)) continue;
      // A mark remembered again in place of the same one with fewer
      // escapes: an undo of the edit that took one out.
      const again = new Map(effect.value.map((mark) => [mark.id, mark]));
      const known = new Set<number>();
      next = next.map((mark) => {
        known.add(mark.id);
        return again.get(mark.id) ?? mark;
      });
      next = [...next, ...effect.value.filter((mark) => !known.has(mark.id))];
    }
    return next.length > LIMIT ? next.slice(next.length - LIMIT) : next;
  },
});

/**
 * The marks the state remembers; none for a state without the field, as
 * the second state a long document's press runs on.
 */
export function writtenIn(state: EditorState): readonly Written[] {
  return state.field(writtenField, false) ?? [];
}

/** Whether the state remembers marks at all. */
export const remembers = (state: EditorState) =>
  state.field(writtenField, false) !== undefined;

/**
 * The field, and what tells the undo history about it: an edit that
 * forgets marks remembers them again when it is undone.
 */
export const formatMemory: Extension = [
  writtenField,
  invertedEffects.of((tr) => {
    const before = tr.startState.field(writtenField, false);
    const after = tr.state.field(writtenField, false);
    if (!before || !after || before === after) return [];
    const kept = new Map(after.map((mark) => [mark.id, mark]));
    // Forgotten, or kept with fewer escapes than before.
    const forgotten = before.filter(
      (mark) => (kept.get(mark.id)?.escapes.length ?? -1) < mark.escapes.length,
    );
    return forgotten.length > 0 ? [remember.of(forgotten)] : [];
  }),
];

/**
 * The remembered pair of `kind` around `from` to `to`: each end of it just
 * inside the mark or just outside it, so that a selection with the marks
 * in it, or one that goes on past them into the next block, finds them
 * too.
 */
export function pairAround(
  marks: readonly Written[],
  kind: WrittenKind,
  from: number,
  to: number,
): Written | null {
  for (let i = marks.length - 1; i >= 0; i -= 1) {
    const mark = marks[i];
    if (mark.kind !== kind || !mark.close) continue;
    if (
      (from === mark.to || from === mark.from) &&
      (to === mark.close.from || to === mark.close.to)
    )
      return mark;
  }
  return null;
}

/**
 * The remembered link whose `[` and `]()` are around `from` to `to`, or
 * which they are in: the caret a press leaves in its address is in it.
 */
export function linkAround(
  marks: readonly Written[],
  from: number,
  to: number,
): Written | null {
  for (let i = marks.length - 1; i >= 0; i -= 1) {
    const mark = marks[i];
    if (mark.kind === "link" && mark.close && mark.from <= from && to <= mark.close.to)
      return mark;
  }
  return null;
}

/** Whether a press wrote the character at `pos`, as a mark of `kind`. */
export function writtenAt(
  marks: readonly Written[],
  kind: WrittenKind,
  pos: number,
): boolean {
  return marks.some(
    (mark) => mark.kind === kind && !mark.close && mark.from <= pos && pos < mark.to,
  );
}
