use crate::config::{app_data_dir, default_clips_dir, load_config, save_config};
use serde::Serialize;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn silent_command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn silent_shell(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckStatus {
    Ready,
    Warning,
    Missing,
}

#[derive(Debug, Clone, Serialize)]
pub struct DependencyCheck {
    pub id: String,
    pub name: String,
    pub required: bool,
    pub status: CheckStatus,
    pub summary: String,
    pub detail: String,
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EncoderInfo {
    pub id: String,
    pub label: String,
    pub hardware: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct EnvironmentReport {
    pub checks: Vec<DependencyCheck>,
    pub all_required_ready: bool,
    pub setup_completed: bool,
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    pub encoders: Vec<EncoderInfo>,
    pub audio_devices: Vec<String>,
    pub gpus: Vec<String>,
    pub clips_dir: String,
    pub custom_ffmpeg_dir: Option<String>,
    pub app_bin_dir: String,
}

/// Locate a binary in custom dir, Moment's local bin, PATH, or common Windows install locations.
pub fn locate_binary(bin_name: &str, custom_dir: Option<&str>) -> Option<PathBuf> {
    let exe_name = if cfg!(target_os = "windows") && !bin_name.ends_with(".exe") {
        format!("{bin_name}.exe")
    } else {
        bin_name.to_string()
    };

    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(dir) = custom_dir {
        let p = PathBuf::from(dir);
        candidates.push(p.join(&exe_name));
        candidates.push(p.join("bin").join(&exe_name));
    }

    candidates.push(app_data_dir().join("bin").join(&exe_name));

    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("bin").join(&exe_name));
        }
    }

    if let Ok(path_var) = std::env::var("PATH") {
        for entry in std::env::split_paths(&path_var) {
            candidates.push(entry.join(&exe_name));
        }
    }

    #[cfg(target_os = "windows")]
    {
        candidates.push(PathBuf::from(r"C:\ffmpeg\bin").join(&exe_name));
        if let Some(local_app) = dirs::data_local_dir() {
            candidates.push(local_app.join("Microsoft").join("WinGet").join("Links").join(&exe_name));
            // Also check WinGet Gyan.FFmpeg package subdirectories if Links isn't on PATH yet
            let winget_pkgs = local_app.join("Microsoft").join("WinGet").join("Packages");
            if let Ok(entries) = fs::read_dir(&winget_pkgs) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if name.starts_with("Gyan.FFmpeg") {
                        if let Ok(sub) = fs::read_dir(entry.path()) {
                            for sub_entry in sub.flatten() {
                                candidates.push(sub_entry.path().join("bin").join(&exe_name));
                            }
                        }
                    }
                }
            }
        }
    }

    candidates.into_iter().find(|p| p.is_file())
}

fn check_binary_version(path: &Path) -> Option<String> {
    let out = silent_command(path).arg("-version").output().ok()?;
    if !out.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    stdout.lines().next().map(|l| l.trim().to_string())
}

#[cfg(target_os = "windows")]
fn has_mf_video_encoder(subtype: &windows::core::GUID, hardware_only: bool) -> bool {
    use windows::Win32::Media::MediaFoundation::{
        IMFActivate, MFMediaType_Video, MFShutdown, MFStartup, MFTEnumEx,
        MFT_CATEGORY_VIDEO_ENCODER, MFT_ENUM_FLAG_ASYNCMFT, MFT_ENUM_FLAG_HARDWARE,
        MFT_ENUM_FLAG_SORTANDFILTER, MFT_ENUM_FLAG_SYNCMFT, MFT_REGISTER_TYPE_INFO,
        MFSTARTUP_NOSOCKET, MF_VERSION,
    };
    use windows::Win32::System::Com::{
        CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_MULTITHREADED,
    };

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        if MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET).is_err() {
            CoUninitialize();
            return false;
        }

        let flags = if hardware_only {
            MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER
        } else {
            MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_ASYNCMFT | MFT_ENUM_FLAG_SORTANDFILTER
        };
        let out_info = MFT_REGISTER_TYPE_INFO {
            guidMajorType: MFMediaType_Video,
            guidSubtype: *subtype,
        };
        let mut activates: *mut Option<IMFActivate> = std::ptr::null_mut();
        let mut count: u32 = 0;

        let ok = MFTEnumEx(
            MFT_CATEGORY_VIDEO_ENCODER,
            flags,
            None,
            Some(&out_info),
            &mut activates,
            &mut count,
        )
        .is_ok();

        let found = ok && count > 0;
        if !activates.is_null() {
            let slice = std::slice::from_raw_parts_mut(activates, count as usize);
            for item in slice.iter_mut() {
                drop(item.take());
            }
            CoTaskMemFree(Some(activates as *const _));
        }

        let _ = MFShutdown();
        CoUninitialize();
        found
    }
}

