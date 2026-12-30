//! JavaScript values and JSON as the Node.js runtime has them.
//!
//! The prelude talks to the host in JSON text (`json.encode` in Luau,
//! `JSON.parse` / `JSON.stringify` in Node.js). The host side keeps the
//! values it gets as JavaScript values: an object's keys in JavaScript's
//! order (array-index keys first, ascending, then the others in the order
//! they were added), numbers printed as JavaScript prints them. [`Js`] is
//! such a value, with the server's instances ([`Js::Node`]) among them, so
//! that the answers are the Node.js server's text byte for byte.

use rbx_model::NodeId;
use std::fmt::Write as _;
use std::rc::Rc;

/// A JavaScript value (see the module docs).
#[derive(Clone, Debug, PartialEq)]
pub enum Js {
    /// `undefined` (left out of objects by JSON.stringify, `null` in arrays).
    Undef,
    Null,
    Bool(bool),
    Num(f64),
    Str(Rc<str>),
    Arr(Rc<Vec<Js>>),
    Obj(Rc<Obj>),
    /// A server instance (a Node.js `Node` object).
    Node(NodeId),
}

/// A JavaScript object's own properties, in JavaScript's order.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Obj {
    entries: Vec<(Rc<str>, Js)>,
}

/// `String(n)` (Number::toString): the shortest digits that read back as
/// n, in JavaScript's layout (plain up to 1e21, exponent below 1e-6).
pub fn number_to_string(n: f64) -> String {
    if n.is_nan() {
        return "NaN".into();
    }
    if n.is_infinite() {
        return if n > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if n == 0.0 {
        return "0".into();
    }
    let sign = if n < 0.0 { "-" } else { "" };
    let e = format!("{:e}", n.abs());
    let (mantissa, exp) = e.split_once('e').unwrap();
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let exp: i32 = exp.parse().unwrap();
    let k = digits.len() as i32;
    let point = exp + 1;
    let body = if k <= point && point <= 21 {
        format!("{digits}{}", "0".repeat((point - k) as usize))
    } else if 0 < point && point <= 21 {
        format!("{}.{}", &digits[..point as usize], &digits[point as usize..])
    } else if -6 < point && point <= 0 {
        format!("0.{}{digits}", "0".repeat((-point) as usize))
    } else {
        let e = point - 1;
        let es = if e < 0 { format!("-{}", -e) } else { format!("+{e}") };
        if k == 1 {
            format!("{digits}e{es}")
        } else {
            format!("{}.{}e{es}", &digits[..1], &digits[1..])
        }
    };
    format!("{sign}{body}")
}

/// `undefined`, shareable (it holds nothing).
struct Undefined(Js);
// SAFETY: Js::Undef holds no reference-counted data.
unsafe impl Sync for Undefined {}
static UNDEF: Undefined = Undefined(Js::Undef);

/// A reference to `undefined`.
pub fn undef() -> &'static Js {
    &UNDEF.0
}

/// Whether a key is an array index ("0" .. "4294967294", no leading zeros):
/// JavaScript puts those first, in numeric order.
pub fn array_index(key: &str) -> Option<u32> {
    let b = key.as_bytes();
    if b.is_empty() || b.len() > 10 || (b.len() > 1 && b[0] == b'0') || !b.iter().all(u8::is_ascii_digit) {
        return None;
    }
    let n: u64 = key.parse().ok()?;
    (n < 4_294_967_295).then_some(n as u32)
}

impl Obj {
    pub fn new() -> Obj {
        Obj::default()
    }

    /// Sets a property (`o[key] = value`): a new key goes where JavaScript puts it.
    pub fn set(&mut self, key: &str, value: Js) {
        if let Some(e) = self.entries.iter_mut().find(|(k, _)| &**k == key) {
            e.1 = value;
            return;
        }
        let at = match array_index(key) {
            Some(n) => self.entries.iter().position(|(k, _)| array_index(k).is_none_or(|m| m > n)).unwrap_or(self.entries.len()),
            None => self.entries.len(),
        };
        self.entries.insert(at, (Rc::from(key), value));
    }

