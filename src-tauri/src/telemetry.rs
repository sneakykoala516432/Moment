use crate::config::load_config;
use std::collections::HashSet;
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Public Cloudflare Worker ingest endpoint (e.g. `https://moment-telemetry.<you>.workers.dev/report`).
/// Keeps your actual Discord webhook URL secret inside Cloudflare Worker Secrets.
/// Can also be set at build time via `MOMENT_TELEMETRY_ENDPOINT`.
const DEFAULT_TELEMETRY_ENDPOINT: &str = "https://moment-telemetry.cloudflare-dweeb264.workers.dev/report";
const MAX_REPORTS_PER_SESSION: usize = 12;

static SENT_COUNT: AtomicUsize = AtomicUsize::new(0);
static SEEN_ERRORS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn telemetry_endpoint() -> &'static str {
    option_env!("MOMENT_TELEMETRY_ENDPOINT").unwrap_or(DEFAULT_TELEMETRY_ENDPOINT)
}

fn build_version_string() -> String {
    let profile = if cfg!(debug_assertions) {
        "Debug"
    } else {
        "Release"
    };
    format!("v{} ({profile})", env!("CARGO_PKG_VERSION"))
}

/// Scrub `C:\Users\<username>` segments so error messages never leak a local Windows username.
fn scrub_user_paths(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        let rest_lower = &lower[i..];
        let matched_prefix = if rest_lower.starts_with("\\users\\") {
            Some(7usize)
        } else if rest_lower.starts_with("/users/") {
            Some(7usize)
        } else {
            None
        };
        if let Some(plen) = matched_prefix {
            out.push_str(&input[i..i + plen]);
            i += plen;
            let start_user = i;
            while i < bytes.len() && bytes[i] != b'\\' && bytes[i] != b'/' && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i > start_user {
                out.push_str("<user>");
            }
        } else {
            let ch = input[i..].chars().next().unwrap_or(' ');
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn clean_field(raw: &str, max_chars: usize) -> String {
    let scrubbed = scrub_user_paths(raw.trim());
    let mut s: String = scrubbed
        .chars()
        .filter(|&c| !c.is_control() || c == '\n' || c == '\t')
        .take(max_chars)
        .collect();
    if s.is_empty() {
        s = "Unknown".to_string();
    }
    s
}

/// Send an anonymous error telemetry report to your Cloudflare Worker if telemetry is enabled.
/// Only sends `build_version`, `error_origin`, and `error`.
pub fn report_error(origin: &str, error: &str) {
    if !load_config().telemetry_enabled {
        return;
    }

    let url = telemetry_endpoint().trim();
    if !url.starts_with("https://") {
        return;
    }

    let clean_origin = clean_field(origin, 80);
    let clean_err = clean_field(error, 1000);

    // Deduplicate identical errors within the same session
    let dedupe_key = format!("{clean_origin}::{clean_err}");
    let seen = SEEN_ERRORS.get_or_init(|| Mutex::new(HashSet::new()));
    if let Ok(mut guard) = seen.lock() {
        if !guard.insert(dedupe_key) {
            return;
        }
    }

    // Cap total reports per session to prevent spam
    if SENT_COUNT.fetch_add(1, Ordering::Relaxed) >= MAX_REPORTS_PER_SESSION {
        return;
    }

    let version = build_version_string();
    let payload = serde_json::json!({
        "build_version": version,
        "error_origin": clean_origin,
        "error": clean_err,
    });

    let Ok(body) = serde_json::to_vec(&payload) else {
        return;
    };
    let url_owned = url.to_string();

    std::thread::spawn(move || {
        let mut cmd = Command::new("curl");
        cmd.args([
            "-sS",
            "--max-time",
            "6",
            "-X",
            "POST",
            "-H",
            "Content-Type: application/json",
            "--data-binary",
            "@-",
            &url_owned,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        if let Ok(mut child) = cmd.spawn() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(&body);
            }
            let _ = child.wait();
        }
    });
}

#[tauri::command]
pub fn report_telemetry_error(origin: String, error: String) {
    report_error(&origin, &error);
}
