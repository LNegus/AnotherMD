// The Release workflow's own logic (.github/workflows/release.yml): the
// names of what it builds, the checks on what it built, and the draft it
// leaves. Plain Node 24, which runs this TypeScript as it is, with no
// dependency: the workflow's one job that holds a write token installs
// nothing.
//
// Nothing here spells the app's name, identifier or version. They come from
// src-tauri/tauri.conf.json as Tauri reads it on Windows (with
// tauri.windows.conf.json merged over it, RFC 7396), from
// src-tauri/Cargo.toml and from the version `pnpm version:check` printed,
// so a rename needs no change here.
//
// Commands, each with `--root <folder>` (this repository by default):
//   info --version V [--out F]   the release's names (JSON), and the same
//                                as `name=value` lines in $GITHUB_OUTPUT
//   describe --file F [--sha256 H]
//                                a file's size and SHA-256, refusing a
//                                file that isn't the one expected
//   notes --out F                RELEASE_NOTES.md, checked, as the draft's
//                                text and latest.json's notes
//   exists --repo R --version V [--without-drafts] [--trial]
//                                refuses a version this repo has as a
//                                release, a draft or a tag (a trial warns);
//                                --without-drafts for a read-only token,
//                                to which GitHub lists no drafts
//   verify --file F --sig S --version V [--public-key K]
//                                the updater's signature, checked against
//                                the app's public key, as the app checks it;
//                                a trial gives its own key's file instead
//   latest --dir D --repo R --version V [--trial]
//                                writes D/latest.json, then checks it
//   check-latest --dir D --repo R --version V [--trial]
//                                checks D/latest.json (for both, a trial in
//                                another repository than the app's only
//                                warns, and latest.json names the app's)
//   draft --dir D --repo R --version V --sha C
//                                makes the draft release, and checks it
//
// `exists` and `draft` call the GitHub CLI (`gh`), with the token in
// GH_TOKEN. `draft` makes a draft and nothing else: it never publishes,
// edits or deletes a release, and never makes or moves a tag.

import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify as ed25519Verify } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A check that failed: its message is printed, and the command exits 1. */
class Refusal extends Error {}

function refuse(message: string): never {
  throw new Refusal(message);
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readJson(path: string): Json {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    refuse(`${path} can't be read: ${(error as Error).message}`);
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, "")) as Json;
  } catch (error) {
    refuse(`${path} isn't valid JSON: ${(error as Error).message}`);
  }
}

/** JSON Merge Patch (RFC 7396), as Tauri merges a platform's config file. */
function mergePatch(target: Json, patch: Json): Json {
  if (!isObject(patch)) return patch;
  const merged: JsonObject = isObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key];
    else merged[key] = mergePatch(merged[key] ?? null, value);
  }
  return merged;
}

/** tauri.conf.json with tauri.windows.conf.json merged over it, if there is one. */
export function windowsConfig(root: string): JsonObject {
  const dir = join(root, "src-tauri");
  let config = readJson(join(dir, "tauri.conf.json"));
  const windows = join(dir, "tauri.windows.conf.json");
  if (existsSync(windows)) config = mergePatch(config, readJson(windows));
  if (!isObject(config)) refuse("src-tauri/tauri.conf.json isn't a JSON object.");
  return config;
}

function text(config: JsonObject, path: string): string {
  let value: Json | undefined = config;
  for (const key of path.split(".")) value = isObject(value) ? value[key] : undefined;
  if (typeof value !== "string" || value === "")
    refuse(`src-tauri/tauri.conf.json has no \`${path}\`.`);
  return value;
}