    /// Adds a key known not to be there yet, at the end (the caller keeps JavaScript's order).
    fn push_unchecked(&mut self, key: Rc<str>, value: Js) {
        self.entries.push((key, value));
    }

    pub fn get(&self, key: &str) -> Option<&Js> {
        self.entries.iter().find(|(k, _)| &**k == key).map(|(_, v)| v)
    }

    pub fn has(&self, key: &str) -> bool {
        self.entries.iter().any(|(k, _)| &**k == key)
    }

    pub fn remove(&mut self, key: &str) {
        self.entries.retain(|(k, _)| &**k != key);
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &Js)> {
        self.entries.iter().map(|(k, v)| (&**k, v))
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// The first key (`for (const k in value) ... break`).
    pub fn first_key(&self) -> Option<&str> {
        self.entries.first().map(|(k, _)| &**k)
    }
}

/// Builds an object from (key, value) pairs in the order written (as an object literal).
pub fn obj<const N: usize>(pairs: [(&str, Js); N]) -> Js {
    let mut o = Obj::new();
    for (k, v) in pairs {
        o.set(k, v);
    }
    Js::Obj(Rc::new(o))
}

impl Js {
    pub fn str(s: &str) -> Js {
        Js::Str(Rc::from(s))
    }

    pub fn arr(items: Vec<Js>) -> Js {
        Js::Arr(Rc::new(items))
    }

    pub fn nums(v: &[f64]) -> Js {
        Js::arr(v.iter().map(|&x| Js::Num(x)).collect())
    }

    pub fn object(o: Obj) -> Js {
        Js::Obj(Rc::new(o))
    }

    pub fn is_nullish(&self) -> bool {
        matches!(self, Js::Null | Js::Undef)
    }

    pub fn as_num(&self) -> Option<f64> {
        match self {
            Js::Num(n) => Some(*n),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Js::Str(s) => Some(s),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Js::Bool(b) => Some(*b),
            _ => None,
        }
    }

    pub fn as_arr(&self) -> Option<&[Js]> {
        match self {
            Js::Arr(a) => Some(a),
            _ => None,
        }
    }

    pub fn as_obj(&self) -> Option<&Obj> {
        match self {
            Js::Obj(o) => Some(o),
            _ => None,
        }
    }

    pub fn as_node(&self) -> Option<NodeId> {
        match self {
            Js::Node(n) => Some(*n),
            _ => None,
        }
    }

    /// `value[key]` for an object (undefined otherwise).
    pub fn get(&self, key: &str) -> &Js {
        match self {
            Js::Obj(o) => o.get(key).unwrap_or(undef()),
            Js::Arr(a) => array_index(key).and_then(|i| a.get(i as usize)).unwrap_or(undef()),
            _ => undef(),
        }
    }

    /// `value[i]` for an array (undefined otherwise).
    pub fn at(&self, i: usize) -> &Js {
        match self {
            Js::Arr(a) => a.get(i).unwrap_or(undef()),
            _ => undef(),
        }
    }

    /// `key in value` for an object.
    pub fn has(&self, key: &str) -> bool {
        match self {
            Js::Obj(o) => o.has(key),
            _ => false,
        }
    }

    /// JavaScript truthiness.
    pub fn truthy(&self) -> bool {
        match self {
            Js::Undef | Js::Null => false,
            Js::Bool(b) => *b,
            Js::Num(n) => *n != 0.0 && !n.is_nan(),
            Js::Str(s) => !s.is_empty(),
            _ => true,
        }
    }

    /// `Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number")`.
    pub fn is_nums(&self, n: usize) -> bool {
        matches!(self, Js::Arr(a) if a.len() == n && a.iter().all(|x| matches!(x, Js::Num(_))))
    }

    /// An array of numbers as numbers.
    pub fn numbers(&self) -> Option<Vec<f64>> {
        match self {
            Js::Arr(a) => a.iter().map(Js::as_num).collect(),
            _ => None,
        }
    }

