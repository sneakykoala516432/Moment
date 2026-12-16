use crate::desktop_audio::MIC_AUDIO_ID;
use crate::recorder::{AudioTrackInput, DESKTOP_AUDIO_ID};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;

static CONFIG_IO_LOCK: Mutex<()> = Mutex::new(());

fn atomic_write_json(path: &std::path::Path, json: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {e}"))?;
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("data.json");
    let tmp = path.with_file_name(format!("{file_name}.tmp"));
    let bak = path.with_file_name(format!("{file_name}.bak"));

    fs::write(&tmp, json).map_err(|e| format!("Failed to write temp file: {e}"))?;
    if path.is_file() {
        let _ = fs::copy(path, &bak);
    }
    if fs::rename(&tmp, path).is_err() {
        fs::write(path, json).map_err(|e| format!("Failed to write {}: {e}", file_name))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

fn read_json_with_backup<T: serde::de::DeserializeOwned>(path: &std::path::Path) -> Option<T> {
    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(parsed) = serde_json::from_str::<T>(&raw) {
            return Some(parsed);
        }
    }
    let file_name = path.file_name().and_then(|n| n.to_str())?;
    let bak = path.with_file_name(format!("{file_name}.bak"));
    if let Ok(raw) = fs::read_to_string(&bak) {
        if let Ok(parsed) = serde_json::from_str::<T>(&raw) {
            return Some(parsed);
        }
    }
    None
}

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotificationFilters {
    #[serde(default = "default_true")]
    pub clip_saved: bool,
    #[serde(default = "default_true")]
    pub recording: bool,
    #[serde(default = "default_true")]
    pub clipping_status: bool,
    #[serde(default = "default_true")]
    pub screenshot: bool,
    #[serde(default = "default_true")]
    pub color_picker: bool,
    #[serde(default = "default_true")]
    pub startup: bool,
    #[serde(default = "default_true")]
    pub errors: bool,
}

impl Default for NotificationFilters {
    fn default() -> Self {
        Self {
            clip_saved: true,
            recording: true,
            clipping_status: true,
            screenshot: true,
            color_picker: true,
            startup: true,
            errors: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub custom_ffmpeg_dir: Option<String>,
    pub setup_completed: bool,
    pub clips_dir: Option<String>,
    #[serde(default = "default_clip_shortcut")]
    pub clip_shortcut: String,
    #[serde(default = "default_record_shortcut")]
    pub record_shortcut: String,
    #[serde(default = "default_screenshot_shortcut")]
    pub screenshot_shortcut: String,
    #[serde(default = "default_color_picker_shortcut")]
    pub color_picker_shortcut: String,
    #[serde(default = "default_bookmark_shortcut")]
    pub bookmark_shortcut: String,
    #[serde(default = "default_color_copy_format")]
    pub color_copy_format: String,
    #[serde(default = "default_notifications_enabled")]
    pub notifications_enabled: bool,
    #[serde(default = "default_notification_duration_ms")]
    pub notification_duration_ms: u32,
    #[serde(default)]
    pub notification_filters: NotificationFilters,
    #[serde(default)]
    pub start_with_windows: bool,
    #[serde(default)]
    pub start_minimized: bool,
    #[serde(default = "default_true")]
    pub minimize_to_tray_on_exit: bool,
    #[serde(default = "default_clip_sound")]
    pub clip_sound: String,
    #[serde(default = "default_clip_sound_enabled")]
    pub clip_sound_enabled: bool,
    #[serde(default)]
    pub custom_sound_path: Option<String>,
    #[serde(default = "default_true")]
    pub screenshot_copy_to_clipboard: bool,
    #[serde(default = "default_true")]
    pub screenshot_save_to_storage: bool,
    #[serde(default)]
    pub screenshot_show_preview: bool,
    #[serde(default = "default_screenshot_quality")]
    pub screenshot_quality: String,
    #[serde(default = "default_screenshot_highlight_style")]
    pub screenshot_highlight_style: String,
    #[serde(default)]
    pub screenshots_dir: Option<String>,
    #[serde(default = "default_clip_name_format")]
    pub clip_name_format: String,
    #[serde(default = "default_recording_name_format")]
    pub recording_name_format: String,
    #[serde(default = "default_screenshot_name_format")]
    pub screenshot_name_format: String,
    #[serde(default = "default_true")]
    pub telemetry_enabled: bool,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default)]
    pub storage_sense_clips_enabled: bool,
    #[serde(default = "default_storage_sense_clips_max_gb")]
    pub storage_sense_clips_max_gb: u32,
    #[serde(default)]
    pub storage_sense_screenshots_enabled: bool,
    #[serde(default = "default_storage_sense_screenshots_max_mb")]
    pub storage_sense_screenshots_max_mb: u32,
    #[serde(default = "default_true")]
    pub organize_clips_by_game: bool,
    #[serde(default)]
    pub previous_clips_dir: Option<String>,
    #[serde(default)]
    pub previous_screenshots_dir: Option<String>,
}

fn default_clip_shortcut() -> String {
    "F9".to_string()
}

fn default_record_shortcut() -> String {
    "F10".to_string()
}

fn default_screenshot_shortcut() -> String {
    "F11".to_string()
}

fn default_color_picker_shortcut() -> String {
    "Alt+F12".to_string()
}

fn default_bookmark_shortcut() -> String {
    "F8".to_string()
}

fn default_color_copy_format() -> String {
    "hex".to_string()
}

fn default_notifications_enabled() -> bool {
    true
}

fn default_notification_duration_ms() -> u32 {
    3000
}

fn default_clip_sound() -> String {
    "chime".to_string()
}

fn default_clip_sound_enabled() -> bool {
    true
}

fn default_true() -> bool {
    true
}

fn default_clip_name_format() -> String {
    "Clip_{date}_{time}".to_string()
}

fn default_recording_name_format() -> String {
    "Recording_{date}_{time}".to_string()
}

fn default_screenshot_name_format() -> String {
    "Screenshot_{date}_{time}".to_string()
}

fn default_screenshot_quality() -> String {
    "png".to_string()
}

fn default_screenshot_highlight_style() -> String {
    "accent_rounded".to_string()
}

fn default_storage_sense_clips_max_gb() -> u32 {
    10
}

fn default_storage_sense_screenshots_max_mb() -> u32 {
    1000
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            custom_ffmpeg_dir: None,
            setup_completed: false,
            clips_dir: None,
            clip_shortcut: default_clip_shortcut(),
            record_shortcut: default_record_shortcut(),
            screenshot_shortcut: default_screenshot_shortcut(),
            color_picker_shortcut: default_color_picker_shortcut(),
            bookmark_shortcut: default_bookmark_shortcut(),
            color_copy_format: default_color_copy_format(),
            notifications_enabled: default_notifications_enabled(),
            notification_duration_ms: default_notification_duration_ms(),
            notification_filters: NotificationFilters::default(),
            start_with_windows: false,
            start_minimized: false,
            minimize_to_tray_on_exit: true,
            clip_sound: default_clip_sound(),
            clip_sound_enabled: default_clip_sound_enabled(),
            custom_sound_path: None,
            screenshot_copy_to_clipboard: true,
            screenshot_save_to_storage: true,
            screenshot_show_preview: false,
            screenshot_quality: default_screenshot_quality(),
            screenshot_highlight_style: default_screenshot_highlight_style(),
            screenshots_dir: None,
            clip_name_format: default_clip_name_format(),
            recording_name_format: default_recording_name_format(),
            screenshot_name_format: default_screenshot_name_format(),
            telemetry_enabled: true,
            auto_check_updates: true,
            storage_sense_clips_enabled: false,
            storage_sense_clips_max_gb: default_storage_sense_clips_max_gb(),
            storage_sense_screenshots_enabled: false,
            storage_sense_screenshots_max_mb: default_storage_sense_screenshots_max_mb(),
            organize_clips_by_game: true,
            previous_clips_dir: None,
            previous_screenshots_dir: None,
        }
    }
}

