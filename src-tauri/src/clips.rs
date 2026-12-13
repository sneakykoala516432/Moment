use crate::config::{app_data_dir, default_clips_dir, load_config};
use crate::env_check::locate_binary;
use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize)]
pub struct ClipItem {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub created_at: String,
    pub duration_seconds: Option<f64>,
    pub thumbnail_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ClipDetails {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub created_at: String,
    pub duration_seconds: Option<f64>,
    pub resolution: Option<String>,
    pub fps: Option<String>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ClipAudioTrack {
    pub index: usize,
    pub title: String,
    pub audio_path: String,
    pub peaks: Vec<f32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ClipPreview {
    pub path: String,
    pub duration_seconds: Option<f64>,
    pub thumbnail_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AudioTrackEdit {
    pub index: usize,
    pub volume: f64,
}

fn resolve_clips_dir() -> PathBuf {
    let cfg = load_config();
    let dir = cfg
        .clips_dir
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(default_clips_dir);
    let _ = fs::create_dir_all(&dir);
    dir
}

/// Validate that `path` resolves to an actual video file strictly inside `clips_dir`.
fn validate_clip_path(path: &str) -> Result<PathBuf, String> {
    let clips_root = resolve_clips_dir();
    let canon_root = fs::canonicalize(&clips_root).unwrap_or(clips_root);
    let canon_target = fs::canonicalize(path).map_err(|e| format!("Clip not found: {e}"))?;
    if !canon_target.starts_with(&canon_root) || !canon_target.is_file() {
        return Err("Refusing to access file outside the clips directory.".into());
    }
    let ext = canon_target
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "mp4" | "mkv" | "mov" | "webm") {
        return Err("Unsupported clip file type.".into());
    }
    Ok(canon_target)
}

/// Validate that `path` resolves to a regular media file strictly inside either
/// `clips_dir` or `screenshots_dir` (never arbitrary executables or system files).
fn validate_media_path(path: &str) -> Result<PathBuf, String> {
    let clips_root = resolve_clips_dir();
    let canon_clips = fs::canonicalize(&clips_root).unwrap_or(clips_root);
    let shots_root = crate::screenshots::screenshots_dir();
    let canon_shots = fs::canonicalize(&shots_root).unwrap_or(shots_root);
    let canon_target = fs::canonicalize(path).map_err(|e| format!("Media file not found: {e}"))?;

    let in_clips = canon_target.starts_with(&canon_clips);
    let in_shots = canon_target.starts_with(&canon_shots);
    if (!in_clips && !in_shots) || !canon_target.is_file() {
        return Err("Refusing to open file outside Moment's media folders.".into());
    }
    let ext = canon_target
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(
        ext.as_str(),
        "mp4" | "mkv" | "mov" | "webm" | "png" | "jpg" | "jpeg" | "webp"
    ) {
        return Err("Unsupported media file type.".into());
    }
    Ok(canon_target)
}

/// Background startup maintenance: removes orphaned thumbnails, orphaned audio track caches,
/// and any stale temporary snip/edit/screenshot BMP files left behind after a crash.
pub fn cleanup_orphan_caches() {
    let clips_root = resolve_clips_dir();
    let mut existing_names = std::collections::HashSet::<String>::new();
    let mut scan_dirs = vec![clips_root.clone()];
    for sub in ["Edits", "Clips"] {
        let sub_dir = clips_root.join(sub);
        if sub_dir.is_dir() {
            scan_dirs.push(sub_dir);
        }
    }
    for d in &scan_dirs {
        if let Ok(entries) = fs::read_dir(d) {
            for entry in entries.flatten() {
                let p = entry.path();
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with(".tmp_snip_")
                        || name.starts_with(".tmp_edit_")
                        || name.starts_with(".moment_del_")
                    {
                        let _ = fs::remove_file(&p);
                    } else if p.is_file() {
                        existing_names.insert(name.to_string());
                    }
                }
            }
        }
    }

    // Remove leftover temporary frozen screenshot BMPs in app_data_dir
    if let Ok(entries) = fs::read_dir(app_data_dir()) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if name.starts_with("temp_snip_") && name.ends_with(".bmp") {
                    let _ = fs::remove_file(&p);
                }
            }
        }
    }

    let mut existing_shots = std::collections::HashSet::<String>::new();
    if let Ok(entries) = fs::read_dir(crate::screenshots::screenshots_dir()) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with(".moment_del_") {
                        let _ = fs::remove_file(&p);
                    } else {
                        existing_shots.insert(name.to_string());
                    }
                }
            }
        }
    }

    // Prune orphaned thumbnails (clips + screenshots)
    if let Ok(entries) = fs::read_dir(thumbnails_dir()) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if let Some(rest) = name.strip_prefix("shot_") {
                    if let Some(src) = rest.strip_suffix(".jpg") {
                        if !existing_shots.contains(src) {
                            let _ = fs::remove_file(&p);
                        }
                    }
                    continue;
                }
                let source_name = name
                    .strip_suffix("_960.jpg")
                    .or_else(|| name.strip_suffix(".jpg"));
                if let Some(src) = source_name {
                    if !existing_names.contains(src) {
                        let _ = fs::remove_file(&p);
                    }
                }
            }
        }
    }

    // Prune orphaned extracted audio tracks
    if let Ok(entries) = fs::read_dir(audio_cache_dir()) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if let Some((src, _)) = name.split_once("_track_") {
                    if !existing_names.contains(src) {
                        let _ = fs::remove_file(&p);
                    }
                }
            }
        }
    }
}