/** `[package]`'s `name` in Cargo.toml: Tauri names the app's .exe after it. */
function cargoPackageName(root: string): string {
  const toml = readFileSync(join(root, "src-tauri", "Cargo.toml"), "utf8");
  const header = /^\[package\][ \t]*\r?$/m.exec(toml);
  const body = header ? toml.slice(header.index + header[0].length) : "";
  const table = body.slice(0, /^[ \t]*\[/m.exec(body)?.index ?? body.length);
  const name = /^name[ \t]*=[ \t]*"([^"\r\n]+)"/m.exec(table);
  if (!name) refuse("src-tauri/Cargo.toml has no `name` in its [package] table.");
  if (/^\[\[bin\]\]/m.test(toml) || /^default-run[ \t]*=/m.test(toml))
    refuse("src-tauri/Cargo.toml names its own binaries: say here which one Tauri installs.");
  return name[1];
}

// MAJOR.MINOR.PATCH, as scripts/version.mjs allows it.
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

function checkVersion(version: string | undefined): string {
  if (version === undefined || !VERSION.test(version) || version.split(".").some((n) => Number(n) > 65535))
    refuse(`${JSON.stringify(version)} isn't a version: give the one \`pnpm version:check\` printed.`);
  return version;
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function checkRepo(repo: string | undefined): string {
  if (repo === undefined || !REPO.test(repo)) refuse(`${JSON.stringify(repo)} isn't a repository's owner/name.`);
  return repo;
}

/** The release's names, all from the config and the version. */
export interface Info {
  name: string;
  identifier: string;
  publisher: string;
  version: string;
  /** The tag the draft is for, which GitHub makes once it's published. */
  tag: string;
  /** The draft's title. */
  title: string;
  /** The installed .exe's name, without `.exe`. */
  binary: string;
  /** The installer as Tauri names it (tauri-bundler, nsis/mod.rs). */
  installer: string;
  /** The installer as the release holds it: GitHub renames an asset with other characters. */
  asset: string;
  /** The installer's signature, beside it. */
  signature: string;
  /** The app's one-line description (`bundle.shortDescription`), which Default apps shows. */
  description: string;
  /**
   * What the installer registers, by the NSIS template's `APP_ASSOCIATE`:
   * each class, its description and the extensions that name it.
   */
  associations: { fileClass: string; description: string; extensions: string[] }[];
  /** The files installed beside the app (`bundle.resources`), from this checkout. */
  resources: { source: string; target: string }[];
}

export function releaseInfo(root: string, version: string): Info {
  checkVersion(version);
  const config = windowsConfig(root);
  const name = text(config, "productName");
  const bundle = isObject(config.bundle) ? config.bundle : {};
  const binary = typeof config.mainBinaryName === "string" ? config.mainBinaryName : cargoPackageName(root);
  const installer = `${name}_${version}_x64-setup.exe`;
  // GitHub replaces characters it doesn't keep in an asset's name (a space
  // becomes a dot), so the release gets the name GitHub would give it, and
  // latest.json's address names that.
  const asset = installer.replace(/[^A-Za-z0-9._-]+/g, ".");
  if (asset.startsWith(".")) refuse(`The installer's name, ${installer}, would start with a dot on GitHub.`);
  const associations = (Array.isArray(bundle.fileAssociations) ? bundle.fileAssociations : []).map(
    (association) => {
      if (!isObject(association)) refuse("bundle.fileAssociations holds something that isn't an object.");
      const extensions = Array.isArray(association.ext) ? association.ext : [association.ext];
      if (extensions.length === 0 || extensions.some((ext) => typeof ext !== "string" || ext === ""))
        refuse("A file association in bundle.fileAssociations has no `ext`.");
      // The template writes each extension to `{{or association.name ext}}`,
      // described by `association.description`, which the checks need as
      // written rather than the template's own text for one left out.
      const fileClass = typeof association.name === "string" ? association.name : (extensions[0] as string);
      if (typeof association.description !== "string" || association.description === "")
        refuse(`The file association ${fileClass} in bundle.fileAssociations has no \`description\`.`);
      return { fileClass, description: association.description, extensions: extensions as string[] };
    },
  );
  const resources = Object.entries(isObject(bundle.resources) ? bundle.resources : {}).map(([source, target]) => {
    if (typeof target !== "string") refuse("bundle.resources must map each file to its name beside the app.");
    return { source: join(root, "src-tauri", source), target };
  });
  return {
    name,
    identifier: text(config, "identifier"),
    publisher: text(config, "bundle.publisher"),
    description: text(config, "bundle.shortDescription"),
    version,
    tag: `v${version}`,
    title: `${name} ${version}`,
    binary,
    installer,
    asset,
    signature: `${asset}.sig`,
    associations,
    resources,
  };
}

/** Lines for the job's summary, if there is one. */
function summary(...lines: string[]): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${lines.join("\n")}\n`);
}

// The release notes ------------------------------------------------------

/** The most the app shows in Settings without cutting (src-tauri/src/update.rs, NOTES_LIMIT). */
export const NOTES_LIMIT = 2000;

/**
 * RELEASE_NOTES.md's text, trimmed, with LF line endings. Refuses a file
 * that's missing or empty, or longer than the app shows: the app counts
 * Rust's `chars`, which are code points, as this does.
 */
export function releaseNotes(root: string): string {
  let raw: string;
  try {
    raw = readFileSync(join(root, "RELEASE_NOTES.md"), "utf8");
  } catch {
    refuse("RELEASE_NOTES.md can't be read: write a few plain lines about this version in it.");
  }
  const notes = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (notes === "") refuse("RELEASE_NOTES.md is empty: write a few plain lines about this version in it.");
  const length = [...notes].length;
  if (length > NOTES_LIMIT)
    refuse(
      `RELEASE_NOTES.md has ${length} characters, over the ${NOTES_LIMIT} the app shows in Settings: shorten it.`,
    );
  return notes;
}

// Releases and tags that exist -------------------------------------------

function gh(args: string[]): string {
  try {
    return execFileSync("gh", args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "inherit"],
    });
  } catch (error) {
    refuse(`gh ${args.slice(0, 2).join(" ")} failed: ${(error as Error).message}`);
  }
}

const lines = (output: string) => output.split("\n").filter((line) => line !== "");

export interface Release {
  id?: number;
  tag_name: string;
  name: string | null;
  draft: boolean;
  html_url?: string;
}

/**
 * The repository's releases, drafts included only for a token that can
 * push to it ("Only users with push access will receive listings for draft
 * releases", REST API, List releases). In the workflow that's the draft
 * job alone, the one job with `contents: write`. The check job is
 * read-only, so GitHub lists it published releases alone.
 */
function releasesOf(repo: string): Release[] {
  return lines(
    gh([
      "api",
      "--paginate",
      `repos/${repo}/releases?per_page=100`,
      "--jq",
      ".[] | {id, tag_name, name, draft, html_url} | @json",
    ]),
  ).map((line) => JSON.parse(line) as Release);
}

function tagsOf(repo: string): string[] {
  return lines(gh(["api", "--paginate", `repos/${repo}/tags?per_page=100`, "--jq", ".[].name"]));
}

/** What already has this version's tag or title. */
export function existing(info: Info, releases: Release[], tags: string[]): string[] {
  const found = releases
    .filter((release) => release.tag_name === info.tag || release.name === info.title)
    .map(
      (release) =>
        `${release.draft ? "a draft release" : "a release"} ${JSON.stringify(release.name ?? "")} for ${release.tag_name}${release.html_url ? ` (${release.html_url})` : ""}`,
    );
  if (tags.includes(info.tag)) found.push(`the tag ${info.tag}`);
  return found;
}

/**
 * Refuses a version the repository has. `drafts` says whether GitHub lists
 * drafts to the token; a draft found without it is refused all the same.
 */
function refuseExisting(info: Info, repo: string, trial: boolean, drafts: boolean): void {
  const found = existing(info, releasesOf(repo), tagsOf(repo));
  if (found.length === 0) {
    const none = drafts
      ? `${repo} has no release, draft or tag for ${info.version}.`
      : `${repo} has no published release or tag for ${info.version}. This job's token is read-only, so GitHub lists it no drafts: the draft job refuses a draft for ${info.version} before it makes anything.`;
    console.log(none);
    summary(`- ${none}`);
    return;
  }
  const message = `${repo} already has ${found.join(", and ")}. A version is never built twice or replaced: release a higher one (pnpm version:set), or delete the draft first.`;
  if (!trial) refuse(message);
  console.log(`::warning::${message} (a trial only warns)`);
  summary(`- A trial, so only a warning: ${message}`);
}

