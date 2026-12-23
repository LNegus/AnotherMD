// `pnpm notices` writes THIRD-PARTY-NOTICES.txt: every Rust crate and npm
// package the app is built from, with the licence it declares, where its
// source is, and the licence and notice files it comes with. The installers
// ship that file beside the app (`bundle.resources` in tauri.conf.json),
// because most of those licences ask for their notice to travel with copies
// of the code.
//
// `pnpm notices:check` writes nothing. It fails if a package's licence
// isn't one the project takes (ALLOWED), or if the file isn't what
// `pnpm notices` would write now, as after a dependency was added, removed
// or updated without running it.
//
// What is listed:
// - Crates: every package `cargo metadata` resolves from Cargo.lock, for
//   every platform, with build and dev dependencies. That is more than any
//   one build contains, so the one file serves Windows, macOS and Linux and
//   depends on nothing but the lock file.
// - npm: the production dependencies and theirs, as `pnpm licenses list
//   --prod` gives them: what the webview bundle can contain. vite.config.ts
//   fails a build whose bundle has a package this file doesn't list.
// - ADAPTED: packages the app's source borrows from without bundling them.
//
// Nothing here chooses between a package's licences: the file carries every
// licence and notice file a package comes with, those in its folders too
// (not in its tests, examples or benchmarks), even where they are for code
// that no build of the app compiles. A package with no licence file at its
// root (no file at all, or only an AUTHORS or NOTICE file, say) also gets
// the standard text of each allowed licence its expression offers, from
// scripts/licence-texts/, and its authors' names: both MIT and Apache-2.0
// for `MIT OR Apache-2.0`. So does a package in OTHER_LICENCE_FILE, whose
// own licence file holds a licence that isn't an allowed one.
//
// Reuse check (2026-11-16):
// - cargo-about 0.9.3 (MIT OR Apache-2.0), the usual tool for the crates. It
//   also finds licence texts by content and has the standard texts built
//   in. Not used: it is a separate program everyone who writes or checks
//   the file would have to install, at one version so the output compares,
//   and it doesn't cover npm. What it does that this needs is small: read
//   `cargo metadata`, find the files, check the declared licences.
// - `pnpm licenses list` (pnpm's own): used, for the npm packages.
// - Vite's `build.license` (8.3.5): lists what a build bundled, with texts.
//   Not used for the file, which would then need a build to write or check
//   and would change with the app's imports; the build check in
//   vite.config.ts does the same walk over the bundle's modules.
// - MarkText (10363a3, MIT): scripts/generateThirdPartyLicense.ts writes a
//   committed packages/desktop/build/THIRD-PARTY-LICENSES.txt with the
//   license-checker package, and a workflow checks the licences when the
//   lock file changes. The same shape; npm only, so nothing to take for
//   the crates.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { listedPackages, NOTICES_FILE, PARTS } from "./notices.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

/**
 * The licences a dependency may have: the ones listed as fine in a
 * GPL-3.0-or-later project (MIT, Apache-2.0, BSD, ISC, Zlib, MPL-2.0 and
 * Unicode). Where a package offers several, it passes if these satisfy its
 * expression.
 */
const ALLOWED = [
  "MIT",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "Zlib",
  "Apache-2.0",
  "Unicode-3.0",
  "Unicode-DFS-2016",
  "MPL-2.0",
];

/**
 * Packages allowed a licence expression that ALLOWED doesn't satisfy, each
 * looked at by hand. The expression is spelled out, so a change of licence
 * is looked at again.
 */
const EXCEPTIONS: Record<string, string> = {
  // Apache-2.0 with an added permission. Only a build dependency, on Linux
  // (system-deps, for the GTK crates); the exception only adds permissions.
  "crate target-lexicon": "Apache-2.0 WITH LLVM-exception",
  // The Python licence, which the FSF lists as GPL-compatible. markdown-it
  // depends on it only for its command-line tool (bin/markdown-it.mjs);
  // the app imports markdown-it's library, so the bundle never holds it.
  "npm argparse": "PSF-2.0",
};

interface OtherLicenceFile {
  /** The licence expression the package declared when it was looked at. */
  licence: string;
  /** The licence its licence file holds. */
  holds: string;
}

