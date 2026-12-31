//! Small windows that open over any app: made ahead of time, hidden, and shown at
//! once. On macOS a panel that takes the keyboard without activating Badami.

use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

pub struct Spec {
    pub label: &'static str,
    pub title: &'static str,
    pub page: &'static str,
    pub size: (f64, f64),
    /// It gets a place where it can grow to this height without moving
    pub room: f64,
    /// Only on macOS
    pub corner_radius: f64,
}

/// The left and top edge in an area of the screen: in the middle, and above it
fn place(area: (f64, f64), size: (f64, f64), room: f64) -> (f64, f64) {
    let top = ((area.1 - room) * 0.4).min(area.1 - size.1).max(0.0);
    (((area.0 - size.0) / 2.0).round(), top.round())
}

/// Never larger than the screen, whatever a page asks for
fn fit(area: (f64, f64), size: (f64, f64)) -> (f64, f64) {
    (size.0.min(area.0).max(1.0), size.1.min(area.1).max(1.0))
}

/// Make the hidden window. Does nothing when it is there already.
/// `on_blur` runs when another window takes the keyboard.
pub fn make(app: &AppHandle, spec: &'static Spec, on_blur: fn(&AppHandle)) -> Result<(), String> {
    if app.get_webview_window(spec.label).is_some() {
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, spec.label, WebviewUrl::App(spec.page.into()))
        .title(spec.title)
        .inner_size(spec.size.0, spec.size.1)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        // It is hidden nearly always, and has to answer at once
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .build()
        .map_err(|e| e.to_string())?;

    let handle = app.clone();
    #[cfg(target_os = "macos")]
    app.run_on_main_thread(move || {
        let prepared = window
            .ns_window()
            .map_err(|e| e.to_string())
            .and_then(|ns_window| macos::prepare(ns_window, spec, move || on_blur(&handle)));
        if let Err(e) = prepared {
            eprintln!("[{}] couldn't make the panel: {e}", spec.label);
        }
    })
    .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Focused(false) => on_blur(&handle),
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            on_blur(&handle);
        }
        _ => {}
    });
    Ok(())
}

#[cfg(target_os = "macos")]
pub use macos::{has_keyboard, hide, hold, resize, show, take_keyboard};
#[cfg(not(target_os = "macos"))]
pub use others::{has_keyboard, hide, hold, resize, show, take_keyboard};

#[cfg(not(target_os = "macos"))]
mod others {
    use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

    use super::Spec;

    fn area(screen: &Monitor) -> (f64, f64) {
        let size = screen.work_area().size;
        (f64::from(size.width), f64::from(size.height))
    }

    fn move_to(window: &WebviewWindow, screen: &Monitor, size: (f64, f64), room: f64) {
        let (left, top) = super::place(area(screen), size, room * screen.scale_factor());
        let origin = screen.work_area().position;
        let _ = window.set_position(PhysicalPosition::new(
            f64::from(origin.x) + left,
            f64::from(origin.y) + top,
        ));
    }

    /// Show it on the screen with the pointer.
    pub fn show(app: &AppHandle, spec: &Spec) -> bool {
        let Some(window) = app.get_webview_window(spec.label) else { return false };
        let screen = app
            .cursor_position()
            .ok()
            .and_then(|mouse| app.monitor_from_point(mouse.x, mouse.y).ok().flatten())
            .or_else(|| app.primary_monitor().ok().flatten());
        if let (Some(screen), Ok(size)) = (screen, window.outer_size()) {
            let size = (f64::from(size.width), f64::from(size.height));
            move_to(&window, &screen, size, spec.room);
        }
        window.show().and_then(|()| window.set_focus()).is_ok()
    }

    /// Change the size. The top edge and the middle stay in place.
    pub fn resize(app: &AppHandle, spec: &Spec, size: (f64, f64)) {
        let Some(window) = app.get_webview_window(spec.label) else { return };
        let screen = window.current_monitor().ok().flatten();
        let Some(screen) = screen.or_else(|| app.primary_monitor().ok().flatten()) else { return };
        let scale = screen.scale_factor();
        let size = super::fit(area(&screen), (size.0 * scale, size.1 * scale));
        let pixels = PhysicalSize::new(size.0.round() as u32, size.1.round() as u32);
        // GTK ignores a new size while the window can't be resized. With both
        // limits the user still can't.
        #[cfg(target_os = "linux")]
        {
            let _ = window.set_resizable(true);
            let _ = window.set_min_size(Some(pixels));
            let _ = window.set_max_size(Some(pixels));
        }
        let _ = window.set_size(pixels);
        move_to(&window, &screen, size, spec.room);
    }

