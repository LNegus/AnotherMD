// GFM's bare autolinks, as text: where a `www.`, `http://` or `https://`
// URL, an email address, or a `mailto:` or `xmpp:` one ends. The rules are
// @lezer/markdown's Autolink extension's (1.8.1, MIT: its regular
// expressions and its end rules, dist/index.js, autolinkURLEnd and
// autolinkEmailEnd), and give the same links, read in one pass. No engine's
// package is imported here: the editor's parser reads its links by this
// file (autolinkParser.ts), and so does the exported page
// (src/export/markdown.ts), through the editor module, so the two agree.
//
// Why not @lezer/markdown's own code. It reads a URL's text again for each
// `)` it takes off the end (to count the parentheses) and for each entity,
// a domain again for each `www.` in it, a long word of a domain again from
// each of its letters, and the rest of the line again for each URL that a
// `[` or `]` ends early. On one long line each of those grows with the
// square of the line's length, and a parser can't be interrupted inside
// one line: a line of `http://a.b/` and 100,000 `)` held the page for 9 to
// 12 seconds when its document was opened (Chromium 156 and
// WebKit 27.2). Measured on that parser alone, a line of 100,000 and of
// 400,000 characters (Node 24, 2026-11-19, with other builds running):
// - `http://a.b/` and `)` to the end: 18.7 s and 282 s.
// - `http://a.b/` and `&a;` to the end: 2.3 s and 32 s.
// - `www.` to the end, then `a_b.c_d`: 16.9 s and 272 s.
// - `http://`, then a domain of two words that fill the line: 3.7 s and
//   57 s.
// - `[`, then `www.a.b/[` to the end: 0.7 s and 10 s.
// Here each part of a line is read a few times at most, however many URLs
// it holds: what one URL finds out about the text after it serves the next
// (AutolinkEnds). The same lines, in the same order: 76 and 98 ms, 70 and
// 123 ms, 23 and 192 ms, 8 and 10 ms, 30 and 105 ms.
//
// Not covered: whether a `[` is open is still @lezer/markdown's to say
// (InlineContext.hasOpenLink), and it looks back over the line's elements
// each time it is asked. It is asked only of a URL with a `[` or `]` that
// would end it, where the other parser asked of every URL. A line of
// `http://a.b/] ` to the end, where every URL asks, takes what it took:
// 0.3 s at 100,000 characters and 5 s at 400,000. Telling without looking
// back needs the parser's own list of open brackets, which isn't public.
//
// Reuse check (2026-11-19): @lezer/markdown 1.8.1 is the newest release,
// and its main branch has the same end rules (src/extension.ts). The
// package has no option for them; an extension may replace the Autolink
// parser by its name (autolinkParser.ts). @codemirror/lang-markdown passes
// the parser through. markdown-it's linkify (linkify-it) links bare domains
// and other schemes and ends a URL by other rules (src/export/markdown.ts).
// MarkText's packages/desktop has no CodeMirror 6 or Lezer code
// (codemirror.ts, the reuse check at the top). The one-pass rules below
// were written for the export, and moved here unchanged but for
// asking whether a `[` is open only of a URL that has a bracket in it.

/**
 * Where a bare autolink may start, as a pattern's source
 * (@lezer/markdown's autolinkRE): group 1 is `www.`, 2 `http://` or
 * `https://`, 3 an email address's name and `@`, and 4 `mailto:` or
 * `xmpp:`. Each user makes its own RegExp of it, with the flags it needs,
 * and gives AutolinkEnds.end() the match.
 */
export const AUTOLINK_START =
  /(www\.)|(https?:\/\/)|([\w.+-]{1,100}@)|(mailto:|xmpp:)/.source;

// @lezer/markdown's URL, /[\w-]+(\.[\w-]+)+(:\d+)?(\/[^\s<]*)?/, in parts.
const DOMAIN = /[\w-]+(?:\.[\w-]+)+/y;
const PORT = /:\d+/y;
const PATH_END = /[\s<]/g;
const TRAILING = /[?!.,:*_~]/;
const WORD = /\w/;
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w.-]+)+/y;
const XMPP_RESOURCE = /\/[a-zA-Z\d@.]+/y;

/**
 * Whether the last two words of the domain from `from` to `to` have a `_`,
 * which a URL's may not (@lezer/markdown's lastTwoDomainWords, a pattern
 * that reads a long word again from each of its letters).
 */
function lastTwoWordsHaveUnderscore(text: string, from: number, to: number): boolean {
  for (let i = to - 1, dots = 0; i >= from; i--) {
    if (text[i] === "_") return true;
    if (text[i] === "." && ++dots === 2) break;
  }
  return false;
}

/**
 * Where the entity that ends just before `end`, at a `;`, starts: `&` and a
 * word, `&#` and digits, or `&#x` and hex digits, as
 * /&(?:#\d+|#x[a-f\d]+|\w+);$/ finds it, not before `from`; -1 if none
 * does. Only its own letters are read.
 */
function entityBefore(text: string, from: number, end: number): number {
  let i = end - 2;
  while (i >= from && WORD.test(text[i])) i -= 1;
  const word = text.slice(i + 1, end - 1);
  if (i < from || !word) return -1;
  if (text[i] === "&") return i;
  if (text[i] === "#" && i > from && text[i - 1] === "&" && /^(\d+|x[a-f\d]+)$/.test(word))
    return i - 1;
  return -1;
}

