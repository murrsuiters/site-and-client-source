//! A place's DataStores in one JSON file that several game servers use at
//! the same time (`gameserver/datastore-file.mjs`, the same file format):
//!
//! ```text
//! { "version": 2, "stores": { "<kind>/<name>/<scope>": { key: { "t": ms, "v": value } | { "t": ms, "d": 1 } } } }
//! ```
//!
//! Every value carries the time it was written; a save takes a lock file,
//! reads the file again, keeps the newer value of each key and writes the
//! result; a read first takes in the file if another server changed it.
//! Files from before (no version: `{ id: { key: value } }`) are read as
//! written at time 0. Saves happen DATASTORE_SAVE_MS (200) after a change,
//! and on exit.

use crate::json::{self, Js, Obj};
use std::path::PathBuf;
use std::time::Duration;

const LOCK_STALE_MS: f64 = 10_000.0;

#[derive(Clone, Debug)]
struct Entry {
    t: f64,
    /// None: deleted (`{ t, d: 1 }`).
    v: Option<Js>,
    /// The entry as read from the file (kept as it is when written back).
    raw: Option<Js>,
}

/// The DataStores of a place (see the module docs).
pub struct DataStoreFile {
    file: Option<PathBuf>,
    /// id -> (key -> entry), in the order Node.js's Maps have them.
    stores: Vec<(String, Vec<(String, Entry)>)>,
    dirty: bool,
    seen: Option<(u128, u64)>,
    clock: f64,
    /// When the pending save is due (ms).
    save_at: Option<f64>,
    pub log: Vec<String>,
}

