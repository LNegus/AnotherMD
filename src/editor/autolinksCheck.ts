// Not part of the app: e2e/harness.ts loads this for
// e2e/autolinks.spec.ts, and it is here, not in e2e/, because only
// src/editor/ may import CodeMirror (eslint.config.js).
//
// The editor's parser against @lezer/markdown's own GFM (lang-markdown's
// markdownLanguage), whose Autolink parser the editor's replaces
// (autolinkParser.ts): each text is parsed by both, and the two trees are
// compared node for node, by name and position. The texts are the spec's
// own, and generated ones: URLs and near misses with every kind of end,
// alone and side by side, in the markup a URL can sit in. No view:
// thousands of texts a second.
//
// The editor's parser also parses code blocks and HTML in their languages
// (codemirror.ts, MARKDOWN). Those trees are overlays on the markdown tree,
// which a walk of its nodes doesn't enter, so they aren't compared and
// don't differ.
import { markdownLanguage } from "@codemirror/lang-markdown";
import { language as languageOf } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";

/** Where a bare autolink starts, and what only looks like one. */
const STARTS = [
  ...["www.", "www.", "www.", "http://", "http://", "https://", "mailto:", "xmpp:"],
  ...["a@", "a.b+c-d@", "WWW.", "http:/", "ftp://", "wwww.", "_a@", "www"],
];

/** A domain's words: a URL's last two may have no `_`. */
const WORDS = ["a", "b", "example", "com", "a-b", "www", "1", "a_b", "_", "-", "é"];

/** What follows a domain: nothing, mostly; a port; or what isn't one. */
const PORTS = ["", "", "", "", ":80", ":8080", ":", ":x", "."];

/**
 * A URL's path and what GFM takes off its end or ends it at: parentheses,
 * brackets that would open or close a link around it, entities and what
 * only looks like one, the punctuation taken off, and a second URL's start.
 */
const TAIL = [
  ...["/", "/p", "?q=1", "#f", "=", "+", "%20", "x", "/txt", "/r@s.t"],
  ...["(", ")", "(", ")", ")", "(x)", "))", "((", "()"],
  ...["[", "]", "[", "]", "[x]", "](", "![", "[]", "](u)", "][r]", "[x](u)"],
  ...["&amp;", "&#38;", "&#x26;", "&x", ";", "&;", "&#;", "&#xg;", "&copy;;"],
  ...["&a_b;", "&", "#", "&#X26;", "&amp;&lt;", ";;"],
  ...["?", "!", ".", ",", ":", "*", "_", "~", "'", '"', "..", "?!", "~~"],
  ...["www.", "http://", "a@b.c", "@", ".a_b.c", "\\", "\\]", "`", "<", ">"],
];

/** What a URL sits in or beside: inline and block markup, and plain text. */
const AROUND = [
  ...[" ", " ", " ", " ", "\t", "\n", "\n\n", "<", ">", "<b>", "</b>", "<http://a.b>"],
  ...["[", "[", "]", "](u)", "![", "[x](u)", "(", ")", "**", "*", "_", "~~", "`"],
  ...["\\", "\\[", "^", "x", "word", ".", "-", "+", ":", "@b.c", "@b.c.", "@b.c-"],
  ...["@b.c_", "@b", "@b.c/r", " | ", "\n- ", "\n> ", "\n# ", "\n|a|b|\n|-|-|\n|"],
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
 * `count` texts generated from `seed`. Each is 1 to 8 parts: a URL (a
 * start, a domain of 1 to 4 words, a port, and up to 12 pieces of TAIL),
 * or a piece of AROUND. Half the texts have a space between their parts,
 * and half none, so that several URLs share one run of text.
 */
export function generated(seed: number, count: number): string[] {
  const next = random(seed);
  const below = (n: number) => Math.floor(next() * n);
  const pick = (from: readonly string[]) => from[below(from.length)];
  const url = () => {
    let text = pick(STARTS);
    for (let words = 1 + below(4), i = 0; i < words; i += 1)
      text += (i ? "." : "") + pick(WORDS);
    text += pick(PORTS);
    for (let pieces = below(13), i = 0; i < pieces; i += 1) text += pick(TAIL);
    return text;
  };
  const texts: string[] = [];
  for (let n = 0; n < count; n += 1) {
    const between = next() < 0.5 ? " " : "";
    const parts: string[] = [];
    for (let length = 1 + below(8), i = 0; i < length; i += 1)
      parts.push(next() < 0.6 ? url() : pick(AROUND));
    texts.push(parts.join(between));
  }
  return texts;
}

/** A parser's tree of `text`: each node's name and position, in order. */
function nodes(parser: typeof markdownLanguage.parser, text: string): string[] {
  const cursor = parser.parse(text).cursor();
  const found: string[] = [];
  do found.push(`${cursor.name} ${cursor.from}-${cursor.to}`);
  while (cursor.next());
  return found;
}

export interface AutolinksCheck {
  /** Texts parsed. */
  texts: number;
  /**
   * The URL nodes the editor's parser made of them: bare autolinks, and
   * the URLs of `<http://…>` and of links' destinations.
   */
  urls: number;
  /** The first few texts the two parsers read differently. Empty if none. */
  differences: string[];
}

/**
 * Parse each of `texts` with the editor's parser and with
 * @lezer/markdown's own GFM, and compare the trees. `language` is the
 * editor's markdown() extension.
 */
export function check(language: Extension, texts: readonly string[]): AutolinksCheck {
  const ours = EditorState.create({ extensions: language }).facet(languageOf)?.parser;
  if (!ours) throw new Error("autolinksCheck: the extension has no language");
  const result: AutolinksCheck = { texts: 0, urls: 0, differences: [] };
  for (const text of texts) {
    const mine = nodes(ours, text);
    const theirs = nodes(markdownLanguage.parser, text);
    result.texts += 1;
    result.urls += mine.filter((node) => node.startsWith("URL ")).length;
    const at = mine.findIndex((node, i) => node !== theirs[i]);
    if ((at > -1 || mine.length !== theirs.length) && result.differences.length < 5) {
      const i = at > -1 ? at : mine.length;
      result.differences.push(
        `${JSON.stringify(text)}: the editor's parser has ${mine[i] ?? "no more nodes"}` +
          ` where @lezer/markdown's has ${theirs[i] ?? "no more nodes"}`,
      );
    }
  }
  return result;
}
