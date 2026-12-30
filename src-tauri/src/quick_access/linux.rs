//! Linux: copy only. Wayland has no way to type into another app, and on X11 any
//! app could read along.

use super::typing::{Keyboard, Stop};

pub const CAN_TYPE: bool = false;

#[derive(Clone)]
#[allow(dead_code)] // The same fields as elsewhere
pub struct FrontApp {
    pub pid: i32,
    pub name: String,
    pub bundle_id: Option<String>,
    pub is_self: bool,
    pub window: isize,
}

pub fn front_app() -> Option<FrontApp> {
    None
}

pub fn has_permission() -> bool {
    false
}

pub fn request_permission() -> Result<(), String> {
    Err("Badami can't type into other apps on Linux.".to_string())
}

pub fn wait_for_released_keys() -> Result<(), Stop> {
    Ok(())
}

pub struct Typist;

impl Typist {
    pub fn new(_app: &FrontApp) -> Result<Self, Stop> {
        Err(Stop::Failed)
    }
}

impl Keyboard for Typist {
    fn check(&mut self) -> Result<(), Stop> {
        Err(Stop::Failed)
    }
    fn character(&mut self, _units: &[u16]) -> Result<(), Stop> {
        Err(Stop::Failed)
    }
    fn tab(&mut self) -> Result<(), Stop> {
        Err(Stop::Failed)
    }
    fn rest(&mut self, _after_tab: bool) {}
}