/**
 * Packages whose licence file, at their root, holds the text of a licence
 * that isn't in ALLOWED, each looked at by hand. Going by the file's name,
 * such a package would be listed with no text of a licence the project
 * takes it under, so it also gets the standard text of each allowed licence
 * its expression offers, as a package with no licence file does. The
 * expression is spelled out, so a change of licence is looked at again.
 */
const OTHER_LICENCE_FILE: Record<string, OtherLicenceFile> = {
  // Its LICENSE is CC0's text. Of its three licences only Apache-2.0 is
  // allowed, and CC0 is kept off the list, so it is taken under Apache-2.0.
  "crate dunce": {
    licence: "CC0-1.0 OR MIT-0 OR Apache-2.0",
    holds: "CC0-1.0",
  },
};

/**
 * npm packages the app's source borrows from without bundling them, and
 * what it takes. They are dev dependencies, so their files are installed.
 */
const ADAPTED: Record<string, string> = {
  "@codemirror/theme-one-dark":
    "not bundled; the dark theme's colours and highlighting rules come from it",
};

/**
 * Files that carry a package's licence or notices. Those in its folders are
 * often for code or data it carries from another project, such as
 * regex-syntax's src/unicode_tables/LICENSE-UNICODE.
 */
const NOTICE_FILE =
  /^(licen[sc]e|copying|copyright|notice|unlicense|authors|patents|third.?party)/i;

/** Code named like a notice file, such as objc2-foundation's src/copying.rs. */
const SOURCE_FILE = /\.([cm]?[jt]sx?|rs|map)$/i;

/**
 * Folders not searched for notice files: a package's tests, examples and
 * benchmarks, which no build of the app contains, and hidden folders.
 */
const SKIPPED_FOLDER = /^(\..*|tests?|examples?|benches)$/i;

/**
 * Those of them that hold a licence's terms. A package with notice files
 * but none of these at its root, such as an AUTHORS file alone, still gets
 * the standard texts of its licences: a licence file in one of its folders
 * is for the code in that folder, not the package.
 */
const LICENCE_FILE = /^(licen[sc]e|copying|unlicense)/i;

interface Package {
  kind: "crate" | "npm";
  name: string;
  version: string;
  /** The licence expression the package declares. */
  licence: string | undefined;
  /** Where this exact version can be had. */
  source: string;
  repository: string | undefined;
  authors: string[];
  /** The package's unpacked files. */
  dir: string;
  /** For an ADAPTED package: how the app uses it. */
  use?: string;
}

const problems: string[] = [];

/** The OTHER_LICENCE_FILE entries whose package was listed. */
const otherLicenceFilesSeen = new Set<string>();

function run(command: string, args: string[]): string {
  return execFileSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    // On Windows pnpm is a .cmd file, which only a shell can start.
    shell: process.platform === "win32",
  });
}

const byNameThenVersion = (a: Package, b: Package): number =>
  a.name < b.name
    ? -1
    : a.name > b.name
      ? 1
      : a.version < b.version
        ? -1
        : a.version > b.version
          ? 1
          : 0;

/** `Name <address>` without the address. */
const withoutAddress = (author: string): string =>
  author.replace(/\s*<[^>]*>/g, "").trim();

interface CargoMetadata {
  packages: {
    name: string;
    version: string;
    /** Null for the app itself; a registry or git address otherwise. */
    source: string | null;
    license: string | null;
    repository: string | null;
    homepage: string | null;
    authors: string[];
    manifest_path: string;
  }[];
}

function crates(): Package[] {
  // --locked: the crates are Cargo.lock's, and the lock file isn't touched.
  const metadata = JSON.parse(
    run("cargo", [
      "metadata",
      "--locked",
      "--format-version",
      "1",
      "--manifest-path",
      "src-tauri/Cargo.toml",
    ]),
  ) as CargoMetadata;
  return metadata.packages
    .flatMap((crate): Package[] =>
      crate.source === null
        ? []
        : [
            {
              kind: "crate",
              name: crate.name,
              version: crate.version,
              licence: crate.license ?? undefined,
              source: crate.source.startsWith("registry+")
                ? `https://crates.io/crates/${crate.name}/${crate.version}`
                : crate.source,
              repository: crate.repository ?? crate.homepage ?? undefined,
              authors: crate.authors.map(withoutAddress).filter(Boolean),
              dir: path.dirname(crate.manifest_path),
            },
          ],
    )
    .sort(byNameThenVersion);
}