fn thumbnails_dir() -> PathBuf {
    let dir = app_data_dir().join("thumbnails");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn probe_duration(ffprobe: Option<&Path>, file: &Path) -> Option<f64> {
    let probe = ffprobe?;
    let mut cmd = Command::new(probe);
    cmd.args([
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
    ])
    .arg(file);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse::<f64>()
        .ok()
}

fn ensure_thumbnail(ffmpeg: Option<&Path>, file: &Path) -> Option<String> {
    let stem = file.file_name()?.to_string_lossy().to_string();
    let thumb = thumbnails_dir().join(format!("{stem}_960.jpg"));
    if thumb.is_file() && fs::metadata(&thumb).map(|m| m.len() > 0).unwrap_or(false) {
        return Some(thumb.to_string_lossy().to_string());
    }

    let ff = ffmpeg?;
    for seek in ["00:00:01", "00:00:00"] {
        let mut cmd = Command::new(ff);
        cmd.args([
            "-y",
            "-ss",
            seek,
            "-i",
        ])
        .arg(file)
        .args([
            "-frames:v",
            "1",
            "-vf",
            "scale=640:-1",
            "-q:v",
            "4",
        ])
        .arg(&thumb);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        if let Ok(out) = cmd.output() {
            if out.status.success()
                && thumb.is_file()
                && fs::metadata(&thumb).map(|m| m.len() > 0).unwrap_or(false)
            {
                return Some(thumb.to_string_lossy().to_string());
            }
        }
    }
    None
}

fn cached_thumbnail_only(file: &Path) -> Option<String> {
    let stem = file.file_name()?.to_string_lossy().to_string();
    let thumb = thumbnails_dir().join(format!("{stem}_960.jpg"));
    if thumb.is_file() && fs::metadata(&thumb).map(|m| m.len() > 0).unwrap_or(false) {
        Some(thumb.to_string_lossy().to_string())
    } else {
        None
    }
}

#[tauri::command]
pub fn list_clips() -> Vec<ClipItem> {
    let dir = resolve_clips_dir();

    let mut search_dirs = vec![dir.clone()];
    for sub in ["Edits", "Clips"] {
        let sub_dir = dir.join(sub);
        if sub_dir.is_dir() {
            search_dirs.push(sub_dir);
        }
    }

    let mut items: Vec<(std::time::SystemTime, ClipItem)> = Vec::new();
    for scan_dir in search_dirs {
        let Ok(entries) = fs::read_dir(&scan_dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_lowercase());
            if !matches!(ext.as_deref(), Some("mp4" | "mkv" | "mov")) {
                continue;
            }
            let file_name = entry.file_name().to_string_lossy().to_string();
            if file_name.starts_with('.') {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.len() == 0 {
                continue;
            }
            let modified = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            let dt: DateTime<Local> = modified.into();
            let thumbnail_path = cached_thumbnail_only(&path);

            items.push((
                modified,
                ClipItem {
                    name: file_name,
                    path: path.to_string_lossy().to_string(),
                    size_bytes: meta.len(),
                    created_at: dt.format("%b %d, %Y %H:%M").to_string(),
                    duration_seconds: None,
                    thumbnail_path,
                },
            ));
        }
    }

    items.sort_by(|a, b| b.0.cmp(&a.0));
    items.into_iter().map(|(_, item)| item).collect()
}

#[tauri::command]
pub async fn prepare_clip_preview(path: String) -> ClipPreview {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(target) = validate_clip_path(&path) else {
            return ClipPreview {
                path,
                duration_seconds: None,
                thumbnail_path: None,
            };
        };
        let cfg = load_config();
        let ffprobe = locate_binary("ffprobe", cfg.custom_ffmpeg_dir.as_deref());
        let ffmpeg = locate_binary("ffmpeg", cfg.custom_ffmpeg_dir.as_deref());
        let duration_seconds = probe_duration(ffprobe.as_deref(), &target);
        let thumbnail_path = ensure_thumbnail(ffmpeg.as_deref(), &target);
        ClipPreview {
            path,
            duration_seconds,
            thumbnail_path,
        }
    })
    .await
    .unwrap_or_else(|_| ClipPreview {
        path: String::new(),
        duration_seconds: None,
        thumbnail_path: None,
    })
}

