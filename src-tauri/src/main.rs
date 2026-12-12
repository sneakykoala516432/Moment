// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "windows")]
unsafe extern "system" {
    fn FreeConsole() -> i32;
}

fn main() {
    #[cfg(target_os = "windows")]
    if std::env::args().any(|a| a == "--autostart") {
        unsafe {
            FreeConsole();
        }
    }
    moment_lib::run()
}
