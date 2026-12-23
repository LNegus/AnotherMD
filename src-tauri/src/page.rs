// The app's page and its generations (decided on 2026-11-24).
//
// Rust keeps running when the webview's page loads again: Ctrl+R or F5 in a
// dev build, which a release build refuses (links.rs), or WebView2 starting
// its page again after its renderer crashed. Each page load is a page of
// its own, and a page that has gone may still have requests on their way
// to Rust, which reach it late, after the page loaded since has started.
// So every page has a generation, which Rust gives it, and every request
// carries it, and nothing a page that has gone sends can change what the
// page there now has.
//
// Giving one. A page asks for its generation first (`start_page`), before
// anything else, and Rust gives it one more than the last it gave. That
// changes nothing else, so a late `start_page` from a page that has gone
// only uses up a number. The page then sends it with each request, in the
// `anothermd-page` header (src/ipc.ts), which every command that needs it
// reads (`Page`).
//
// The live page. The page that took the documents over last is the live
// one (`Pages::live`): its generation, `G`, came with the `restore_session`
// that took them over (session.rs), which only a generation newer than the
// live one may do. That ask carries a generation Rust gave out, so no ask
// from a page that has gone, however late, can take over from the page
// there now: its generation is older. Then:
// - A request with an older generation than the live one comes from a
//   page that has gone: it changes nothing (`Documents::for_page`). Each
//   command that changes anything other than a document named by id checks
//   so under the documents' lock, as it changes it, so that a request that
//   set off before a take-over and lands after it is refused as well: New,
//   Open and every other open, the tabs, the notices' channel, the checks
//   for outside changes, the answers about closing the window, the recent
//   files and the theme.
// - A request that names a document by id needs no generation: each
//   document is the page's that opened it (`Document::page`, document.rs),
//   and a take-over takes every document an older page opened, under new
//   ids (session.rs), so the ids a page that has gone knew name nothing
//   from then on. Ids are never given twice, so it never knew the live
//   page's.
// - What a page that has gone sends of its text (a keep, a Save, a Save As)
//   is never dropped: if it is newer than what its document had on disk, it
//   is kept, in a Recovered copy (keep.rs, `keep_late`).
// A generation newer than the live one is a page loaded since, that hasn't
// taken the documents over yet (it is asking about recovery copies, say):
// its requests go ahead, and the documents it opens are its own.
//
// Reuse check (2026-11-24): fencing by a number that only grows is the
// usual cure for stale requests (a lease's epoch, a ZooKeeper zxid, a
// fencing token). Tauri has no notion of a page's generation, and neither
// has wry: a request's headers are all a command can see of the page that
// sent it. MarkText's desktop app (MIT) keeps its tabs in Electron's main
// process and reloads nothing. So these few lines are written afresh.

use std::sync::Mutex;

use tauri::Runtime;
use tauri::State;
use tauri::ipc::{CommandArg, CommandItem, InvokeError};

use crate::document::{Documents, lock};

/// The header every request of the page's carries its generation in.
pub(crate) const PAGE_HEADER: &str = "anothermd-page";

/// The refusal for a request from a page that has gone, or that sent no
/// generation.
pub(crate) const GONE: &str =
    "this page has been loaded again since it sent this, so nothing was changed";

/// A request's generation, from its `anothermd-page` header: `None` if it
/// has none, or one that isn't a number.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Page(pub(crate) Option<u64>);

impl<'a, R: Runtime> CommandArg<'a, R> for Page {
    fn from_command(command: CommandItem<'a, R>) -> Result<Self, InvokeError> {
        Ok(Page(
            command
                .message
                .headers()
                .get(PAGE_HEADER)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.parse().ok()),
        ))
    }
}

/// The pages' generations: the last one given, and the live page's.
#[derive(Default, Debug)]
pub(crate) struct Pages {
    /// The last generation given (`start_page`): 0 before the first.
    given: u64,
    /// The generation of the page that took the documents over last
    /// (`take_over`), or none before any has.
    live: Option<u64>,
}

impl Pages {
    /// A page starts: its generation, one more than the last given.
    pub(crate) fn start(&mut self) -> u64 {
        self.given += 1;
        self.given
    }

    /// Whether a request from `page` may change anything: it isn't older
    /// than the live page. Not one with no generation.
    pub(crate) fn allows(&self, page: Page) -> bool {
        page.0
            .is_some_and(|page| self.live.is_none_or(|live| page >= live))
    }

    /// Page `page` asks to take the documents over: it may, and is the live
    /// page from now on, if it is newer than the live one. A page with no
    /// generation may not, nor one with a generation never given, which the
    /// app's own page never has.
    pub(crate) fn take_over(&mut self, page: Page) -> bool {
        let Some(page) = page.0 else { return false };
        let newer = self.live.is_none_or(|live| page > live) && page <= self.given;
        if newer {
            self.live = Some(page);
        }
        newer
    }

    /// The live page's generation, if a page has taken the documents over.
    pub(crate) fn live(&self) -> Option<u64> {
        self.live
    }
}

/// A page starts: its generation, which it sends with every request from
/// then on (see the top of this file). Changes nothing else.
#[tauri::command]
pub async fn start_page(state: State<'_, Mutex<Documents>>) -> Result<u64, String> {
    Ok(lock(&state)?.pages.start())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_takes_over_only_with_a_generation_newer_than_the_live_one() {
        let mut pages = Pages::default();
        // Nothing given yet: nothing may take over, and no request has a
        // generation the live page could be.
        assert!(!pages.take_over(Page(Some(1))));
        assert!(!pages.take_over(Page(None)));
        let first = pages.start();
        let second = pages.start();
        assert_eq!((first, second), (1, 2));
        // Before any page has taken over, any generation goes ahead.
        assert!(pages.allows(Page(Some(first))));
        assert!(!pages.allows(Page(None)));
        // The second page takes over first: the first, late, can't.
        assert!(pages.take_over(Page(Some(second))));
        assert_eq!(pages.live(), Some(second));
        assert!(!pages.take_over(Page(Some(first))));
        assert!(!pages.allows(Page(Some(first))));
        assert!(pages.allows(Page(Some(second))));
        // Nor can the live page take over again.
        assert!(!pages.take_over(Page(Some(second))));
        // A late start uses up a number and changes nothing.
        let late = pages.start();
        assert_eq!(pages.live(), Some(second));
        assert!(pages.allows(Page(Some(second))));
        // A page loaded since goes ahead before it takes over, and so does
        // the live one, until it has.
        let third = pages.start();
        assert!(pages.allows(Page(Some(third))));
        assert!(pages.take_over(Page(Some(third))));
        assert!(!pages.allows(Page(Some(second))));
        assert!(!pages.allows(Page(Some(late))));
        // A generation never given never takes over.
        assert!(!pages.take_over(Page(Some(third + 10))));
    }
}