/// Safely delete a media file even if a reader (e.g. WebView2 media cache,
/// Explorer preview, or Defender scan) momentarily holds a handle to it.
///
/// 1. Clears any read-only attribute.
/// 2. Retries direct deletion over ~1 second for transient locks.
/// 3. Falls back to renaming the file to a hidden `.moment_del_*.tmp` staging
///    name in the same folder and deleting it in a background retry thread
///    (with a startup sweep in `cleanup_orphan_caches`).
pub fn force_delete_media_file(target: &Path) -> Result<(), String> {
    if let Ok(meta) = fs::metadata(target) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            perms.set_readonly(false);
            let _ = fs::set_permissions(target, perms);
        }
    }

    let mut last_err = None;
    for attempt in 0..10u64 {
        match fs::remove_file(target) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                std::thread::sleep(std::time::Duration::from_millis(50 + attempt * 20));
            }
        }
    }

    // Fallback: if the locking process opened the file with FILE_SHARE_DELETE
    // (standard for WebView2/Chromium and Windows Explorer), renaming it to a
    // hidden temp file succeeds immediately and we can finish removing it once
    // the handle closes.
    if let Some(parent) = target.parent() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let orig = target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file");
        let hidden = parent.join(format!(".moment_del_{stamp}_{orig}.tmp"));
        if fs::rename(target, &hidden).is_ok() {
            #[cfg(target_os = "windows")]
            {
                let mut cmd = Command::new("attrib");
                cmd.arg("+H").arg(&hidden).creation_flags(CREATE_NO_WINDOW);
                let _ = cmd.output();
            }
            if fs::remove_file(&hidden).is_err() {
                std::thread::spawn(move || {
                    for _ in 0..90 {
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        match fs::remove_file(&hidden) {
                            Ok(()) => break,
                            Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                            Err(_) => {}
                        }
                    }
                });
            }
            return Ok(());
        }
    }

    let detail = last_err
        .map(|e| e.to_string())
        .unwrap_or_else(|| "file is in use".to_string());
    Err(format!(
        "File is locked by another program and couldn't be removed ({detail}). Close any player or editor using it and try again."
    ))
}

#[cfg(target_os = "windows")]
fn move_file_to_recycle_bin(target: &Path) -> Result<(), String> {
    use windows::Win32::UI::Shell::{
        FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE,
        SHFileOperationW, SHFILEOPSTRUCTW,
    };
    use windows::core::PCWSTR;

    let clean = target
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_string();
    let wide: Vec<u16> = clean
        .encode_utf16()
        .chain(std::iter::once(0))
        .chain(std::iter::once(0))
        .collect();

    let mut last_code: i32 = 0;
    for attempt in 0..10u64 {
        if !target.exists() {
            return Ok(());
        }
        let mut op = SHFILEOPSTRUCTW {
            hwnd: Default::default(),
            wFunc: FO_DELETE,
            pFrom: PCWSTR(wide.as_ptr()),
            pTo: PCWSTR::null(),
            fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT).0 as u16,
            fAnyOperationsAborted: Default::default(),
            hNameMappings: std::ptr::null_mut(),
            lpszProgressTitle: PCWSTR::null(),
        };
        let code = unsafe { SHFileOperationW(&mut op) };
        if code == 0 && !op.fAnyOperationsAborted.as_bool() {
            return Ok(());
        }
        last_code = code;
        std::thread::sleep(std::time::Duration::from_millis(50 + attempt * 20));
    }
    Err(format!(
        "Could not move file to Recycle Bin (Windows error 0x{last_code:X}). It may be locked by another program."
    ))
}

