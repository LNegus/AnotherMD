import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

// scripts/version.mjs, `pnpm version:set X.Y.Z` and `pnpm version:check`:
// the app's version in src-tauri/Cargo.toml, the app's own entry in
// src-tauri/Cargo.lock, and package.json. No page: each test runs the
// script on copies of the three files in a folder of its own (`--root`).
//
// The copies are first given version 1.4.2, so the versions below don't
// depend on the repository's.

const ROOT = resolve(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "scripts", "version.mjs");
const FILES = ["src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "package.json"] as const;
type File = (typeof FILES)[number];
const CURRENT = "1.4.2";

/** The line, or lines, that hold the app's version in each file. */
const versionIn: Record<File, (version: string) => RegExp> = {
  "src-tauri/Cargo.toml": (v) => new RegExp(`^version = "${v}"(?=\\r?$)`, "m"),
  "src-tauri/Cargo.lock": (v) => new RegExp(`^name = "anothermd"\\r?\\nversion = "${v}"(?=\\r?$)`, "m"),
  "package.json": (v) => new RegExp(`^  "version": "${v}",(?=\\r?$)`, "m"),
};

const escape = (version: string) => version.replaceAll(".", "\\.");

/** `text` with the app's version in `file` changed from `from` to `to`. */
function withVersion(file: File, text: string, from: string, to: string): string {
  const pattern = versionIn[file](escape(from));
  const found = text.match(new RegExp(pattern.source, "gm")) ?? [];
  expect(found, `${file} holds version ${from} once`).toHaveLength(1);
  return text.replace(pattern, (line) => line.replace(`"${from}"`, `"${to}"`));
}

let dir: string;

test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "anothermd-version-"));
  await mkdir(join(dir, "src-tauri", "src"), { recursive: true });
  // The app's own source isn't needed, but Cargo wants a target.
  await writeFile(join(dir, "src-tauri", "src", "main.rs"), "fn main() {}\n");
  const now = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as { version: string };
  for (const file of FILES) {
    const text = await readFile(join(ROOT, file), "utf8");
    await writeFile(join(dir, file), withVersion(file, text, now.version, CURRENT));
  }
});

test.afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function files(): Promise<Record<File, Buffer>> {
  const entries = await Promise.all(
    FILES.map(async (file) => [file, await readFile(join(dir, file))] as const),
  );
  return Object.fromEntries(entries) as Record<File, Buffer>;
}

async function run(
  command: string,
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    // cargo metadata's JSON is several megabytes.
    const { stdout, stderr } = await promisify(execFile)(command, args, { maxBuffer: 256 * 1024 * 1024 });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    if (typeof failed.code !== "number") throw error;
    return { code: failed.code, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
  }
}

const version = (...args: string[]) => run(process.execPath, [SCRIPT, ...args, "--root", dir]);

/** `cargo metadata --locked`: fails if Cargo.lock doesn't match Cargo.toml. */
const cargoMetadata = () =>
  run("cargo", [
    "metadata",
    "--locked",
    "--format-version",
    "1",
    "--manifest-path",
    join(dir, "src-tauri", "Cargo.toml"),
  ]);

const lastLine = (output: string) => output.trimEnd().split(/\r?\n/).at(-1);

test("set to a higher version changes the three version strings and nothing else, and Cargo still takes the lock file", async () => {
  const before = await files();
  expect((await cargoMetadata()).code, "the copies are a consistent Cargo project").toBe(0);

  const result = await version("set", "1.5.0");
  expect(result.code, result.stderr).toBe(0);

  const after = await files();
  for (const file of FILES)
    expect(after[file].toString("latin1"), file).toBe(
      withVersion(file, before[file].toString("latin1"), CURRENT, "1.5.0"),
    );
  const metadata = await cargoMetadata();
  expect(metadata.code, metadata.stderr).toBe(0);
  const { packages } = JSON.parse(metadata.stdout) as {
    packages: { name: string; version: string; source: string | null }[];
  };
  const app = packages.find((p) => p.name === "anothermd" && p.source === null);
  expect(app?.version).toBe("1.5.0");
  expect(lastLine((await version("check")).stdout)).toBe("1.5.0");
});