    /// `typeof value === "object" && value !== null` (arrays and instances too).
    pub fn is_object(&self) -> bool {
        matches!(self, Js::Arr(_) | Js::Obj(_) | Js::Node(_))
    }

    /// `Number(value)`.
    pub fn to_number(&self) -> f64 {
        match self {
            Js::Undef => f64::NAN,
            Js::Null => 0.0,
            Js::Bool(b) => *b as u8 as f64,
            Js::Num(n) => *n,
            Js::Str(s) => {
                let units: Vec<u16> = s.encode_utf16().collect();
                rbx_place::js::to_number(&units)
            }
            Js::Arr(a) => match a.len() {
                0 => 0.0,
                1 => Js::str(&a[0].to_js_string()).to_number(),
                _ => f64::NAN,
            },
            _ => f64::NAN,
        }
    }

    /// `String(value)`.
    pub fn to_js_string(&self) -> String {
        match self {
            Js::Undef => "undefined".into(),
            Js::Null => "null".into(),
            Js::Bool(b) => b.to_string(),
            Js::Num(n) => number_to_string(*n),
            Js::Str(s) => s.to_string(),
            Js::Arr(a) => a.iter().map(|x| if x.is_nullish() { String::new() } else { x.to_js_string() }).collect::<Vec<_>>().join(","),
            Js::Obj(_) | Js::Node(_) => "[object Object]".into(),
        }
    }

    /// `JSON.stringify(value)`.
    pub fn to_json(&self) -> String {
        let mut out = String::new();
        write_json(self, &mut out, false);
        out
    }

    /// [`Js::to_json`], but -0 stays "-0" (as luau-host's lines have it:
    /// a request rewritten by a replay must reach the runtime unchanged).
    pub fn to_json_exact(&self) -> String {
        let mut out = String::new();
        write_json(self, &mut out, true);
        out
    }
}

impl From<f64> for Js {
    fn from(n: f64) -> Js {
        Js::Num(n)
    }
}

impl From<bool> for Js {
    fn from(b: bool) -> Js {
        Js::Bool(b)
    }
}

impl From<&str> for Js {
    fn from(s: &str) -> Js {
        Js::str(s)
    }
}

impl From<String> for Js {
    fn from(s: String) -> Js {
        Js::Str(Rc::from(s))
    }
}

/// `JSON.stringify`'s quoting of a string.
pub fn quote(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn write_json(v: &Js, out: &mut String, exact: bool) {
    match v {
        Js::Undef | Js::Null => out.push_str("null"),
        Js::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Js::Num(n) => {
            if exact && *n == 0.0 && n.is_sign_negative() {
                out.push_str("-0");
            } else if n.is_finite() {
                out.push_str(&number_to_string(*n));
            } else {
                out.push_str("null");
            }
        }
        Js::Str(s) => quote(s, out),
        Js::Arr(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(x, out, exact);
            }
            out.push(']');
        }
        Js::Obj(o) => {
            out.push('{');
            let mut first = true;
            for (k, x) in o.iter() {
                if matches!(x, Js::Undef) {
                    continue;
                }
                if !first {
                    out.push(',');
                }
                first = false;
                quote(k, out);
                out.push(':');
                write_json(x, out, exact);
            }
            out.push('}');
        }
        Js::Node(n) => {
            let _ = write!(out, "{{\"$i\":{}}}", n.0);
        }
    }
}

/// `JSON.parse(text)`.
pub fn parse(text: &str) -> Result<Js, String> {
    let mut p = Parser { s: text.as_bytes(), i: 0, text };
    p.ws();
    let v = p.value()?;
    p.ws();
    if p.i != p.s.len() {
        return Err(format!("Unexpected non-whitespace character after JSON at position {}", p.i));
    }
    Ok(v)
}

struct Parser<'a> {
    s: &'a [u8],
    i: usize,
    text: &'a str,
}