pub fn delete_media_file(target: &Path, use_recycle_bin: bool) -> Result<(), String> {
    if use_recycle_bin {
        #[cfg(target_os = "windows")]
        {
            return move_file_to_recycle_bin(target);
        }
    }
    force_delete_media_file(target)
}

#[tauri::command]
pub async fn delete_clip(path: String, use_recycle_bin: Option<bool>) -> Result<(), String> {
    let recycle = use_recycle_bin.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        let canon_target = validate_clip_path(&path)?;
        if let Some(stem) = canon_target.file_name() {
            let s = stem.to_string_lossy().to_string();
            let _ = fs::remove_file(thumbnails_dir().join(format!("{s}.jpg")));
            let _ = fs::remove_file(thumbnails_dir().join(format!("{s}_960.jpg")));
            if let Ok(entries) = fs::read_dir(audio_cache_dir()) {
                let prefix = format!("{s}_track_");
                for entry in entries.flatten() {
                    if entry.file_name().to_string_lossy().starts_with(&prefix) {
                        let _ = fs::remove_file(entry.path());
                    }
                }
            }
        }
        delete_media_file(&canon_target, recycle)
            .map_err(|e| format!("Failed to delete clip: {e}"))?;
        crate::library::prune_deleted_path(&path);
        Ok(())
    })
    .await
    .map_err(|e| format!("Delete clip task failed: {e}"))?
}

#[tauri::command]
pub async fn open_clips_folder(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = resolve_clips_dir();
        let dir_str = dir.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        #[cfg(target_os = "windows")]
        {
            let _ = &app;
            Command::new("explorer.exe")
                .arg(&dir_str)
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {e}"))?;
            Ok(())
        }
        #[cfg(not(target_os = "windows"))]
        {
            app.opener()
                .open_path(&dir_str, None::<&str>)
                .map_err(|e| format!("Failed to open folder: {e}"))
        }
    })
    .await
    .map_err(|e| format!("Open folder task failed: {e}"))?
}

#[tauri::command]
pub async fn open_clip_file(app: AppHandle, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let canon = validate_media_path(&path)?;
        let clean = canon.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        app.opener()
            .open_path(&clean, None::<&str>)
            .map_err(|e| format!("Failed to open media file: {e}"))
    })
    .await
    .map_err(|e| format!("Open file task failed: {e}"))?
}