// The updater's signature ------------------------------------------------

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function base64(value: string, what: string): Buffer {
  if (!BASE64.test(value)) refuse(`${what} isn't base64.`);
  return Buffer.from(value, "base64");
}

const PREHASHED = "ED";
const LEGACY = "Ed";

/** Where the public key came from, for the messages: the app's config, or a trial's own key. */
interface KeySource {
  /** What holds it, as in "plugins.updater.pubkey isn't a minisign public key." */
  field: string;
  /** Which key it is, as in "not the one in tauri.conf.json (KEY ID)". */
  name: string;
}

const APP_KEY: KeySource = { field: "plugins.updater.pubkey", name: "the one in tauri.conf.json" };

/** A minisign public key: the key's id and its Ed25519 key. */
function publicKey(configured: string, source: KeySource): { id: Buffer; key: Buffer } {
  const decoded = base64(configured, source.field).toString("utf8");
  const bin = base64(decoded.split(/\r?\n/)[1] ?? "", "The public key's second line");
  const algorithm = bin.subarray(0, 2).toString("latin1");
  if (bin.length !== 42 || (algorithm !== PREHASHED && algorithm !== LEGACY))
    refuse(`${source.field} isn't a minisign public key.`);
  return { id: bin.subarray(2, 10), key: bin.subarray(10, 42) };
}

