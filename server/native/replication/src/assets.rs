//! The server's files: the repository root (vendor/, tools/, assets/,
//! places/), the local asset store (`assets/index.json`: asset id -> blob)
//! and the client's own content files (`client/engine/webclient/content`).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

/// The repository's root: REGGIE_ROOT, else the first folder up from the
/// program (or the working directory) that has `gameserver/schema`.
pub fn root() -> &'static Path {
    static ROOT: OnceLock<PathBuf> = OnceLock::new();
    ROOT.get_or_init(|| {
        if let Some(r) = std::env::var_os("REGGIE_ROOT") {
            return PathBuf::from(r);
        }
        let looks = |p: &Path| p.join("gameserver").join("schema").is_dir();
        let mut starts = Vec::new();
        if let Ok(cwd) = std::env::current_dir() {
            starts.push(cwd);
        }
        if let Ok(exe) = std::env::current_exe() {
            starts.push(exe);
        }
        for start in starts {
            for dir in start.ancestors() {
                if looks(dir) {
                    return dir.to_path_buf();
                }
            }
        }
        std::env::current_dir().unwrap_or_default()
    })
}

/// The asset store's index: asset id -> blob hash. Read again when assets/index.json changes (looked at every 2 seconds, and
/// at once when an id is not in it: the host has just downloaded it, e.g. an avatar's items or a model a script asked Roblox for): the
/// host adds a joining player's outfit items to the store just before the join, and a game process that started earlier (the first
/// server of a place starts with Host Online) used to keep the index it read first, so those players came in without their items.
fn index(recheck_now: bool) -> Arc<HashMap<String, String>> {
    struct Cached {
        checked: Instant,
        stamp: Option<(SystemTime, u64)>,
        map: Arc<HashMap<String, String>>,
    }
    static INDEX: Mutex<Option<Cached>> = Mutex::new(None);
    let file = root().join("assets").join("index.json");
    let mut guard = INDEX.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(c) = guard.as_ref() {
        if c.checked.elapsed() < Duration::from_millis(if recheck_now { 5 } else { 2000 }) {
            return c.map.clone();
        }
    }
    let stamp = std::fs::metadata(&file).ok().and_then(|m| Some((m.modified().ok()?, m.len())));
    if let Some(c) = guard.as_mut() {
        if c.stamp == stamp {
            c.checked = Instant::now();
            return c.map.clone();
        }
    }
    let mut out = HashMap::new();
    if let Ok(text) = std::fs::read(&file) {
        if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&text) {
            if let Some(ids) = json.get("ids").and_then(|v| v.as_object()) {
                for (id, entry) in ids {
                    let hash = entry.get("hash").and_then(|h| h.as_str()).unwrap_or("").to_string();
                    out.insert(id.clone(), hash);
                }
            }
        } else if let Some(c) = guard.as_ref() {
            // Caught mid-write: keep what there was, look again soon.
            return c.map.clone();
        }
    }
    let map = Arc::new(out);
    *guard = Some(Cached { checked: Instant::now(), stamp, map: map.clone() });
    map
}

/// Whether the asset store has the asset.
pub fn has_asset(id: &str) -> bool {
    index(false).contains_key(id) || index(true).contains_key(id)
}

/// The asset's file in the store, if it has one.
pub fn asset_file(id: &str) -> Option<PathBuf> {
    let mut all = index(false);
    if !all.contains_key(id) {
        all = index(true);
    }
    let hash = all.get(id)?;
    if hash.is_empty() {
        return None;
    }
    Some(root().join("assets").join("blobs").join(hash))
}

/// Whether the client build ships this content file (`rbxasset://<path>`), case-insensitively.
pub fn content_file_exists(path: &str) -> bool {
    static FILES: OnceLock<HashSet<String>> = OnceLock::new();
    let files = FILES.get_or_init(|| {
        let mut set = HashSet::new();
        fn walk(dir: &Path, prefix: &str, set: &mut HashSet<String>) {
            let Ok(entries) = std::fs::read_dir(dir) else { return };
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                if e.file_type().is_ok_and(|t| t.is_dir()) {
                    walk(&e.path(), &format!("{prefix}{name}/"), set);
                } else {
                    set.insert(format!("{prefix}{name}").to_lowercase());
                }
            }
        }
        walk(&root().join("..").join("client").join("engine").join("webclient").join("content"), "", &mut set);
        set
    });
    files.contains(&path.replace('\\', "/").to_lowercase())
}

/// `storedAsset(content)`: an rbxasset:// file the client ships, or an asset id the store has.
pub fn stored_asset(content: &str) -> bool {
    let lower = content.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("rbxasset://") {
        let path = &content[content.len() - rest.len()..];
        return content_file_exists(path);
    }
    // /(?:rbxassetid:\/\/|[?&]id=|^)(\d{3,})\s*$/i
    let trimmed = content.trim_end_matches(|c: char| c.is_whitespace());
    let digits_start = trimmed.len() - trimmed.bytes().rev().take_while(|b| b.is_ascii_digit()).count();
    let digits = &trimmed[digits_start..];
    if digits.len() < 3 {
        return false;
    }
    let before = trimmed[..digits_start].to_ascii_lowercase();
    let ok = before.is_empty() || before.ends_with("rbxassetid://") || before.ends_with("?id=") || before.ends_with("&id=");
    ok && has_asset(digits)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The index is read again when the host changes it (a joining player's items are added after a process has started).
    #[test]
    fn index_follows_the_file() {
        let dir = std::env::temp_dir().join(format!("reggie-assets-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::env::set_var("REGGIE_ROOT", &dir);
        let file = dir.join("assets").join("index.json");
        std::fs::write(&file, br#"{"ids":{"111":{"hash":"aaaa"}}}"#).unwrap();
        assert!(has_asset("111"));
        assert!(!has_asset("222"));
        std::fs::write(&file, br#"{"ids":{"111":{"hash":"aaaa"},"222":{"hash":"bbbbbbbb"}}}"#).unwrap();
        // Looked at again within a couple of seconds.
        let mut seen = false;
        for _ in 0..50 {
            if has_asset("222") {
                seen = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(seen, "a new item in index.json is found without a restart");
        assert!(asset_file("222").unwrap().ends_with("bbbbbbbb"));
        // A half-written file keeps what was known.
        std::fs::write(&file, b"{\"ids\":{\"111\"").unwrap();
        std::thread::sleep(Duration::from_millis(2200));
        assert!(has_asset("222"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
