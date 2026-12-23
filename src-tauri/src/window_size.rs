// The window's size as it opens: 1100 by 760, as tauri.conf.json has it, or
// smaller where the screen's work area (the screen less the taskbar) is, so
// the whole window is on the screen, frame and all. Tauri opens a window at
// the size its configuration gives, whatever the screen, so a 1366 by 768
// laptop's window would run under the taskbar: `fit` shrinks it to the work
// area and centres it there. A screen with room for it changes nothing.

use tauri::{PhysicalSize, Runtime, WebviewWindow};

/// The inner size, in physical pixels, that fits a window whose inner size
/// is `inner` and whose frame adds `frame` around it into `work`, if that
/// isn't `inner` already. Each side shrinks only, and only as far as it
/// must.
pub(crate) fn fitted(inner: (u32, u32), frame: (u32, u32), work: (u32, u32)) -> Option<(u32, u32)> {
    let width = inner.0.min(work.0.saturating_sub(frame.0));
    let height = inner.1.min(work.1.saturating_sub(frame.1));
    ((width, height) != inner).then_some((width, height))
}

/// Shrink `window` to the work area of the screen it opens on, and centre
/// it there, if it doesn't fit. Anything it can't read leaves the window
/// as it is.
pub(crate) fn fit<R: Runtime>(window: &WebviewWindow<R>) {
    let (Ok(Some(monitor)), Ok(inner), Ok(outer)) = (
        window.current_monitor(),
        window.inner_size(),
        window.outer_size(),
    ) else {
        return;
    };
    let work = monitor.work_area().size;
    let frame = (
        outer.width.saturating_sub(inner.width),
        outer.height.saturating_sub(inner.height),
    );
    if let Some((width, height)) = fitted(
        (inner.width, inner.height),
        frame,
        (work.width, work.height),
    ) {
        // Best effort: a window that can't be resized still opens.
        let _ = window.set_size(PhysicalSize::new(width, height));
        let _ = window.center();
    }
}

#[cfg(test)]
mod tests {
    use super::fitted;

    #[test]
    fn a_screen_with_room_changes_nothing() {
        assert_eq!(fitted((1100, 760), (16, 39), (1920, 1040)), None);
        // Exactly the room it needs.
        assert_eq!(fitted((1100, 760), (16, 39), (1116, 799)), None);
    }

    #[test]
    fn a_short_screen_shrinks_only_the_height() {
        // 1366 by 768, less a 40-pixel taskbar.
        assert_eq!(
            fitted((1100, 760), (16, 39), (1366, 728)),
            Some((1100, 689))
        );
    }

    #[test]
    fn a_small_screen_shrinks_both_sides() {
        // 1024 by 768 at 100%, and a 1280 by 720 screen at 150%, in
        // physical pixels, with the window at 150% too.
        assert_eq!(
            fitted((1100, 760), (16, 39), (1024, 728)),
            Some((1008, 689))
        );
        assert_eq!(
            fitted((1650, 1140), (24, 58), (1280, 672)),
            Some((1256, 614))
        );
    }

    #[test]
    fn a_frame_wider_than_the_screen_leaves_nothing_to_draw_in() {
        assert_eq!(fitted((1100, 760), (40, 40), (30, 30)), Some((0, 0)));
    }
}
