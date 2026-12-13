use crate::config::load_config;
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder,
};

static OVERLAY_SEQ: AtomicU64 = AtomicU64::new(0);
static LATEST_TOAST: Mutex<Option<OverlayToastPayload>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize)]
pub struct OverlayToastPayload {
    pub seq: u64,
    pub title: String,
    pub detail: Option<String>,
    pub variant: String,
    pub preview_path: Option<String>,
}

const OVERLAY_W: f64 = 420.0;
const OVERLAY_H: f64 = 112.0;
const OVERLAY_PREVIEW_H: f64 = 260.0;
const OVERLAY_MARGIN: f64 = 20.0;

fn build_overlay_window(app_main: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(existing) = app_main.get_webview_window("overlay") {
        return Some(existing);
    }
    let mut builder = WebviewWindowBuilder::new(
        app_main,
        "overlay",
        WebviewUrl::App("index.html?overlay=1".into()),
    )
    .title("Moment Notification")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .focused(false)
    .visible(false)
    .inner_size(OVERLAY_W, OVERLAY_H);

    if let Ok(Some(mon)) = app_main.primary_monitor() {
        let scale = mon.scale_factor();
        let pos = mon.position();
        let size = mon.size();
        let logical_right = (pos.x as f64 + size.width as f64) / scale;
        let logical_top = (pos.y as f64) / scale;
        builder = builder.position(
            logical_right - OVERLAY_W - OVERLAY_MARGIN,
            logical_top + OVERLAY_MARGIN,
        );
    }

    match builder.build() {
        Ok(w) => {
            let _ = w.set_shadow(false);
            let _ = w.set_ignore_cursor_events(true);
            Some(w)
        }
        Err(_) => None,
    }
}

/// Pre-create the hidden overlay webview so the first notification appears with zero startup delay,
/// then suspend it while idle to keep RAM minimal.
pub fn prewarm_overlay(app: &AppHandle) {
    let app_main = app.clone();
    let _ = app.run_on_main_thread(move || {
        let _ = build_overlay_window(&app_main);
    });
    let app_idle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(2000));
        if OVERLAY_SEQ.load(Ordering::SeqCst) == 0 {
            let app_m = app_idle.clone();
            let _ = app_idle.run_on_main_thread(move || {
                if let Some(w) = app_m.get_webview_window("overlay") {
                    if !w.is_visible().unwrap_or(false) {
                        crate::suspend_webview(&w);
                    }
                }
            });
        }
    });
}

fn is_notification_allowed(
    filters: &crate::config::NotificationFilters,
    title: &str,
    variant: &str,
) -> bool {
    let lower = title.to_ascii_lowercase();
    if variant == "error" || lower.contains("failed") || lower.contains("disabled") {
        return filters.errors;
    }
    if lower.contains("screenshot") {
        return filters.screenshot;
    }
    if lower.starts_with("copied ") {
        return filters.color_picker;
    }
    if lower.contains("moment started") {
        return filters.startup;
    }
    if lower.contains("recording") {
        return filters.recording;
    }
    if lower.contains("replay") || lower.contains("saving replay") {
        return filters.clip_saved;
    }
    if lower.contains("clipping") {
        return filters.clipping_status;
    }
    true
}

pub fn show_screen_notification(app: &AppHandle, title: &str, detail: Option<&str>, variant: &str) {
    show_screen_notification_with_preview(app, title, detail, variant, None);
}

pub fn show_screen_notification_with_preview(
    app: &AppHandle,
    title: &str,
    detail: Option<&str>,
    variant: &str,
    preview_path: Option<&str>,
) {
    let cfg = load_config();
    if !cfg.notifications_enabled {
        return;
    }
    if !is_notification_allowed(&cfg.notification_filters, title, variant) {
        return;
    }
    let dur_ms = (cfg.notification_duration_ms as u64).clamp(1000, 15000);

    let seq = OVERLAY_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let payload = OverlayToastPayload {
        seq,
        title: title.to_string(),
        detail: detail.map(String::from),
        variant: variant.to_string(),
        preview_path: preview_path.map(String::from),
    };
    let has_preview = payload.preview_path.is_some();

    if let Ok(mut guard) = LATEST_TOAST.lock() {
        *guard = Some(payload.clone());
    }

    let app_main = app.clone();
    let payload_main = payload.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(win) = build_overlay_window(&app_main) else {
            return;
        };

        if let Ok(Some(mon)) = app_main.primary_monitor() {
            let scale = mon.scale_factor();
            let pos = mon.position();
            let size = mon.size();
            let logical_right = (pos.x as f64 + size.width as f64) / scale;
            let logical_top = (pos.y as f64) / scale;
            let _ = win.set_position(LogicalPosition::new(
                logical_right - OVERLAY_W - OVERLAY_MARGIN,
                logical_top + OVERLAY_MARGIN,
            ));
        }

        let _ = win.set_size(LogicalSize::new(
            OVERLAY_W,
            if has_preview {
                OVERLAY_PREVIEW_H
            } else {
                OVERLAY_H
            },
        ));
        let _ = win.set_shadow(false);
        let _ = win.set_ignore_cursor_events(true);
        crate::resume_webview(&win);
        let _ = win.show();
        let _ = win.emit("overlay-toast", payload_main);
    });

    let app_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(dur_ms));
        if OVERLAY_SEQ.load(Ordering::SeqCst) != seq {
            return;
        }
        let app_hide_emit = app_handle.clone();
        let _ = app_handle.run_on_main_thread(move || {
            if let Some(w) = app_hide_emit.get_webview_window("overlay") {
                let _ = w.emit("overlay-toast-hide", seq);
            }
        });
        std::thread::sleep(Duration::from_millis(320));
        if OVERLAY_SEQ.load(Ordering::SeqCst) == seq {
            if let Ok(mut guard) = LATEST_TOAST.lock() {
                if guard.as_ref().is_some_and(|t| t.seq == seq) {
                    *guard = None;
                }
            }
            let app_hide = app_handle.clone();
            let _ = app_handle.run_on_main_thread(move || {
                if let Some(w) = app_hide.get_webview_window("overlay") {
                    let _ = w.hide();
                    crate::suspend_webview(&w);
                }
            });
        }
    });
}

#[tauri::command]
pub fn get_latest_overlay_toast() -> Option<OverlayToastPayload> {
    LATEST_TOAST.lock().ok().and_then(|g| g.clone())
}

#[tauri::command]
pub fn notify_screen(app: AppHandle, title: String, detail: Option<String>, variant: String) {
    show_screen_notification(&app, &title, detail.as_deref(), &variant);
}