impl Parser<'_> {
    fn ws(&mut self) {
        while self.i < self.s.len() && matches!(self.s[self.i], b' ' | b'\t' | b'\n' | b'\r') {
            self.i += 1;
        }
    }

    fn err(&self) -> String {
        if self.i >= self.s.len() {
            "Unexpected end of JSON input".into()
        } else {
            format!("Unexpected token in JSON at position {}", self.i)
        }
    }

    fn value(&mut self) -> Result<Js, String> {
        match self.s.get(self.i) {
            Some(b'{') => {
                self.i += 1;
                self.ws();
                let mut entries: Vec<(Rc<str>, Js)> = Vec::new();
                if self.s.get(self.i) == Some(&b'}') {
                    self.i += 1;
                    return Ok(Js::object(Obj::new()));
                }
                loop {
                    self.ws();
                    if self.s.get(self.i) != Some(&b'"') {
                        return Err(self.err());
                    }
                    let k = self.string()?;
                    self.ws();
                    if self.s.get(self.i) != Some(&b':') {
                        return Err(self.err());
                    }
                    self.i += 1;
                    self.ws();
                    let v = self.value()?;
                    entries.push((Rc::from(k), v));
                    self.ws();
                    match self.s.get(self.i) {
                        Some(b',') => self.i += 1,
                        Some(b'}') => {
                            self.i += 1;
                            break;
                        }
                        _ => return Err(self.err()),
                    }
                }
                Ok(Js::object(build_object(entries)))
            }
            Some(b'[') => {
                self.i += 1;
                self.ws();
                let mut items = Vec::new();
                if self.s.get(self.i) == Some(&b']') {
                    self.i += 1;
                    return Ok(Js::arr(items));
                }
                loop {
                    self.ws();
                    items.push(self.value()?);
                    self.ws();
                    match self.s.get(self.i) {
                        Some(b',') => self.i += 1,
                        Some(b']') => {
                            self.i += 1;
                            break;
                        }
                        _ => return Err(self.err()),
                    }
                }
                Ok(Js::arr(items))
            }
            Some(b'"') => Ok(Js::from(self.string()?)),
            Some(b't') if self.s[self.i..].starts_with(b"true") => {
                self.i += 4;
                Ok(Js::Bool(true))
            }
            Some(b'f') if self.s[self.i..].starts_with(b"false") => {
                self.i += 5;
                Ok(Js::Bool(false))
            }
            Some(b'n') if self.s[self.i..].starts_with(b"null") => {
                self.i += 4;
                Ok(Js::Null)
            }
            Some(c) if *c == b'-' || c.is_ascii_digit() => {
                let start = self.i;
                if self.s[self.i] == b'-' {
                    self.i += 1;
                }
                let digits = |p: &mut Self| {
                    let s = p.i;
                    while p.i < p.s.len() && p.s[p.i].is_ascii_digit() {
                        p.i += 1;
                    }
                    p.i > s
                };
                if self.s.get(self.i) == Some(&b'0') {
                    self.i += 1;
                } else if !digits(self) {
                    return Err(self.err());
                }
                if self.s.get(self.i) == Some(&b'.') {
                    self.i += 1;
                    if !digits(self) {
                        return Err(self.err());
                    }
                }
                if matches!(self.s.get(self.i), Some(b'e' | b'E')) {
                    self.i += 1;
                    if matches!(self.s.get(self.i), Some(b'+' | b'-')) {
                        self.i += 1;
                    }
                    if !digits(self) {
                        return Err(self.err());
                    }
                }
                let n: f64 = self.text[start..self.i].parse().map_err(|_| self.err())?;
                Ok(Js::Num(n))
            }
            _ => Err(self.err()),
        }
    }

    fn string(&mut self) -> Result<String, String> {
        self.i += 1;
        let mut out = String::new();
        let mut units: Vec<u16> = Vec::new();
        loop {
            let start = self.i;
            while self.i < self.s.len() && self.s[self.i] != b'"' && self.s[self.i] != b'\\' && self.s[self.i] >= 0x20 {
                self.i += 1;
            }
            if self.i > start {
                flush_units(&mut units, &mut out);
                out.push_str(&self.text[start..self.i]);
            }
            match self.s.get(self.i) {
                Some(b'"') => {
                    self.i += 1;
                    flush_units(&mut units, &mut out);
                    return Ok(out);
                }
                Some(b'\\') => {
                    let e = *self.s.get(self.i + 1).ok_or_else(|| self.err())?;
                    self.i += 2;
                    let c = match e {
                        b'"' => '"',
                        b'\\' => '\\',
                        b'/' => '/',
                        b'b' => '\u{8}',
                        b'f' => '\u{c}',
                        b'n' => '\n',
                        b'r' => '\r',
                        b't' => '\t',
                        b'u' => {
                            let hex = self.text.get(self.i..self.i + 4).ok_or_else(|| self.err())?;
                            let u = u16::from_str_radix(hex, 16).map_err(|_| self.err())?;
                            self.i += 4;
                            units.push(u);
                            continue;
                        }
                        _ => return Err(self.err()),
                    };
                    flush_units(&mut units, &mut out);
                    out.push(c);
                }
                _ => return Err(self.err()),
            }
        }
    }
}

