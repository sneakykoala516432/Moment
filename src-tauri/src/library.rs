use crate::config::app_data_dir;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

static META_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryFolder {
    pub id: String,
    pub name: String,
    pub kind: String, // "clips" | "screenshots"
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LibraryMeta {
    #[serde(default)]
    pub favorites: Vec<String>,
    #[serde(default)]
    pub folders: Vec<LibraryFolder>,
    #[serde(default)]
    pub folder_items: HashMap<String, String>, // item path -> folder_id
    #[serde(default)]
    pub bookmarks: HashMap<String, Vec<f64>>, // clip path -> sorted timestamps (seconds)
}

fn meta_path() -> PathBuf {
    app_data_dir().join("library_meta.json")
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn load_meta_unlocked() -> LibraryMeta {
    let path = meta_path();
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(meta) = serde_json::from_str::<LibraryMeta>(&raw) {
            return meta;
        }
    }
    let bak = path.with_file_name("library_meta.json.bak");
    if let Ok(raw) = fs::read_to_string(&bak) {
        if let Ok(meta) = serde_json::from_str::<LibraryMeta>(&raw) {
            return meta;
        }
    }
    LibraryMeta::default()
}

fn save_meta_unlocked(meta: &LibraryMeta) -> Result<(), String> {
    let path = meta_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create metadata dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(meta)
        .map_err(|e| format!("Failed to serialize library metadata: {e}"))?;
    let tmp = path.with_file_name("library_meta.json.tmp");
    let bak = path.with_file_name("library_meta.json.bak");
    fs::write(&tmp, &json).map_err(|e| format!("Failed to write library metadata temp: {e}"))?;
    if path.is_file() {
        let _ = fs::copy(&path, &bak);
    }
    if fs::rename(&tmp, &path).is_err() {
        fs::write(&path, &json).map_err(|e| format!("Failed to write library metadata: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

#[tauri::command]
pub fn get_library_meta() -> LibraryMeta {
    let _guard = META_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load_meta_unlocked()
}

#[tauri::command]
pub fn toggle_favorite(paths: Vec<String>, favorite: bool) -> Result<LibraryMeta, String> {
    let _guard = META_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut meta = load_meta_unlocked();
    for p in paths {
        let trimmed = p.trim();
        if trimmed.is_empty() {
            continue;
        }
        if favorite {
            if !meta.favorites.iter().any(|x| x == trimmed) {
                meta.favorites.push(trimmed.to_string());
            }
        } else {
            meta.favorites.retain(|x| x != trimmed);
        }
    }
    save_meta_unlocked(&meta)?;
    Ok(meta)
}

#[tauri::command]
pub fn create_library_folder(kind: String, name: String) -> Result<LibraryMeta, String> {
    let clean_name: String = name
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(60)
        .collect();
    if clean_name.is_empty() {
        return Err("Folder name cannot be empty.".into());
    }
    let clean_kind = match kind.as_str() {
        "clips" | "screenshots" => kind,
        _ => return Err("Invalid folder kind.".into()),
    };

    let _guard = META_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut meta = load_meta_unlocked();
    if meta
        .folders
        .iter()
        .any(|f| f.kind == clean_kind && f.name.eq_ignore_ascii_case(&clean_name))
    {
        return Err(format!("A folder named \"{clean_name}\" already exists."));
    }

    let ts = now_ms();
    let id = format!("fld_{ts}_{}", meta.folders.len() + 1);
    meta.folders.push(LibraryFolder {
        id,
        name: clean_name,
        kind: clean_kind,
        created_at: ts,
    });
    save_meta_unlocked(&meta)?;
    Ok(meta)
}

#[tauri::command]
pub fn rename_library_folder(folder_id: String, name: String) -> Result<LibraryMeta, String> {
    let clean_name: String = name
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(60)
        .collect();
    if clean_name.is_empty() {
        return Err("Folder name cannot be empty.".into());
    }

    let _guard = META_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut meta = load_meta_unlocked();
    let target_kind = meta
        .folders
        .iter()
        .find(|f| f.id == folder_id)
        .map(|f| f.kind.clone())
        .ok_or_else(|| "Folder not found.".to_string())?;

    if meta
        .folders
        .iter()
        .any(|f| f.id != folder_id && f.kind == target_kind && f.name.eq_ignore_ascii_case(&clean_name))
    {
        return Err(format!("A folder named \"{clean_name}\" already exists."));
    }

    if let Some(folder) = meta.folders.iter_mut().find(|f| f.id == folder_id) {
        folder.name = clean_name;
    }
    save_meta_unlocked(&meta)?;
    Ok(meta)
}

#[tauri::command]
pub fn delete_library_folder(folder_id: String) -> Result<LibraryMeta, String> {
    let _guard = META_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut meta = load_meta_unlocked();
    meta.folders.retain(|f| f.id != folder_id);
    meta.folder_items.retain(|_, fid| fid != &folder_id);
    save_meta_unlocked(&meta)?;
    Ok(meta)
}

#[tauri::command]
pub fn assign_items_to_folder(
    paths: Vec<String>,
    folder_id: Option<String>,
) -> Result<LibraryMeta, String> {
    let _guard = META_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut meta = load_meta_unlocked();
    if let Some(ref fid) = folder_id {
        if !meta.folders.iter().any(|f| &f.id == fid) {
            return Err("Target folder not found.".into());
        }
    }
    for p in paths {
        let trimmed = p.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(ref fid) = folder_id {
            meta.folder_items.insert(trimmed.to_string(), fid.clone());
        } else {
            meta.folder_items.remove(trimmed);
        }
    }
    save_meta_unlocked(&meta)?;
    Ok(meta)
}

pub fn get_clip_bookmarks(path: &str) -> Vec<f64> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let _guard = META_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let meta = load_meta_unlocked();
    meta.bookmarks
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(trimmed))
        .map(|(_, v)| v.clone())
        .unwrap_or_default()
}

pub fn set_clip_bookmarks_inner(path: &str, timestamps: Vec<f64>) -> Result<LibraryMeta, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Clip path cannot be empty.".into());
    }
    let mut clean: Vec<f64> = timestamps
        .into_iter()
        .filter(|t| t.is_finite() && *t >= 0.0)
        .map(|t| (t * 100.0).round() / 100.0)
        .collect();
    clean.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mut deduped: Vec<f64> = Vec::with_capacity(clean.len());
    for t in clean {
        if deduped.last().map(|&prev| (t - prev).abs() >= 0.15).unwrap_or(true) {
            deduped.push(t);
        }
    }

    let _guard = META_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut meta = load_meta_unlocked();
    meta.bookmarks
        .retain(|k, _| !k.eq_ignore_ascii_case(trimmed));
    if !deduped.is_empty() {
        meta.bookmarks.insert(trimmed.to_string(), deduped);
    }
    save_meta_unlocked(&meta)?;
    Ok(meta)
}

#[tauri::command]
pub fn set_clip_bookmarks(path: String, timestamps: Vec<f64>) -> Result<LibraryMeta, String> {
    set_clip_bookmarks_inner(&path, timestamps)
}

/// Remove a deleted clip/screenshot path from favorites and folder assignments
/// so deleted filenames do not linger in metadata on disk.
pub fn prune_deleted_path(path: &str) {
    prune_deleted_paths(&[path.to_string()]);
}

/// Batch-remove multiple deleted clip/screenshot paths from favorites, folder
/// assignments, and bookmarks in a single atomic load/save of `library_meta.json`.
pub fn prune_deleted_paths(paths: &[String]) {
    let targets: Vec<&str> = paths
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if targets.is_empty() {
        return;
    }
    let _guard = META_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut meta = load_meta_unlocked();
    let before_fav = meta.favorites.len();
    let before_folders = meta.folder_items.len();
    let before_bookmarks = meta.bookmarks.len();

    meta.favorites
        .retain(|x| !targets.iter().any(|t| x.eq_ignore_ascii_case(t)));
    meta.folder_items
        .retain(|k, _| !targets.iter().any(|t| k.eq_ignore_ascii_case(t)));
    meta.bookmarks
        .retain(|k, _| !targets.iter().any(|t| k.eq_ignore_ascii_case(t)));

    if meta.favorites.len() != before_fav
        || meta.folder_items.len() != before_folders
        || meta.bookmarks.len() != before_bookmarks
    {
        let _ = save_meta_unlocked(&meta);
    }
}