    pub fn hide(app: &AppHandle, label: &str) {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.hide();
        }
    }

    /// Call it before and after a dialog of the system. It gets the keyboard back.
    pub fn hold(app: &AppHandle, label: &str, on: bool) {
        if !on {
            take_keyboard(app, label);
        }
    }

    pub fn take_keyboard(app: &AppHandle, label: &str) {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.set_focus();
        }
    }

    pub fn has_keyboard(app: &AppHandle, label: &str) -> bool {
        app.get_webview_window(label).is_some_and(|window| window.is_focused().unwrap_or(false))
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{define_class, msg_send, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{
        NSBackingStoreType, NSColor, NSEvent, NSPanel, NSScreen, NSView, NSWindow,
        NSWindowAnimationBehavior, NSWindowCollectionBehavior, NSWindowDidResignKeyNotification,
        NSWindowStyleMask,
    };
    use objc2_foundation::{
        NSNotification, NSNotificationCenter, NSPoint, NSRect, NSSize, NSString,
    };
    use tauri::AppHandle;

    use super::Spec;

    define_class!(
        // SAFETY: NSPanel has no subclassing requirements, and there is no Drop.
        #[unsafe(super(NSPanel))]
        #[thread_kind = MainThreadOnly]
        #[name = "BadamiPanel"]
        struct Panel;

        impl Panel {
            // A window without a title bar refuses the keyboard otherwise
            #[unsafe(method(canBecomeKeyWindow))]
            fn can_become_key(&self) -> bool {
                true
            }

            #[unsafe(method(canBecomeMainWindow))]
            fn can_become_main(&self) -> bool {
                false
            }
        }
    );

    #[derive(Clone)]
    struct Parts {
        panel: Retained<Panel>,
        /// The window of Tauri, empty and invisible. Dialogs attach to it.
        host: Retained<NSWindow>,
    }

    thread_local! {
        static PANELS: RefCell<HashMap<&'static str, Parts>> = RefCell::default();
    }

    fn parts(label: &str) -> Option<Parts> {
        PANELS.with_borrow(|panels| panels.get(label).cloned())
    }

    /// Above other windows and the Dock, below input method windows
    const STATUS_WINDOW_LEVEL: isize = 25;

    /// Move the content of a hidden window into a panel. Only a window that is made
    /// as a non-activating panel leaves the other app in front, and Tauri can't make
    /// one. Main thread only.
    pub fn prepare(
        ns_window: *mut c_void,
        spec: &Spec,
        on_blur: impl Fn() + 'static,
    ) -> Result<(), String> {
        let mtm = MainThreadMarker::new().ok_or("Not on the main thread")?;
        // SAFETY: Tauri hands out its living NSWindow
        let host = unsafe { Retained::retain(ns_window.cast::<NSWindow>()) }.ok_or("No window")?;
        let content = host.contentView().ok_or("The window has no content")?;
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), content.frame().size);

        let panel: Retained<Panel> = unsafe {
            msg_send![
                Panel::alloc(mtm),
                initWithContentRect: frame,
                styleMask: NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
                backing: NSBackingStoreType::Buffered,
                defer: false,
            ]
        };
        unsafe { panel.setReleasedWhenClosed(false) };
        panel.setTitle(&NSString::from_str(spec.title));
        panel.setContentView(Some(&content));
        // The window is left without content, and tao ends the app when it looks for
        // that, such as after the scale of the screen changed
        host.setContentView(Some(&NSView::new(mtm)));
        // macOS shows this window when a dialog attaches to it, and gives the
        // dialog its level: otherwise an empty box, and the dialog below the panel
        host.setAlphaValue(0.0);
        host.setIgnoresMouseEvents(true);
        panel.setHidesOnDeactivate(false);
        for window in [&*host, &**panel] {
            window.setLevel(STATUS_WINDOW_LEVEL);
            window.setCollectionBehavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::FullScreenAuxiliary
                    | NSWindowCollectionBehavior::Transient
                    | NSWindowCollectionBehavior::IgnoresCycle,
            );
        }
        panel.setAnimationBehavior(NSWindowAnimationBehavior::None);
        panel.setOpaque(false);
        panel.setBackgroundColor(Some(&NSColor::clearColor()));
        panel.setHasShadow(true);
        content.setWantsLayer(true);
        unsafe {
            let layer: Option<Retained<AnyObject>> = msg_send![&*content, layer];
            if let Some(layer) = layer {
                let _: () = msg_send![&*layer, setCornerRadius: spec.corner_radius];
                let _: () = msg_send![&*layer, setMasksToBounds: true];
            }
        }

        let block = RcBlock::new(move |_: NonNull<NSNotification>| on_blur());
        unsafe {
            // The panel lives as long as the app, so the observer is never removed
            NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                Some(NSWindowDidResignKeyNotification),
                Some(&panel),
                None,
                &block,
            );
        }
        PANELS.with_borrow_mut(|panels| panels.insert(spec.label, Parts { panel, host }));
        Ok(())
    }

    fn frame_on(screen: &NSScreen, size: (f64, f64), room: f64) -> NSRect {
        let area = screen.visibleFrame();
        let area_size = (area.size.width, area.size.height);
        let (width, height) = super::fit(area_size, size);
        let (left, top) = super::place(area_size, (width, height), room);
        NSRect::new(
            NSPoint::new(
                (area.origin.x + left).round(),
                (area.origin.y + area.size.height - height - top).round(),
            ),
            NSSize::new(width, height),
        )
    }

    /// Show the panel on the screen with the pointer. Main thread only.
    pub fn show(app: &AppHandle, spec: &Spec) -> bool {
        let (Some(Parts { panel, .. }), Some(mtm)) = (parts(spec.label), MainThreadMarker::new())
        else {
            return false;
        };
        let mouse = NSEvent::mouseLocation();
        let holds_mouse = |screen: &Retained<NSScreen>| {
            let NSRect { origin, size } = screen.frame();
            (origin.x..=origin.x + size.width).contains(&mouse.x)
                && (origin.y..=origin.y + size.height).contains(&mouse.y)
        };
        let screen =
            NSScreen::screens(mtm).iter().find(holds_mouse).or_else(|| NSScreen::mainScreen(mtm));
        if let Some(screen) = screen {
            let size = panel.frame().size;
            let frame = frame_on(&screen, (size.width, size.height), spec.room);
            panel.setFrame_display(frame, false);
        }
        panel.makeKeyAndOrderFront(None);
        take_keyboard(app, spec.label);
        true
    }

    /// Change the size. The top edge and the middle stay in place. Main thread only.
    pub fn resize(_app: &AppHandle, spec: &Spec, size: (f64, f64)) {
        let (Some(Parts { panel, .. }), Some(mtm)) = (parts(spec.label), MainThreadMarker::new())
        else {
            return;
        };
        if let Some(screen) = panel.screen().or_else(|| NSScreen::mainScreen(mtm)) {
            panel.setFrame_display(frame_on(&screen, size, spec.room), true);
            panel.invalidateShadow();
        }
    }

    /// Call it before and after a dialog of the system. It appears over the panel,
    /// and the panel gets the keyboard back. Main thread only.
    pub fn hold(app: &AppHandle, label: &str, on: bool) {
        let Some(Parts { panel, host }) = parts(label) else { return };
        if on {
            host.setFrame_display(panel.frame(), false);
        } else {
            host.orderOut(None);
            take_keyboard(app, label);
        }
    }

    /// Give the keyboard to the page, such as after a Touch ID question. Main thread only.
    pub fn take_keyboard(_app: &AppHandle, label: &str) {
        let Some(Parts { panel, .. }) = parts(label) else { return };
        panel.makeKeyWindow();
        let page: Option<Retained<NSView>> =
            panel.contentView().and_then(|content| content.subviews().firstObject());
        panel.makeFirstResponder(page.as_deref().map(|view| &**view));
    }

    /// Main thread only.
    pub fn has_keyboard(_app: &AppHandle, label: &str) -> bool {
        parts(label).is_some_and(|parts| parts.panel.isKeyWindow())
    }

    /// Main thread only.
    pub fn hide(_app: &AppHandle, label: &str) {
        let Some(Parts { panel, host }) = parts(label) else { return };
        // A dialog that ends brings the panel back, so this comes first
        if let Some(dialog) = host.attachedSheet() {
            host.endSheet(&dialog);
        }
        host.orderOut(None);
        panel.orderOut(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn growing_keeps_the_top_edge_and_the_middle() {
        let area = (1440.0, 800.0);
        let (left, top) = place(area, (620.0, 150.0), 534.0);
        assert_eq!((left, top), (410.0, 106.0));
        assert_eq!(place(area, (620.0, 534.0), 534.0), (left, top));
        let (wide_left, wide_top) = place(area, (820.0, 640.0), 534.0);
        assert_eq!((wide_left + 410.0, wide_top), (left + 310.0, top));
    }

    #[test]
    fn it_never_leaves_a_small_screen() {
        let area = (800.0, 560.0);
        assert_eq!(place(area, (620.0, 150.0), 534.0).1, 10.0);
        assert_eq!(place(area, (620.0, 555.0), 534.0).1, 5.0);
        let size = fit(area, (820.0, 640.0));
        assert_eq!(size, area);
        assert_eq!(place(area, size, 534.0), (0.0, 0.0));
        assert_eq!(fit(area, (-5.0, 0.0)), (1.0, 1.0));
    }
}
