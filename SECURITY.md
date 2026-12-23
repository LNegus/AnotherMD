# Security

## Reporting a problem

**Please report a security problem privately, never in a public issue, pull request or discussion.** A public report shows everyone how to use the problem before a fix is out.

Report it through GitHub's private vulnerability reporting: on this repository's **Security** tab, choose **Report a vulnerability**, or go straight to [the private report form](https://github.com/LNegus/AnotherMD/security/advisories/new). Only you and the maintainer can see the report, and the conversation about it stays there.

It helps to include:
- the version of AnotherMD (Settings > Updates shows it) and of Windows;
- what an attacker can do, and what they need first (for example, that the user opens a Markdown file they were sent);
- the steps to see it, with a small file that shows it if one is needed.

There's no bug bounty. Fixes arrive in a new release, and older versions aren't patched, so always use the latest release.

## What counts

AnotherMD opens Markdown files from anywhere, so it treats every document as untrusted. A problem is a security problem if a document, or anything else outside the app, can make it:
- read, write or delete a file the user didn't pick, or show a local image that its rules don't allow;
- run a script, or load anything into the app's own page beyond what a document is allowed to show;
- reach the network other than to load a document's `https:` images, or open anything but an `http`, `https` or `mailto` link the user Ctrl+clicked;
- reach the app's Rust commands in a way the app didn't mean;
- lose or overwrite a document's text without asking.

[docs/SECURITY-DESIGN.md](docs/SECURITY-DESIGN.md) describes how the app is built to prevent each of these. A crash or a hang on a strange document is worth reporting too, but in an ordinary issue, unless it loses text or files.

## The installer

The installer isn't code-signed yet, so Windows may warn about it. [docs/INSTALLING.md](docs/INSTALLING.md#if-smartscreen-or-defender-warns) explains why, and how to check that a download is the release's own file by its SHA-256. If a file's SHA-256 doesn't match the one the release page shows beside it, don't run it, and please report that privately, as above.
