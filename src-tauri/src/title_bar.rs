// The title bar on Windows.
//
// On Windows the page draws the window's title bar itself, as VS Code
// does: the title row (src/TitleRow.tsx) with the app's icon, the menus,
// the file's name and Windows' own Minimise, Maximise and Close buttons
// (src/WindowButtons.tsx). The system's title bar is off (window.rs,
// `decorations(false)`). What Windows' title bar did, Windows still does:
// - tao (0.37) keeps the window's caption, frame and system menu styles,
//   so Win+arrows, Win+Z, snapping, Alt+F4 and the taskbar's Close work
//   as before. It draws the client area over the frame, keeps the shadow
//   and the rounded corners (`shadow`, on by default), fits a maximised
//   window to the screen's work area (leaving a pixel for an auto-hidden
//   taskbar), and answers the window's top edge for resizing. Tauri puts
//   a window of its own over that edge (tauri-runtime-wry,
//   undecorated_resizing.rs) so the webview doesn't take it.
// - Dragging, double-clicking to maximise and right-clicking for the
//   system menu: the page marks the title row `app-region: drag` and its
//   buttons and menus `no-drag` (src/index.css), and WebView2 answers the
//   row as the window's caption, which wry turns on
//   (`SetIsNonClientRegionSupportEnabled`). No command and no permission.
// - The buttons: the page asks Tauri to minimise, maximise or restore, and
//   close the window, each with its own single permission
//   (capabilities/main.json). Closing is Tauri's `close`, which Rust stops
//   and asks about (unsaved.rs), as Alt+F4, the system menu's Close and
//   the taskbar's Close all are: they reach tao as WM_CLOSE, which Tauri
//   reports as `CloseRequested`.
// - The system menu from the keyboard (Alt+Space) and from a right-click
//   on the buttons, where WebView2 doesn't answer for the caption:
//   `show_system_menu`, below, the one command this adds, since Tauri has
//   none.
//
// Snap layouts. Windows 11 shows its layouts under the Maximise button
// while the pointer rests on it, but only for a window that answers
// WM_NCHITTEST there with HTMAXBUTTON, and the webview's own window
// covers the page and answers first. So on Windows 11 (build 22000 and
// later) `attach` puts a small window of the app's own over the page's
// Maximise button: a child of the main window, drawing nothing, so the
// page's button shows through it, and answering HTMAXBUTTON. It follows
// the window's size and scaling (`maximise_area`), leaves the window's top
// edge to resizing while the window isn't maximised (`hit`), maximises or
// restores the window on a click, as the system's button does (it posts
// SC_MAXIMIZE or SC_RESTORE), and opens the system menu on a right-click.
// The page's button can't see the pointer under it, so Rust tells the
// page how to draw it (`Notice::Maximise`, unsaved.rs): at rest, under the
// pointer, or pressed. On Windows 10, which has no snap layouts, there is
// no such window, and the page's button takes the pointer itself.
//
// Reuse check (Microsoft's "Support snap layouts for desktop apps on
// Windows 11"): `tauri-plugin-snap-layout` (1.0.9, MIT, first published
// 2026-05) and `tauri-plugin-frame` (1.1.8, MIT, first published 2025-12)
// both put a child window over the button, as here. Both are a single
// author's and new, tell the page through Tauri events (which would need
// `core:event:` permissions the page doesn't have, unsaved.rs), and bring a
// script of their own into the page, error and handle crates, and, for the
// first, a command that takes the button's place from the page. What they
// do is about 150 lines here, with the `windows` crate Tauri already
// builds, so this is the app's own. Tauri's own undecorated_resizing.rs is
// the model for the child window and the subclassed parent.

use serde::{Deserialize, Serialize};
use tauri::{Runtime, WebviewWindow};

/// The window buttons' size in the page's pixels (src/index.css,
/// `.window-button`): Windows' own, 46 by 32.
#[cfg(any(windows, test))]
pub(crate) const BUTTON_WIDTH: i32 = 46;
#[cfg(any(windows, test))]
pub(crate) const BUTTON_HEIGHT: i32 = 32;

/// Where `show_system_menu` opens the menu.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    /// At the pointer: a right-click.
    Pointer,
    /// Under the title bar's left end, where Windows opens it for
    /// Alt+Space.
    Caption,
}

/// How the page draws its Maximise button, which Rust's window covers on
/// Windows 11 (`Notice::Maximise`).
#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
// Made only on Windows, where Rust's button is.
#[cfg_attr(not(windows), allow(dead_code))]
pub enum Look {
    #[default]
    Rest,
    /// The pointer is over it.
    Hover,
    /// Pressed, with the pointer over it.
    Pressed,
}