test("cargo metadata --locked refuses a Cargo.toml changed without its lock file, so the test above means something", async () => {
  const toml = join(dir, "src-tauri", "Cargo.toml");
  const text = await readFile(toml, "utf8");
  await writeFile(toml, withVersion("src-tauri/Cargo.toml", text, CURRENT, "1.5.0"));
  expect((await cargoMetadata()).code).not.toBe(0);
});

for (const [label, value] of [
  ["two numbers", "0.1"],
  ["a leading v", "v1.5.0"],
  ["a pre-release tag", "1.5.0-beta"],
  ["a build tag", "1.5.0+7"],
  ["four numbers", "1.2.3.4"],
  ["a leading zero", "1.05.0"],
  ["a part over 65535", "1.65536.0"],
  ["an empty value", ""],
  ["the current version", CURRENT],
  ["a lower patch", "1.4.1"],
  ["a lower minor", "1.3.9"],
  ["a lower major", "0.9.9"],
] as const) {
  test(`set refuses ${label} (${JSON.stringify(value)}) and writes nothing`, async () => {
    const before = await files();
    const result = await version("set", value);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("Nothing was written.");
    expect(await files()).toEqual(before);
  });
}

test("set refuses a version not higher than any one of the three, when they differ", async () => {
  const path = join(dir, "package.json");
  await writeFile(path, withVersion("package.json", await readFile(path, "utf8"), CURRENT, "1.6.0"));
  const before = await files();
  const result = await version("set", "1.5.0");
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain("1.5.0 isn't higher than 1.6.0, which package.json has now.");
  expect(await files()).toEqual(before);
});

test("check passes when the three agree, with the version alone on its last line", async () => {
  const result = await version("check");
  expect(result.code, result.stderr).toBe(0);
  expect(lastLine(result.stdout)).toBe(CURRENT);
});

test("check passes on the repository itself", async () => {
  const result = await run(process.execPath, [SCRIPT, "check"]);
  expect(result.code, result.stderr).toBe(0);
  expect(lastLine(result.stdout)).toMatch(/^\d+\.\d+\.\d+$/);
});

for (const odd of ["package.json", "src-tauri/Cargo.lock", "src-tauri/Cargo.toml"] as const) {
  test(`check fails, naming ${odd}, when only ${odd} differs`, async () => {
    const path = join(dir, odd);
    await writeFile(path, withVersion(odd, await readFile(path, "utf8"), CURRENT, "1.5.0"));
    const result = await version("check");
    expect(result.code).not.toBe(0);
    const others = FILES.filter((file) => file !== odd);
    expect(result.stderr).toContain(
      `The versions differ: ${odd} says 1.5.0, but ${others[0]} and ${others[1]} say ${CURRENT}.`,
    );
    expect(result.stdout).toBe("");
  });
}

test("check names a version that isn't MAJOR.MINOR.PATCH, even when all three agree", async () => {
  for (const file of FILES) {
    const path = join(dir, file);
    await writeFile(path, withVersion(file, await readFile(path, "utf8"), CURRENT, "1.4.2-beta"));
  }
  const result = await version("check");
  expect(result.code).not.toBe(0);
  for (const file of FILES) expect(result.stderr).toContain(`${file} says "1.4.2-beta", which isn't MAJOR.MINOR.PATCH`);
});

test("files with CR LF line endings keep them", async () => {
  for (const file of FILES) {
    const path = join(dir, file);
    const text = await readFile(path, "latin1");
    expect(text).not.toContain("\r");
    await writeFile(path, text.replaceAll("\n", "\r\n"), "latin1");
  }
  const before = await files();
  expect(lastLine((await version("check")).stdout)).toBe(CURRENT);

  const result = await version("set", "1.5.0");
  expect(result.code, result.stderr).toBe(0);

  const after = await files();
  for (const file of FILES) {
    const text = after[file].toString("latin1");
    expect(text, file).toBe(withVersion(file, before[file].toString("latin1"), CURRENT, "1.5.0"));
    expect(text, `${file} has no bare LF`).not.toMatch(/(?<!\r)\n/);
  }
  expect(lastLine((await version("check")).stdout)).toBe("1.5.0");
});