/// UTF-16 code units from \u escapes as text (a lone surrogate becomes U+FFFD:
/// the host keeps Rust strings).
fn flush_units(units: &mut Vec<u16>, out: &mut String) {
    if !units.is_empty() {
        out.push_str(&String::from_utf16_lossy(units));
        units.clear();
    }
}

/// An object from parsed entries: the last value of a repeated key at its
/// first place, array-index keys first in numeric order.
fn build_object(entries: Vec<(Rc<str>, Js)>) -> Obj {
    let mut o = Obj::new();
    let simple = entries.len() < 12;
    let mut seen: std::collections::HashMap<Rc<str>, usize> = std::collections::HashMap::new();
    let mut plain: Vec<(Rc<str>, Js)> = Vec::new();
    let mut indexed: Vec<(u32, Rc<str>, Js)> = Vec::new();
    for (k, v) in entries {
        if let Some(n) = array_index(&k) {
            if let Some(e) = indexed.iter_mut().find(|e| e.0 == n) {
                e.2 = v;
            } else {
                indexed.push((n, k, v));
            }
            continue;
        }
        if simple {
            if let Some(e) = plain.iter_mut().find(|e| e.0 == k) {
                e.1 = v;
                continue;
            }
        } else if let Some(&at) = seen.get(&k) {
            plain[at].1 = v;
            continue;
        } else {
            seen.insert(k.clone(), plain.len());
        }
        plain.push((k, v));
    }
    indexed.sort_by_key(|e| e.0);
    for (_, k, v) in indexed {
        o.push_unchecked(k, v);
    }
    for (k, v) in plain {
        o.push_unchecked(k, v);
    }
    o
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn order_and_numbers() {
        let v = parse(r#"{"b":1,"10":2,"a":[1.5,-0,1e21,0.1],"2":"x\u0041\n"}"#).unwrap();
        assert_eq!(v.to_json(), r#"{"2":"xA\n","10":2,"b":1,"a":[1.5,0,1e+21,0.1]}"#);
        let mut o = Obj::new();
        o.set("x", Js::Num(1.0));
        o.set("3", Js::Num(2.0));
        o.set("1", Js::Num(3.0));
        assert_eq!(Js::object(o).to_json(), r#"{"1":3,"3":2,"x":1}"#);
        assert_eq!(parse("0.10000000000000001").unwrap(), Js::Num(0.1));
        assert_eq!(Js::Num(f64::NAN).to_json(), "null");
        assert_eq!(Js::str("\u{1}é").to_json(), "\"\\u0001é\"");
        for (n, t) in [(1.5e-7, "1.5e-7"), (123e-20, "1.23e-18"), (2f64.powi(70), "1.1805916207174113e+21"), (0.000001, "0.000001"), (-12.5, "-12.5"), (100.0, "100"), (0.1 + 0.2, "0.30000000000000004")] {
            assert_eq!(number_to_string(n), t);
        }
    }
}
