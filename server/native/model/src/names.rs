//! Interned names: class and property names are [`Sym`]s, one copy of each
//! text for the life of the process, compared by address.

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

/// An interned name.
#[derive(Copy, Clone)]
pub struct Sym(&'static str);

impl Sym {
    pub fn as_str(self) -> &'static str {
        self.0
    }

    /// The name in lower case (interned too): how replication matches names.
    pub fn lower(self) -> Sym {
        if !self.0.bytes().any(|b| b.is_ascii_uppercase()) && self.0.is_ascii() {
            return self;
        }
        sym(&js_lower(self.0))
    }
}

/// `String.prototype.toLowerCase()` for names (ASCII and the common cases).
fn js_lower(s: &str) -> String {
    s.to_lowercase()
}

impl PartialEq for Sym {
    fn eq(&self, other: &Sym) -> bool {
        std::ptr::eq(self.0.as_ptr(), other.0.as_ptr()) && self.0.len() == other.0.len()
    }
}

impl Eq for Sym {}

impl std::hash::Hash for Sym {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        (self.0.as_ptr() as usize).hash(state);
    }
}

impl PartialEq<str> for Sym {
    fn eq(&self, other: &str) -> bool {
        self.0 == other
    }
}

impl PartialEq<&str> for Sym {
    fn eq(&self, other: &&str) -> bool {
        self.0 == *other
    }
}

impl std::fmt::Debug for Sym {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}", self.0)
    }
}

impl std::fmt::Display for Sym {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl std::ops::Deref for Sym {
    type Target = str;
    fn deref(&self) -> &str {
        self.0
    }
}

fn table() -> &'static Mutex<HashSet<&'static str>> {
    static TABLE: OnceLock<Mutex<HashSet<&'static str>>> = OnceLock::new();
    TABLE.get_or_init(|| Mutex::new(HashSet::new()))
}

/// The name's [`Sym`].
pub fn sym(s: &str) -> Sym {
    let mut t = table().lock().unwrap();
    if let Some(&known) = t.get(s) {
        return Sym(known);
    }
    let leaked: &'static str = Box::leak(s.to_owned().into_boxed_str());
    t.insert(leaked);
    Sym(leaked)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interned() {
        let a = sym("CFrame");
        let b = sym(&String::from("CFrame"));
        assert_eq!(a, b);
        assert_eq!(a.lower(), sym("cframe"));
        assert!(a == "CFrame");
    }
}