pub const STORAGE_LIMIT_ERR_PREFIX: &str = "Storage limit reached: ";

pub fn format_bytes_human(bytes: u64) -> String {
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    if bytes as f64 >= GB {
        format!("{:.2} GB", bytes as f64 / GB)
    } else if bytes as f64 >= MB {
        format!("{:.1} MB", bytes as f64 / MB)
    } else {
        format!("{} KB", (bytes / 1024).max(if bytes > 0 { 1 } else { 0 }))
    }
}

pub fn format_mb_human(mb: u32) -> String {
    if mb >= 1000 {
        let gb = mb as f64 / 1000.0;
        if (gb - gb.round()).abs() < 0.01 {
            format!("{} GB", gb.round() as u32)
        } else {
            format!("{gb:.1} GB")
        }
    } else {
        format!("{mb} MB")
    }
}

fn sum_media_files_in_dir(dir: &std::path::Path, exts: &[&str]) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if exts.iter().any(|e| *e == ext) {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

pub fn compute_clips_storage_bytes() -> u64 {
    const VIDEO_EXTS: &[&str] = &["mp4", "mkv", "mov", "webm"];
    let cfg = load_config();
    let dir = cfg
        .clips_dir
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(default_clips_dir);
    let mut total = sum_media_files_in_dir(&dir, VIDEO_EXTS);
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if !meta.file_type().is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || name.eq_ignore_ascii_case("Screenshots") {
                continue;
            }
            total = total.saturating_add(sum_media_files_in_dir(&path, VIDEO_EXTS));
        }
    }
    total
}

