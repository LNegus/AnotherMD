// Fenced code blocks' languages, for the CodeMirror engine.
// A fenced code block whose info string names a language is parsed in that
// language, inside the markdown tree, and so highlighted in it. Only
// codemirror.ts uses this file: it passes codeLanguage() to markdown() as
// `codeLanguages`, and reparses when a language arrives (codemirror.ts,
// "What `rendered()` waits for").
//
// Where the languages come from: @codemirror/language-data 6.5.2 (MIT, by
// CodeMirror's author), a list of 143 LanguageDescriptions. Each description
// is a name, aliases and file extensions, and a load() that imports the
// language's package with import(). So `vite build` makes each language a
// chunk of its own, and a page loads one only when a code block needs it:
// when CodeMirror's parser reaches a block whose info string names it. That
// is a drawn block, or one in the part of the document the background parse
// covers, up to 100,000 characters past the viewport (codemirror.ts).
// JavaScript, TypeScript, JSX, HTML and CSS come with lang-markdown's own
// lang-html, so their code is in the page already: in `vite build`'s output
// their chunk is under 50 bytes, and re-exports it.
//
// Cost, from `ANOTHERMD_ENGINE=codemirror-6 pnpm build` before and after
// this file (2026-11-06): the build grew from 748,726 to 1,796,734 bytes
// (4 files to 128). The JavaScript a page loads at startup grew from
// 747,850 to 777,970 bytes, in 9 files rather than 2: the list of
// descriptions, StreamLanguage for the legacy modes, and CodeMirror's own
// code split into chunks the languages share. The other 1,017,803 bytes are
// the languages' chunks, each loaded only when a block needs it: Rust 83,651
// bytes, Python 44,543, JSON 1,959, shell 2,434. (`pnpm build` with Muya,
// then the default, was unchanged.)
//
// Matching. lang-markdown passes the info string's first word. This takes
// the language with that name or alias (any case), as lang-markdown does
// with a list, and failing that the one with it as a file extension, so
// `py`, `rs`, `md`, `h`, `kt`, `ps1` and `mjs` work as they do on GitHub.
// Not lang-markdown's default fuzzy match, which finds a name or alias
// inside the info string: it highlights `text` and `plaintext` as LaTeX
// (whose `tex` is in both; a `%` then greys the rest of the line) and
// `katex` too, which the editor leaves as code. `text` is also one of
// LaTeX's file extensions, so it is taken as plain text, as GitHub takes
// it, before the extensions are tried. An info string that matches nothing (`txt`,
// `console`, `mermaid`, `math`), and a block with no info string or an
// indented one, aren't parsed further: they are drawn as code, without
// highlighting.
//
// Reuse check (2026-11-06): @codemirror/language-data is the list
// CodeMirror's docs give for markdown()'s codeLanguages; LanguageDescription's
// matchLanguageName and matchFilename (@codemirror/language) do the
// matching. MarkText's packages/desktop (fef2717a) highlights its source
// mode with CodeMirror 5's modes, and Muya with Prism; neither carries over
// to CodeMirror 6.
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";

/** The info string taken as plain text, before extensions. See above. */
const PLAIN_TEXT = "text";

/** Called after each language finishes loading. */
const loadListeners = new Set<() => void>();

/** Languages whose loading the listeners will hear about. */
const watched = new Set<LanguageDescription>();

/**
 * For markdown()'s `codeLanguages`: the language a fenced code block's info
 * string names, or null to leave the block unparsed. lang-markdown calls it
 * with the info string's first word, each time it parses a block that has
 * one; it parses the block in the language once loaded, and starts loading
 * it otherwise (@codemirror/lang-markdown, getCodeParser).
 */
export function codeLanguage(info: string): LanguageDescription | null {
  const name = info.toLowerCase();
  if (name === PLAIN_TEXT) return null;
  const found =
    LanguageDescription.matchLanguageName(languages, name, false) ??
    LanguageDescription.matchFilename(languages, `.${name}`);
  if (found && !found.support && !watched.has(found)) {
    watched.add(found);
    // The same promise lang-markdown waits on. A load that fails is tried
    // again the next time a block is parsed (LanguageDescription.load).
    found.load().then(
      () => {
        for (const listener of [...loadListeners]) listener();
      },
      () => watched.delete(found),
    );
  }
  return found;
}

/**
 * Call `listener` after each language a code block named finishes loading,
 * in its own microtask, outside any view update. Returns an unsubscribe
 * function.
 */
export function onLanguageLoaded(listener: () => void): () => void {
  loadListeners.add(listener);
  return () => {
    loadListeners.delete(listener);
  };
}
