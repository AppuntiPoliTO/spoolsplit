use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SlicerHookStatus {
    pub slicer_config_dir: Option<String>,
    pub total_user_profiles: usize,
    pub configured_profiles: usize,
    pub hook_command: String,
    pub profile_names: Vec<String>,
}

pub fn default_anycubic_config_dir() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("AnycubicSlicerNext"))
}

pub fn current_hook_exe_path() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("spoolsplit-hook.exe")))
        .unwrap_or_else(|| PathBuf::from("spoolsplit-hook.exe"))
}

pub fn format_hook_command(hook_exe: &Path) -> String {
    format!("\"{}\"", hook_exe.display())
}

pub fn find_anycubic_user_process_files(base_dir: &Path) -> Vec<PathBuf> {
    let user_root = base_dir.join("user");
    let Ok(user_entries) = std::fs::read_dir(&user_root) else {
        return Vec::new();
    };

    let mut files = Vec::new();
    for entry in user_entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let process_dir = path.join("process");
        let Ok(proc_entries) = std::fs::read_dir(&process_dir) else {
            continue;
        };
        for p_entry in proc_entries.flatten() {
            let fp = p_entry.path();
            if fp.is_file()
                && fp
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("json"))
                    .unwrap_or(false)
            {
                files.push(fp);
            }
        }
    }
    files.sort();
    files
}

fn is_spoolsplit_hook_entry(raw: &str) -> bool {
    raw.to_ascii_lowercase().contains("spoolsplit-hook")
}

fn entry_matches_command(raw: &str, expected_cmd: &str, hook_exe: &Path) -> bool {
    let norm = |s: &str| s.trim().trim_matches('"').replace('/', "\\").to_ascii_lowercase();
    norm(raw) == norm(expected_cmd) || norm(raw) == norm(&hook_exe.to_string_lossy())
}

pub fn inspect_slicer_hook_status(base_dir: &Path, hook_exe: &Path) -> SlicerHookStatus {
    let expected_cmd = format_hook_command(hook_exe);
    let config_dir_opt = base_dir
        .is_dir()
        .then(|| base_dir.to_string_lossy().to_string());
    let files = find_anycubic_user_process_files(base_dir);
    let mut configured = 0usize;
    let mut profile_names = Vec::new();

    for fp in &files {
        let label = fp
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| fp.to_string_lossy().to_string());
        profile_names.push(label);

        if let Ok(raw) = std::fs::read_to_string(fp) {
            if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) {
                if let Some(Value::Array(arr)) = obj.get("post_process") {
                    if arr
                        .iter()
                        .filter_map(|v| v.as_str())
                        .any(|s| entry_matches_command(s, &expected_cmd, hook_exe))
                    {
                        configured += 1;
                    }
                }
            }
        }
    }

    SlicerHookStatus {
        slicer_config_dir: config_dir_opt,
        total_user_profiles: files.len(),
        configured_profiles: configured,
        hook_command: expected_cmd,
        profile_names,
    }
}

pub fn inspect_default_slicer_hook_status() -> SlicerHookStatus {
    let hook_exe = current_hook_exe_path();
    match default_anycubic_config_dir() {
        Some(dir) => inspect_slicer_hook_status(&dir, &hook_exe),
        None => SlicerHookStatus {
            slicer_config_dir: None,
            total_user_profiles: 0,
            configured_profiles: 0,
            hook_command: format_hook_command(&hook_exe),
            profile_names: Vec::new(),
        },
    }
}

fn patch_profile_file(fp: &Path, expected_cmd: Option<&str>, hook_exe: &Path) -> Result<()> {
    let raw = std::fs::read_to_string(fp)
        .with_context(|| format!("Lettura profilo slicer fallita: {}", fp.display()))?;
    let mut val: Value = serde_json::from_str(&raw)
        .with_context(|| format!("JSON profilo slicer non valido: {}", fp.display()))?;
    let obj: &mut Map<String, Value> = val
        .as_object_mut()
        .ok_or_else(|| anyhow::anyhow!("Profilo non è un oggetto JSON: {}", fp.display()))?;

    let existing: Vec<Value> = match obj.get("post_process") {
        Some(Value::Array(arr)) => arr.clone(),
        _ => Vec::new(),
    };

    let mut next_arr: Vec<Value> = existing
        .into_iter()
        .filter(|v| {
            v.as_str()
                .map(|s| !is_spoolsplit_hook_entry(s))
                .unwrap_or(true)
        })
        .collect();

    if let Some(cmd) = expected_cmd {
        if !next_arr
            .iter()
            .filter_map(|v| v.as_str())
            .any(|s| entry_matches_command(s, cmd, hook_exe))
        {
            next_arr.push(Value::String(cmd.to_string()));
        }
    }

    if next_arr.is_empty() && obj.get("post_process").is_none() && expected_cmd.is_none() {
        return Ok(());
    }

    let current_matches = obj
        .get("post_process")
        .and_then(|v| v.as_array())
        .map(|arr| *arr == next_arr)
        .unwrap_or(false);
    if current_matches {
        return Ok(());
    }

    // Create one-time .bak backup before modifying any slicer profile
    let bak_path = fp.with_extension("json.bak");
    if !bak_path.exists() {
        let _ = std::fs::copy(fp, &bak_path);
    }

    obj.insert("post_process".to_string(), Value::Array(next_arr));
    let serialized = serde_json::to_string_pretty(&val)?;
    let tmp_path = fp.with_extension("json.tmp");
    std::fs::write(&tmp_path, serialized)?;
    std::fs::rename(&tmp_path, fp)?;
    Ok(())
}