interface PackageJson {
  name: string;
  version: string;
  license?: string;
  author?: string | { name?: string };
  repository?: string | { url?: string };
  homepage?: string;
}

function npmPackage(dir: string, use?: string): Package {
  const manifest = JSON.parse(
    readFileSync(path.join(dir, "package.json"), "utf8"),
  ) as PackageJson;
  const repository =
    typeof manifest.repository === "string"
      ? manifest.repository
      : (manifest.repository?.url ?? manifest.homepage);
  const author =
    typeof manifest.author === "string"
      ? manifest.author
      : manifest.author?.name;
  return {
    kind: "npm",
    name: manifest.name,
    version: manifest.version,
    licence: manifest.license,
    source: `https://www.npmjs.com/package/${manifest.name}/v/${manifest.version}`,
    repository: repository?.replace(/^git\+/, "").replace(/\.git$/, ""),
    authors: author === undefined ? [] : [withoutAddress(author)],
    dir,
    use,
  };
}

/** `pnpm licenses list --json`: packages by licence, each with its folders. */
type PnpmLicenses = Record<string, { name: string; paths: string[] }[]>;

function npmPackages(): Package[] {
  const listed = JSON.parse(
    run("pnpm", ["licenses", "list", "--prod", "--json"]),
  ) as PnpmLicenses;
  const packages = Object.values(listed)
    .flat()
    .flatMap((entry) => entry.paths.map((dir) => npmPackage(dir)));
  for (const [name, use] of Object.entries(ADAPTED)) {
    if (packages.some((pkg) => pkg.name === name))
      problems.push(`${name} is bundled now: take it out of ADAPTED`);
    else
      packages.push(
        npmPackage(realpathSync(path.join(ROOT, "node_modules", name)), use),
      );
  }
  return packages.sort(byNameThenVersion);
}

/**
 * The licences from ALLOWED that an SPDX licence expression offers, in its
 * order, or null if they don't satisfy it. Where it gives a choice, every
 * option they satisfy counts, so none is chosen: `MIT OR Apache-2.0` gives
 * both, and `MIT OR GPL-2.0-only` gives MIT. Crates also write `OR` as `/`.
 */
function allowedIn(expression: string): string[] | null {
  const tokens = expression
    .replaceAll("/", " OR ")
    .replaceAll("(", " ( ")
    .replaceAll(")", " ) ")
    .split(/\s+/)
    .filter(Boolean);
  let at = 0;
  const next = (word: string): boolean => {
    if (tokens[at]?.toUpperCase() !== word) return false;
    at += 1;
    return true;
  };
  function atom(): string[] | null {
    if (next("(")) {
      const inner = or();
      if (!next(")")) throw new Error("unbalanced brackets");
      return inner;
    }
    let id = tokens[at++];
    if (id === undefined || /^(AND|OR|WITH|\))$/i.test(id))
      throw new Error("a licence is missing");
    if (next("WITH")) id += ` WITH ${tokens[at++]}`;
    return ALLOWED.includes(id) ? [id] : null;
  }
  function and(): string[] | null {
    const parts = [atom()];
    while (next("AND")) parts.push(atom());
    return parts.every((part) => part !== null) ? parts.flat() : null;
  }
  function or(): string[] | null {
    const options = [and()];
    while (next("OR")) options.push(and());
    const allowed = options.filter((option) => option !== null);
    return allowed.length > 0 ? allowed.flat() : null;
  }

  const offered = or();
  if (at !== tokens.length) throw new Error(`unexpected '${tokens[at]}'`);
  return offered === null ? null : [...new Set(offered)];
}

/** What a package is called in the texts' headings and in messages. */
const label = (pkg: Package): string =>
  `${pkg.kind} ${pkg.name} ${pkg.version}`;

/** Record a problem unless the package's licence is one the project takes. */
function checkLicence(pkg: Package): void {
  const exception = EXCEPTIONS[`${pkg.kind} ${pkg.name}`];
  if (exception !== undefined) {
    if (pkg.licence !== exception)
      problems.push(
        `${label(pkg)} declares '${pkg.licence}', not the '${exception}' its exception is for`,
      );
    return;
  }
  if (pkg.licence === undefined || pkg.licence.trim() === "") {
    problems.push(`${label(pkg)} declares no licence`);
    return;
  }
  try {
    if (allowedIn(pkg.licence) === null)
      problems.push(
        `${label(pkg)} is licensed '${pkg.licence}', which the allowed licences don't satisfy`,
      );
  } catch (error) {
    problems.push(
      `${label(pkg)}: can't read the licence '${pkg.licence}' (${String(error)})`,
    );
  }
}

