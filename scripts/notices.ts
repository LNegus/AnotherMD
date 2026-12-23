// The layout of THIRD-PARTY-NOTICES.txt that its readers rely on: the
// generator and its check (scripts/licences.ts), the build's check of the
// bundle (vite.config.ts) and the Rust test of the crates
// (src-tauri/tests/licences.rs, which has its own copy of these few rules).

/** The notices file, from the repository's root. */
export const NOTICES_FILE = "THIRD-PARTY-NOTICES.txt";

/** Each part's heading: a line of its own, with nothing else on it. */
export const PARTS = {
  crates: "PART 1: RUST CRATES",
  npm: "PART 2: NPM PACKAGES",
  texts: "PART 3: LICENCE AND NOTICE TEXTS",
} as const;

/**
 * The packages a part of the notices file lists, each as `name version`.
 *
 * A package's entry starts with that line, at the start of the line; the
 * rest of the entry is indented. Parts 1 and 2 have nothing else that
 * starts a line with two words.
 */
export function listedPackages(
  notices: string,
  part: "crates" | "npm",
): Set<string> {
  const lines = notices.split(/\r?\n/);
  const start = lines.indexOf(PARTS[part]);
  const end = lines.indexOf(part === "crates" ? PARTS.npm : PARTS.texts);
  if (start < 0 || end < start)
    throw new Error(`${NOTICES_FILE} has no '${PARTS[part]}' part`);
  return new Set(
    lines.slice(start + 1, end).filter((line) => /^\S+ \S+$/.test(line)),
  );
}
