use crate::config::{app_data_dir, default_clips_dir, load_config};
use crate::screenshots::screenshots_dir;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_USERNAME_LEN: usize = 32;
const MAX_AVATAR_BYTES: u64 = 15 * 1024 * 1024; // 15 MiB

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalProfile {
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub avatar_path: Option<String>,
    #[serde(default)]
    pub total_clips_captured: u64,
    #[serde(default)]
    pub total_screenshots_captured: u64,
    #[serde(default)]
    pub total_usage_seconds: u64,
    #[serde(default)]
    pub first_used_epoch: u64,
}

impl Default for LocalProfile {
    fn default() -> Self {
        Self {
            username: String::new(),
            avatar_path: None,
            total_clips_captured: 0,
            total_screenshots_captured: 0,
            total_usage_seconds: 0,
            first_used_epoch: now_epoch_secs(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ProfileStatsResponse {
    pub username: String,
    pub avatar_path: Option<String>,
    pub total_clips_captured: u64,
    pub total_screenshots_captured: u64,
    pub total_usage_seconds: u64,
    pub first_used_epoch: u64,
}

static PROFILE_LOCK: Mutex<()> = Mutex::new(());
static SESSION_START: OnceLock<Instant> = OnceLock::new();
static FLUSHED_SESSION_SECS: AtomicU64 = AtomicU64::new(0);
static TRACKER_STARTED: OnceLock<()> = OnceLock::new();

fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn profile_path() -> PathBuf {
    app_data_dir().join("profile.json")
}

fn count_media_files_in_dir(dir: &Path, exts: &[&str]) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut count = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if exts.iter().any(|allowed| *allowed == ext) {
            count += 1;
        }
    }
    count
}

fn current_clips_on_disk() -> u64 {
    let cfg = load_config();
    let clips_root = cfg
        .clips_dir
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(default_clips_dir);
    let video_exts = ["mp4", "mkv", "mov", "webm"];
    let mut total = count_media_files_in_dir(&clips_root, &video_exts);
    for sub in ["Edits", "Clips"] {
        let sub_dir = clips_root.join(sub);
        if sub_dir.is_dir() {
            total += count_media_files_in_dir(&sub_dir, &video_exts);
        }
    }
    total
}

fn current_screenshots_on_disk() -> u64 {
    let shots_root = screenshots_dir();
    count_media_files_in_dir(&shots_root, &["png", "jpg", "jpeg", "webp", "bmp"])
}

fn load_profile_unlocked() -> LocalProfile {
    let path = profile_path();
    let mut profile = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<LocalProfile>(&raw).ok())
        .unwrap_or_default();

    let mut dirty = !path.exists();
    if profile.first_used_epoch == 0 {
        profile.first_used_epoch = now_epoch_secs();
        dirty = true;
    }

    // Clear stale avatar path if the local file was removed manually.
    if let Some(ref ap) = profile.avatar_path {
        if !Path::new(ap).is_file() {
            profile.avatar_path = None;
            dirty = true;
        }
    }

    // Ensure lifetime totals are at least what's currently in the user's library
    // (seeds existing libraries on first upgrade without ever decrementing on delete).
    let disk_clips = current_clips_on_disk();
    if disk_clips > profile.total_clips_captured {
        profile.total_clips_captured = disk_clips;
        dirty = true;
    }
    let disk_shots = current_screenshots_on_disk();
    if disk_shots > profile.total_screenshots_captured {
        profile.total_screenshots_captured = disk_shots;
        dirty = true;
    }

    if dirty {
        let _ = save_profile_unlocked(&profile);
    }
    profile
}

fn save_profile_unlocked(profile: &LocalProfile) -> Result<(), String> {
    let path = profile_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create profile directory: {e}"))?;
    }
    let json = serde_json::to_string_pretty(profile)
        .map_err(|e| format!("Failed to serialize profile: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &json).map_err(|e| format!("Failed to write profile: {e}"))?;
    if fs::rename(&tmp, &path).is_err() {
        fs::write(&path, &json).map_err(|e| format!("Failed to save profile: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

fn unflushed_session_secs() -> u64 {
    let Some(start) = SESSION_START.get() else {
        return 0;
    };
    let elapsed = start.elapsed().as_secs();
    let flushed = FLUSHED_SESSION_SECS.load(Ordering::Relaxed);
    elapsed.saturating_sub(flushed)
}

fn to_response(profile: &LocalProfile) -> ProfileStatsResponse {
    ProfileStatsResponse {
        username: profile.username.clone(),
        avatar_path: profile.avatar_path.clone(),
        total_clips_captured: profile.total_clips_captured,
        total_screenshots_captured: profile.total_screenshots_captured,
        total_usage_seconds: profile
            .total_usage_seconds
            .saturating_add(unflushed_session_secs()),
        first_used_epoch: profile.first_used_epoch,
    }
}

/// Start tracking local app usage time in a lightweight background heartbeat.
pub fn start_usage_tracker() {
    let _ = SESSION_START.set(Instant::now());
    if TRACKER_STARTED.set(()).is_err() {
        return;
    }
    std::thread::spawn(|| {
        // Initialize/seed profile on startup so existing libraries are counted right away.
        {
            let _guard = PROFILE_LOCK.lock();
            let _ = load_profile_unlocked();
        }
        loop {
            std::thread::sleep(Duration::from_secs(60));
            flush_usage_time();
        }
    });
}

/// Flush elapsed session seconds to disk (safe to call periodically and on exit).
pub fn flush_usage_time() {
    let Some(start) = SESSION_START.get() else {
        return;
    };
    let elapsed = start.elapsed().as_secs();
    let prev = FLUSHED_SESSION_SECS.load(Ordering::SeqCst);
    let delta = elapsed.saturating_sub(prev);
    if delta == 0 {
        return;
    }

    let Ok(_guard) = PROFILE_LOCK.lock() else {
        return;
    };
    // Re-check under lock so concurrent flushes never double-count.
    let prev_locked = FLUSHED_SESSION_SECS.load(Ordering::SeqCst);
    let delta_locked = elapsed.saturating_sub(prev_locked);
    if delta_locked == 0 {
        return;
    }
    let mut profile = load_profile_unlocked();
    profile.total_usage_seconds = profile.total_usage_seconds.saturating_add(delta_locked);
    if save_profile_unlocked(&profile).is_ok() {
        FLUSHED_SESSION_SECS.store(elapsed, Ordering::SeqCst);
    }
}

/// Increment the lifetime captured clips/recordings counter.
pub fn record_clip_captured() {
    let Ok(_guard) = PROFILE_LOCK.lock() else {
        return;
    };
    let mut profile = load_profile_unlocked();
    profile.total_clips_captured = profile.total_clips_captured.saturating_add(1);
    let _ = save_profile_unlocked(&profile);
}

/// Increment the lifetime captured screenshots counter.
pub fn record_screenshot_captured() {
    let Ok(_guard) = PROFILE_LOCK.lock() else {
        return;
    };
    let mut profile = load_profile_unlocked();
    profile.total_screenshots_captured = profile.total_screenshots_captured.saturating_add(1);
    let _ = save_profile_unlocked(&profile);
}

fn cleanup_old_avatars(keep: Option<&Path>) {
    let dir = app_data_dir();
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if let Some(k) = keep {
            if path == k {
                continue;
            }
        }
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if name.starts_with("avatar_") || name.starts_with("avatar.") {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

#[tauri::command]
pub fn get_profile_stats() -> ProfileStatsResponse {
    let _guard = PROFILE_LOCK.lock();
    let profile = load_profile_unlocked();
    to_response(&profile)
}

#[tauri::command]
pub fn set_profile_username(username: String) -> Result<ProfileStatsResponse, String> {
    let cleaned: String = username
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_USERNAME_LEN)
        .collect();

    let _guard = PROFILE_LOCK
        .lock()
        .map_err(|_| "Profile lock poisoned".to_string())?;
    let mut profile = load_profile_unlocked();
    profile.username = cleaned;
    save_profile_unlocked(&profile)?;
    Ok(to_response(&profile))
}

#[tauri::command]
pub async fn pick_profile_avatar() -> Result<Option<ProfileStatsResponse>, String> {
    #[cfg(not(target_os = "windows"))]
    {
        return Err("Image picker is currently only implemented on Windows.".into());
    }
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || -> Result<Option<ProfileStatsResponse>, String> {
            use std::os::windows::process::CommandExt;
            use std::process::Command;
            const CREATE_NO_WINDOW: u32 = 0x08000000;

            let ps = r#"
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.OpenFileDialog
$dlg.Title = 'Choose Profile Picture'
$dlg.Filter = 'Image Files (*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp)|*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp|All Files (*.*)|*.*'
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    Write-Output $dlg.FileName
}
"#;
            let out = Command::new("powershell")
                .args(["-NoProfile", "-STA", "-Command", ps])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| format!("Failed to open image picker: {e}"))?;

            if !out.status.success() {
                return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
            }
            let selected = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if selected.is_empty() {
                return Ok(None);
            }
            let src = Path::new(&selected);
            let ext = src
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if !src.is_file()
                || !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp")
            {
                return Err(
                    "Please select a valid image file (.png, .jpg, .jpeg, .webp, .gif, .bmp)."
                        .into(),
                );
            }
            let meta = fs::metadata(src).map_err(|e| format!("Failed to read image: {e}"))?;
            if meta.len() == 0 || meta.len() > MAX_AVATAR_BYTES {
                return Err("Profile picture must be under 15 MB.".into());
            }

            let dir = app_data_dir();
            fs::create_dir_all(&dir)
                .map_err(|e| format!("Failed to create app data directory: {e}"))?;
            let dest = dir.join(format!("avatar_{}.{}", now_epoch_ms(), ext));
            fs::copy(src, &dest).map_err(|e| format!("Failed to copy profile picture: {e}"))?;

            let _guard = PROFILE_LOCK
                .lock()
                .map_err(|_| "Profile lock poisoned".to_string())?;
            let mut profile = load_profile_unlocked();
            profile.avatar_path = Some(dest.to_string_lossy().to_string());
            save_profile_unlocked(&profile)?;
            cleanup_old_avatars(Some(&dest));

            Ok(Some(to_response(&profile)))
        })
        .await
        .map_err(|e| format!("Avatar picker task failed: {e}"))?
    }
}

#[tauri::command]
pub fn clear_profile_avatar() -> Result<ProfileStatsResponse, String> {
    let _guard = PROFILE_LOCK
        .lock()
        .map_err(|_| "Profile lock poisoned".to_string())?;
    let mut profile = load_profile_unlocked();
    profile.avatar_path = None;
    save_profile_unlocked(&profile)?;
    cleanup_old_avatars(None);
    Ok(to_response(&profile))
}