/**
 * For a package in OTHER_LICENCE_FILE, the licence its own licence files
 * hold instead of an allowed one. Records a problem if the entry no longer
 * fits the package: its licence changed, or it has no licence file now.
 */
function otherLicenceFile(
  pkg: Package,
  rootLicences: string[],
): string | undefined {
  const key = `${pkg.kind} ${pkg.name}`;
  const other = OTHER_LICENCE_FILE[key];
  if (other === undefined) return undefined;
  otherLicenceFilesSeen.add(key);
  if (pkg.licence !== other.licence)
    problems.push(
      `${label(pkg)} declares '${pkg.licence}', not the '${other.licence}' its entry in OTHER_LICENCE_FILE is for`,
    );
  else if (rootLicences.length === 0)
    problems.push(
      `${label(pkg)} has no licence file at its root now: take it out of OTHER_LICENCE_FILE`,
    );
  else return other.holds;
  return undefined;
}

/**
 * A licence file's text as the notices file prints it: line endings as LF,
 * no trailing spaces and no blank lines at either end. Nothing else is
 * touched. A few old files aren't UTF-8; those are read as Latin-1.
 */
function readText(file: string): string {
  const bytes = readFileSync(file);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = bytes.toString("latin1");
  }
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}

/**
 * The licence and notice files in a package, by their path from its root
 * with `/` between folders: those at its root first, then those below.
 */
function noticeFiles(dir: string): { file: string; text: string }[] {
  const found: string[] = [];
  const search = (folder: string): void => {
    for (const entry of readdirSync(path.join(dir, folder), {
      withFileTypes: true,
    })) {
      const file = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDER.test(entry.name)) search(file);
      } else if (
        NOTICE_FILE.test(entry.name) &&
        !SOURCE_FILE.test(entry.name) &&
        statSync(path.join(dir, file)).isFile()
      )
        found.push(file);
    }
  };
  search("");
  const depth = (file: string): number => (file.includes("/") ? 1 : 0);
  return found
    .sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0))
    .map((file) => ({ file, text: readText(path.join(dir, file)) }))
    .filter(({ text }) => text !== "");
}

const RULE = "-".repeat(72);

/** `a`, `a and b`, `a, b and c`. */
const andList = (items: string[]): string =>
  items.length > 1
    ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
    : (items[0] ?? "");