/** The key's id as minisign prints it. */
const keyId = (id: Buffer) => Buffer.from(id).reverse().toString("hex").toUpperCase();

function ed25519(message: Buffer, key: Buffer, signature: Buffer): boolean {
  const jwk = { kty: "OKP", crv: "Ed25519", x: key.toString("base64url") };
  return ed25519Verify(null, message, createPublicKey({ key: jwk, format: "jwk" }), signature);
}

/**
 * Checks `signature`, the contents of a `.sig` file, as the app's updater
 * checks a download (tauri-plugin-updater 2.14.1, `verify_signature`, with
 * minisign-verify 0.3.0's `PublicKey::verify`): the key's id, the
 * signature of the file (of its BLAKE2b-512 hash, for a prehashed one), the
 * global signature over the trusted comment, then the version in the
 * trusted comment, which the app requires (`requireSignedVersion`). Returns
 * the key's id and the trusted comment.
 */
export function verifySignature(
  data: Buffer,
  signature: string,
  configuredKey: string,
  version: string,
  source: KeySource = APP_KEY,
): { keyId: string; trusted: string } {
  const pub = publicKey(configuredKey, source);
  const sig = base64(signature, "The signature").toString("utf8").split(/\r?\n/);
  const bin = base64(sig[1] ?? "", "The signature's second line");
  const trustedLine = sig[2] ?? "";
  const global = base64(sig[3] ?? "", "The signature's global signature");
  if (bin.length !== 74 || global.length !== 64 || !trustedLine.startsWith("trusted comment: "))
    refuse("The signature isn't a minisign signature.");
  const algorithm = bin.subarray(0, 2).toString("latin1");
  if (algorithm !== PREHASHED && algorithm !== LEGACY) refuse("The signature uses an algorithm minisign doesn't.");
  const id = bin.subarray(2, 10);
  if (!id.equals(pub.id))
    refuse(
      `The installer was signed with another key (key id ${keyId(id)}), not ${source.name} (${keyId(pub.id)})${source === APP_KEY ? ", so no installed copy would take this release" : ""}.`,
    );
  const message = algorithm === PREHASHED ? createHash("blake2b512").update(data).digest() : data;
  const signed = bin.subarray(10, 74);
  if (!ed25519(message, pub.key, signed)) refuse("The signature doesn't verify: the installer isn't the file that was signed.");
  const trusted = trustedLine.slice("trusted comment: ".length);
  if (!ed25519(Buffer.concat([signed, Buffer.from(trusted, "utf8")]), pub.key, global))
    refuse("The signature's trusted comment doesn't verify: it was changed after signing.");
  const signedVersion = trusted
    .split("\t")
    .find((field) => field.startsWith("version:"))
    ?.slice("version:".length);
  if (signedVersion === undefined)
    refuse("The signature names no version, and the app requires one (requireSignedVersion).");
  if (signedVersion.replace(/^v+/, "") !== version)
    refuse(`The installer was signed for version ${signedVersion}, not ${version}.`);
  return { keyId: keyId(pub.id), trusted };
}

