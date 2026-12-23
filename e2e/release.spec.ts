import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { windowsConfig } from "../scripts/release.ts";

// scripts/release.ts, the Release workflow's own logic, run as
// .github/workflows/release.yml runs it, without the runner: no page and no
// network. Each test works on copies of the files it reads, in a folder of
// its own (`--root`), where `gh` is a stand-in that answers from the test's
// records and writes down every call. Signatures are made by the Tauri CLI
// the workflow signs with, with throwaway keys made in that folder and
// deleted with it. The installer itself is tried on the runner only
// (scripts/release-install-check.ps1).

const ROOT = resolve(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "scripts", "release.ts");
const TAURI = join(ROOT, "node_modules", ".bin", "tauri");
const VERSION = "1.4.2";
const SHA = "0123456789abcdef0123456789abcdef01234567";

type Conf = {
  productName: string;
  mainBinaryName?: string;
  identifier: string;
  bundle: Record<string, unknown> & { publisher: string; shortDescription: string };
  plugins: { updater: { pubkey: string; endpoints: string[] } };
};
const conf = async (root = ROOT) =>
  JSON.parse(await readFile(join(root, "src-tauri", "tauri.conf.json"), "utf8")) as Conf;
/** The repository the app asks for updates, from its one address. */
const REPO = (await conf()).plugins.updater.endpoints[0].split("/").slice(3, 5).join("/");

let dir: string;
let root: string;
let out: string;

