// The app's version, in the three places that hold it:
//   src-tauri/Cargo.toml   `version` in [package]: the one written by hand.
//                          Tauri reads it, as tauri.conf.json has none: for
//                          the app's own version (`package_info()`, which the
//                          updater compares), the .exe's version details and
//                          the installer's file name.
//   src-tauri/Cargo.lock   the app's own entry, which Cargo keeps in step
//                          with Cargo.toml, but only when it next runs.
//   package.json           `version`, which nothing reads yet but must not
//                          say something else.
//
// `pnpm version:set X.Y.Z` writes X.Y.Z in all three. It refuses, writing
// nothing, a version that isn't MAJOR.MINOR.PATCH or isn't higher than the
// one each place holds now. It changes the three version strings and no
// other byte of those files, line endings included.
//
// `pnpm version:check` passes only if the three agree and are well formed,
// and otherwise names the one that differs (every one, if no two agree).
// When it passes, the last line it prints is the version alone, for the
// release workflow to read.
//
// Versions are MAJOR.MINOR.PATCH, numbers only: 0.1.0, 0.1.1, 0.2.0. No `v`,
// no `-beta`, no `+build`: the updater compares versions, and Windows keeps
// each part of an .exe's version in 16 bits, so none may pass 65535. No
// leading zeros either, which Cargo refuses.
//
// Both commands take `--root <folder>` to work on another copy of the files
// (the tests use one); by default, this repository.
//
// Plain Node with no dependency: the release workflow runs it before
// anything else is installed.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const PART_MAX = 65535;

/** A version's three numbers, or undefined if it isn't well formed. */
function parse(version) {
  const match = VERSION.exec(version);
  if (!match) return undefined;
  const parts = match.slice(1).map(Number);
  return parts.every((n) => n <= PART_MAX) ? parts : undefined;
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

const WELL_FORMED = `MAJOR.MINOR.PATCH: three whole numbers, each 0 to ${PART_MAX}, with no leading zeros, \`v\`, \`-beta\` or build tag`;

// Each file is read and written as latin1, which maps every byte to one
// character and back: the edits below replace a version string's
// characters, all ASCII, and leave every other byte as it was, UTF-8 and
// CR LF included.
function read(path) {
  return readFileSync(path).toString("latin1");
}

/** Why a place's version can't be found in its file. */
class Missing extends Error {}

/**
 * The value of `key = "…"` in TOML table `[table]`, as written: the table's
 * lines up to the next table header.
 */
function tomlValue(text, table, key) {
  const header = new RegExp(
    `^[ \\t]*\\[${table}\\][ \\t]*(?:#[^\\r\\n]*)?\\r?$`,
    "m",
  ).exec(text);
  if (!header) throw new Missing(`has no [${table}] table`);
  const from = header.index + header[0].length;
  const next = /^[ \t]*\[/m.exec(text.slice(from));
  const body = text.slice(from, next ? from + next.index : text.length);
  const line = new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*"([^"\\\\\\r\\n]*)"`, "m").exec(body);
  if (!line) throw new Missing(`has no \`${key} = "…"\` in its [${table}] table`);
  const end = from + line.index + line[0].length - 1;
  return { start: end - line[1].length, end };
}

/** Cargo.toml: `version` in [package]. */
function cargoToml(text) {
  return tomlValue(text, "package", "version");
}

/**
 * Cargo.lock: the version in the entry for the app itself, the one entry
 * with the app's name and no `source`. Cargo writes every entry as
 * `[[package]]`, then `name`, then `version`, then its other lines, then a
 * blank line.
 */
function cargoLock(text, app) {
  const entry = /^\[\[package\]\]\r?\nname = "([^"\r\n]*)"\r?\nversion = "([^"\r\n]*)"\r?\n((?:[^\r\n]+\r?\n)*)/gm;
  const own = [...text.matchAll(entry)].filter(
    (match) => match[1] === app && !/^source = /m.test(match[3]),
  );
  if (own.length !== 1)
    throw new Missing(
      own.length === 0
        ? `has no entry for ${app} itself`
        : `has ${own.length} entries for ${app} itself`,
    );
  const [match] = own;
  const start = text.indexOf('version = "', match.index) + 'version = "'.length;
  return { start, end: start + match[2].length };
}

/** package.json: the top-level `version`. */
function packageJson(text) {
  try {
    // A UTF-8 byte order mark, read as latin1.
    JSON.parse(text.replace(/^\u00ef\u00bb\u00bf/, ""));
  } catch {
    throw new Missing("isn't valid JSON");
  }
  const stringEnd = (open) => {
    for (let i = open + 1; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === '"') return i;
    }
    return text.length;
  };
  const skipSpace = (i) => {
    while (/\s/.test(text[i] ?? "")) i++;
    return i;
  };
  const found = [];
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    else if (c === '"') {
      const end = stringEnd(i);
      const colon = skipSpace(end + 1);
      if (depth === 1 && text[colon] === ":" && text.slice(i, end + 1) === '"version"') {
        const open = skipSpace(colon + 1);
        if (text[open] !== '"') throw new Missing("has a version that isn't a string");
        found.push({ start: open + 1, end: stringEnd(open) });
      }
      i = end;
    }
  }
  if (found.length !== 1)
    throw new Missing(found.length === 0 ? "has no version" : "has more than one version");
  return found[0];
}