function updater(config: JsonObject): JsonObject {
  const plugins = isObject(config.plugins) ? config.plugins : {};
  return isObject(plugins.updater) ? plugins.updater : {};
}

/**
 * Checks `file`'s signature against the app's public key, or, given
 * `publicKeyFile`, against that key alone: a trial signs with a key pair
 * made in its run, which no installed copy trusts.
 */
function verifyFile(root: string, file: string, sigFile: string, version: string, publicKeyFile?: string): string {
  checkVersion(version);
  let key: Json | undefined;
  let source = APP_KEY;
  if (publicKeyFile === undefined) {
    key = updater(windowsConfig(root)).pubkey;
    if (typeof key !== "string" || key === "") refuse("tauri.conf.json has no plugins.updater.pubkey.");
  } else {
    try {
      key = readFileSync(publicKeyFile, "utf8").trim();
    } catch (error) {
      refuse(`${publicKeyFile} can't be read: ${(error as Error).message}`);
    }
    source = { field: publicKeyFile, name: "the trial's own key" };
  }
  const { keyId: id, trusted } = verifySignature(readFileSync(file), readFileSync(sigFile, "utf8"), key, version, source);
  console.log(`${file}: the signature verifies with key ${id}. Trusted comment: ${trusted}`);
  summary(
    publicKeyFile === undefined
      ? `- The signature verifies with the app's public key (key id ${id}), for version ${version}. Trusted comment: \`${trusted}\``
      : `- The signature verifies with the trial's own key (key id ${id}), made in this run, for version ${version}. No installed copy trusts that key. Trusted comment: \`${trusted}\``,
  );
  return id;
}

// latest.json --------------------------------------------------------------

/** The platform the app asks for (src-tauri/src/update.rs, TARGET). */
export const PLATFORM = "windows-x86_64";

/**
 * The repository the app asks for updates (plugins.updater.endpoints), from
 * an address of the form GitHub serves the latest release's asset from:
 * https://github.com/OWNER/REPO/releases/latest/download/latest.json.
 */
export function appRepo(config: JsonObject): string {
  const endpoints = updater(config).endpoints;
  const endpoint = Array.isArray(endpoints) && endpoints.length === 1 ? endpoints[0] : undefined;
  const match =
    typeof endpoint === "string" &&
    /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/releases\/latest\/download\/latest\.json$/.exec(endpoint);
  if (!match)
    refuse(
      `plugins.updater.endpoints should be one address, https://github.com/OWNER/REPO/releases/latest/download/latest.json, not ${JSON.stringify(endpoints)}.`,
    );
  return match[1];
}