fn save_delay() -> f64 {
    std::env::var("DATASTORE_SAVE_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(200.0)
}

fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

impl DataStoreFile {
    /// file: the JSON file, or None to keep everything in memory.
    pub fn new(file: Option<PathBuf>, _clock: f64, log: &mut Vec<String>) -> DataStoreFile {
        let mut d = DataStoreFile { file, stores: Vec::new(), dirty: false, seen: None, clock: 0.0, save_at: None, log: Vec::new() };
        d.refresh();
        log.append(&mut d.log);
        d
    }

    fn now(&mut self) -> f64 {
        self.clock = rbx_net::js::max(now_ms(), self.clock + 1.0);
        self.clock
    }

    fn stamp(&self) -> Option<(u128, u64)> {
        let meta = std::fs::metadata(self.file.as_ref()?).ok()?;
        let mtime = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
        Some((mtime, meta.len()))
    }

    /// Takes in what is on disk if the file changed since we last looked.
    fn refresh(&mut self) {
        if self.file.is_none() {
            return;
        }
        let Some(stamp) = self.stamp() else { return };
        if Some(stamp) == self.seen {
            return;
        }
        let stores = self.read();
        self.merge(stores);
        self.seen = Some(stamp);
    }

    fn read(&mut self) -> Js {
        let file = self.file.clone().unwrap();
        let parsed = std::fs::read_to_string(&file).map_err(|e| e.to_string()).and_then(|t| json::parse(t.trim_start_matches('\u{feff}')));
        match parsed {
            Ok(data) => {
                if data.get("version") == &Js::Num(2.0) && data.get("stores").truthy() {
                    return data.get("stores").clone();
                }
                // The format from before: plain values, as if written at time 0.
                let mut out = Obj::new();
                if let Some(o) = data.as_obj() {
                    for (id, entries) in o.iter() {
                        let mut store = Obj::new();
                        if let Some(e) = entries.as_obj() {
                            for (key, value) in e.iter() {
                                store.set(key, json::obj([("t", Js::Num(0.0)), ("v", value.clone())]));
                            }
                        }
                        out.set(id, Js::object(store));
                    }
                }
                Js::object(out)
            }
            Err(e) => {
                if file.exists() {
                    self.log.push(format!("[datastore] could not read {}: {e}", file.display()));
                }
                Js::object(Obj::new())
            }
        }
    }

    /// Keeps the newer entry of each key.
    fn merge(&mut self, stores: Js) {
        let Some(o) = stores.as_obj() else { return };
        for (id, entries) in o.iter() {
            let at = match self.stores.iter().position(|(k, _)| k == id) {
                Some(i) => i,
                None => {
                    self.stores.push((id.to_string(), Vec::new()));
                    self.stores.len() - 1
                }
            };
            let Some(entries) = entries.as_obj() else { continue };
            for (key, entry) in entries.iter() {
                let Some(t) = entry.get("t").as_num() else { continue };
                if !entry.truthy() {
                    continue;
                }
                let store = &mut self.stores[at].1;
                let value = if entry.get("d").truthy() { None } else { Some(entry.get("v").clone()) };
                let e = Entry { t, v: value, raw: Some(entry.clone()) };
                match store.iter_mut().find(|(k, _)| k == key) {
                    Some(mine) => {
                        if t > mine.1.t {
                            mine.1 = e;
                        }
                    }
                    None => store.push((key.to_string(), e)),
                }
                if t > self.clock {
                    self.clock = t;
                }
            }
        }
    }

    pub fn get(&mut self, id: &str, key: &str) -> Option<Js> {
        self.refresh();
        let e = self.stores.iter().find(|(k, _)| k == id)?.1.iter().find(|(k, _)| k == key)?;
        match &e.1.v {
            Some(v) if !matches!(v, Js::Undef) => Some(v.clone()),
            _ => None,
        }
    }

    /// [key, value] of every key of a store that has a value.
    pub fn entries(&mut self, id: &str) -> Vec<(String, Js)> {
        self.refresh();
        match self.stores.iter().find(|(k, _)| k == id) {
            Some((_, s)) => s.iter().filter_map(|(k, e)| e.v.clone().map(|v| (k.clone(), v))).collect(),
            None => Vec::new(),
        }
    }

    /// value null or undefined removes the key.
    pub fn set(&mut self, id: &str, key: &str, value: Js, clock: f64) {
        self.refresh();
        let t = self.now();
        let at = match self.stores.iter().position(|(k, _)| k == id) {
            Some(i) => i,
            None => {
                self.stores.push((id.to_string(), Vec::new()));
                self.stores.len() - 1
            }
        };
        let e = Entry { t, v: if value.is_nullish() { None } else { Some(value) }, raw: None };
        let store = &mut self.stores[at].1;
        match store.iter_mut().find(|(k, _)| k == key) {
            Some(x) => x.1 = e,
            None => store.push((key.to_string(), e)),
        }
        self.dirty = true;
        if self.file.is_some() && self.save_at.is_none() {
            self.save_at = Some(clock + save_delay());
        }
    }

    /// Whether the save after a change is due.
    pub fn save_due(&self, clock: f64) -> bool {
        self.save_at.is_some_and(|at| at <= clock)
    }

    /// Writes what changed here, merged with what other servers saved meanwhile.
    pub fn save(&mut self) -> Result<(), String> {
        self.save_at = None;
        let Some(file) = self.file.clone() else { return Ok(()) };
        if !self.dirty {
            return Ok(());
        }
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let lock = self.lock(&file);
        let result = (|| {
            let stores = self.read();
            self.merge(stores);
            let mut out = Obj::new();
            for (id, store) in &self.stores {
                if store.is_empty() {
                    continue;
                }
                let mut o = Obj::new();
                for (key, e) in store {
                    let entry = match (&e.raw, &e.v) {
                        (Some(raw), _) => raw.clone(),
                        (None, Some(v)) => json::obj([("t", Js::Num(e.t)), ("v", v.clone())]),
                        (None, None) => json::obj([("t", Js::Num(e.t)), ("d", Js::Num(1.0))]),
                    };
                    o.set(key, entry);
                }
                out.set(id, Js::object(o));
            }
            let text = json::obj([("version", Js::Num(2.0)), ("stores", Js::object(out))]).to_json();
            let tmp = PathBuf::from(format!("{}.{}.tmp", file.display(), std::process::id()));
            std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
            std::fs::rename(&tmp, &file).map_err(|e| e.to_string())?;
            self.seen = self.stamp();
            self.dirty = false;
            Ok(())
        })();
        if let Some(l) = lock {
            let _ = std::fs::remove_file(l);
        }
        result
    }

    /// A lock file only one process can create; a stale one (a crashed server) is taken over.
    fn lock(&mut self, file: &std::path::Path) -> Option<PathBuf> {
        let lock = PathBuf::from(format!("{}.lock", file.display()));
        let until = now_ms() + 3000.0;
        loop {
            match std::fs::OpenOptions::new().write(true).create_new(true).open(&lock) {
                Ok(_) => return Some(lock),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let stale = std::fs::metadata(&lock).ok().and_then(|m| m.modified().ok()).and_then(|t| t.elapsed().ok()).map(|d| d.as_millis() as f64 > LOCK_STALE_MS);
                    match stale {
                        Some(true) => {
                            let _ = std::fs::remove_file(&lock);
                            continue;
                        }
                        None => continue,
                        Some(false) => {}
                    }
                    if now_ms() > until {
                        self.log.push(format!("[datastore] {} is held; saving without it", lock.display()));
                        return None;
                    }
                    std::thread::sleep(Duration::from_millis(15));
                }
                Err(_) => return None,
            }
        }
    }
}