/** The three places, each with its file and how to find its version. */
function places(root) {
  const cargoPath = join(root, "src-tauri", "Cargo.toml");
  let app;
  return [
    {
      name: "src-tauri/Cargo.toml",
      path: cargoPath,
      find: (text) => {
        const name = tomlValue(text, "package", "name");
        app = text.slice(name.start, name.end);
        return cargoToml(text);
      },
    },
    {
      name: "src-tauri/Cargo.lock",
      path: join(root, "src-tauri", "Cargo.lock"),
      find: (text) => {
        if (app === undefined) throw new Missing("can't be read without Cargo.toml's package name");
        return cargoLock(text, app);
      },
    },
    { name: "package.json", path: join(root, "package.json"), find: packageJson },
  ];
}

/**
 * Each place's text and its version's position, or the problems found:
 * a file that can't be read, or has no version where it should be.
 */
function readAll(root) {
  const problems = [];
  const all = places(root).map((place) => {
    let text;
    try {
      text = read(place.path);
    } catch (error) {
      problems.push(`${place.name} can't be read: ${error.message}`);
      return { ...place };
    }
    try {
      const at = place.find(text);
      return { ...place, text, at, version: text.slice(at.start, at.end) };
    } catch (error) {
      if (!(error instanceof Missing)) throw error;
      problems.push(`${place.name} ${error.message}.`);
      return { ...place, text };
    }
  });
  return { places: all, problems };
}

/** The places' versions, each with the names of the places that have it. */
function byVersion(places) {
  const groups = new Map();
  for (const place of places)
    groups.set(place.version, [...(groups.get(place.version) ?? []), place.name]);
  return [...groups];
}

/** `a`, `a and b`, `a, b and c`. */
function list(names) {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function check(root) {
  const { places: all, problems } = readAll(root);
  const found = all.filter((place) => place.version !== undefined);
  for (const place of found)
    if (!parse(place.version))
      problems.push(`${place.name} says ${JSON.stringify(place.version)}, which isn't ${WELL_FORMED}.`);
  const groups = byVersion(found);
  if (groups.length > 1) {
    groups.sort((a, b) => b[1].length - a[1].length);
    const says = ([version, names]) =>
      `${list(names)} ${names.length === 1 ? "says" : "say"} ${version}`;
    // Two of the three agree: the third is the odd one out. Otherwise
    // every place is named.
    problems.push(
      groups[0][1].length > groups[1][1].length
        ? `The versions differ: ${list(groups.slice(1).map(says))}, but ${says(groups[0])}.`
        : `The versions differ: ${list(groups.map(says))}.`,
    );
  }
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error(
      "Set all three with `pnpm version:set X.Y.Z`, or correct the odd one by hand: src-tauri/Cargo.toml is the one written by hand.",
    );
    return 1;
  }
  const version = found[0].version;
  console.log(`${list(all.map((place) => place.name))} all say ${version}.`);
  console.log(version);
  return 0;
}

function set(root, version) {
  if (version === undefined) {
    console.error("Give the new version: pnpm version:set X.Y.Z");
    return 1;
  }
  const next = parse(version);
  if (!next) {
    console.error(`${JSON.stringify(version)} isn't ${WELL_FORMED}. Nothing was written.`);
    return 1;
  }
  const { places: all, problems } = readAll(root);
  for (const [current, names] of byVersion(all.filter((place) => place.version !== undefined))) {
    const now = parse(current);
    const have = `${list(names)} ${names.length === 1 ? "has" : "have"}`;
    if (!now)
      problems.push(
        `${have} ${JSON.stringify(current)}, which isn't ${WELL_FORMED}, so there's no telling whether ${version} is higher. Correct it by hand.`,
      );
    else if (compare(next, now) <= 0)
      problems.push(`${version} isn't higher than ${current}, which ${have} now.`);
  }
  if (problems.length > 0) {
    console.error(`${problems.join("\n")}\nNothing was written.`);
    return 1;
  }
  // Every file is read and every check made before the first is written.
  for (const place of all) {
    const text = place.text.slice(0, place.at.start) + version + place.text.slice(place.at.end);
    writeFileSync(place.path, Buffer.from(text, "latin1"));
  }
  console.log(
    `Set the version to ${version} (from ${list(byVersion(all).map(([current]) => current))}) in ${list(all.map((place) => place.name))}.`,
  );
  return 0;
}

function main(argv) {
  const args = argv.filter((arg) => arg !== "--");
  let root = join(import.meta.dirname, "..");
  const rootAt = args.indexOf("--root");
  if (rootAt >= 0) {
    if (args[rootAt + 1] === undefined) {
      console.error("--root needs a folder.");
      return 1;
    }
    root = args[rootAt + 1];
    args.splice(rootAt, 2);
  }
  const [command, ...rest] = args;
  if (command === "check" && rest.length === 0) return check(root);
  if (command === "set" && rest.length <= 1) return set(root, rest[0]);
  console.error(
    "Usage: node scripts/version.mjs check | set X.Y.Z [--root <folder>]\n(pnpm version:check, pnpm version:set X.Y.Z)",
  );
  return 1;
}

process.exitCode = main(process.argv.slice(2));