/** Where the installer will be once the draft is published. */
export function assetUrl(repo: string, info: Info): string {
  return `https://github.com/${repo}/releases/download/${info.tag}/${encodeURIComponent(info.asset)}`;
}

function sameRepo(a: string, b: string): boolean {
  // GitHub's owner and repository names ignore case.
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * The repository latest.json names, given the one the workflow runs in. A
 * release must be made in the repository the app asks for updates, or no
 * installed copy would find it. A trial may run in another, such as a
 * fork, so there that's only a warning, and latest.json names the app's
 * repository, as a release's would.
 */
function latestRepo(root: string, repo: string, trial: boolean): string {
  const app = appRepo(windowsConfig(root));
  if (sameRepo(app, repo)) return repo;
  if (!trial) refuse(`The app asks ${app} for updates, but this release is in ${repo}: no installed copy would find it.`);
  const message = `The app asks ${app} for updates, and this trial runs in ${repo}, so its latest.json names ${app}, as a release's would.`;
  console.log(`::warning::${message}`);
  summary(`- A trial, so only a warning: ${message}`);
  return app;
}

function sigContents(dir: string, info: Info): string {
  const signature = readFileSync(join(dir, info.signature), "utf8");
  if (!BASE64.test(signature)) refuse(`${info.signature} isn't one line of base64.`);
  return signature;
}

function writeLatest(root: string, dir: string, repo: string, info: Info): void {
  const latest = {
    version: info.version,
    notes: releaseNotes(root),
    // RFC 3339, which the updater requires of pub_date.
    pub_date: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    platforms: { [PLATFORM]: { signature: sigContents(dir, info), url: assetUrl(repo, info) } },
  };
  writeFileSync(join(dir, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
}

/**
 * Checks D/latest.json as the app would read it, against this checkout:
 * the version, the notes, the date's format, the one platform the app asks
 * for, the `.sig` beside it, and the installer's address, which must be in
 * the repository the workflow runs in and the one the app asks.
 */
export function checkLatest(root: string, dir: string, repo: string, info: Info): void {
  const app = appRepo(windowsConfig(root));
  if (!sameRepo(app, repo))
    refuse(`The app asks ${app} for updates, but this release is in ${repo}: no installed copy would find it.`);
  const latest = readJson(join(dir, "latest.json"));
  if (!isObject(latest)) refuse("latest.json isn't a JSON object.");
  const problems: string[] = [];
  if (latest.version !== info.version) problems.push(`its version is ${JSON.stringify(latest.version)}, not ${info.version}`);
  if (latest.notes !== releaseNotes(root)) problems.push("its notes aren't RELEASE_NOTES.md's");
  if (typeof latest.pub_date !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(latest.pub_date))
    problems.push(`its pub_date, ${JSON.stringify(latest.pub_date)}, isn't an RFC 3339 time`);
  const platforms = isObject(latest.platforms) ? latest.platforms : {};
  const names = Object.keys(platforms);
  if (names.length !== 1 || names[0] !== PLATFORM)
    problems.push(`its platforms are ${JSON.stringify(names)}, not just ${PLATFORM}`);
  const entry = platforms[PLATFORM];
  if (!isObject(entry)) problems.push(`it has no ${PLATFORM} entry`);
  else {
    if (entry.signature !== sigContents(dir, info)) problems.push(`its signature isn't ${info.signature}'s`);
    const url = assetUrl(repo, info);
    if (entry.url !== url) problems.push(`its address is ${JSON.stringify(entry.url)}, not ${url}`);
  }
  if (problems.length > 0) refuse(`latest.json is wrong: ${problems.join("; ")}.`);
  console.log(`latest.json is ${info.version}'s, for ${PLATFORM}, with ${info.signature}'s signature and ${assetUrl(repo, info)}.`);
  summary(
    `- latest.json is ${info.version}'s, for ${PLATFORM}, with ${info.signature}'s signature and the installer's address once the draft is published: ${assetUrl(repo, info)}`,
  );
}

// The draft -----------------------------------------------------------------

/** How often, and how many milliseconds apart, the new draft is looked for. */
const LIST_TRIES = 10;
const LIST_WAIT = Number(process.env.RELEASE_LIST_WAIT ?? 3000);

/** Makes the draft release, then checks GitHub has it as it should. */
function makeDraft(root: string, dir: string, repo: string, info: Info, sha: string): void {
  if (!/^[0-9a-f]{40}$/.test(sha)) refuse(`${JSON.stringify(sha)} isn't a commit's full hash.`);
  const files = [info.asset, info.signature, "latest.json"];
  const there = readdirSync(dir).sort();
  if (JSON.stringify(there) !== JSON.stringify([...files].sort()))
    refuse(`The built files should be exactly ${files.join(", ")}, not ${there.join(", ")}.`);
  // Checked again here, with this job's own copy of the scripts and the
  // config: the files came from other jobs.
  verifyFile(root, join(dir, info.asset), join(dir, info.signature), info.version);
  checkLatest(root, dir, repo, info);
  const notes = join(mkdtempSync(join(tmpdir(), "release-notes-")), "notes.txt");
  writeFileSync(notes, releaseNotes(root));
  refuseExisting(info, repo, false, true);

  // The tag is named, and the commit given by its hash: GitHub makes the
  // tag from that commit when the draft is published, not before, so the
  // tag points at what was built even if the branch has moved on.
  gh([
    "release",
    "create",
    info.tag,
    "--repo",
    repo,
    "--draft",
    "--target",
    sha,
    "--title",
    info.title,
    "--notes-file",
    notes,
    ...files.map((file) => join(dir, file)),
  ]);

  // GitHub lists a new release a few seconds after making it.
  let made: Release[] = [];
  for (let tries = 0; tries < LIST_TRIES && made.length === 0; tries++) {
    if (tries > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LIST_WAIT);
    made = releasesOf(repo).filter((release) => release.tag_name === info.tag);
  }
  if (made.length !== 1)
    refuse(`${repo} should now have one release for ${info.tag}, not ${made.length}. Look at its releases, and delete the draft if there is one.`);
  const [release] = made;
  const full = JSON.parse(gh(["api", `repos/${repo}/releases/${release.id}`])) as {
    draft: boolean;
    name: string;
    target_commitish: string;
    html_url: string;
    assets: { name: string; size: number }[];
  };
  const problems: string[] = [];
  if (full.draft !== true) problems.push("it isn't a draft");
  if (full.name !== info.title) problems.push(`its title is ${JSON.stringify(full.name)}`);
  if (full.target_commitish !== sha) problems.push(`its commit is ${full.target_commitish}`);
  const assets = full.assets.map((asset) => `${asset.name} ${asset.size}`).sort();
  const expected = files.map((file) => `${file} ${statSync(join(dir, file)).size}`).sort();
  if (JSON.stringify(assets) !== JSON.stringify(expected))
    problems.push(`it holds ${assets.join(", ")}, not ${expected.join(", ")}`);
  const tags = lines(gh(["api", `repos/${repo}/git/matching-refs/tags/${info.tag}`, "--jq", ".[].ref"]));
  if (tags.includes(`refs/tags/${info.tag}`)) problems.push(`the tag ${info.tag} exists already`);
  if (problems.length > 0)
    refuse(`The draft ${full.html_url} isn't as it should be: ${problems.join("; ")}. Look at it, and delete it.`);
  console.log(`Made the draft ${full.html_url}: ${info.title}, for ${info.tag} at ${sha}, holding ${files.join(", ")}.`);
  summary(
    `### The draft release: [${info.title}](${full.html_url})`,
    "",
    `A draft in ${repo}, for the tag ${info.tag}, which GitHub makes from \`${sha}\` only when the draft is published. Nothing is public, and no installed copy is told.`,
    "",
    "**Next, by hand:** download the installer from the draft, signed in to GitHub, and try it: install it over an installed copy, closing the app first. Publish the draft once it works. A bad draft is deleted, and its fix released under the same number.",
  );
}

// The command line ------------------------------------------------------------

function options(args: string[]): Map<string, string | true> {
  const found = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) refuse(`Unexpected ${JSON.stringify(arg)}.`);
    const next = args[i + 1];
    if (next === undefined || next.startsWith("--")) found.set(arg.slice(2), true);
    else {
      found.set(arg.slice(2), next);
      i++;
    }
  }
  return found;
}

const USAGE = `Usage: node scripts/release.ts <command> [--root <folder>]
  info --version V [--out F]
  describe --file F [--sha256 H]
  notes --out F
  exists --repo R --version V [--without-drafts] [--trial]
  verify --file F --sig S --version V [--public-key K]
  latest --dir D --repo R --version V [--trial]
  check-latest --dir D --repo R --version V [--trial]
  draft --dir D --repo R --version V --sha C`;

function main(argv: string[]): number {
  const [command, ...rest] = argv.filter((arg) => arg !== "--");
  const opts = options(rest);
  const get = (name: string): string => {
    const value = opts.get(name);
    if (typeof value !== "string") refuse(`${command} needs --${name}.\n${USAGE}`);
    return value;
  };
  const root = opts.has("root") ? get("root") : join(import.meta.dirname, "..");
  const info = () => releaseInfo(root, get("version"));
  switch (command) {
    case "info": {
      const found = info();
      const json = `${JSON.stringify(found, null, 2)}\n`;
      if (opts.has("out")) writeFileSync(get("out"), json);
      console.log(json.trimEnd());
      const output = process.env.GITHUB_OUTPUT;
      if (output) {
        const keys = ["name", "version", "tag", "title", "binary", "installer", "asset", "signature"] as const;
        if (keys.some((key) => /[\r\n]/.test(found[key]))) refuse("A name in the config spans more than one line.");
        appendFileSync(output, keys.map((key) => `${key}=${found[key]}\n`).join(""));
      }
      return 0;
    }
    case "describe": {
      const file = get("file");
      const sha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
      const size = statSync(file).size;
      if (opts.has("sha256") && get("sha256") !== sha256)
        refuse(`${file} isn't the file the build tested: its SHA-256 is ${sha256}, not ${get("sha256")}.`);
      console.log(`${file}: ${size} bytes, SHA-256 ${sha256}`);
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `size=${size}\nsha256=${sha256}\n`);
      summary(`- \`${file.split(/[\\/]/).at(-1)}\`: ${(size / 1024 / 1024).toFixed(1)} MB (${size} bytes), SHA-256 \`${sha256}\``);
      return 0;
    }
    case "notes": {
      const notes = releaseNotes(root);
      writeFileSync(get("out"), notes);
      console.log(`RELEASE_NOTES.md: ${[...notes].length} characters, of at most ${NOTES_LIMIT}.`);
      return 0;
    }
    case "exists":
      refuseExisting(info(), checkRepo(get("repo")), opts.has("trial"), !opts.has("without-drafts"));
      return 0;
    case "verify":
      verifyFile(root, get("file"), get("sig"), get("version"), opts.has("public-key") ? get("public-key") : undefined);
      return 0;
    case "latest": {
      const repo = latestRepo(root, checkRepo(get("repo")), opts.has("trial"));
      writeLatest(root, get("dir"), repo, info());
      checkLatest(root, get("dir"), repo, info());
      return 0;
    }
    case "check-latest":
      checkLatest(root, get("dir"), latestRepo(root, checkRepo(get("repo")), opts.has("trial")), info());
      return 0;
    case "draft":
      makeDraft(root, get("dir"), checkRepo(get("repo")), info(), get("sha"));
      return 0;
    default:
      console.error(USAGE);
      return 1;
  }
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}
