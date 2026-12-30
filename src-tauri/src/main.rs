// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // A browser starts Badami too, to talk to the extension
    if !badami_lib::run_as_browser_host() {
        badami_lib::run()
    }
}