fn detect_encoders(_ffmpeg_path: &Path) -> Vec<EncoderInfo> {
    let mut found = Vec::new();

    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Media::MediaFoundation::{
            MFVideoFormat_AV1, MFVideoFormat_H264, MFVideoFormat_HEVC,
        };

        if has_mf_video_encoder(&MFVideoFormat_H264, true) {
            found.push(EncoderInfo {
                id: "h264_mf".to_string(),
                label: "H.264 (AVC)".to_string(),
                hardware: true,
            });
        }
        if has_mf_video_encoder(&MFVideoFormat_HEVC, true) {
            found.push(EncoderInfo {
                id: "hevc_mf".to_string(),
                label: "H.265 (HEVC)".to_string(),
                hardware: true,
            });
        }
        if has_mf_video_encoder(&MFVideoFormat_AV1, true) {
            found.push(EncoderInfo {
                id: "av1_mf".to_string(),
                label: "AV1".to_string(),
                hardware: true,
            });
        }
        found.push(EncoderInfo {
            id: "h264_sw".to_string(),
            label: "H.264 Software".to_string(),
            hardware: false,
        });
    }

    #[cfg(not(target_os = "windows"))]
    {
        found.push(EncoderInfo {
            id: "h264_sw".to_string(),
            label: "H.264 Software".to_string(),
            hardware: false,
        });
    }

    found
}

fn detect_dshow_audio_devices(ffmpeg_path: &Path) -> Vec<String> {
    let Ok(out) = silent_command(ffmpeg_path)
        .args(["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"])
        .output()
    else {
        return Vec::new();
    };
    // FFmpeg prints dshow device list to stderr
    let stderr = String::from_utf8_lossy(&out.stderr);
    let mut devices = Vec::new();
    for line in stderr.lines() {
        if line.contains("(audio)") {
            if let Some(start) = line.find('"') {
                if let Some(end) = line[start + 1..].find('"') {
                    let name = line[start + 1..start + 1 + end].to_string();
                    if !devices.contains(&name) {
                        devices.push(name);
                    }
                }
            }
        }
    }
    devices
}

fn detect_windows_gpus() -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(out) = silent_shell("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name",
            ])
            .output()
        {
            if out.status.success() {
                return String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
        }
    }
    Vec::new()
}

fn detect_windows_sound_devices() -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(out) = silent_shell("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "Get-CimInstance Win32_SoundDevice | Where-Object {$_.Status -eq 'OK'} | Select-Object -ExpandProperty Name",
            ])
            .output()
        {
            if out.status.success() {
                return String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
        }
    }
    Vec::new()
}