#[cfg(any(windows, test))]
impl Look {
    fn from_u8(value: u8) -> Self {
        match value {
            1 => Look::Hover,
            2 => Look::Pressed,
            _ => Look::Rest,
        }
    }
}

/// `length` page pixels in device pixels at `dpi` (96 is 100%), to the
/// nearest, as WebView2 lays the page out at the window's scale.
#[cfg(any(windows, test))]
pub(crate) fn device(length: i32, dpi: u32) -> i32 {
    let dpi = i64::from(dpi);
    ((i64::from(length) * dpi + 48) / 96) as i32
}

/// A rectangle in the window's client area, in device pixels.
#[cfg(any(windows, test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Area {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
}

/// Where the page's Maximise button is in a client area `width` device
/// pixels wide at `dpi`: second from the right, flush with the top, the
/// Close button after it at the right edge (src/index.css).
#[cfg(any(windows, test))]
pub(crate) fn maximise_area(width: i32, dpi: u32) -> Area {
    let left = width - device(2 * BUTTON_WIDTH, dpi);
    let right = width - device(BUTTON_WIDTH, dpi);
    Area {
        left,
        top: 0,
        width: (right - left).max(0),
        height: device(BUTTON_HEIGHT, dpi),
    }
}

/// What the point `y` device pixels below the window's top is, over the
/// Maximise button.
#[cfg(any(windows, test))]
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Hit {
    /// The window's top edge, for resizing: tao's and Tauri's, below.
    Edge,
    /// The Maximise button.
    Button,
}

/// The top `edge` device pixels (the frame's thickness, SM_CYFRAME) resize
/// the window unless it is maximised, as they do along the rest of the
/// top, and as over Windows' own buttons.
#[cfg(any(windows, test))]
pub(crate) fn hit(y: i32, maximised: bool, edge: i32) -> Hit {
    if !maximised && y <= edge {
        Hit::Edge
    } else {
        Hit::Button
    }
}

/// The pointer over Rust's Maximise button: whether it is over it, and
/// whether its left button went down there.
#[cfg(any(windows, test))]
#[derive(Debug, Default)]
pub(crate) struct Pointer {
    over: bool,
    down: bool,
}

#[cfg(any(windows, test))]
impl Pointer {
    /// How the button is to be drawn.
    pub(crate) fn look(&self) -> Look {
        match (self.over, self.down) {
            (true, true) => Look::Pressed,
            (true, false) => Look::Hover,
            _ => Look::Rest,
        }
    }

    /// The pointer moved over the button. Returns whether it has just come
    /// over it: then Windows is to say when it leaves.
    pub(crate) fn moved(&mut self) -> bool {
        let came = !self.over;
        self.over = true;
        came
    }

    /// The left button went down over the button.
    pub(crate) fn pressed(&mut self) {
        self.over = true;
        self.down = true;
    }

    /// The left button came up over the button. Returns whether that is a
    /// click: it went down there too, and the pointer hasn't left since.
    pub(crate) fn released(&mut self) -> bool {
        std::mem::take(&mut self.down)
    }

    /// The pointer left the button: a press there is given up, as Windows'
    /// own buttons give it up.
    pub(crate) fn left(&mut self) {
        self.over = false;
        self.down = false;
    }
}

/// Open the window's system menu (Restore, Move, Size, Minimise, Maximise
/// and Close), at the pointer or under the title bar's left end, as
/// Windows does for its own title bar. The window has no system title bar
/// on Windows, so the page asks for it: for Alt+Space, and for a
/// right-click on its window buttons, where WebView2 doesn't answer for the
/// caption. Windows carries out what the user chooses, as from its own
/// menu: Close is a request to close the window, which Rust stops and asks
/// about (unsaved.rs). Only the calling window's; it takes no name, path
/// or place but which of the two. Nothing on macOS and Linux, which keep
/// their system title bar.
#[tauri::command]
pub async fn show_system_menu<R: Runtime>(
    window: WebviewWindow<R>,
    place: Place,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        let hwnd = window
            .hwnd()
            .map_err(|err| format!("couldn't find the window: {err}"))?
            .0 as isize;
        // On the main thread, which owns the window: from the event loop,
        // not from inside another message.
        window
            .run_on_main_thread(move || native::system_menu(hwnd, place))
            .map_err(|err| format!("couldn't open the window's menu: {err}"))?;
    }
    #[cfg(not(windows))]
    let _ = (window, place);
    Ok(())
}

