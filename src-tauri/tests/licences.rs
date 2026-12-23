//! The dependencies' licence notices, THIRD-PARTY-NOTICES.txt at the
//! repository's root, which the installers ship beside the app.
//!
//! `pnpm notices` writes that file from Cargo.lock and pnpm-lock.yaml
//! (scripts/licences.ts), and `pnpm notices:check` compares all of it. These
//! tests are the part of that check every `cargo test` runs: a crate added,
//! removed or updated without running `pnpm notices` fails here, so a
//! release can't ship a crate's code without its notice. The npm side has
//! the same check in the frontend build (vite.config.ts).
//!
//! Two more tests name texts the file once lacked, which comparing the file
//! with what the script writes can't catch if the script itself goes back
//! to leaving them out.

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

const NOTICES: &str = "THIRD-PARTY-NOTICES.txt";

fn read(path: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(path);
    fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

/// Cargo.lock's packages, each as `name version`, without the app itself,
/// which is the one package with no `source`.
fn locked_crates() -> BTreeSet<String> {
    let value = |line: &str, key: &str| {
        line.strip_prefix(key)
            .and_then(|rest| rest.strip_prefix(" = \""))
            .and_then(|rest| rest.strip_suffix('"'))
            .map(str::to_owned)
    };
    read("Cargo.lock")
        .split("[[package]]")
        .skip(1)
        .filter_map(|package| {
            let field = |key| package.lines().find_map(|line| value(line, key));
            field("source")?;
            Some(format!(
                "{} {}",
                field("name").expect("a package has a name"),
                field("version").expect("a package has a version")
            ))
        })
        .collect()
}

/// The crates the notices file lists, each as `name version`: in part 1, an
/// entry starts with that line and the rest of it is indented
/// (scripts/notices.ts).
fn noticed_crates() -> BTreeSet<String> {
    read(&format!("../{NOTICES}"))
        .lines()
        .skip_while(|line| *line != "PART 1: RUST CRATES")
        .skip(1)
        .take_while(|line| *line != "PART 2: NPM PACKAGES")
        .filter(|line| {
            let mut words = line.split(' ');
            !line.starts_with(' ')
                && words.next().is_some_and(|word| !word.is_empty())
                && words.next().is_some_and(|word| !word.is_empty())
                && words.next().is_none()
        })
        .map(str::to_owned)
        .collect()
}

#[test]
fn the_notices_list_every_crate_in_the_lock_file() {
    let locked = locked_crates();
    let noticed = noticed_crates();
    assert!(
        locked.len() > 100 && noticed.len() > 100,
        "read {} crates from Cargo.lock and {} from {NOTICES}",
        locked.len(),
        noticed.len()
    );
    let missing: Vec<_> = locked.difference(&noticed).collect();
    let stale: Vec<_> = noticed.difference(&locked).collect();
    assert!(
        missing.is_empty() && stale.is_empty(),
        "{NOTICES} is out of date: run `pnpm notices` and commit the result.\n\
         In Cargo.lock but not in the file: {missing:?}\n\
         In the file but not in Cargo.lock: {stale:?}"
    );
}

/// The line above and below a text's heading in part 3 (scripts/licences.ts).
const RULE: &str = "------------------------------------------------------------------------";

/// Part 3 of the notices file, the licence and notice texts, by line.
fn noticed_texts() -> Vec<String> {
    read(&format!("../{NOTICES}"))
        .lines()
        .skip_while(|line| *line != "PART 3: LICENCE AND NOTICE TEXTS")
        .skip(1)
        .map(str::to_owned)
        .collect()
}

/// The versions of a crate in Cargo.lock: at least one, so that a check
/// naming a crate the app no longer depends on fails instead of passing
/// without looking at anything.
fn locked_versions(name: &str) -> Vec<String> {
    let versions: Vec<_> = locked_crates()
        .iter()
        .filter_map(|locked| locked.strip_prefix(&format!("{name} ")).map(str::to_owned))
        .collect();
    assert!(
        !versions.is_empty(),
        "{name} isn't in Cargo.lock now: take it out of this test"
    );
    versions
}

/// A heading in part 3 is a rule, the lines that say whose text follows, and
/// a rule. This is the heading with `line` in it, and the text below it, up
/// to the next rule.
fn text_under<'a>(texts: &'a [String], line: &str) -> Option<(&'a [String], &'a [String])> {
    let at = texts.iter().position(|text| text == line)?;
    let start = texts[..at].iter().rposition(|text| text == RULE)?;
    let end = at + texts[at..].iter().position(|text| text == RULE)?;
    let text = &texts[end + 1..];
    let next = text.iter().position(|text| text == RULE);
    Some((&texts[start + 1..end], &text[..next.unwrap_or(text.len())]))
}

/// A crate can keep a second licence in one of its folders, beside code or
/// data it carries from another project. These two are in the app's builds,
/// and the notices once left them out, when only a crate's root was read.
#[test]
fn the_notices_have_the_licences_in_crates_folders() {
    let texts = noticed_texts();
    for (name, file, words) in [
        // The licence of Unicode's data, which the crate's tables come from.
        (
            "regex-syntax",
            "src/unicode_tables/LICENSE-UNICODE",
            "Unicode",
        ),
        // The spin crate's licence, for the part of it the crate carries.
        ("tracing-core", "src/spin/LICENSE", "Mathijs van de Nes"),
    ] {
        for version in locked_versions(name) {
            let holder = format!("{file} of crate {name} {version}");
            let (_, text) = text_under(&texts, &holder).unwrap_or_else(|| {
                panic!(
                    "{NOTICES} has no text for '{holder}'. If the crate still has that file, \
                     scripts/licences.ts has stopped finding it; if the file moved or went, \
                     change this test."
                )
            });
            assert!(
                text.iter().any(|line| line.contains(words)),
                "the text under '{holder}' in {NOTICES} doesn't mention '{words}'"
            );
        }
    }
}

/// dunce's own licence file is CC0's text, which isn't a licence the project
/// takes (ALLOWED in scripts/licences.ts), so the notices also carry the
/// text of the one it is used under.
#[test]
fn the_notices_have_the_apache_licence_for_dunce() {
    let texts = noticed_texts();
    let heading = "The standard text of Apache-2.0, for the packages licensed under it that";
    let (packages, text) = text_under(&texts, heading)
        .unwrap_or_else(|| panic!("{NOTICES} has no standard text of Apache-2.0"));
    assert!(
        text.iter().any(|line| line.trim() == "Apache License"),
        "the standard text of Apache-2.0 in {NOTICES} isn't the Apache licence"
    );
    for version in locked_versions("dunce") {
        let package = format!("crate dunce {version}");
        assert!(
            packages.contains(&package),
            "{NOTICES} doesn't give '{package}' the standard text of Apache-2.0: \
             see OTHER_LICENCE_FILE in scripts/licences.ts"
        );
    }
}

#[test]
fn the_bundle_ships_the_licence_and_the_notices() {
    let config: serde_json::Value =
        serde_json::from_str(&read("tauri.conf.json")).expect("tauri.conf.json is JSON");
    let resources = &config["bundle"]["resources"];
    for file in ["LICENSE", NOTICES] {
        assert_eq!(
            resources[format!("../{file}")],
            file,
            "bundle.resources must install {file} beside the app"
        );
    }
}