async function run(command: string, args: string[], env: Record<string, string> = {}) {
  try {
    const { stdout, stderr } = await promisify(execFile)(command, args, {
      env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, GITHUB_OUTPUT: "", GITHUB_STEP_SUMMARY: "", ...env },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    if (typeof failed.code !== "number") throw error;
    return { code: failed.code, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
  }
}

const release = (...args: string[]) => run(process.execPath, [SCRIPT, ...args, "--root", root]);

async function editConf(change: (config: Conf) => void) {
  const config = await conf(root);
  change(config);
  await writeFile(join(root, "src-tauri", "tauri.conf.json"), JSON.stringify(config, null, 2));
}

/** A throwaway key pair, made here and deleted with the test's folder. */
async function makeKey(name: string): Promise<{ key: string; pub: string }> {
  const key = join(dir, name);
  const made = await run(TAURI, ["signer", "generate", "--ci", "-p", "throwaway", "-w", key]);
  expect(made.code, made.stderr).toBe(0);
  return { key, pub: (await readFile(`${key}.pub`, "utf8")).trim() };
}

/** Signs `file` with the Tauri CLI, as the workflow does, writing `file`.sig. */
async function sign(file: string, key: string, version: string | null) {
  const signed = await run(TAURI, [
    "signer",
    "sign",
    "-f",
    key,
    "-p",
    "throwaway",
    ...(version === null ? [] : ["--app-version", version]),
    file,
  ]);
  expect(signed.code, signed.stderr).toBe(0);
}

// The stand-in for the GitHub CLI: answers the calls release.ts makes from
// state.json, as GitHub would, and records each call there.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const file = process.env.FAKE_GH_STATE;
const s = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
s.calls.push(args);
const opt = (name) => args[args.indexOf(name) + 1];
let out = "";
if (args[0] === "api") {
  const at = args.find((arg) => arg.startsWith("repos/"));
  if (/\\/releases\\?per_page=100$/.test(at)) {
    // GitHub lists a new release a few seconds late: hidden from s.lag listings.
    let listed = s.lag > 0 ? s.releases.filter((r) => r.id !== 77) : s.releases;
    if (s.releases.some((r) => r.id === 77) && s.lag > 0) s.lag--;
    // And it lists no draft to a token that can't push.
    if (s.readOnly) listed = listed.filter((r) => !r.draft);
    out = listed.map((r) => JSON.stringify({ id: r.id, tag_name: r.tag_name, name: r.name, draft: r.draft, html_url: r.html_url })).join("\\n");
  }
  else if (/\\/tags\\?per_page=100$/.test(at)) out = s.tags.join("\\n");
  else if (/\\/releases\\/\\d+$/.test(at)) out = JSON.stringify(s.releases.find((r) => r.id === Number(at.split("/").pop())));
  else if (at.includes("/git/matching-refs/"))
    out = s.tags.filter((t) => ("tags/" + t).startsWith(at.split("/git/matching-refs/")[1])).map((t) => "refs/tags/" + t).join("\\n");
  else { console.error("unexpected call", at); process.exit(1); }
} else if (args[0] === "release" && args[1] === "create") {
  const files = args.slice(args.indexOf("--notes-file") + 2);
  s.notes = fs.readFileSync(opt("--notes-file"), "utf8");
  const made = {
    id: 77, tag_name: args[2], name: opt("--title"), draft: args.includes("--draft"),
    target_commitish: opt("--target"), html_url: "https://github.com/" + opt("--repo") + "/releases/tag/untagged-1",
    assets: files.map((f) => ({ name: path.basename(f), size: fs.statSync(f).size })),
    ...s.createAs,
  };
  s.releases.push(made);
  if (s.tagOnCreate) s.tags.push(args[2]);
  out = made.html_url;
} else { console.error("unexpected call", args.join(" ")); process.exit(1); }
fs.writeFileSync(file, JSON.stringify(s));
process.stdout.write(out ? out + "\\n" : "");
`;

type Release = { id: number; tag_name: string; name: string; draft: boolean; html_url: string };
type State = {
  calls: string[][];
  releases: Release[];
  tags: string[];
  notes?: string;
  createAs?: Record<string, unknown>;
  tagOnCreate?: boolean;
  lag?: number;
  /** The token is read-only, as the check job's is: GitHub lists it no draft. */
  readOnly?: boolean;
};

async function github(state: Partial<State> = {}) {
  await writeFile(join(dir, "state.json"), JSON.stringify({ calls: [], releases: [], tags: [], ...state }));
}
const githubNow = async () => JSON.parse(await readFile(join(dir, "state.json"), "utf8")) as State;
const ghEnv = () => ({ FAKE_GH_STATE: join(dir, "state.json") });
const releaseWithGh = (...args: string[]) =>
  run(process.execPath, [SCRIPT, ...args, "--root", root], { ...ghEnv(), RELEASE_LIST_WAIT: "10" });

test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "anothermd-release-"));
  root = join(dir, "repo");
  out = join(dir, "out");
  await mkdir(join(root, "src-tauri"), { recursive: true });
  await mkdir(out);
  for (const file of ["src-tauri/tauri.conf.json", "src-tauri/tauri.windows.conf.json", "src-tauri/Cargo.toml", "RELEASE_NOTES.md"])
    await writeFile(join(root, file), await readFile(join(ROOT, file)));
  await mkdir(join(dir, "bin"));
  await writeFile(join(dir, "bin", "gh"), FAKE_GH);
  await chmod(join(dir, "bin", "gh"), 0o755);
  await github();
});

test.afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test.describe("the release's names", () => {
  test("come from the config as Tauri reads it on Windows, and from Cargo.toml", async () => {
    const info = await release("info", "--version", VERSION, "--out", join(out, "info.json"));
    expect(info.code, info.stderr).toBe(0);
    const names = JSON.parse(await readFile(join(out, "info.json"), "utf8")) as Record<string, unknown>;
    const config = await conf();
    expect(names).toMatchObject({
      name: config.productName,
      identifier: config.identifier,
      publisher: config.bundle.publisher,
      description: config.bundle.shortDescription,
      version: VERSION,
      tag: `v${VERSION}`,
      title: `${config.productName} ${VERSION}`,
      binary: config.mainBinaryName,
      installer: `${config.productName}_${VERSION}_x64-setup.exe`,
      asset: `${config.productName}_${VERSION}_x64-setup.exe`,
      signature: `${config.productName}_${VERSION}_x64-setup.exe.sig`,
      // Windows' own class name, from tauri.windows.conf.json.
      associations: [{ fileClass: "AnotherMD.Markdown", description: "Markdown document", extensions: ["md", "markdown"] }],
    });
    expect(names.resources).toEqual([
      { source: join(root, "LICENSE"), target: "LICENSE" },
      { source: join(root, "THIRD-PARTY-NOTICES.txt"), target: "THIRD-PARTY-NOTICES.txt" },
    ]);
  });

  test("the Windows build makes the NSIS installer alone, per user and in English, with the app's icon, and no build makes updater files", async () => {
    const windows = windowsConfig(ROOT) as unknown as Conf;
    expect(windows.bundle.targets).toEqual(["nsis"]);
    // The setup program and the uninstaller show the app's icon, not
    // NSIS's own.
    expect(windows.bundle.windows).toEqual({
      nsis: {
        installMode: "currentUser",
        installerIcon: "icons/icon.ico",
        uninstallerIcon: "icons/icon.ico",
        // Registers the app with Default apps and Open with, and undoes it
        // at an uninstall.
        installerHooks: "windows/hooks.nsh",
        languages: ["English"],
        displayLanguageSelector: false,
      },
    });
    // The licence page shows LICENSE (the bundle's `licenseFile`).
    expect(windows.bundle.licenseFile).toBe("../LICENSE");
    // Linux and macOS keep every bundle they had, and a local build needs
    // no key: only the sign job signs.
    const main = await conf();
    expect(main.bundle.targets).toBe("all");
    expect(main.bundle.createUpdaterArtifacts).toBeUndefined();
    expect(windows.bundle.createUpdaterArtifacts).toBeUndefined();
  });

  test("the program file is AnotherMD.exe, and Cargo's package name without mainBinaryName", async () => {
    const named = await release("info", "--version", VERSION);
    expect(named.code, named.stderr).toBe(0);
    expect(JSON.parse(named.stdout)).toMatchObject({ name: "AnotherMD", binary: "AnotherMD" });
    // Without the key, Tauri installs the .exe Cargo builds, named for the
    // package.
    await editConf((config) => delete config.mainBinaryName);
    const cargo = /^\[package\]\r?\nname = "([^"]+)"/m.exec(await readFile(join(ROOT, "src-tauri", "Cargo.toml"), "utf8"));
    const unnamed = await release("info", "--version", VERSION);
    expect(unnamed.code, unnamed.stderr).toBe(0);
    expect(JSON.parse(unnamed.stdout)).toMatchObject({ binary: cargo?.[1] });
  });

  test("a file association with no description is refused, since the install check reads it", async () => {
    const file = join(root, "src-tauri", "tauri.windows.conf.json");
    const windows = JSON.parse(await readFile(file, "utf8")) as { bundle: { fileAssociations: Record<string, unknown>[] } };
    delete windows.bundle.fileAssociations[0].description;
    await writeFile(file, JSON.stringify(windows, null, 2));
    const info = await release("info", "--version", VERSION);
    expect(info.code).toBe(1);
    expect(info.stderr).toContain("The file association AnotherMD.Markdown in bundle.fileAssociations has no `description`.");
  });

  test("a name GitHub would change is uploaded under the name GitHub gives it", async () => {
    await editConf((config) => (config.productName = "Markdown Editor"));
    const info = await release("info", "--version", VERSION);
    expect(info.code, info.stderr).toBe(0);
    expect(JSON.parse(info.stdout)).toMatchObject({
      installer: `Markdown Editor_${VERSION}_x64-setup.exe`,
      asset: `Markdown.Editor_${VERSION}_x64-setup.exe`,
      title: `Markdown Editor ${VERSION}`,
    });
  });

  for (const bad of ["v1.4.2", "1.4", "1.4.2-beta", "1.04.2", "1.65536.0", ""])
    test(`refuse the version ${JSON.stringify(bad)}`, async () => {
      const info = await release("info", "--version", bad);
      expect(info.code).toBe(1);
      expect(info.stderr).toContain("isn't a version");
    });
});

test.describe("the notes", () => {
  const notes = (text: string | Buffer) => writeFile(join(root, "RELEASE_NOTES.md"), text);
  const read = () => release("notes", "--out", join(out, "notes.txt"));

  test("are trimmed, with LF line endings and no byte order mark, up to 2,000 characters", async () => {
    // 1,999 letters and an emoji: 2,000 characters, as the app counts them.
    await notes(`\uFEFF\r\n  ${"a".repeat(999)}\r\n${"b".repeat(999)}😀  \r\n\r\n`);
    const ok = await read();
    expect(ok.code, ok.stderr).toBe(0);
    expect(await readFile(join(out, "notes.txt"), "utf8")).toBe(`${"a".repeat(999)}\n${"b".repeat(999)}😀`);
  });

  test("refuse a file that's missing, empty or over 2,000 characters", async () => {
    await rm(join(root, "RELEASE_NOTES.md"));
    expect((await read()).stderr).toContain("can't be read");
    await notes(" \r\n\t\n");
    expect((await read()).stderr).toContain("is empty");
    await notes(`${"a".repeat(2000)}😀`);
    const long = await read();
    expect(long.code).toBe(1);
    expect(long.stderr).toContain("2001 characters, over the 2000");
  });
});

test.describe("a version that exists already", () => {
  const draft = (tag: string, name: string) => ({ id: 5, tag_name: tag, name, draft: true, html_url: "https://example.invalid/d" });
  const exists = () => releaseWithGh("exists", "--repo", REPO, "--version", VERSION);

  test("is refused as a draft, a release, a tag, or a release with its title", async () => {
    const config = await conf();
    const cases: [Partial<State>, string][] = [
      [{ releases: [draft(`v${VERSION}`, "anything")] }, "a draft release"],
      [{ releases: [{ ...draft(`v${VERSION}`, "x"), draft: false }] }, "a release"],
      [{ tags: [`v${VERSION}`] }, `the tag v${VERSION}`],
      [{ releases: [draft("v9.9.9", `${config.productName} ${VERSION}`)] }, "a draft release"],
    ];
    for (const [state, found] of cases) {
      await github(state);
      const refused = await exists();
      expect(refused.code, JSON.stringify(state)).toBe(1);
      expect(refused.stderr).toContain(`already has ${found}`);
    }
  });

  test("isn't another version's, and only GitHub's lists are read", async () => {
    await github({ releases: [draft(`v${VERSION}0`, "x"), draft(`v${VERSION}-beta`, "y")], tags: [VERSION, `v${VERSION}.1`] });
    const passed = await exists();
    expect(passed.code, passed.stderr).toBe(0);
    expect(passed.stdout).toContain(`no release, draft or tag for ${VERSION}`);
    const { calls } = await githubNow();
    expect(calls.map((call) => call.slice(0, 3))).toEqual([
      ["api", "--paginate", `repos/${REPO}/releases?per_page=100`],
      ["api", "--paginate", `repos/${REPO}/tags?per_page=100`],
    ]);
  });

  test("only warns in a trial", async () => {
    await github({ releases: [draft(`v${VERSION}`, "x")] });
    const trial = await releaseWithGh("exists", "--repo", REPO, "--version", VERSION, "--trial");
    expect(trial.code, trial.stderr).toBe(0);
    expect(trial.stdout).toContain("::warning::");
    await github({ readOnly: true, tags: [`v${VERSION}`] });
    const readOnly = await releaseWithGh("exists", "--repo", REPO, "--version", VERSION, "--without-drafts", "--trial");
    expect(readOnly.code, readOnly.stderr).toBe(0);
    expect(readOnly.stdout).toContain(`::warning::${REPO} already has the tag v${VERSION}`);
  });

  test("with the check job's read-only token, is refused as a release or a tag, and a draft is left to the draft job", async () => {
    const checkJob = () => releaseWithGh("exists", "--repo", REPO, "--version", VERSION, "--without-drafts");
    const cases: [Partial<State>, string][] = [
      [{ releases: [{ ...draft(`v${VERSION}`, "x"), draft: false }] }, "a release"],
      [{ tags: [`v${VERSION}`] }, `the tag v${VERSION}`],
    ];
    for (const [state, found] of cases) {
      await github({ readOnly: true, ...state });
      const refused = await checkJob();
      expect(refused.code, JSON.stringify(state)).toBe(1);
      expect(refused.stderr).toContain(`already has ${found}`);
    }
    // GitHub doesn't list this draft to the check job, which says so.
    await github({ readOnly: true, releases: [draft(`v${VERSION}`, "x")] });
    const unseen = await checkJob();
    expect(unseen.code, unseen.stderr).toBe(0);
    expect(unseen.stdout).toContain(`${REPO} has no published release or tag for ${VERSION}.`);
    expect(unseen.stdout).toContain(`the draft job refuses a draft for ${VERSION} before it makes anything`);
    expect(unseen.stdout).not.toContain("no release, draft or tag");
  });
});

test.describe("the signature", () => {
  let installer: string;

  test.beforeEach(async () => {
    const { key, pub } = await makeKey("key");
    await editConf((config) => (config.plugins.updater.pubkey = pub));
    installer = join(out, `${(await conf(root)).productName}_${VERSION}_x64-setup.exe`);
    await writeFile(installer, Buffer.from("MZ stand-in for an installer \u0000\u0001\u0002"));
    await sign(installer, key, VERSION);
  });

  const verify = () => release("verify", "--file", installer, "--sig", `${installer}.sig`, "--version", VERSION);

  test("verifies an installer the Tauri CLI signed for this version with the app's key", async () => {
    const ok = await verify();
    expect(ok.code, ok.stderr).toBe(0);
    expect(ok.stdout).toContain(`version:${VERSION}`);
  });

  test("doesn't verify an installer with a byte changed or added", async () => {
    const bytes = await readFile(installer);
    bytes[3] ^= 1;
    await writeFile(installer, bytes);
    expect((await verify()).stderr).toContain("doesn't verify");
    bytes[3] ^= 1;
    await writeFile(installer, Buffer.concat([bytes, Buffer.from([0])]));
    expect((await verify()).stderr).toContain("doesn't verify");
  });

  test("refuses a signature for another version, or for none", async () => {
    const { key, pub } = await makeKey("key2");
    await editConf((config) => (config.plugins.updater.pubkey = pub));
    await sign(installer, key, "1.4.3");
    expect((await verify()).stderr).toContain("signed for version 1.4.3, not 1.4.2");
    await sign(installer, key, null);
    expect((await verify()).stderr).toContain("names no version");
  });

  test("refuses a key that isn't the app's, naming both", async () => {
    root = join(dir, "real");
    await mkdir(join(root, "src-tauri"), { recursive: true });
    for (const file of ["src-tauri/tauri.conf.json", "src-tauri/tauri.windows.conf.json", "src-tauri/Cargo.toml"])
      await writeFile(join(root, file), await readFile(join(ROOT, file)));
    // The updater's public key, as the app has it: its id is in its comment.
    const boards = Buffer.from((await conf()).plugins.updater.pubkey, "base64").toString("utf8");
    const id = /public key: ([0-9A-F]{16})/.exec(boards)?.[1];
    const refused = await verify();
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`signed with another key`);
    expect(refused.stderr).toContain(`not the one in tauri.conf.json (${id})`);
  });

  test("a trial's signature is checked against the trial's own key alone", async () => {
    const appSig = await readFile(`${installer}.sig`);
    const { key } = await makeKey("trial");
    await sign(installer, key, VERSION);
    const withTrialKey = (pub = `${key}.pub`) =>
      release("verify", "--file", installer, "--sig", `${installer}.sig`, "--version", VERSION, "--public-key", pub);
    const ok = await withTrialKey();
    expect(ok.code, ok.stderr).toBe(0);
    expect(ok.stdout).toContain(`version:${VERSION}`);
    // The app's key doesn't take it.
    expect((await verify()).stderr).toContain("not the one in tauri.conf.json");
    // And the trial's key doesn't take the app's signature.
    await writeFile(`${installer}.sig`, appSig);
    const refused = await withTrialKey();
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/signed with another key \(key id [0-9A-F]{16}\), not the trial's own key \([0-9A-F]{16}\)\.$/m);
    // A key file that's missing, or isn't a key, is refused.
    expect((await withTrialKey(join(dir, "none.pub"))).stderr).toContain("none.pub can't be read");
    await writeFile(join(dir, "bad.pub"), Buffer.from("untrusted comment: x\nQUJD\n").toString("base64"));
    expect((await withTrialKey(join(dir, "bad.pub"))).stderr).toContain("bad.pub isn't a minisign public key");
  });

  test("refuses a trusted comment changed after signing, and a signature that isn't one", async () => {
    const sig = Buffer.from(await readFile(`${installer}.sig`, "utf8"), "base64").toString("utf8");
    const forged = sig.replace("trusted comment: timestamp:", "trusted comment: timestamp:9");
    await writeFile(`${installer}.sig`, Buffer.from(forged).toString("base64"));
    expect((await verify()).stderr).toContain("trusted comment doesn't verify");
    await writeFile(`${installer}.sig`, "not base64!");
    expect((await verify()).stderr).toContain("isn't base64");
  });
});

test.describe("latest.json and the draft", () => {
  let asset: string;

  test.beforeEach(async () => {
    const { key, pub } = await makeKey("key");
    await editConf((config) => (config.plugins.updater.pubkey = pub));
    asset = `${(await conf(root)).productName}_${VERSION}_x64-setup.exe`;
    await writeFile(join(out, asset), Buffer.from("MZ stand-in for an installer"));
    await sign(join(out, asset), key, VERSION);
    const written = await release("latest", "--dir", out, "--repo", REPO, "--version", VERSION);
    expect(written.code, written.stderr).toBe(0);
  });

  const latestNow = async () => JSON.parse(await readFile(join(out, "latest.json"), "utf8")) as Record<string, unknown> & {
    platforms: Record<string, { url: string; signature: string }>;
  };
  const check = (repo = REPO) => release("check-latest", "--dir", out, "--repo", repo, "--version", VERSION);
  const draft = () => releaseWithGh("draft", "--dir", out, "--repo", REPO, "--version", VERSION, "--sha", SHA);

  test("latest.json names this version, its notes, the signature and the installer's address in this repository", async () => {
    const latest = await latestNow();
    expect(Object.keys(latest)).toEqual(["version", "notes", "pub_date", "platforms"]);
    expect(latest.version).toBe(VERSION);
    expect(latest.notes).toBe((await readFile(join(root, "RELEASE_NOTES.md"), "utf8")).trim());
    expect(latest.pub_date).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(latest.platforms).toEqual({
      "windows-x86_64": {
        signature: await readFile(join(out, `${asset}.sig`), "utf8"),
        url: `https://github.com/${REPO}/releases/download/v${VERSION}/${asset}`,
      },
    });
    // GitHub's names ignore case, so the repository the workflow runs in
    // may be spelt otherwise than the app's address spells it.
    const upper = await release("latest", "--dir", out, "--repo", REPO.toUpperCase(), "--version", VERSION);
    expect(upper.code, upper.stderr).toBe(0);
    expect((await check(REPO.toUpperCase())).code).toBe(0);
  });

  test("a latest.json that's wrong in any part is refused", async () => {
    const good = await latestNow();
    const url = good.platforms["windows-x86_64"].url;
    for (const [change, says] of [
      [(l: typeof good) => (l.version = "1.4.3"), "its version is"],
      [(l: typeof good) => (l.notes = "other"), "its notes aren't"],
      [(l: typeof good) => (l.pub_date = "2 December 2026"), "isn't an RFC 3339 time"],
      [(l: typeof good) => (l.platforms["windows-x86_64"].url = url.replace(REPO, "someone/else")), "its address is"],
      [(l: typeof good) => (l.platforms["windows-x86_64"].signature = "QUJD"), "its signature isn't"],
      [(l: typeof good) => (l.platforms["windows-x86_64-nsis"] = l.platforms["windows-x86_64"]), "its platforms are"],
      [(l: typeof good) => (l.platforms = {}), "no windows-x86_64 entry"],
    ] as const) {
      const latest = structuredClone(good);
      change(latest);
      await writeFile(join(out, "latest.json"), JSON.stringify(latest));
      const refused = await check();
      expect(refused.code, says).toBe(1);
      expect(refused.stderr).toContain(says);
    }
  });

  test("a release in a repository the app doesn't ask is refused", async () => {
    const refused = await check("someone/fork");
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`The app asks ${REPO} for updates, but this release is in someone/fork`);
    // Nor is latest.json written for one.
    await rm(join(out, "latest.json"));
    const unwritten = await release("latest", "--dir", out, "--repo", "someone/fork", "--version", VERSION);
    expect(unwritten.code).toBe(1);
    expect(unwritten.stderr).toContain(`but this release is in someone/fork`);
    await expect(readFile(join(out, "latest.json"))).rejects.toThrow();
  });

  test("a trial in a repository the app doesn't ask only warns, and its latest.json names the app's", async () => {
    const trial = await release("latest", "--dir", out, "--repo", "someone/fork", "--version", VERSION, "--trial");
    expect(trial.code, trial.stderr).toBe(0);
    expect(trial.stdout).toContain(`::warning::The app asks ${REPO} for updates, and this trial runs in someone/fork`);
    expect((await latestNow()).platforms["windows-x86_64"].url).toBe(
      `https://github.com/${REPO}/releases/download/v${VERSION}/${asset}`,
    );
    const checked = await release("check-latest", "--dir", out, "--repo", "someone/fork", "--version", VERSION, "--trial");
    expect(checked.code, checked.stderr).toBe(0);
    expect((await check("someone/fork")).code).toBe(1);
    // In the app's own repository, a trial has nothing to warn about.
    const home = await release("latest", "--dir", out, "--repo", REPO, "--version", VERSION, "--trial");
    expect(home.code, home.stderr).toBe(0);
    expect(home.stdout).not.toContain("::warning::");
  });

  test("the draft is a draft for this commit, holding the three files, and nothing else is written", async () => {
    // As on GitHub, the new draft isn't listed at once.
    await github({ lag: 2 });
    const made = await draft();
    expect(made.code, made.stderr).toBe(0);
    const { calls, notes } = await githubNow();
    const writes = calls.filter((call) => call[0] !== "api");
    expect(writes).toEqual([
      [
        "release",
        "create",
        `v${VERSION}`,
        "--repo",
        REPO,
        "--draft",
        "--target",
        SHA,
        "--title",
        `${(await conf(root)).productName} ${VERSION}`,
        "--notes-file",
        expect.any(String) as unknown,
        join(out, asset),
        join(out, `${asset}.sig`),
        join(out, "latest.json"),
      ],
    ]);
    expect(notes).toBe((await readFile(join(root, "RELEASE_NOTES.md"), "utf8")).trim());
    // Every other call reads: no method, field or input is given to `gh api`.
    for (const call of calls.filter((call) => call[0] === "api"))
      expect(call.filter((arg) => /^-(X|f|F|-method|-field|-raw-field|-input)$/.test(arg)), call.join(" ")).toEqual([]);
  });

  test("nothing is made for a version that exists, or for files that don't check out", async () => {
    await github({ releases: [{ id: 5, tag_name: `v${VERSION}`, name: "old", draft: true, html_url: "https://example.invalid" }] });
    expect((await draft()).stderr).toContain("already has a draft release");
    await github();
    await writeFile(join(out, "extra.txt"), "x");
    expect((await draft()).stderr).toContain("should be exactly");
    await rm(join(out, "extra.txt"));
    const bytes = await readFile(join(out, asset));
    bytes[0] ^= 1;
    await writeFile(join(out, asset), bytes);
    expect((await draft()).stderr).toContain("doesn't verify");
    expect((await githubNow()).calls.filter((call) => call[0] !== "api")).toEqual([]);
  });

  test("a draft the read-only check job wasn't listed is refused by the draft job, before it makes anything", async () => {
    const old = { id: 5, tag_name: `v${VERSION}`, name: "old", draft: true, html_url: "https://example.invalid/d" };
    await github({ readOnly: true, releases: [old] });
    const checked = await releaseWithGh("exists", "--repo", REPO, "--version", VERSION, "--without-drafts");
    expect(checked.code, checked.stderr).toBe(0);
    // The draft job's token can push, so GitHub lists it the draft.
    await github({ releases: [old] });
    const refused = await draft();
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`already has a draft release "old" for v${VERSION}`);
    expect((await githubNow()).calls.filter((call) => call[0] !== "api")).toEqual([]);
  });

  test("a draft GitHub didn't make as asked is reported, not changed", async () => {
    await github({ createAs: { draft: false } });
    const published = await draft();
    expect(published.code).toBe(1);
    expect(published.stderr).toContain("it isn't a draft");
    await github({ tagOnCreate: true });
    const tagged = await draft();
    expect(tagged.code).toBe(1);
    expect(tagged.stderr).toContain(`the tag v${VERSION} exists already`);
    expect((await githubNow()).calls.filter((call) => call[0] !== "api").length).toBe(1);
  });
});