/// Put Rust's Maximise button over the page's, on Windows 11, so that
/// Windows shows its snap layouts there (above). It tells the page how to
/// draw its button through the notices' channel (`Notice::Maximise`).
/// Call once, on the main thread, once the window and its webview are
/// made (window.rs).
#[cfg(windows)]
pub(crate) fn attach<R: Runtime>(window: &WebviewWindow<R>) {
    use std::sync::atomic::{AtomicU8, Ordering};
    use std::sync::{Arc, Mutex, PoisonError};

    use tauri::Manager;

    use crate::unsaved::{Notice, Notices};

    if !native::has_snap_layouts() {
        return;
    }
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let app = window.app_handle().clone();
    let latest = Arc::new(AtomicU8::new(Look::Rest as u8));
    let tell = move |look: Look| {
        latest.store(look as u8, Ordering::SeqCst);
        let app = app.clone();
        let latest = latest.clone();
        // Not from here: this is the main thread, inside a window
        // message, and the main thread may be sending a notice, holding
        // the notices' lock, when Windows hands it one. Each send says
        // what the button is by then, so the last one sent is right
        // whatever order they run in.
        tauri::async_runtime::spawn(async move {
            let notices = app.state::<Mutex<Notices>>();
            let notices = notices.lock().unwrap_or_else(PoisonError::into_inner);
            let look = Look::from_u8(latest.load(Ordering::SeqCst));
            notices.send(Notice::Maximise { look });
        });
    };
    let _ = native::attach(hwnd.0 as isize, Box::new(tell));
}