/**
 * A URL's `end`, its host at `host`, less what GFM takes off a URL's end
 * (@lezer/markdown's autolinkURLEnd): punctuation, a `)` that no `(` in the
 * URL opened, and an entity. Its parentheses are counted once, the first
 * time a `)` ends it, and then as they're taken off.
 */
function trimmed(text: string, host: number, end: number): number {
  let unmatched: number | null = null;
  for (;;) {
    const last = text[end - 1];
    if (TRAILING.test(last)) end -= 1;
    else if (last === ")") {
      if (unmatched === null) {
        unmatched = 0;
        for (let i = host; i < end; i++)
          if (text[i] === ")") unmatched += 1;
          else if (text[i] === "(") unmatched -= 1;
      }
      if (unmatched <= 0) break;
      end -= 1;
      unmatched -= 1;
    } else if (last === ";") {
      const entity = entityBefore(text, host, end);
      if (entity < 0) break;
      end = entity;
    } else break;
  }
  return end;
}

/** Where the address starting at `from` ends; -1 if it isn't one. */
function emailEnd(text: string, from: number): number {
  EMAIL.lastIndex = from;
  const found = EMAIL.exec(text);
  if (!found) return -1;
  const last = found[0].at(-1);
  if (last === "_" || last === "-") return -1;
  return from + found[0].length - (last === "." ? 1 : 0);
}

/**
 * Where the bare autolinks in one piece of text end. What one URL reads,
 * it keeps for the next: where the next space is, where the next `]` is,
 * and a domain that no URL may have. Each of those lies at or ahead of a
 * URL that starts later, so asked in order from the text's start, as a
 * parser asks, no part of the text is read again for each URL after it.
 */
export class AutolinkEnds {
  private readonly text: string;
  /** From `badFrom` to `badTo`, a domain with a `_` in its last two words. */
  private badFrom = -1;
  private badTo = -1;
  /** The first space or `<` from `stopFrom` on, or the text's end. */
  private stopFrom = Infinity;
  private stop = -1;
  /** The first `]` from `closeFrom` on; -1 if none. */
  private closeFrom = Infinity;
  private close = -1;

  constructor(text: string) {
    this.text = text;
  }

  /**
   * Where the autolink that starts at `start`, a match of AUTOLINK_START
   * in the text, ends; -1 if there is none there. `open` says whether a `[`
   * before it is still open (@lezer/markdown's hasOpenLink): inside one, a
   * URL ends at the `]` that would close it. It is asked only of a URL
   * with a `[` or `]` in it, as no other URL ends differently for it.
   */
  end(start: RegExpExecArray, open: () => boolean): number {
    const { text } = this;
    const from = start.index;
    const after = from + start[0].length;
    if (start[1] || start[2]) return this.urlEnd(from, after, open);
    if (start[3]) return emailEnd(text, from);
    let to = emailEnd(text, after);
    if (to > -1 && start[0] === "xmpp:") {
      XMPP_RESOURCE.lastIndex = to;
      const resource = XMPP_RESOURCE.exec(text);
      if (resource) to = resource.index + resource[0].length;
    }
    return to;
  }

  /** Where the URL at `from`, its host at `host`, ends; -1 if it isn't one. */
  private urlEnd(from: number, host: number, open: () => boolean): number {
    const { text } = this;
    // A `www.` inside a domain already refused: from its next word, the
    // domain has the same last two words, or one word, which is no domain.
    if (host > this.badFrom && host < this.badTo) return -1;
    DOMAIN.lastIndex = host;
    if (!DOMAIN.exec(text)) return -1;
    const domain = DOMAIN.lastIndex;
    if (lastTwoWordsHaveUnderscore(text, host, domain)) {
      this.badFrom = host;
      this.badTo = domain;
      return -1;
    }
    PORT.lastIndex = domain;
    let end = PORT.exec(text) ? PORT.lastIndex : domain;
    if (text[end] === "/") end = this.stopAfter(end);
    // Inside an open `[`, a URL ends at the `]` that would close it, or at
    // a `[` that nothing in it closes. Neither is ever taken off a URL's
    // end, so where one is, the URL ends there however its end is trimmed.
    const cut = this.bracketCut(from, end);
    if (cut < end && open()) return cut;
    return trimmed(text, host, end);
  }

  /** The first space or `<` from `at` on, or the text's end. */
  private stopAfter(at: number): number {
    if (at < this.stopFrom || at > this.stop) {
      PATH_END.lastIndex = at;
      this.stop = PATH_END.exec(this.text)?.index ?? this.text.length;
      this.stopFrom = at;
    }
    return this.stop;
  }

  /** The first `]` from `at` on; -1 if none. */
  private closeAfter(at: number): number {
    if (at < this.closeFrom || (this.close > -1 && this.close < at)) {
      this.close = this.text.indexOf("]", at);
      this.closeFrom = at;
    }
    return this.close;
  }

  /**
   * Where the text from `from` to `end` stops being balanced: at a `]`
   * that no `[` in it opened, or a `[` that no `]` in it closes; `end` if
   * neither: where @lezer/markdown's pattern `([^[\]]|\[[^\]]*\])*` stops.
   */
  private bracketCut(from: number, end: number): number {
    const { text } = this;
    for (let i = from; i < end; i++) {
      if (text[i] === "]") return i;
      if (text[i] === "[") {
        const close = this.closeAfter(i + 1);
        if (close < 0 || close >= end) return i;
        i = close;
      }
    }
    return end;
  }
}