pub fn run_environment_check() -> EnvironmentReport {
    let cfg = load_config();
    let custom_dir = cfg.custom_ffmpeg_dir.as_deref();

    let ffmpeg_path = locate_binary("ffmpeg", custom_dir);
    let ffprobe_path = locate_binary("ffprobe", custom_dir);

    let gpus = detect_windows_gpus();

    // 1. FFmpeg check
    let mut encoders = Vec::new();
    let mut audio_devices = Vec::new();

    let ffmpeg_check = if let Some(ref path) = ffmpeg_path {
        if let Some(ver) = check_binary_version(path) {
            encoders = detect_encoders(path);
            audio_devices = detect_dshow_audio_devices(path);
            DependencyCheck {
                id: "ffmpeg".into(),
                name: "Clip Processing Engine".into(),
                required: true,
                status: CheckStatus::Ready,
                summary: ver,
                detail: "Handles replay muxing, clip trimming, thumbnails, and audio waveforms.".into(),
                path: Some(path.to_string_lossy().to_string()),
            }
        } else {
            DependencyCheck {
                id: "ffmpeg".into(),
                name: "Clip Processing Engine".into(),
                required: true,
                status: CheckStatus::Missing,
                summary: "Found binary but failed to execute".into(),
                detail: "Required for saving instant replays, trimming clips, and thumbnails.".into(),
                path: Some(path.to_string_lossy().to_string()),
            }
        }
    } else {
        DependencyCheck {
            id: "ffmpeg".into(),
            name: "Clip Processing Engine".into(),
            required: true,
            status: CheckStatus::Missing,
            summary: "Not found on PATH or in Moment's local bin".into(),
            detail: "Required for saving instant replays, trimming clips, and generating thumbnails.".into(),
            path: None,
        }
    };

    // 2. Media Metadata Inspector check
    let ffprobe_check = if let Some(ref path) = ffprobe_path {
        if let Some(ver) = check_binary_version(path) {
            DependencyCheck {
                id: "ffprobe".into(),
                name: "Media Metadata Inspector".into(),
                required: true,
                status: CheckStatus::Ready,
                summary: ver,
                detail: "Reads clip duration, resolution, and frame rate for the library.".into(),
                path: Some(path.to_string_lossy().to_string()),
            }
        } else {
            DependencyCheck {
                id: "ffprobe".into(),
                name: "Media Metadata Inspector".into(),
                required: true,
                status: CheckStatus::Missing,
                summary: "Found binary but failed to execute".into(),
                detail: "Included alongside Clip Processing Engine; needed to inspect recorded clips.".into(),
                path: Some(path.to_string_lossy().to_string()),
            }
        }
    } else {
        DependencyCheck {
            id: "ffprobe".into(),
            name: "Media Metadata Inspector".into(),
            required: true,
            status: CheckStatus::Missing,
            summary: "Not found on PATH or in Moment's local bin".into(),
            detail: "Included with Clip Processing Engine. Needed to read clip metadata.".into(),
            path: None,
        }
    };

    // 3. Hardware Encoder / GPU check
    let hw_encoders: Vec<&EncoderInfo> = encoders.iter().filter(|e| e.hardware).collect();
    let gpu_check = if ffmpeg_path.is_none() {
        DependencyCheck {
            id: "encoder".into(),
            name: "Hardware Video Encoder".into(),
            required: false,
            status: if gpus.is_empty() {
                CheckStatus::Warning
            } else {
                CheckStatus::Ready
            },
            summary: if gpus.is_empty() {
                "Using Windows Media Foundation capture".into()
            } else {
                format!("Detected GPU: {} (native GPU capture ready)", gpus.join(", "))
            },
            detail: "NVENC, AMD AMF, or Intel QSV keep gameplay FPS high while clipping.".into(),
            path: None,
        }
    } else if !hw_encoders.is_empty() {
        let names: Vec<String> = hw_encoders.iter().map(|e| e.label.clone()).collect();
        DependencyCheck {
            id: "encoder".into(),
            name: "Hardware Video Encoder".into(),
            required: false,
            status: CheckStatus::Ready,
            summary: names.join(", "),
            detail: if gpus.is_empty() {
                "Hardware encoding available for low-overhead capture.".into()
            } else {
                format!("GPU: {}", gpus.join(", "))
            },
            path: None,
        }
    } else {
        DependencyCheck {
            id: "encoder".into(),
            name: "Hardware Video Encoder".into(),
            required: false,
            status: CheckStatus::Warning,
            summary: "No GPU encoder detected — will fall back to CPU".into(),
            detail: "Recording still works using CPU encoding, though GPU encoding is lighter.".into(),
            path: None,
        }
    };

    // 4. Audio devices check
    let fallback_sound = if audio_devices.is_empty() {
        detect_windows_sound_devices()
    } else {
        Vec::new()
    };
    let audio_check = if !audio_devices.is_empty() {
        DependencyCheck {
            id: "audio".into(),
            name: "Audio Capture Devices".into(),
            required: false,
            status: CheckStatus::Ready,
            summary: format!("{} DirectShow audio input(s) ready", audio_devices.len()),
            detail: audio_devices.join(" • "),
            path: None,
        }
    } else if !fallback_sound.is_empty() {
        DependencyCheck {
            id: "audio".into(),
            name: "Audio Capture Devices".into(),
            required: false,
            status: CheckStatus::Ready,
            summary: format!("{} Windows audio device(s) ready", fallback_sound.len()),
            detail: fallback_sound.join(" • "),
            path: None,
        }
    } else {
        DependencyCheck {
            id: "audio".into(),
            name: "Audio Capture Devices".into(),
            required: false,
            status: CheckStatus::Warning,
            summary: "No DirectShow audio inputs detected".into(),
            detail: "Video-only capture works; enable Stereo Mix or a microphone for audio.".into(),
            path: None,
        }
    };

    // 5. Clips storage check
    let clips_dir_path = cfg
        .clips_dir
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(default_clips_dir);

    let storage_ok = fs::create_dir_all(&clips_dir_path).is_ok()
        && fs::metadata(&clips_dir_path)
            .map(|m| !m.permissions().readonly())
            .unwrap_or(false);

    let storage_check = if storage_ok {
        DependencyCheck {
            id: "storage".into(),
            name: "Clips Storage Folder".into(),
            required: true,
            status: CheckStatus::Ready,
            summary: "Writable and ready".into(),
            detail: "Saved clips and instant replays will be stored here.".into(),
            path: Some(clips_dir_path.to_string_lossy().to_string()),
        }
    } else {
        DependencyCheck {
            id: "storage".into(),
            name: "Clips Storage Folder".into(),
            required: true,
            status: CheckStatus::Missing,
            summary: "Cannot write to clips folder".into(),
            detail: "Check folder permissions or choose another directory.".into(),
            path: Some(clips_dir_path.to_string_lossy().to_string()),
        }
    };

    let checks = vec![
        ffmpeg_check,
        ffprobe_check,
        gpu_check,
        audio_check,
        storage_check,
    ];

    let all_required_ready = checks
        .iter()
        .filter(|c| c.required)
        .all(|c| matches!(c.status, CheckStatus::Ready));

    EnvironmentReport {
        checks,
        all_required_ready,
        setup_completed: cfg.setup_completed,
        ffmpeg_path: ffmpeg_path.map(|p| p.to_string_lossy().to_string()),
        ffprobe_path: ffprobe_path.map(|p| p.to_string_lossy().to_string()),
        encoders,
        audio_devices,
        gpus,
        clips_dir: clips_dir_path.to_string_lossy().to_string(),
        custom_ffmpeg_dir: cfg.custom_ffmpeg_dir,
        app_bin_dir: app_data_dir().join("bin").to_string_lossy().to_string(),
    }
}