#[tauri::command]
pub async fn show_clip_in_files(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let canon = validate_media_path(&path)?;
        let clean = canon.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        #[cfg(target_os = "windows")]
        {
            Command::new("explorer.exe")
                .arg(format!("/select,{clean}"))
                .spawn()
                .map_err(|e| format!("Failed to reveal file in Explorer: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Reveal file task failed: {e}"))?
}

#[tauri::command]
pub async fn get_clip_details(path: String) -> Result<ClipDetails, String> {
    tauri::async_runtime::spawn_blocking(move || get_clip_details_sync(path))
        .await
        .map_err(|e| format!("Clip details task failed: {e}"))?
}

fn get_clip_details_sync(path: String) -> Result<ClipDetails, String> {
    let target = validate_clip_path(&path)?;
    let meta = fs::metadata(&target).map_err(|e| format!("Clip not found: {e}"))?;
    let modified = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
    let dt: DateTime<Local> = modified.into();

    let cfg = load_config();
    let ffprobe = locate_binary("ffprobe", cfg.custom_ffmpeg_dir.as_deref());
    let duration_seconds = probe_duration(ffprobe.as_deref(), &target);

    let mut resolution = None;
    let mut fps = None;
    let mut video_codec = None;
    let mut audio_codec = None;

    if let Some(ref probe) = ffprobe {
        let mut cmd = Command::new(probe);
        cmd.args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name,width,height,r_frame_rate",
            "-of",
            "json",
        ])
        .arg(&target);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        if let Ok(out) = cmd.output() {
            if out.status.success() {
                if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                    if let Some(streams) = val.get("streams").and_then(|s| s.as_array()) {
                        for st in streams {
                            let ctype = st.get("codec_type").and_then(|v| v.as_str());
                            let cname = st.get("codec_name").and_then(|v| v.as_str()).map(String::from);
                            if ctype == Some("video") && video_codec.is_none() {
                                video_codec = cname;
                                if let (Some(w), Some(h)) = (
                                    st.get("width").and_then(|v| v.as_u64()),
                                    st.get("height").and_then(|v| v.as_u64()),
                                ) {
                                    resolution = Some(format!("{w} × {h}"));
                                }
                                if let Some(rate) = st.get("r_frame_rate").and_then(|v| v.as_str()) {
                                    if let Some((num, den)) = rate.split_once('/') {
                                        if let (Ok(n), Ok(d)) = (num.parse::<f64>(), den.parse::<f64>()) {
                                            if d > 0.0 {
                                                fps = Some(format!("{:.0} FPS", n / d));
                                            }
                                        }
                                    }
                                }
                            } else if ctype == Some("audio") && audio_codec.is_none() {
                                audio_codec = cname;
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(ClipDetails {
        name: target
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| path.clone()),
        path: target.to_string_lossy().to_string(),
        size_bytes: meta.len(),
        created_at: dt.format("%b %d, %Y %H:%M").to_string(),
        duration_seconds,
        resolution,
        fps,
        video_codec,
        audio_codec,
    })
}

fn audio_cache_dir() -> PathBuf {
    let dir = app_data_dir().join("audio_cache");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn compute_waveform_peaks(ffmpeg: &Path, file: &Path, track_idx: usize, buckets: usize) -> Vec<f32> {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-v", "error", "-i"])
        .arg(file)
        .args([
            "-map",
            &format!("0:a:{track_idx}"),
            "-ac",
            "1",
            "-ar",
            "2000",
            "-f",
            "s16le",
            "pipe:1",
        ]);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let Ok(out) = cmd.output() else {
        return vec![0.15; buckets];
    };
    if !out.status.success() || out.stdout.len() < 4 {
        return vec![0.15; buckets];
    }

    let samples: Vec<i16> = out
        .stdout
        .chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]))
        .collect();

    if samples.is_empty() {
        return vec![0.15; buckets];
    }

    let step = (samples.len() as f64 / buckets as f64).max(1.0);
    let mut peaks = Vec::with_capacity(buckets);
    for b in 0..buckets {
        let start = (b as f64 * step) as usize;
        let end = (((b + 1) as f64 * step) as usize).min(samples.len());
        let max_amp = samples[start..end]
            .iter()
            .map(|&s| (s as f32 / 32768.0).abs())
            .fold(0.0f32, f32::max);
        // Perceptual root curve so quiet voices/audio are clearly visible
        let boosted = (max_amp * 1.35).min(1.0).powf(0.5);
        peaks.push(boosted.clamp(0.04, 1.0));
    }
    peaks
}

#[tauri::command]
pub async fn prepare_clip_audio_tracks(path: String) -> Result<Vec<ClipAudioTrack>, String> {
    tauri::async_runtime::spawn_blocking(move || prepare_clip_audio_tracks_sync(path))
        .await
        .map_err(|e| format!("Audio track task failed: {e}"))?
}

fn prepare_clip_audio_tracks_sync(path: String) -> Result<Vec<ClipAudioTrack>, String> {
    let target = validate_clip_path(&path)?;
    let cfg = load_config();
    let Some(ffprobe) = locate_binary("ffprobe", cfg.custom_ffmpeg_dir.as_deref()) else {
        return Ok(Vec::new());
    };
    let Some(ffmpeg) = locate_binary("ffmpeg", cfg.custom_ffmpeg_dir.as_deref()) else {
        return Ok(Vec::new());
    };

    let mut probe_cmd = Command::new(&ffprobe);
    probe_cmd
        .args([
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=index:stream_tags",
            "-of",
            "json",
        ])
        .arg(&target);
    #[cfg(target_os = "windows")]
    probe_cmd.creation_flags(CREATE_NO_WINDOW);

    let out = probe_cmd
        .output()
        .map_err(|e| format!("Failed to probe audio tracks: {e}"))?;
    if !out.status.success() {
        return Ok(Vec::new());
    }

    let val: serde_json::Value =
        serde_json::from_slice(&out.stdout).unwrap_or(serde_json::Value::Null);
    let Some(streams) = val.get("streams").and_then(|s| s.as_array()) else {
        return Ok(Vec::new());
    };

    let file_stem = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "clip".to_string());
    let cache = audio_cache_dir();

    let mut tracks = Vec::new();
    for (idx, st) in streams.iter().enumerate() {
        let tags = st.get("tags");
        let title_tag = tags
            .and_then(|t| t.get("title"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let handler_tag = tags
            .and_then(|t| t.get("handler_name"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "SoundHandler");

        let title = title_tag
            .or(handler_tag)
            .map(String::from)
            .unwrap_or_else(|| format!("Audio Track {}", idx + 1));

        // Skip the auto-mixed compatibility stream in the editor when separated tracks are present
        if streams.len() > 1 && idx == 0 && title == "All Audio" {
            continue;
        }

        let out_m4a = cache.join(format!("{file_stem}_track_{idx}.m4a"));
        if !out_m4a.is_file() || fs::metadata(&out_m4a).map(|m| m.len() == 0).unwrap_or(true) {
            let mut ext_cmd = Command::new(&ffmpeg);
            ext_cmd
                .args(["-y", "-i"])
                .arg(&target)
                .args(["-map", &format!("0:a:{idx}"), "-c", "copy"])
                .arg(&out_m4a);
            #[cfg(target_os = "windows")]
            ext_cmd.creation_flags(CREATE_NO_WINDOW);
            let _ = ext_cmd.output();
        }

        if out_m4a.is_file() {
            let peaks = compute_waveform_peaks(&ffmpeg, &target, idx, 720);
            tracks.push(ClipAudioTrack {
                index: idx,
                title,
                audio_path: out_m4a.to_string_lossy().to_string(),
                peaks,
            });
        }
    }

    Ok(tracks)
}

fn probe_audio_stream_titles(ffprobe: &Path, target: &Path) -> Vec<String> {
    let mut probe_cmd = Command::new(ffprobe);
    probe_cmd
        .args([
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=index:stream_tags",
            "-of",
            "json",
        ])
        .arg(target);
    #[cfg(target_os = "windows")]
    probe_cmd.creation_flags(CREATE_NO_WINDOW);

    let Ok(out) = probe_cmd.output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }

    let val: serde_json::Value =
        serde_json::from_slice(&out.stdout).unwrap_or(serde_json::Value::Null);
    let Some(streams) = val.get("streams").and_then(|s| s.as_array()) else {
        return Vec::new();
    };

    streams
        .iter()
        .enumerate()
        .map(|(idx, st)| {
            let tags = st.get("tags");
            let title_tag = tags
                .and_then(|t| t.get("title"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let handler_tag = tags
                .and_then(|t| t.get("handler_name"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "SoundHandler");

            title_tag
                .or(handler_tag)
                .map(String::from)
                .unwrap_or_else(|| format!("Audio Track {}", idx + 1))
        })
        .collect()
}

fn build_video_filter_complex(
    blur_filter: Option<&str>,
    aspect_mode: Option<&str>,
) -> Option<String> {
    let prefix = blur_filter.map(|bf| format!("{bf},")).unwrap_or_default();
    match aspect_mode.unwrap_or("original") {
        "9:16_crop" => Some(format!(
            "[0:v]{prefix}crop=trunc(min(iw\\,ih*9/16)/2)*2:trunc(min(ih\\,iw*16/9)/2)*2,scale=1080:1920,setsar=1[vout]"
        )),
        "9:16_blur" => Some(format!(
            "[0:v]{prefix}split=2[vbg][vfg];[vbg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:4,setsar=1[vbgb];[vfg]scale=1080:1920:force_original_aspect_ratio=decrease,setsar=1[vfgf];[vbgb][vfgf]overlay=(W-w)/2:(H-h)/2[vout]"
        )),
        "9:16_stretch" => Some(format!("[0:v]{prefix}scale=1080:1920,setsar=1[vout]")),
        "1:1_crop" => Some(format!(
            "[0:v]{prefix}crop=trunc(min(iw\\,ih)/2)*2:trunc(min(iw\\,ih)/2)*2,scale=1080:1080,setsar=1[vout]"
        )),
        "1:1_blur" => Some(format!(
            "[0:v]{prefix}split=2[vbg][vfg];[vbg]scale=1080:1080:force_original_aspect_ratio=increase,crop=1080:1080,boxblur=24:4,setsar=1[vbgb];[vfg]scale=1080:1080:force_original_aspect_ratio=decrease,setsar=1[vfgf];[vbgb][vfgf]overlay=(W-w)/2:(H-h)/2[vout]"
        )),
        "4:3_stretch" => Some(format!("[0:v]{prefix}scale=1440:1080,setsar=1[vout]")),
        "16:9_stretch" => Some(format!("[0:v]{prefix}scale=1920:1080,setsar=1[vout]")),
        "21:9_crop" => Some(format!(
            "[0:v]{prefix}crop=trunc(min(iw\\,ih*21/9)/2)*2:trunc(min(ih\\,iw*9/21)/2)*2,setsar=1[vout]"
        )),
        _ => blur_filter.map(|bf| format!("[0:v]{bf}[vout]")),
    }
}

#[tauri::command]
pub async fn trim_clip(
    path: String,
    start_seconds: f64,
    end_seconds: f64,
    replace: bool,
    audio_mix: Option<Vec<AudioTrackEdit>>,
    motion_blur: Option<String>,
    aspect_mode: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        trim_clip_sync(
            path,
            start_seconds,
            end_seconds,
            replace,
            audio_mix,
            motion_blur,
            aspect_mode,
        )
    })
    .await
    .map_err(|e| format!("Trim task failed: {e}"))?
}

fn trim_clip_sync(
    path: String,
    start_seconds: f64,
    end_seconds: f64,
    replace: bool,
    audio_mix: Option<Vec<AudioTrackEdit>>,
    motion_blur: Option<String>,
    aspect_mode: Option<String>,
) -> Result<String, String> {
    if !start_seconds.is_finite() || !end_seconds.is_finite() || end_seconds <= start_seconds + 0.1 {
        return Err("Invalid trim range.".into());
    }

    let clips_root = resolve_clips_dir();
    let canon_target = validate_clip_path(&path)?;

    let cfg = load_config();
    let ffmpeg = locate_binary("ffmpeg", cfg.custom_ffmpeg_dir.as_deref())
        .ok_or_else(|| "FFmpeg not found.".to_string())?;

    let stem = canon_target
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "clip".to_string());
    let ts = Local::now().format("%H-%M-%S").to_string();

    let (write_path, final_path) = if replace {
        let tmp = canon_target.with_file_name(format!(".tmp_snip_{ts}_{stem}.mp4"));
        (tmp, canon_target.clone())
    } else {
        let edits_dir = clips_root.join("Edits");
        fs::create_dir_all(&edits_dir)
            .map_err(|e| format!("Failed to create Edits subfolder: {e}"))?;
        let out = edits_dir.join(format!("{stem}_snip_{ts}.mp4"));
        (out.clone(), out)
    };

    let duration = (end_seconds - start_seconds).max(0.1);
    let mix_list = audio_mix.unwrap_or_default();
    let has_audio_edits = mix_list
        .iter()
        .any(|m| (m.volume - 1.0).abs() > 0.01);

    let blur_filter = match motion_blur.as_deref() {
        Some("light") => Some("tmix=frames=3:weights='1 2 1'"),
        Some("strong") => Some("tmix=frames=5:weights='1 2 4 2 1'"),
        _ => None,
    };
    let video_fc = build_video_filter_complex(blur_filter, aspect_mode.as_deref());

    let ffprobe = locate_binary("ffprobe", cfg.custom_ffmpeg_dir.as_deref());
    let source_duration = probe_duration(ffprobe.as_deref(), &canon_target);
    let is_trimmed = match source_duration {
        Some(total) => start_seconds > 0.05 || end_seconds < (total - 0.05),
        None => true,
    };

    let audio_titles = if has_audio_edits {
        ffprobe
            .as_deref()
            .map(|fp| probe_audio_stream_titles(fp, &canon_target))
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let rebuild_all_audio =
        has_audio_edits && audio_titles.len() > 1 && audio_titles[0] == "All Audio";

    let mut args = vec!["-y".to_string()];
    if is_trimmed {
        args.extend([
            "-ss".to_string(),
            format!("{start_seconds:.3}"),
            "-i".to_string(),
            canon_target.to_string_lossy().to_string(),
            "-t".to_string(),
            format!("{duration:.3}"),
        ]);
    } else {
        args.extend([
            "-i".to_string(),
            canon_target.to_string_lossy().to_string(),
        ]);
    }

    if video_fc.is_some() || rebuild_all_audio {
        let mut filter_parts: Vec<String> = Vec::new();
        let video_map = if let Some(ref vfc) = video_fc {
            filter_parts.push(vfc.clone());
            "[vout]".to_string()
        } else {
            "0:v?".to_string()
        };

        if rebuild_all_audio {
            let track_count = audio_titles.len() - 1;
            for idx in 1..audio_titles.len() {
                let vol = mix_list
                    .iter()
                    .find(|m| m.index == idx)
                    .map(|m| m.volume.clamp(0.0, 2.0))
                    .unwrap_or(1.0);
                filter_parts.push(format!(
                    "[0:a:{idx}]volume={vol:.3},asplit=2[a{idx}_mix][a{idx}_out]"
                ));
            }
            if track_count > 1 {
                let mix_inputs: String = (1..audio_titles.len())
                    .map(|idx| format!("[a{idx}_mix]"))
                    .collect();
                filter_parts.push(format!(
                    "{mix_inputs}amix=inputs={track_count}:duration=longest:normalize=0[amix]"
                ));
            } else {
                filter_parts.push("[a1_mix]anull[amix]".to_string());
            }
        }

        args.extend(["-filter_complex".to_string(), filter_parts.join(";")]);
        args.extend(["-map".to_string(), video_map]);
        if rebuild_all_audio {
            args.extend(["-map".to_string(), "[amix]".to_string()]);
            for idx in 1..audio_titles.len() {
                args.extend(["-map".to_string(), format!("[a{idx}_out]")]);
            }
        } else {
            args.extend(["-map".to_string(), "0:a?".to_string()]);
        }
    } else {
        args.extend(["-map".to_string(), "0".to_string()]);
    }

    if video_fc.is_none() && !is_trimmed {
        args.extend(["-c:v".to_string(), "copy".to_string()]);
    } else {
        args.extend([
            "-c:v".to_string(),
            "libx264".to_string(),
            "-preset".to_string(),
            "ultrafast".to_string(),
            "-crf".to_string(),
            "18".to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
        ]);
    }

    if has_audio_edits {
        if !rebuild_all_audio {
            for edit in &mix_list {
                let vol = edit.volume.clamp(0.0, 2.0);
                args.extend([
                    format!("-filter:a:{}", edit.index),
                    format!("volume={vol:.3}"),
                ]);
            }
        }
        args.extend([
            "-c:a".to_string(),
            "aac".to_string(),
            "-ar".to_string(),
            "48000".to_string(),
            "-ac".to_string(),
            "2".to_string(),
            "-b:a".to_string(),
            "192k".to_string(),
        ]);
        if rebuild_all_audio {
            for (idx, label) in audio_titles.iter().enumerate() {
                args.extend([
                    format!("-disposition:a:{idx}"),
                    if idx == 0 {
                        "default".to_string()
                    } else {
                        "0".to_string()
                    },
                    format!("-metadata:s:a:{idx}"),
                    format!("title={label}"),
                    format!("-metadata:s:a:{idx}"),
                    format!("handler_name={label}"),
                ]);
            }
        }
    } else {
        args.extend(["-c:a".to_string(), "copy".to_string()]);
    }

    args.extend([
        "-movflags".to_string(),
        "+faststart+use_metadata_tags".to_string(),
        write_path.to_string_lossy().to_string(),
    ]);

    let mut cmd = Command::new(&ffmpeg);
    cmd.args(&args);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd
        .output()
        .map_err(|e| format!("Failed to run FFmpeg trim: {e}"))?;
    if !out.status.success() {
        let _ = fs::remove_file(&write_path);
        let err = String::from_utf8_lossy(&out.stderr);
        let msg = format!("Failed to snip clip: {}", err.trim());
        crate::telemetry::report_error("clips.trim", &msg);
        return Err(msg);
    }

    if replace {
        if let Err(e) = fs::rename(&write_path, &final_path) {
            let _ = fs::copy(&write_path, &final_path)
                .map_err(|copy_err| format!("Failed to replace clip: {e} / {copy_err}"))?;
            let _ = fs::remove_file(&write_path);
        }
        // Invalidate cached thumbnail and audio tracks for the replaced file
        if let Some(file_name) = final_path.file_name().map(|n| n.to_string_lossy().to_string()) {
            let _ = fs::remove_file(thumbnails_dir().join(format!("{file_name}_960.jpg")));
            let _ = fs::remove_file(thumbnails_dir().join(format!("{file_name}.jpg")));
            if let Ok(entries) = fs::read_dir(audio_cache_dir()) {
                let prefix = format!("{file_name}_track_");
                for entry in entries.flatten() {
                    if entry.file_name().to_string_lossy().starts_with(&prefix) {
                        let _ = fs::remove_file(entry.path());
                    }
                }
            }
        }
    }

    Ok(final_path.to_string_lossy().to_string())
}