/// Sanitize a detected game name into a safe Windows directory name.
pub fn sanitize_game_folder_name(game_name: &str) -> Option<String> {
    let replaced = game_name.trim().replace(": ", " - ");
    let clean: String = replaced
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .take(80)
        .collect::<String>()
        .trim_matches(|c: char| c == ' ' || c == '.')
        .to_string();

    if clean.is_empty() || clean == "." || clean == ".." {
        return None;
    }
    let upper = clean.to_ascii_uppercase();
    let is_reserved = matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );
    if is_reserved {
        return None;
    }
    Some(clean)
}

/// Resolve the output directory for a clip/recording, placing it inside a
/// game-named subfolder when `organize_by_game` is enabled and a game was detected.
pub fn resolve_clip_output_dir(
    base_dir: &std::path::Path,
    game_name: Option<&str>,
    organize_by_game: bool,
) -> PathBuf {
    if organize_by_game {
        if let Some(folder) = game_name.and_then(sanitize_game_folder_name) {
            let sub = base_dir.join(folder);
            if fs::create_dir_all(&sub).is_ok() {
                return sub;
            }
        }
    }
    let _ = fs::create_dir_all(base_dir);
    base_dir.to_path_buf()
}

pub fn compute_screenshots_storage_bytes() -> u64 {
    const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp"];
    let dir = crate::screenshots::screenshots_dir();
    sum_media_files_in_dir(&dir, IMAGE_EXTS)
}

pub fn check_clips_storage_limit() -> Result<(), String> {
    let cfg = load_config();
    if !cfg.storage_sense_clips_enabled {
        return Ok(());
    }
    let max_gb = cfg.storage_sense_clips_max_gb.clamp(1, 250);
    let max_bytes = (max_gb as u64) * 1024 * 1024 * 1024;
    let used_bytes = compute_clips_storage_bytes();
    if used_bytes >= max_bytes {
        return Err(format!(
            "{STORAGE_LIMIT_ERR_PREFIX}Clips storage is full ({} / {} GB). Delete old clips or raise the limit in Settings → Storage.",
            format_bytes_human(used_bytes),
            max_gb
        ));
    }
    Ok(())
}

pub fn check_screenshots_storage_limit() -> Result<(), String> {
    let cfg = load_config();
    if !cfg.storage_sense_screenshots_enabled {
        return Ok(());
    }
    let max_mb = cfg.storage_sense_screenshots_max_mb.clamp(100, 10000);
    let max_bytes = (max_mb as u64) * 1024 * 1024;
    let used_bytes = compute_screenshots_storage_bytes();
    if used_bytes >= max_bytes {
        return Err(format!(
            "{STORAGE_LIMIT_ERR_PREFIX}Screenshots storage is full ({} / {}). Delete old screenshots or raise the limit in Settings → Storage.",
            format_bytes_human(used_bytes),
            format_mb_human(max_mb)
        ));
    }
    Ok(())
}