#[tauri::command]
pub async fn check_environment() -> EnvironmentReport {
    tauri::async_runtime::spawn_blocking(run_environment_check)
        .await
        .unwrap_or_else(|_| run_environment_check())
}

#[tauri::command]
pub fn complete_setup() -> Result<(), String> {
    let mut cfg = load_config();
    cfg.setup_completed = true;
    save_config(&cfg)
}

#[tauri::command]
pub fn set_custom_ffmpeg_dir(dir: String) -> Result<EnvironmentReport, String> {
    let trimmed = dir.trim().to_string();
    if !trimmed.is_empty() {
        let p = PathBuf::from(&trimmed);
        if !p.is_dir() {
            return Err("Selected FFmpeg path is not a valid directory.".into());
        }
    }
    let mut cfg = load_config();
    cfg.custom_ffmpeg_dir = if trimmed.is_empty() { None } else { Some(trimmed) };
    save_config(&cfg)?;
    Ok(run_environment_check())
}

#[tauri::command]
pub async fn pick_clips_dir(app: AppHandle) -> Result<Option<EnvironmentReport>, String> {
    #[cfg(not(target_os = "windows"))]
    {
        return Err("Native folder picker is currently only implemented on Windows.".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let cfg = load_config();
        let current = cfg
            .clips_dir
            .as_ref()
            .map(PathBuf::from)
            .unwrap_or_else(default_clips_dir);
        let current_escaped = current.to_string_lossy().replace('\'', "''");

        let ps_script = format!(
            r#"
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = 'Select Clips Storage Folder'
$dlg.SelectedPath = '{current_escaped}'
$dlg.ShowNewFolderButton = $true
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{
    Write-Output $dlg.SelectedPath
}}
"#
        );

        let out = silent_shell("powershell")
            .args(["-NoProfile", "-STA", "-Command", &ps_script])
            .output()
            .map_err(|e| format!("Failed to open folder picker: {e}"))?;

        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            return Err(format!("Folder picker error: {}", stderr.trim()));
        }

        let selected = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if selected.is_empty() {
            return Ok(None);
        }

        let mut updated_cfg = load_config();
        let old_dir = updated_cfg
            .clips_dir
            .as_ref()
            .map(PathBuf::from)
            .unwrap_or_else(default_clips_dir);
        let new_dir = PathBuf::from(&selected);

        if !crate::clips::same_dir_path(&old_dir, &new_dir) {
            if crate::clips::has_migratable_clips(&old_dir, &new_dir) {
                updated_cfg.previous_clips_dir = Some(old_dir.to_string_lossy().to_string());
            } else if updated_cfg
                .previous_clips_dir
                .as_ref()
                .is_some_and(|prev| crate::clips::same_dir_path(Path::new(prev), &new_dir))
            {
                updated_cfg.previous_clips_dir = None;
            }

            // If screenshots use the default `<clips_dir>/Screenshots` path, track migration for them too.
            if updated_cfg
                .screenshots_dir
                .as_ref()
                .map(|s| s.trim().is_empty())
                .unwrap_or(true)
            {
                let old_shots = old_dir.join("Screenshots");
                let new_shots = new_dir.join("Screenshots");
                if crate::clips::has_migratable_screenshots(&old_shots, &new_shots) {
                    updated_cfg.previous_screenshots_dir =
                        Some(old_shots.to_string_lossy().to_string());
                } else if updated_cfg
                    .previous_screenshots_dir
                    .as_ref()
                    .is_some_and(|prev| crate::clips::same_dir_path(Path::new(prev), &new_shots))
                {
                    updated_cfg.previous_screenshots_dir = None;
                }
            }
        }

        updated_cfg.clips_dir = Some(selected);
        save_config(&updated_cfg)?;
        crate::sync_asset_protocol_scope(&app);
        Ok(Some(run_environment_check()))
    }
}