function compose(): string {
  const groups = { crate: crates(), npm: npmPackages() };
  // Each distinct text, with the files that hold it, in the packages' order.
  const texts = new Map<string, string[]>();
  // Each licence's standard text, with the packages that get it.
  const standard = new Map<string, string[]>();

  const entry = (pkg: Package): string => {
    checkLicence(pkg);
    const lines = [
      `${pkg.name} ${pkg.version}`,
      `  Licence: ${pkg.licence ?? "none declared"}`,
      `  Source: ${pkg.source}`,
    ];
    if (pkg.repository !== undefined)
      lines.push(`  Repository: ${pkg.repository}`);
    if (pkg.use !== undefined) lines.push(`  Use: ${pkg.use}`);

    const files = noticeFiles(pkg.dir);
    for (const { file, text } of files) {
      const holders = texts.get(text) ?? [];
      texts.set(text, holders);
      holders.push(`${file} of ${label(pkg)}`);
    }
    const rootLicences = files
      .map(({ file }) => file)
      .filter((file) => !file.includes("/") && LICENCE_FILE.test(file));
    const other = otherLicenceFile(pkg, rootLicences);
    if (rootLicences.length > 0 && other === undefined) return lines.join("\n");

    let ids: string[] | null = null;
    try {
      ids = pkg.licence === undefined ? null : allowedIn(pkg.licence);
    } catch {
      // checkLicence has said so.
    }
    if (ids === null) {
      problems.push(
        `${label(pkg)} has no licence file, and no allowed licence to give the standard text of`,
      );
      return lines.join("\n");
    }
    if (pkg.authors.length > 0)
      lines.push(`  Authors: ${pkg.authors.join(", ")}`);
    const standardTexts = `the standard text${ids.length > 1 ? "s" : ""} of ${andList(ids)}`;
    const own = andList(files.map(({ file }) => file));
    lines.push(
      other !== undefined
        ? `  Texts: its licence file is the text of ${other}; part 3 has its ${own}, and ${standardTexts}`
        : files.length === 0
          ? `  Texts: none in the package; part 3 has ${standardTexts}`
          : `  Texts: no licence file at the package's root; part 3 has its ${own}, and ${standardTexts}`,
    );
    for (const id of ids) {
      const users = standard.get(id) ?? [];
      standard.set(id, users);
      users.push(label(pkg));
    }
    return lines.join("\n");
  };

  const crateEntries = groups.crate.map(entry);
  const npmEntries = groups.npm.map(entry);
  for (const key of Object.keys(OTHER_LICENCE_FILE))
    if (!otherLicenceFilesSeen.has(key))
      problems.push(
        `${key} isn't a dependency now: take it out of OTHER_LICENCE_FILE`,
      );

  const blocks = [...texts].map(([text, holders]) =>
    [RULE, ...holders, RULE, "", text].join("\n"),
  );
  for (const id of [...standard.keys()].sort()) {
    const file = path.join(ROOT, "scripts", "licence-texts", `${id}.txt`);
    if (!existsSync(file)) {
      problems.push(
        `${standard.get(id)?.join(", ")}: no licence file, and no standard text of ${id} (add scripts/licence-texts/${id}.txt)`,
      );
      continue;
    }
    blocks.push(
      [
        RULE,
        `The standard text of ${id}, for the packages licensed under it that`,
        "come without a copy of it for their own code:",
        ...(standard.get(id) ?? []),
        RULE,
        "",
        readText(file),
      ].join("\n"),
    );
  }

  return [
    `THIRD-PARTY NOTICES

AnotherMD is free software, licensed under the GNU General Public License,
version 3 or (at your option) any later version. The LICENSE file has the
text of that licence.

AnotherMD is built from the software listed here, which other people wrote
and license on their own terms. Each package is listed with the licence it
declares and where its source can be had. The licence and notice files the
packages come with follow, each text once.

  Part 1: Rust crates (${crateEntries.length})
  Part 2: npm packages (${npmEntries.length})
  Part 3: licence and notice texts (${blocks.length})

Part 1 lists every crate the app can be built from, on Windows, macOS and
Linux, with the crates used only while building it. No one build of the
app contains them all. In the same way, part 3 has the files in a
package's folders, for code or data it carries from another project, even
where no build of the app compiles that code.`,
    `${PARTS.crates}`,
    ...crateEntries,
    `${PARTS.npm}`,
    ...npmEntries,
    `${PARTS.texts}`,
    ...blocks,
  ]
    .join("\n\n")
    .concat("\n");
}

const check = process.argv.includes("--check");
const file = path.join(ROOT, NOTICES_FILE);
const notices = compose();

if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(
    `\n${problems.length} problem(s). ${NOTICES_FILE} was not ${check ? "checked" : "written"}.`,
  );
  process.exit(1);
}

const counts = `${listedPackages(notices, "crates").size} crates, ${listedPackages(notices, "npm").size} npm packages`;
if (!check) {
  writeFileSync(file, notices);
  console.log(`Wrote ${NOTICES_FILE}: ${counts}, ${notices.length} bytes.`);
} else {
  // A Windows checkout may have turned the file's line endings into CRLF.
  const committed = existsSync(file)
    ? readFileSync(file, "utf8").replace(/\r\n/g, "\n")
    : "";
  if (committed === notices) {
    console.log(`${NOTICES_FILE} is up to date: ${counts}.`);
  } else {
    for (const part of ["crates", "npm"] as const) {
      const now = listedPackages(notices, part);
      const then =
        committed === "" ? new Set<string>() : listedPackages(committed, part);
      for (const pkg of now)
        if (!then.has(pkg)) console.error(`not in the file (${part}): ${pkg}`);
      for (const pkg of then)
        if (!now.has(pkg))
          console.error(`no longer a dependency (${part}): ${pkg}`);
    }
    console.error(
      `\n${NOTICES_FILE} is out of date. Run 'pnpm notices' and commit the result.`,
    );
    process.exit(1);
  }
}