pub fn unique_formatted_path(
    dir: &std::path::Path,
    template: &str,
    default_template: &str,
    ext: &str,
) -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    const WORDS: &[&str] = &[
        "nova", "clutch", "apex", "ember", "pulse", "drift", "spark", "vortex", "zenith", "echo",
        "flare", "prism", "orbit", "blitz", "crest", "glide", "valor", "cipher", "pixel", "surge",
        "comet", "frost", "phantom", "sonic", "titan", "aurora", "vector", "nexus", "radiant", "flash",
    ];

    let now = chrono::Local::now();
    let epoch = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let seed = (epoch.subsec_nanos() as u64)
        .wrapping_add(COUNTER.fetch_add(1, Ordering::Relaxed).wrapping_mul(2654435761));
    let word = WORDS[(seed as usize) % WORDS.len()];

    let mut rand_id = String::with_capacity(6);
    const ALNUM: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let mut s = seed ^ (epoch.as_secs().wrapping_mul(0x9e3779b97f4a7c15));
    for _ in 0..6 {
        rand_id.push(ALNUM[(s as usize) % ALNUM.len()] as char);
        s = s.rotate_right(5).wrapping_mul(6364136223846793005).wrapping_add(1);
    }

    let raw_tpl = if template.trim().is_empty() {
        default_template
    } else {
        template.trim()
    };

    let game_name = if raw_tpl.contains("{game}") {
        crate::desktop_audio::detect_active_game()
            .map(|(_, friendly, _)| friendly)
            .unwrap_or_else(|| "Desktop".to_string())
    } else {
        String::new()
    };

    let mut rendered = raw_tpl
        .replace("{game}", &game_name)
        .replace("{date}", &now.format("%Y-%m-%d").to_string())
        .replace("{time}", &now.format("%H-%M-%S").to_string())
        .replace("{timestamp}", &epoch.as_secs().to_string())
        .replace("{random_word}", word)
        .replace("{random_id}", &rand_id)
        .replace("{year}", &now.format("%Y").to_string())
        .replace("{month}", &now.format("%m").to_string())
        .replace("{day}", &now.format("%d").to_string())
        .replace("{hour}", &now.format("%H").to_string())
        .replace("{minute}", &now.format("%M").to_string())
        .replace("{second}", &now.format("%S").to_string());

    rendered = rendered
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .take(120)
        .collect::<String>()
        .trim_matches(|c: char| c == ' ' || c == '.')
        .to_string();

    // Prevent Windows reserved device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9)
    let upper = rendered.to_ascii_uppercase();
    let is_reserved = matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );

    if rendered.is_empty() || is_reserved {
        rendered = format!("Moment_{}", now.format("%Y-%m-%d_%H-%M-%S"));
    }

    let base = dir.join(format!("{rendered}.{ext}"));
    if !base.exists() {
        return base;
    }
    for n in 1..1000 {
        let cand = dir.join(format!("{rendered}_{n}.{ext}"));
        if !cand.exists() {
            return cand;
        }
    }
    dir.join(format!("{rendered}_{}.{ext}", epoch.as_secs()))
}

pub fn app_data_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Moment")
}

pub fn default_clips_dir() -> PathBuf {
    dirs::video_dir()
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")))
        .join("Moment")
}

pub fn config_path() -> PathBuf {
    app_data_dir().join("config.json")
}

pub fn load_config() -> AppConfig {
    let _guard = CONFIG_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = config_path();
    read_json_with_backup(&path).unwrap_or_default()
}

pub fn save_config(cfg: &AppConfig) -> Result<(), String> {
    let _guard = CONFIG_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = config_path();
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("Failed to serialize config: {e}"))?;
    atomic_write_json(&path, &json)
}

fn default_video_quality() -> String {
    "high".to_string()
}

fn default_custom_bitrate_mbps() -> u32 {
    45
}

fn default_audio_bitrate_kbps() -> u32 {
    192
}

fn default_capture_framing() -> String {
    "original".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureSettings {
    pub encoder: Option<String>,
    pub fps: u32,
    pub resolution: Option<u32>,
    pub buffer_seconds: u32,
    pub audio_tracks: Vec<AudioTrackInput>,
    #[serde(default)]
    pub output_device: Option<String>,
    #[serde(default)]
    pub mic_device: Option<String>,
    #[serde(default)]
    pub gpu_index: Option<u32>,
    #[serde(default)]
    pub monitor_index: Option<usize>,
    #[serde(default = "default_video_quality")]
    pub video_quality: String,
    #[serde(default = "default_custom_bitrate_mbps")]
    pub custom_bitrate_mbps: u32,
    #[serde(default = "default_audio_bitrate_kbps")]
    pub audio_bitrate_kbps: u32,
    #[serde(default = "default_capture_framing")]
    pub capture_framing: String,
}

impl Default for CaptureSettings {
    fn default() -> Self {
        Self {
            encoder: None,
            fps: 60,
            resolution: None,
            buffer_seconds: 30,
            audio_tracks: vec![
                AudioTrackInput {
                    id: DESKTOP_AUDIO_ID.to_string(),
                    label: "Desktop Audio".to_string(),
                },
                AudioTrackInput {
                    id: MIC_AUDIO_ID.to_string(),
                    label: "Microphone".to_string(),
                },
            ],
            output_device: None,
            mic_device: None,
            gpu_index: None,
            monitor_index: None,
            video_quality: default_video_quality(),
            custom_bitrate_mbps: default_custom_bitrate_mbps(),
            audio_bitrate_kbps: default_audio_bitrate_kbps(),
            capture_framing: default_capture_framing(),
        }
    }
}

pub fn settings_path() -> PathBuf {
    app_data_dir().join(".settings.json")
}

pub fn load_capture_settings() -> CaptureSettings {
    let _guard = CONFIG_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = settings_path();
    read_json_with_backup(&path).unwrap_or_default()
}

pub fn save_capture_settings_to_disk(settings: &CaptureSettings) -> Result<(), String> {
    let _guard = CONFIG_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = settings_path();
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    atomic_write_json(&path, &json)?;

    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("attrib");
        cmd.arg("+H").arg(&path).creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.output();
    }

    Ok(())
}
