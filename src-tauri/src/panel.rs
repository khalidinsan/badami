//! Small windows that open over any app: made ahead of time, hidden, and shown at
//! once. On macOS a panel that takes the keyboard without activating Badami.

use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

pub struct Spec {
    pub label: &'static str,
    pub title: &'static str,
    pub page: &'static str,
    pub size: (f64, f64),
    /// Only on macOS
    pub corner_radius: f64,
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

/// Show it on the screen with the pointer. Main thread only.
#[cfg(target_os = "macos")]
pub fn show(_app: &AppHandle, label: &str) -> bool {
    macos::show(label)
}

#[cfg(not(target_os = "macos"))]
pub fn show(app: &AppHandle, label: &str) -> bool {
    let Some(window) = app.get_webview_window(label) else { return false };
    let screen = app
        .cursor_position()
        .ok()
        .and_then(|mouse| app.monitor_from_point(mouse.x, mouse.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    if let (Some(screen), Ok(size)) = (screen, window.outer_size()) {
        let (width, height) = (f64::from(size.width), f64::from(size.height));
        let area = (screen.position(), screen.size());
        let _ = window.set_position(tauri::PhysicalPosition::new(
            f64::from(area.0.x) + (f64::from(area.1.width) - width) / 2.0,
            f64::from(area.0.y) + ((f64::from(area.1.height) - height) * 0.4).max(0.0),
        ));
    }
    window.show().and_then(|()| window.set_focus()).is_ok()
}

/// Main thread only.
#[cfg(target_os = "macos")]
pub fn hide(_app: &AppHandle, label: &str) {
    macos::hide(label);
}

#[cfg(not(target_os = "macos"))]
pub fn hide(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.hide();
    }
}

/// Give the keyboard to the page, such as after a Touch ID question. Main thread only.
#[cfg(target_os = "macos")]
pub use macos::take_keyboard;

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
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSPoint, NSRect, NSString};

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

    thread_local! {
        static PANELS: RefCell<HashMap<&'static str, Retained<Panel>>> = RefCell::default();
    }

    fn panel(label: &str) -> Option<Retained<Panel>> {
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
        let host = unsafe { ns_window.cast::<NSWindow>().as_ref() }.ok_or("No window")?;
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
        panel.setLevel(STATUS_WINDOW_LEVEL);
        panel.setHidesOnDeactivate(false);
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Transient
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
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
        PANELS.with_borrow_mut(|panels| panels.insert(spec.label, panel));
        Ok(())
    }

    /// Show the panel on the screen with the pointer. Main thread only.
    pub fn show(label: &str) -> bool {
        let (Some(panel), Some(mtm)) = (panel(label), MainThreadMarker::new()) else { return false };
        let mouse = NSEvent::mouseLocation();
        let holds_mouse = |screen: &Retained<NSScreen>| {
            let NSRect { origin, size } = screen.frame();
            (origin.x..=origin.x + size.width).contains(&mouse.x)
                && (origin.y..=origin.y + size.height).contains(&mouse.y)
        };
        let screen =
            NSScreen::screens(mtm).iter().find(holds_mouse).or_else(|| NSScreen::mainScreen(mtm));
        if let Some(screen) = screen {
            let area = screen.visibleFrame();
            let size = panel.frame().size;
            let gap = ((area.size.height - size.height) * 0.4).max(0.0);
            panel.setFrameOrigin(NSPoint::new(
                (area.origin.x + (area.size.width - size.width) / 2.0).round(),
                (area.origin.y + area.size.height - size.height - gap).round(),
            ));
        }
        panel.makeKeyAndOrderFront(None);
        take_keyboard(label);
        true
    }

    /// Give the keyboard to the page, such as after a Touch ID question.
    pub fn take_keyboard(label: &str) {
        let Some(panel) = panel(label) else { return };
        panel.makeKeyWindow();
        let page: Option<Retained<NSView>> =
            panel.contentView().and_then(|content| content.subviews().firstObject());
        panel.makeFirstResponder(page.as_deref().map(|view| &**view));
    }

    /// Main thread only.
    pub fn hide(label: &str) {
        if let Some(panel) = panel(label) {
            panel.orderOut(None);
        }
    }
}