test("the workflow's triggers, access and secrets", async () => {
  const workflow = await readFile(join(ROOT, ".github", "workflows", "release.yml"), "utf8");
  const live = workflow.split("\n").filter((line) => !/^\s*#/.test(line));
  const yaml = live.join("\n");
  // A push to `release`, and by hand: nothing else.
  expect(/^on:\n {2}push:\n {4}branches:\n {6}- release\n {2}workflow_dispatch:\n\n/m.test(yaml)).toBe(true);
  expect(yaml).not.toMatch(/pull_request|schedule|workflow_run|repository_dispatch/);
  // Read-only, but for the one job that makes the draft: each job names
  // contents alone, and nothing else in the workflow writes.
  const jobs = yaml.slice(yaml.indexOf("\njobs:\n")).split(/^ {2}(?=[a-z]+:\n)/m).slice(1);
  const access = Object.fromEntries(
    jobs.map((job) => [job.split(":")[0], /^ {4}permissions:\n {6}contents: (\w+)\n {4}\S/m.exec(job)?.[1]]),
  );
  expect(access).toEqual({ check: "read", build: "read", sign: "read", trial: "read", draft: "write" });
  expect(/^permissions:\n {2}contents: read\n\n/m.test(yaml)).toBe(true);
  expect(yaml.match(/: *write/g)).toEqual([": write"]);
  // So the check job is listed no draft, and says so; the draft job,
  // which can see one, refuses it before it makes anything.
  const jobNamed = (name: string) => jobs.find((found) => found.startsWith(`${name}:`)) ?? "";
  expect(jobNamed("check")).toMatch(/release\.ts exists .*--without-drafts/);
  expect(jobNamed("draft")).toContain("release.ts draft");
  // The sign job runs only on a push to `release`, as the draft job does,
  // and in the `release` environment, which holds the secrets. No other
  // job names an environment.
  const onRelease = "\n    if: github.event_name == 'push' && github.ref == 'refs/heads/release'\n";
  expect(jobNamed("sign")).toContain(onRelease);
  expect(jobNamed("draft")).toContain(onRelease);
  expect(yaml.match(/^ +environment:.*$/gm)).toEqual(["    environment: release"]);
  expect(jobNamed("sign")).toContain("\n    environment: release\n");
  // The secrets are named in one step of the sign job, and no other.
  expect(yaml.match(/secrets\./g)).toHaveLength(2);
  const step = jobs.find((job) => job.startsWith("sign:"))?.split(/\n {6}- /).find((s) => s.includes("secrets."));
  expect(step).toMatch(/^name: Sign it for the updater\n/);
  expect(step).toContain("tauri signer sign");
  expect(jobNamed("sign")).toMatch(/release\.ts verify (?!.*--public-key).*\n/);
  // A run by hand is a trial: it signs the same way with a key pair made
  // in the run, checks the signature against that key, and makes nothing
  // but this run's artifact.
  const trial = jobNamed("trial");
  expect(trial).toContain("\n    if: github.event_name == 'workflow_dispatch'\n");
  expect(trial).toContain("tauri signer generate --ci");
  expect(trial).toContain("tauri signer sign --app-version");
  expect(trial).toMatch(/release\.ts verify .*--public-key "\$RUNNER_TEMP\/throwaway\.pub"\n/);
  expect(trial).toMatch(/release\.ts latest .*--trial\n/);
  expect(trial).toContain("name: trial-${{ env.VERSION }}");
  // Neither signing job builds anything, runs a package's script or
  // restores a cache.
  for (const job of [jobNamed("sign"), trial]) {
    expect(job).toContain("pnpm install --frozen-lockfile --ignore-scripts");
    expect(job).not.toMatch(/^\s+cache: |rust-cache|tauri build|pnpm build/m);
    expect(job).toContain("package-manager-cache: false");
  }
  // No repository is named: every command takes the run's.
  const repos = [...yaml.matchAll(/--repo (\S+)/g)].map((match) => match[1]);
  expect(repos).toEqual(Array(4).fill('"$GITHUB_REPOSITORY"'));
  expect(yaml).not.toContain("github.com");
  // Every action pinned by commit.
  for (const uses of yaml.matchAll(/uses: (\S+)/g)) expect(uses[1]).toMatch(/@[0-9a-f]{40}$/);
  // The one release it makes is a draft, made by release.ts's `draft`.
  expect(yaml).not.toMatch(/gh release|gh api|releases\/|--draft/);
  expect(yaml.match(/release\.ts draft/g)).toHaveLength(1);
});