#[cfg(windows)]
mod native {
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{ClientToScreen, ScreenToClient};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT, TrackMouseEvent,
    };
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        CREATESTRUCTW, CreateWindowExW, DefWindowProcW, EnableMenuItem, GUI_INMENUMODE,
        GUI_SYSTEMMENUMODE, GUITHREADINFO, GWL_STYLE, GWLP_USERDATA, GetClientRect, GetCursorPos,
        GetGUIThreadInfo, GetParent, GetSystemMenu, GetWindowLongPtrW, HTMAXBUTTON, HTTRANSPARENT,
        HWND_TOP, IDC_ARROW, IsIconic, IsWindow, IsZoomed, LoadCursorW, MENU_ITEM_FLAGS,
        MF_BYCOMMAND, MF_ENABLED, MF_GRAYED, PostMessageW, RegisterClassExW, SC_CLOSE, SC_MAXIMIZE,
        SC_MINIMIZE, SC_MOVE, SC_RESTORE, SC_SIZE, SIZE_MINIMIZED, SM_CYFRAME, SWP_NOACTIVATE,
        SWP_NOOWNERZORDER, SetMenuDefaultItem, SetWindowLongPtrW, SetWindowPos, TPM_LEFTBUTTON,
        TPM_RETURNCMD, TPM_RIGHTBUTTON, TrackPopupMenu, WINDOW_EX_STYLE, WM_DPICHANGED,
        WM_NCCREATE, WM_NCDESTROY, WM_NCHITTEST, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN,
        WM_NCLBUTTONUP, WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WM_NCRBUTTONDOWN, WM_NCRBUTTONUP, WM_SIZE,
        WM_SYSCOMMAND, WNDCLASSEXW, WS_CHILD, WS_CLIPSIBLINGS, WS_MAXIMIZEBOX, WS_MINIMIZEBOX,
        WS_SIZEBOX, WS_VISIBLE,
    };
    use windows::core::{PCWSTR, w};

    use super::{Hit, Look, Place, Pointer, device, hit, maximise_area};

    /// The Maximise button's window class.
    const CLASS: PCWSTR = w!("AnotherMDMaximiseButton");
    /// Its window's name, which accessibility tools read.
    const NAME: PCWSTR = w!("Maximise");
    /// The main window's subclass that keeps the button in place: its id,
    /// one of the app's own (Tauri's is WM_USER + 1).
    const KEEP_IN_PLACE: usize = 0x414d_4d58;

    /// Whether Windows has snap layouts: Windows 11, build 22000 on.
    pub(super) fn has_snap_layouts() -> bool {
        windows_version::OsVersion::current().build >= 22000
    }

    /// The Maximise button's state, owned by its window: freed as it goes.
    struct Button {
        pointer: Pointer,
        /// Tells the page how to draw its button.
        tell: Box<dyn Fn(Look)>,
    }

    /// Put the Maximise button over the window `parent`'s client area, and
    /// keep it in place as the window changes size or scale. Returns the
    /// button's window, if it could be made.
    pub(super) fn attach(parent: isize, tell: Box<dyn Fn(Look)>) -> Option<HWND> {
        let parent = HWND(parent as _);
        // SAFETY: a window class and a child window of `parent`, which the
        // caller's thread owns; the button's state goes to the new window,
        // which frees it as it goes (`button_proc`, WM_NCDESTROY).
        unsafe {
            let instance = GetModuleHandleW(None).ok()?;
            let class = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                lpfnWndProc: Some(button_proc),
                hInstance: instance.into(),
                hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
                // No background: the window draws nothing, so the page's
                // button shows through it.
                lpszClassName: CLASS,
                ..Default::default()
            };
            // Fails harmlessly if the class is already registered.
            RegisterClassExW(&class);
            let state = Box::into_raw(Box::new(Button {
                pointer: Pointer::default(),
                tell,
            }));
            let Ok(button) = CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                CLASS,
                NAME,
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                0,
                0,
                0,
                0,
                Some(parent),
                None,
                Some(instance.into()),
                Some(state as *const core::ffi::c_void),
            ) else {
                drop(Box::from_raw(state));
                return None;
            };
            place(parent, button);
            // The main window's own state isn't touched: the subclass
            // holds only the button's handle.
            let _ = SetWindowSubclass(
                parent,
                Some(keep_in_place),
                KEEP_IN_PLACE,
                button.0 as usize,
            );
            Some(button)
        }
    }

    /// Put `button` over the page's Maximise button in `parent`, on top of
    /// the webview.
    ///
    /// # Safety
    /// On the thread that owns both windows.
    unsafe fn place(parent: HWND, button: HWND) {
        unsafe {
            let mut client = RECT::default();
            if GetClientRect(parent, &mut client).is_err() {
                return;
            }
            let area = maximise_area(client.right - client.left, GetDpiForWindow(parent));
            let _ = SetWindowPos(
                button,
                Some(HWND_TOP),
                area.left,
                area.top,
                area.width,
                area.height,
                SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            );
        }
    }

    /// The main window's messages: after a change of size or scale, the
    /// button goes where the page's now is.
    unsafe extern "system" fn keep_in_place(
        parent: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        id: usize,
        button: usize,
    ) -> LRESULT {
        unsafe {
            let result = DefSubclassProc(parent, message, wparam, lparam);
            let button = HWND(button as _);
            match message {
                WM_SIZE if wparam.0 != SIZE_MINIMIZED as usize => {
                    if IsWindow(Some(button)).as_bool() {
                        place(parent, button);
                    }
                }
                WM_DPICHANGED => {
                    if IsWindow(Some(button)).as_bool() {
                        place(parent, button);
                    }
                }
                WM_NCDESTROY => {
                    let _ = RemoveWindowSubclass(parent, Some(keep_in_place), id);
                }
                _ => {}
            }
            result
        }
    }

    /// The button's window's messages.
    unsafe extern "system" fn button_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        unsafe {
            if message == WM_NCCREATE {
                let create = &*(lparam.0 as *const CREATESTRUCTW);
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, create.lpCreateParams as isize);
                return DefWindowProcW(hwnd, message, wparam, lparam);
            }
            let state = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Button;
            if state.is_null() {
                return DefWindowProcW(hwnd, message, wparam, lparam);
            }
            let parent = GetParent(hwnd).unwrap_or_default();
            let on_button = wparam.0 == HTMAXBUTTON as usize;
            match message {
                WM_NCHITTEST => {
                    let mut point = point_of(lparam);
                    let _ = ScreenToClient(hwnd, &mut point);
                    let edge = GetSystemMetricsForDpi(SM_CYFRAME, GetDpiForWindow(hwnd));
                    return LRESULT(match hit(point.y, IsZoomed(parent).as_bool(), edge) {
                        // Passed to the window under it in this thread:
                        // Tauri's over the top edge, or tao's.
                        Hit::Edge => HTTRANSPARENT as isize,
                        Hit::Button => HTMAXBUTTON as isize,
                    });
                }
                WM_NCMOUSEMOVE if on_button => {
                    let button = &mut *state;
                    if button.pointer.moved() {
                        let mut track = TRACKMOUSEEVENT {
                            cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                            dwFlags: TME_LEAVE | TME_NONCLIENT,
                            hwndTrack: hwnd,
                            dwHoverTime: 0,
                        };
                        let _ = TrackMouseEvent(&mut track);
                        (button.tell)(button.pointer.look());
                    }
                    // On to Windows, which shows its snap layouts.
                    return DefWindowProcW(hwnd, message, wparam, lparam);
                }
                WM_NCMOUSELEAVE => {
                    let button = &mut *state;
                    button.pointer.left();
                    (button.tell)(button.pointer.look());
                    return LRESULT(0);
                }
                // Not to Windows, whose own handling would press a caption
                // button this window doesn't have. A double-click is two
                // clicks, as on Windows' own button.
                WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK if on_button => {
                    let button = &mut *state;
                    button.pointer.pressed();
                    (button.tell)(button.pointer.look());
                    return LRESULT(0);
                }
                WM_NCLBUTTONUP if on_button => {
                    let button = &mut *state;
                    let click = button.pointer.released();
                    (button.tell)(button.pointer.look());
                    if click {
                        // As Windows' own button does: the window's own
                        // command, which Windows then carries out.
                        let command = if IsZoomed(parent).as_bool() {
                            SC_RESTORE
                        } else {
                            SC_MAXIMIZE
                        };
                        let _ = PostMessageW(
                            Some(parent),
                            WM_SYSCOMMAND,
                            WPARAM(command as usize),
                            LPARAM(0),
                        );
                    }
                    return LRESULT(0);
                }
                WM_NCRBUTTONDOWN if on_button => return LRESULT(0),
                WM_NCRBUTTONUP if on_button => {
                    let at = point_of(lparam);
                    open_system_menu(parent, at);
                    return LRESULT(0);
                }
                WM_NCDESTROY => {
                    SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                    drop(Box::from_raw(state));
                }
                _ => {}
            }
            DefWindowProcW(hwnd, message, wparam, lparam)
        }
    }

    /// The screen point a mouse message's `lparam` gives.
    fn point_of(lparam: LPARAM) -> POINT {
        POINT {
            x: i32::from(lparam.0 as u16 as i16),
            y: i32::from((lparam.0 >> 16) as u16 as i16),
        }
    }

    /// Open the window `hwnd`'s system menu at `place` (`show_system_menu`).
    pub(super) fn system_menu(hwnd: isize, place: Place) {
        let hwnd = HWND(hwnd as _);
        // SAFETY: on the main thread, which owns the window.
        unsafe {
            if !IsWindow(Some(hwnd)).as_bool() {
                return;
            }
            let at = match place {
                Place::Pointer => {
                    let mut point = POINT::default();
                    if GetCursorPos(&mut point).is_err() {
                        return;
                    }
                    point
                }
                Place::Caption => {
                    let mut point = POINT {
                        x: 0,
                        y: device(super::BUTTON_HEIGHT, GetDpiForWindow(hwnd)),
                    };
                    let _ = ClientToScreen(hwnd, &mut point);
                    point
                }
            };
            open_system_menu(hwnd, at);
        }
    }

    /// Whether a menu is open on this thread already: the system's own, if
    /// WebView2 passed it Alt+Space as well.
    fn in_a_menu() -> bool {
        let mut info = GUITHREADINFO {
            cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        // SAFETY: `info` is a GUITHREADINFO with its size set.
        let known = unsafe { GetGUIThreadInfo(0, &mut info) }.is_ok();
        known && (info.flags & (GUI_INMENUMODE | GUI_SYSTEMMENUMODE)).0 != 0
    }

    /// Which of the system menu's items can run for a window in that state,
    /// as Windows decides for its own title bar.
    pub(super) fn menu_items(
        maximised: bool,
        minimised: bool,
        resizable: bool,
        minimisable: bool,
        maximisable: bool,
    ) -> [(u32, bool); 6] {
        let normal = !maximised && !minimised;
        [
            (SC_RESTORE, maximised || minimised),
            (SC_MOVE, normal),
            (SC_SIZE, normal && resizable),
            (SC_MINIMIZE, !minimised && minimisable),
            (SC_MAXIMIZE, !maximised && maximisable),
            (SC_CLOSE, true),
        ]
    }

    /// Show the window's system menu at the screen point `at`, and carry out
    /// what is chosen as Windows does: the window's own command.
    ///
    /// # Safety
    /// On the thread that owns `hwnd`.
    unsafe fn open_system_menu(hwnd: HWND, at: POINT) {
        unsafe {
            if in_a_menu() {
                return;
            }
            let menu = GetSystemMenu(hwnd, false);
            if menu.is_invalid() {
                return;
            }
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
            let items = menu_items(
                IsZoomed(hwnd).as_bool(),
                IsIconic(hwnd).as_bool(),
                style & WS_SIZEBOX.0 != 0,
                style & WS_MINIMIZEBOX.0 != 0,
                style & WS_MAXIMIZEBOX.0 != 0,
            );
            for (item, enabled) in items {
                let state: MENU_ITEM_FLAGS = if enabled { MF_ENABLED } else { MF_GRAYED };
                let _ = EnableMenuItem(menu, item, MF_BYCOMMAND | state);
            }
            let _ = SetMenuDefaultItem(menu, SC_CLOSE, 0);
            let chosen = TrackPopupMenu(
                menu,
                TPM_RETURNCMD | TPM_LEFTBUTTON | TPM_RIGHTBUTTON,
                at.x,
                at.y,
                None,
                hwnd,
                None,
            );
            if chosen.0 != 0 {
                // Posted, as the system menu's own choice is carried out
                // once its menu has gone.
                let _ = PostMessageW(
                    Some(hwnd),
                    WM_SYSCOMMAND,
                    WPARAM(chosen.0 as usize),
                    LPARAM(0),
                );
            }
        }
    }

    #[cfg(test)]
    mod tests {
        // Windows only, so these run in the Windows workflow (.github/
        // workflows/windows-rust.yml): real windows, made and sent
        // messages as Windows would send them. Each test makes its own
        // windows on its own thread, which owns them.

        use std::cell::RefCell;
        use std::rc::Rc;

        use windows::Win32::UI::WindowsAndMessaging::{
            DestroyWindow, DispatchMessageW, GetWindowRect, MSG, PM_REMOVE, PeekMessageW,
            SW_MAXIMIZE, SW_SHOWNORMAL, SWP_NOMOVE, SWP_NOZORDER, SendMessageW, ShowWindow,
            WM_CLOSE, WS_OVERLAPPEDWINDOW,
        };

        use super::*;

        thread_local! {
            /// The messages the test's main window was sent or posted that
            /// a test looks for.
            static SEEN: RefCell<Vec<(u32, usize)>> = const { RefCell::new(Vec::new()) };
        }

        /// A plain top-level window, as tao's is, that records
        /// WM_SYSCOMMAND and WM_CLOSE and, for WM_CLOSE, doesn't close:
        /// as Tauri stops a close request (unsaved.rs).
        unsafe extern "system" fn main_proc(
            hwnd: HWND,
            message: u32,
            wparam: WPARAM,
            lparam: LPARAM,
        ) -> LRESULT {
            unsafe {
                if message == WM_SYSCOMMAND || message == WM_CLOSE {
                    SEEN.with(|seen| seen.borrow_mut().push((message, wparam.0 & 0xfff0)));
                }
                if message == WM_CLOSE {
                    return LRESULT(0);
                }
                DefWindowProcW(hwnd, message, wparam, lparam)
            }
        }

        fn main_window(width: i32, height: i32) -> HWND {
            unsafe {
                let instance = GetModuleHandleW(None).unwrap();
                let class = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    lpfnWndProc: Some(main_proc),
                    hInstance: instance.into(),
                    lpszClassName: w!("AnotherMDTestMain"),
                    ..Default::default()
                };
                RegisterClassExW(&class);
                let hwnd = CreateWindowExW(
                    WINDOW_EX_STYLE::default(),
                    w!("AnotherMDTestMain"),
                    w!("test"),
                    WS_OVERLAPPEDWINDOW,
                    0,
                    0,
                    width,
                    height,
                    None,
                    None,
                    Some(instance.into()),
                    None,
                )
                .unwrap();
                let _ = ShowWindow(hwnd, SW_SHOWNORMAL);
                hwnd
            }
        }

        /// Run the messages waiting for this thread's windows.
        fn pump() {
            unsafe {
                let mut message = MSG::default();
                while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                    DispatchMessageW(&message);
                }
            }
        }

        fn child_rect(parent: HWND, child: HWND) -> RECT {
            unsafe {
                let mut rect = RECT::default();
                GetWindowRect(child, &mut rect).unwrap();
                let mut top_left = POINT {
                    x: rect.left,
                    y: rect.top,
                };
                let _ = ScreenToClient(parent, &mut top_left);
                RECT {
                    left: top_left.x,
                    top: top_left.y,
                    right: top_left.x + rect.right - rect.left,
                    bottom: top_left.y + rect.bottom - rect.top,
                }
            }
        }

        fn lparam_at(hwnd: HWND, x: i32, y: i32) -> LPARAM {
            let mut point = POINT { x, y };
            unsafe {
                let _ = ClientToScreen(hwnd, &mut point);
            }
            LPARAM(((point.y as u16 as isize) << 16) | point.x as u16 as isize)
        }

        fn attached(width: i32, height: i32) -> (HWND, HWND, Rc<RefCell<Vec<Look>>>) {
            SEEN.with(|seen| seen.borrow_mut().clear());
            let parent = main_window(width, height);
            let looks = Rc::new(RefCell::new(Vec::new()));
            let told = looks.clone();
            let button = attach(
                parent.0 as isize,
                Box::new(move |look| told.borrow_mut().push(look)),
            )
            .expect("the button's window");
            (parent, button, looks)
        }

        #[test]
        fn the_button_covers_the_pages_maximise_button_and_follows_the_window() {
            let (parent, button, _) = attached(800, 600);
            let dpi = unsafe { GetDpiForWindow(parent) };
            let mut client = RECT::default();
            unsafe { GetClientRect(parent, &mut client).unwrap() };
            let area = maximise_area(client.right, dpi);
            let rect = child_rect(parent, button);
            assert_eq!(
                (
                    rect.left,
                    rect.top,
                    rect.right - rect.left,
                    rect.bottom - rect.top
                ),
                (area.left, area.top, area.width, area.height)
            );
            // Wider: it moves with the right edge.
            unsafe {
                SetWindowPos(parent, None, 0, 0, 1000, 600, SWP_NOMOVE | SWP_NOZORDER).unwrap();
                GetClientRect(parent, &mut client).unwrap();
            }
            pump();
            assert_eq!(
                child_rect(parent, button).left,
                maximise_area(client.right, dpi).left
            );
            // Maximised: still second from the right, at the top.
            unsafe {
                let _ = ShowWindow(parent, SW_MAXIMIZE);
                GetClientRect(parent, &mut client).unwrap();
            }
            pump();
            let rect = child_rect(parent, button);
            assert_eq!(rect.left, maximise_area(client.right, dpi).left);
            assert_eq!(rect.top, 0);
            unsafe { DestroyWindow(parent).unwrap() };
        }

        #[test]
        fn it_answers_as_windows_maximise_button_but_at_the_top_edge() {
            let (parent, button, _) = attached(800, 600);
            let dpi = unsafe { GetDpiForWindow(parent) };
            let edge = unsafe { GetSystemMetricsForDpi(SM_CYFRAME, dpi) };
            let area = maximise_area(
                {
                    let mut client = RECT::default();
                    unsafe { GetClientRect(parent, &mut client).unwrap() };
                    client.right
                },
                dpi,
            );
            let x = area.left + area.width / 2;
            let test = |y| unsafe {
                SendMessageW(button, WM_NCHITTEST, None, Some(lparam_at(parent, x, y))).0
            };
            assert_eq!(test(area.height / 2), HTMAXBUTTON as isize);
            // The top edge resizes the window, unless it's maximised.
            assert_eq!(test(edge), HTTRANSPARENT as isize);
            unsafe {
                let _ = ShowWindow(parent, SW_MAXIMIZE);
            }
            pump();
            let area = maximise_area(
                {
                    let mut client = RECT::default();
                    unsafe { GetClientRect(parent, &mut client).unwrap() };
                    client.right
                },
                dpi,
            );
            let x = area.left + area.width / 2;
            let test = |y| unsafe {
                SendMessageW(button, WM_NCHITTEST, None, Some(lparam_at(parent, x, y))).0
            };
            assert_eq!(test(0), HTMAXBUTTON as isize);
            unsafe { DestroyWindow(parent).unwrap() };
        }

        #[test]
        fn a_click_maximises_and_restores_as_windows_button_does_and_the_page_is_told() {
            let (parent, button, looks) = attached(800, 600);
            let hit = WPARAM(HTMAXBUTTON as usize);
            let send = |message| unsafe {
                SendMessageW(button, message, Some(hit), Some(LPARAM(0)));
            };
            send(WM_NCMOUSEMOVE);
            send(WM_NCLBUTTONDOWN);
            send(WM_NCLBUTTONUP);
            pump();
            // Then at rest, if Windows says at once that the pointer, which
            // isn't really there, has left.
            assert_eq!(
                looks.borrow()[..3],
                [Look::Hover, Look::Pressed, Look::Hover]
            );
            assert!(unsafe { IsZoomed(parent).as_bool() });
            send(WM_NCLBUTTONDOWN);
            send(WM_NCLBUTTONUP);
            pump();
            assert!(!unsafe { IsZoomed(parent).as_bool() });
            let commands: Vec<usize> = SEEN.with(|seen| {
                seen.borrow()
                    .iter()
                    .filter(|(message, _)| *message == WM_SYSCOMMAND)
                    .map(|(_, command)| *command)
                    .collect()
            });
            assert_eq!(commands, [SC_MAXIMIZE as usize, SC_RESTORE as usize]);
            // The pointer leaving: at rest, and a press there is given up.
            send(WM_NCLBUTTONDOWN);
            send(WM_NCMOUSELEAVE);
            send(WM_NCLBUTTONUP);
            pump();
            assert_eq!(looks.borrow().last(), Some(&Look::Rest));
            assert!(!unsafe { IsZoomed(parent).as_bool() });
            unsafe { DestroyWindow(parent).unwrap() };
        }

        #[test]
        fn the_system_menus_close_is_a_close_request_as_the_x_and_alt_f4_are() {
            // What the menu posts for its Close: the window's own SC_CLOSE,
            // which Windows turns into WM_CLOSE, the message tao reports as
            // CloseRequested, which Rust stops and asks about (unsaved.rs).
            // The window isn't destroyed.
            let (parent, _button, _) = attached(800, 600);
            unsafe {
                PostMessageW(
                    Some(parent),
                    WM_SYSCOMMAND,
                    WPARAM(SC_CLOSE as usize),
                    LPARAM(0),
                )
                .unwrap();
            }
            pump();
            let seen = SEEN.with(|seen| seen.borrow().clone());
            assert!(seen.contains(&(WM_SYSCOMMAND, SC_CLOSE as usize)));
            assert!(seen.contains(&(WM_CLOSE, 0)));
            assert!(unsafe { IsWindow(Some(parent)).as_bool() });
            unsafe { DestroyWindow(parent).unwrap() };
        }

        #[test]
        fn the_system_menu_offers_what_windows_offers_for_the_windows_state() {
            let enabled = |items: [(u32, bool); 6]| -> Vec<u32> {
                items
                    .iter()
                    .filter(|(_, on)| *on)
                    .map(|(item, _)| *item)
                    .collect()
            };
            assert_eq!(
                enabled(menu_items(false, false, true, true, true)),
                [SC_MOVE, SC_SIZE, SC_MINIMIZE, SC_MAXIMIZE, SC_CLOSE]
            );
            assert_eq!(
                enabled(menu_items(true, false, true, true, true)),
                [SC_RESTORE, SC_MINIMIZE, SC_CLOSE]
            );
            assert_eq!(
                enabled(menu_items(false, true, true, true, true)),
                [SC_RESTORE, SC_MAXIMIZE, SC_CLOSE]
            );
        }

        #[test]
        fn the_buttons_window_goes_with_the_main_window() {
            let (parent, button, _) = attached(800, 600);
            unsafe { DestroyWindow(parent).unwrap() };
            assert!(!unsafe { IsWindow(Some(button)).as_bool() });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_maximise_button_is_second_from_the_right_at_every_scale() {
        // 100%: 46 by 32, ending 46 from the right edge.
        assert_eq!(
            maximise_area(1100, 96),
            Area {
                left: 1100 - 92,
                top: 0,
                width: 46,
                height: 32
            }
        );
        // 150% and 200%: device pixels.
        assert_eq!(
            maximise_area(1650, 144),
            Area {
                left: 1650 - 138,
                top: 0,
                width: 69,
                height: 48
            }
        );
        assert_eq!(maximise_area(1600, 192).width, 92);
        // 125%: 57.5 device pixels a button, rounded on each edge, so the
        // two buttons together are 115.
        let area = maximise_area(1000, 120);
        assert_eq!((area.left, area.width, area.height), (1000 - 115, 57, 40));
        // Too narrow for the buttons: nothing negative.
        assert!(maximise_area(10, 96).width >= 0);
    }

    #[test]
    fn the_top_edge_resizes_unless_the_window_is_maximised() {
        assert_eq!(hit(0, false, 4), Hit::Edge);
        assert_eq!(hit(4, false, 4), Hit::Edge);
        assert_eq!(hit(5, false, 4), Hit::Button);
        assert_eq!(hit(0, true, 4), Hit::Button);
    }

    #[test]
    fn the_button_is_drawn_as_the_pointer_has_it() {
        let mut pointer = Pointer::default();
        assert_eq!(pointer.look(), Look::Rest);
        // Coming over it: Windows is to say when it leaves.
        assert!(pointer.moved());
        assert!(!pointer.moved());
        assert_eq!(pointer.look(), Look::Hover);
        pointer.pressed();
        assert_eq!(pointer.look(), Look::Pressed);
        assert!(pointer.released());
        assert_eq!(pointer.look(), Look::Hover);
        // A release with no press there first isn't a click.
        assert!(!pointer.released());
        // Leaving gives up a press.
        pointer.pressed();
        pointer.left();
        assert_eq!(pointer.look(), Look::Rest);
        assert!(!pointer.released());
    }

    #[test]
    fn the_page_is_told_the_look_as_a_word() {
        assert_eq!(serde_json::to_value(Look::Rest).unwrap(), "rest");
        assert_eq!(serde_json::to_value(Look::Hover).unwrap(), "hover");
        assert_eq!(serde_json::to_value(Look::Pressed).unwrap(), "pressed");
        for look in [Look::Rest, Look::Hover, Look::Pressed] {
            assert_eq!(Look::from_u8(look as u8), look);
        }
        // And where to open the system menu.
        assert_eq!(
            serde_json::from_str::<Place>("\"pointer\"").unwrap(),
            Place::Pointer
        );
        assert_eq!(
            serde_json::from_str::<Place>("\"caption\"").unwrap(),
            Place::Caption
        );
        assert!(serde_json::from_str::<Place>("\"elsewhere\"").is_err());
    }

    #[test]
    fn device_pixels_round_to_the_nearest() {
        assert_eq!(device(46, 96), 46);
        assert_eq!(device(46, 120), 58);
        assert_eq!(device(92, 120), 115);
        assert_eq!(device(32, 168), 56);
    }
}