pub fn install_slicer_hook_in_dir(base_dir: &Path, hook_exe: &Path) -> Result<SlicerHookStatus> {
    let expected_cmd = format_hook_command(hook_exe);
    for fp in find_anycubic_user_process_files(base_dir) {
        patch_profile_file(&fp, Some(&expected_cmd), hook_exe)?;
    }
    Ok(inspect_slicer_hook_status(base_dir, hook_exe))
}

pub fn remove_slicer_hook_in_dir(base_dir: &Path, hook_exe: &Path) -> Result<SlicerHookStatus> {
    for fp in find_anycubic_user_process_files(base_dir) {
        patch_profile_file(&fp, None, hook_exe)?;
    }
    Ok(inspect_slicer_hook_status(base_dir, hook_exe))
}

pub fn install_default_slicer_hook() -> Result<SlicerHookStatus> {
    let base_dir = default_anycubic_config_dir()
        .ok_or_else(|| anyhow::anyhow!("Cartella AppData AnycubicSlicerNext non trovata"))?;
    let hook_exe = current_hook_exe_path();
    install_slicer_hook_in_dir(&base_dir, &hook_exe)
}

pub fn remove_default_slicer_hook() -> Result<SlicerHookStatus> {
    let base_dir = default_anycubic_config_dir()
        .ok_or_else(|| anyhow::anyhow!("Cartella AppData AnycubicSlicerNext non trovata"))?;
    let hook_exe = current_hook_exe_path();
    remove_slicer_hook_in_dir(&base_dir, &hook_exe)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn install_is_idempotent_updates_stale_path_and_removes_cleanly() {
        let root = std::env::temp_dir().join(format!("spoolsplit_slicer_{}", Uuid::new_v4()));
        let proc_dir = root.join("user").join("505046").join("process");
        let backup_proc_dir = root
            .join("user_backup-v2.0.0.8")
            .join("505046")
            .join("process");
        std::fs::create_dir_all(&proc_dir).unwrap();
        std::fs::create_dir_all(&backup_proc_dir).unwrap();

        let prof_a = proc_dir.join("bau.json");
        let prof_b = proc_dir.join("veloce.json");
        let backup_prof = backup_proc_dir.join("bau.json");

        std::fs::write(
            &prof_a,
            r#"{"name": "bau", "post_process": ["\"C:\\Old\\spoolsplit-hook.exe\"", "\"C:\\Tools\\other.exe\""]}"#,
        )
        .unwrap();
        std::fs::write(&prof_b, r#"{"name": "veloce"}"#).unwrap();
        std::fs::write(&backup_prof, r#"{"name": "backup_only"}"#).unwrap();

        let hook_exe = PathBuf::from(r"C:\Users\marco\AppData\Local\SpoolSplit\spoolsplit-hook.exe");

        // 1st install
        let st1 = install_slicer_hook_in_dir(&root, &hook_exe).unwrap();
        assert_eq!(st1.total_user_profiles, 2);
        assert_eq!(st1.configured_profiles, 2);
        assert!(prof_a.with_extension("json.bak").exists());

        // Check backup folder was untouched
        let backup_content = std::fs::read_to_string(&backup_prof).unwrap();
        assert!(!backup_content.contains("spoolsplit-hook"));

        // Check other script preserved + stale path replaced once
        let val_a: Value = serde_json::from_str(&std::fs::read_to_string(&prof_a).unwrap()).unwrap();
        let arr_a = val_a["post_process"].as_array().unwrap();
        assert_eq!(arr_a.len(), 2);
        assert_eq!(arr_a[0].as_str().unwrap(), "\"C:\\Tools\\other.exe\"");
        assert!(arr_a[1].as_str().unwrap().contains("SpoolSplit\\spoolsplit-hook.exe"));

        // 2nd install must be idempotent (no duplicate entries)
        let st2 = install_slicer_hook_in_dir(&root, &hook_exe).unwrap();
        assert_eq!(st2.configured_profiles, 2);
        let val_a2: Value = serde_json::from_str(&std::fs::read_to_string(&prof_a).unwrap()).unwrap();
        assert_eq!(val_a2["post_process"].as_array().unwrap().len(), 2);

        // Remove must strip only spoolsplit-hook and preserve other.exe
        let st3 = remove_slicer_hook_in_dir(&root, &hook_exe).unwrap();
        assert_eq!(st3.configured_profiles, 0);
        let val_a3: Value = serde_json::from_str(&std::fs::read_to_string(&prof_a).unwrap()).unwrap();
        let arr_a3 = val_a3["post_process"].as_array().unwrap();
        assert_eq!(arr_a3.len(), 1);
        assert_eq!(arr_a3[0].as_str().unwrap(), "\"C:\\Tools\\other.exe\"");

        let _ = std::fs::remove_dir_all(&root);
    }
}