#[tauri::command]
pub async fn install_ffmpeg_winget() -> Result<EnvironmentReport, String> {
    #[cfg(not(target_os = "windows"))]
    {
        return Err("Automatic winget install is only supported on Windows.".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let out = tokio_free_spawn_winget()?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let stdout = String::from_utf8_lossy(&out.stdout);
            return Err(format!(
                "winget install failed (exit {:?}): {} {}",
                out.status.code(),
                stdout.trim(),
                stderr.trim()
            ));
        }
        Ok(run_environment_check())
    }
}

#[cfg(target_os = "windows")]
fn tokio_free_spawn_winget() -> Result<std::process::Output, String> {
    silent_shell("winget")
        .args([
            "install",
            "--id",
            "Gyan.FFmpeg",
            "-e",
            "--source",
            "winget",
            "--accept-package-agreements",
            "--accept-source-agreements",
        ])
        .output()
        .map_err(|e| format!("Failed to launch winget: {e}"))
}

#[derive(Debug, Clone, Serialize)]
pub struct DownloadProgressEvent {
    pub id: String,
    pub title: String,
    pub stage: String,
    pub percent: Option<u8>,
    pub detail: String,
}

#[tauri::command]
pub async fn download_ffmpeg(app: AppHandle) -> Result<EnvironmentReport, String> {
    #[cfg(not(target_os = "windows"))]
    {
        return Err("Direct FFmpeg download is currently only implemented for Windows.".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || download_ffmpeg_blocking(&app))
            .await
            .map_err(|e| format!("Download task failed: {e}"))?
    }
}

#[cfg(target_os = "windows")]
fn download_ffmpeg_blocking(app: &AppHandle) -> Result<EnvironmentReport, String> {
    let emit_progress = |stage: &str, percent: Option<u8>, detail: &str| {
        let _ = app.emit(
            "download-progress",
            DownloadProgressEvent {
                id: "ffmpeg-download".to_string(),
                title: "Download Clip Tools".to_string(),
                stage: stage.to_string(),
                percent,
                detail: detail.to_string(),
            },
        );
    };

    emit_progress("downloading", Some(0), "Connecting to gyan.dev...");

    let bin_dir = app_data_dir().join("bin");
    fs::create_dir_all(&bin_dir)
        .map_err(|e| format!("Failed to create bin directory: {e}"))?;

    let bin_dir_str = bin_dir.to_string_lossy().replace('\'', "''");
    let ps_script = format!(
        r#"
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$dest = '{bin_dir_str}'
$work = Join-Path $dest '_tmp_dl'
$zip = Join-Path $work 'ffmpeg.zip'
$extract = Join-Path $work 'extract'
if (Test-Path $work) {{ Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }}
New-Item -ItemType Directory -Path $extract -Force | Out-Null

$handler = New-Object System.Net.Http.HttpClientHandler
$handler.AllowAutoRedirect = $true
$client = New-Object System.Net.Http.HttpClient($handler)
$client.Timeout = [TimeSpan]::FromMinutes(15)
$resp = $client.GetAsync('https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip', [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).Result
$resp.EnsureSuccessStatusCode() | Out-Null
$total = $resp.Content.Headers.ContentLength
$inStream = $resp.Content.ReadAsStreamAsync().Result
$outStream = [System.IO.File]::Create($zip)
$buf = New-Object byte[] 131072
$readTotal = [long]0
$lastPct = -1
try {{
    while (($n = $inStream.Read($buf, 0, $buf.Length)) -gt 0) {{
        $outStream.Write($buf, 0, $n)
        $readTotal += $n
        if ($total -and $total -gt 0) {{
            $pct = [int][Math]::Floor(($readTotal * 100.0) / $total)
            if ($pct -ne $lastPct) {{
                $lastPct = $pct
                $mb = [Math]::Round($readTotal / 1MB, 1)
                $totMb = [Math]::Round($total / 1MB, 1)
                [Console]::Out.WriteLine("PROGRESS|$pct|$mb / $totMb MB")
                [Console]::Out.Flush()
            }}
        }}
    }}
}} finally {{
    $outStream.Dispose()
    $inStream.Dispose()
    $resp.Dispose()
    $client.Dispose()
}}

[Console]::Out.WriteLine("STAGE|extracting|Verifying checksum & extracting clip processing tools...")
[Console]::Out.Flush()
try {{
    $shaClient = New-Object System.Net.Http.HttpClient
    $shaClient.Timeout = [TimeSpan]::FromSeconds(20)
    $expectedHash = ($shaClient.GetStringAsync('https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256').Result).Trim().Split()[0].ToLowerInvariant()
    $shaClient.Dispose()
    if ($expectedHash -match '^[0-9a-f]{{64}}$') {{
        $actualHash = (Get-FileHash -Path $zip -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualHash -ne $expectedHash) {{
            throw "Downloaded archive SHA-256 checksum mismatch (expected $expectedHash, got $actualHash)."
        }}
    }}
}} catch {{
    if ($_.Exception.Message -like '*mismatch*') {{ throw }}
}}
Expand-Archive -Path $zip -DestinationPath $extract -Force
$extractFull = [System.IO.Path]::GetFullPath($extract)
$ff = Get-ChildItem -Path $extract -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
$fp = Get-ChildItem -Path $extract -Recurse -Filter 'ffprobe.exe' | Select-Object -First 1
if (-not $ff -or -not $fp) {{ throw 'Could not find ffmpeg.exe or ffprobe.exe in downloaded archive.' }}
if (-not ([System.IO.Path]::GetFullPath($ff.FullName).StartsWith($extractFull)) -or -not ([System.IO.Path]::GetFullPath($fp.FullName).StartsWith($extractFull))) {{
    throw 'Refusing to extract binary outside staging directory.'
}}
Copy-Item $ff.FullName (Join-Path $dest 'ffmpeg.exe') -Force
Copy-Item $fp.FullName (Join-Path $dest 'ffprobe.exe') -Force
Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
[Console]::Out.WriteLine("STAGE|done|Clip processing tools installed.")
"#
    );

    let mut cmd = silent_shell("powershell");
    cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &ps_script])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to run download script: {e}"))?;

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("PROGRESS|") {
                let mut parts = rest.splitn(2, '|');
                let pct = parts.next().and_then(|p| p.parse::<u8>().ok());
                let detail = parts.next().unwrap_or("Downloading...");
                emit_progress("downloading", pct, detail);
            } else if let Some(rest) = trimmed.strip_prefix("STAGE|") {
                let mut parts = rest.splitn(2, '|');
                let stage = parts.next().unwrap_or("extracting");
                let detail = parts.next().unwrap_or("");
                let pct = if stage == "extracting" || stage == "done" {
                    Some(100)
                } else {
                    None
                };
                emit_progress(stage, pct, detail);
            }
        }
    }

    let out = child
        .wait_with_output()
        .map_err(|e| format!("Download process error: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let msg = format!("Clip tools download failed: {}", stderr.trim());
        emit_progress("error", None, &msg);
        return Err(msg);
    }

    Ok(run_environment_check())
}

#[tauri::command]
pub async fn uninstall_dependencies() -> Result<EnvironmentReport, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let bin_dir = app_data_dir().join("bin");
        if bin_dir.exists() {
            fs::remove_dir_all(&bin_dir)
                .map_err(|e| format!("Failed to remove dependencies folder: {e}"))?;
        }
        let mut cfg = load_config();
        if cfg.custom_ffmpeg_dir.is_some() {
            cfg.custom_ffmpeg_dir = None;
            save_config(&cfg)?;
        }
        Ok(run_environment_check())
    })
    .await
    .map_err(|e| format!("Uninstall task failed: {e}"))?
}
