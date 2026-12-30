//! XML place files (`<roblox ...>`, .rbxlx / .rbxmx), read with the values
//! `gameserver/place-reader.mjs` `readXml` gives, which in turn gives what
//! rbx-reader's DOM-based XML parser gave, its quirks included:
//!  - the file's bytes are text one character per byte, escaped the way
//!    rbx-reader's `escapeXml` does before parsing (numeric character
//!    references other than `&#38;` stay text and are turned into
//!    characters afterwards, for strings only, by `unescapeXml`);
//!  - a property's value is the text of everything inside its element;
//!    numbers are JavaScript's `+text`;
//!  - Color3 is read from one number (R/G/B elements read as NaN, black),
//!    UDim2's YO goes into the x offset, int64 is the text itself;
//!  - forward references resolve when their item is read; of two waits in
//!    a row for the same item the second keeps null;
//!  - types rbx-reader does not read (NumberSequence, ColorSequence,
//!    NumberRange, Rect2D, Faces, Axes, Font, ...) are left out.

use std::collections::HashMap;

use crate::column::{Column, Layout, NONE};
use crate::js::{is_space, to_number, to_uint32, trim, units_to_wtf8};
use crate::place::{Builder, Format, Place, SharedString};
use crate::schema::binary_property;
use crate::strings::{Encoding, StrId};
use crate::value::NodeType;
use crate::{Error, ReadOptions};

type Units = Vec<u16>;

fn err(text: &str) -> Error {
    Error::Format(format!("XML: {text}"))
}

/// rbx-reader's `escapeXml` on the file's bytes (characters 0-255).
fn escape(input: &[u8]) -> Vec<u8> {
    // .replace(/&amp;/g, "&amp;&amp;")
    let mut a = Vec::with_capacity(input.len() + input.len() / 64);
    let mut i = 0;
    while i < input.len() {
        if input[i..].starts_with(b"&amp;") {
            a.extend_from_slice(b"&amp;&amp;");
            i += 5;
        } else {
            a.push(input[i]);
            i += 1;
        }
    }
    // .replace(/&#((?!0?0?38;)\d{1,4}|(?!0?0?26;)x[0-9a-fA-F]{1,4});/g, "&amp;#$1;")
    let mut b = Vec::with_capacity(a.len() + a.len() / 64);
    let mut i = 0;
    while i < a.len() {
        if a[i] == b'&' && a.get(i + 1) == Some(&b'#') {
            let rest = &a[i + 2..];
            let digits = rest.iter().take_while(|c| c.is_ascii_digit()).count();
            let matched = if digits >= 1 {
                let not38 = !(rest.starts_with(b"38;") || rest.starts_with(b"038;") || rest.starts_with(b"0038;"));
                (not38 && digits <= 4 && rest.get(digits) == Some(&b';')).then_some(digits)
            } else if rest.first() == Some(&b'x') {
                let hex = rest[1..].iter().take_while(|c| c.is_ascii_hexdigit()).count();
                ((1..=4).contains(&hex) && rest.get(1 + hex) == Some(&b';')).then_some(1 + hex)
            } else {
                None
            };
            if let Some(n) = matched {
                b.extend_from_slice(b"&amp;#");
                b.extend_from_slice(&rest[..n]);
                b.push(b';');
                i += 2 + n + 1;
                continue;
            }
        }
        b.push(a[i]);
        i += 1;
    }
    b
}

/// The entities and character references of text (`decodeEntities`).
fn decode_entities(text: &[u8], out: &mut Units) -> Result<(), Error> {
    let mut i = 0;
    while i < text.len() {
        let c = text[i];
        if c == b'&' {
            let rest = &text[i + 1..];
            let mut done = false;
            if rest.starts_with(b"#x") {
                let n = rest[2..].iter().take_while(|c| c.is_ascii_hexdigit()).count();
                if n >= 1 && rest.get(2 + n) == Some(&b';') {
                    let digits = std::str::from_utf8(&rest[2..2 + n]).unwrap();
                    push_code(digits, 16, &text[i..i + 1 + 2 + n + 1], out);
                    i += 1 + 2 + n + 1;
                    done = true;
                }
            }
            if !done && rest.first() == Some(&b'#') {
                let n = rest[1..].iter().take_while(|c| c.is_ascii_digit()).count();
                if n >= 1 && rest.get(1 + n) == Some(&b';') {
                    let digits = std::str::from_utf8(&rest[1..1 + n]).unwrap();
                    push_code(digits, 10, &text[i..i + 1 + 1 + n + 1], out);
                    i += 1 + 1 + n + 1;
                    done = true;
                }
            }
            if !done {
                let n = rest.iter().take_while(|c| c.is_ascii_alphabetic()).count();
                if n >= 1 && rest.get(n) == Some(&b';') {
                    let value = match &rest[..n] {
                        b"lt" => b'<',
                        b"gt" => b'>',
                        b"amp" => b'&',
                        b"quot" => b'"',
                        b"apos" => b'\'',
                        other => return Err(err(&format!("unknown entity &{};", String::from_utf8_lossy(other)))),
                    };
                    out.push(value as u16);
                    i += 1 + n + 1;
                    done = true;
                }
            }
            if done {
                continue;
            }
        }
        out.push(c as u16);
        i += 1;
    }
    Ok(())
}

/// String.fromCodePoint(parseInt(digits)) when it is a code point, else the reference as text.
fn push_code(digits: &str, radix: u32, whole: &[u8], out: &mut Units) {
    let trimmed = digits.trim_start_matches('0');
    let code = if trimmed.len() > 8 { None } else { u32::from_str_radix(if trimmed.is_empty() { "0" } else { trimmed }, radix).ok() };
    match code {
        Some(c) if c <= 0x10FFFF => {
            if c >= 0x10000 {
                let c = c - 0x10000;
                out.push((0xD800 + (c >> 10)) as u16);
                out.push((0xDC00 + (c & 0x3FF)) as u16);
            } else {
                out.push(c as u16);
            }
        }
        _ => out.extend(whole.iter().map(|&b| b as u16)),
    }
}

/// rbx-reader's `unescapeXml` (string values only).
fn unescape(value: &[u16]) -> Units {
    const CDATA: [u16; 9] = [b'<' as u16, b'!' as u16, b'[' as u16, b'C' as u16, b'D' as u16, b'A' as u16, b'T' as u16, b'A' as u16, b'[' as u16];
    if value.starts_with(&CDATA) {
        return value.to_vec();
    }
    let amp = b'&' as u16;
    let is_digit = |c: u16| (b'0' as u16..=b'9' as u16).contains(&c);
    let is_hex = |c: u16| is_digit(c) || (b'a' as u16..=b'f' as u16).contains(&c) || (b'A' as u16..=b'F' as u16).contains(&c);
    // /(?<!&)((?:&{2})*)&#(\d{1,4}|x[0-9a-fA-F]{1,4});/g -> prefix + String.fromCharCode(code)
    let mut a: Units = Vec::with_capacity(value.len());
    let mut i = 0;
    while i < value.len() {
        if value[i] == amp && (i == 0 || value[i - 1] != amp) {
            let run = value[i..].iter().take_while(|&&c| c == amp).count();
            if run % 2 == 1 && value.get(i + run) == Some(&(b'#' as u16)) {
                let rest = &value[i + run + 1..];
                let digits = rest.iter().take_while(|&&c| is_digit(c)).count();
                let found = if digits >= 1 {
                    (digits <= 4 && rest.get(digits) == Some(&(b';' as u16))).then(|| {
                        let text: String = rest[..digits].iter().map(|&c| c as u8 as char).collect();
                        (text.parse::<u32>().unwrap(), digits)
                    })
                } else if rest.first() == Some(&(b'x' as u16)) {
                    let hex = rest[1..].iter().take_while(|&&c| is_hex(c)).count();
                    ((1..=4).contains(&hex) && rest.get(1 + hex) == Some(&(b';' as u16))).then(|| {
                        let text: String = rest[1..1 + hex].iter().map(|&c| c as u8 as char).collect();
                        (u32::from_str_radix(&text, 16).unwrap(), 1 + hex)
                    })
                } else {
                    None
                };
                if let Some((code, n)) = found {
                    a.extend(std::iter::repeat_n(amp, run - 1));
                    a.push(code as u16);
                    i += run + 1 + n + 1;
                    continue;
                }
            }
        }
        a.push(value[i]);
        i += 1;
    }
    // .replace(/&&/g, "&")
    let mut b: Units = Vec::with_capacity(a.len());
    let mut i = 0;
    while i < a.len() {
        if a[i] == amp && a.get(i + 1) == Some(&amp) {
            b.push(amp);
            i += 2;
        } else {
            b.push(a[i]);
            i += 1;
        }
    }
    b
}

/// An element of a captured `<Properties>` or `<SharedStrings>` block.
struct Element {
    name: String,
    attributes: Vec<(String, Units)>,
    children: Vec<usize>,
    /// Text and child elements in order: Ok(text) / Err(element index).
    order: Vec<Result<Units, usize>>,
}

struct Tree {
    elements: Vec<Element>,
}

impl Tree {
    fn text(&self, e: usize, out: &mut Units) {
        for part in &self.elements[e].order {
            match part {
                Ok(t) => out.extend_from_slice(t),
                Err(c) => self.text(*c, out),
            }
        }
    }
    fn text_of(&self, e: usize) -> Units {
        let mut out = Vec::new();
        self.text(e, &mut out);
        out
    }
    fn attribute(&self, e: usize, name: &str) -> Option<&Units> {
        self.elements[e].attributes.iter().find(|(k, _)| k == name).map(|(_, v)| v)
    }
}

fn units_text(u: &[u16]) -> String {
    String::from_utf16_lossy(u)
}

fn ascii_eq_ignore_case(units: &[u16], expect: &str) -> bool {
    units.len() == expect.len() && units.iter().zip(expect.bytes()).all(|(&u, e)| u < 0x80 && (u as u8).eq_ignore_ascii_case(&e))
}

#[derive(Copy, Clone, PartialEq, Eq, Debug)]
enum Kind {
    Start,
    Document,
    Item(u32),
    Properties(u32),
    SharedStrings,
    Capture,
    Other,
}

/// A value read from a property element, before it is stored.
enum Xv {
    Str(Units, bool),
    Number(f64),
    Bool(bool),
    Floats(Vec<f64>),
    UDim2([f64; 4]),
    Phys(bool, [Option<f64>; 5]),
    Ref(u32),
}

struct Wait {
    instance: u32,
    name: String,
}

struct Reader {
    b: Builder,
    classes: HashMap<String, u32>,
    /// Per class: property -> its first type (place-reader.mjs typesOf).
    types: Vec<HashMap<String, NodeType>>,
    refs: HashMap<Units, u32>,
    waits: Vec<Wait>,
    next: Vec<usize>,
    prev: Vec<usize>,
    tail: usize,
    /// Waits not yet resolved, by referent.
    waiting: HashMap<Units, Vec<usize>>,
    shared_strings: HashMap<Units, usize>,
    shared_waits: Vec<(u32, String, Units)>,
    parents: Vec<u32>,
    child_order: Vec<u32>,
    roots: Vec<u32>,
    /// Per instance (numbered in document order): its class and row.
    insts: Vec<(u32, u32)>,
}

const END: usize = usize::MAX;

pub(crate) fn read(bytes: &[u8], options: &ReadOptions) -> Result<Place, Error> {
    let text = escape(bytes);
    // End-of-line handling: \r\n and \r become \n.
    let mut t = Vec::with_capacity(text.len());
    let mut i = 0;
    while i < text.len() {
        if text[i] == b'\r' {
            t.push(b'\n');
            if text.get(i + 1) == Some(&b'\n') {
                i += 1;
            }
        } else {
            t.push(text[i]);
        }
        i += 1;
    }
    drop(text);
    let mut r = Reader {
        b: Builder::new(options),
        classes: HashMap::new(),
        types: Vec::new(),
        refs: HashMap::new(),
        waits: Vec::new(),
        next: Vec::new(),
        prev: Vec::new(),
        tail: END,
        waiting: HashMap::new(),
        shared_strings: HashMap::new(),
        shared_waits: Vec::new(),
        parents: Vec::new(),
        child_order: Vec::new(),
        insts: Vec::new(),
        roots: Vec::new(),
    };
    r.scan(&t)?;
    r.finish()
}

fn is_space8(c: u8) -> bool {
    is_space(c as u16)
}

impl Reader {
    /// scanXml with readXml's handlers.
    fn scan(&mut self, text: &[u8]) -> Result<(), Error> {
        let n = text.len();
        let mut open: Vec<Vec<u8>> = Vec::new();
        let mut frames: Vec<Kind> = vec![Kind::Start];
        let mut tree: Option<Tree> = None;
        let mut capture: Vec<usize> = Vec::new();
        let mut shared_seen = false;
        let mut seen_root = false;
        let mut i = 0;
        let outside = |chunk: &[u8]| -> Result<(), Error> {
            if chunk.iter().any(|&c| !is_space8(c)) {
                return Err(err("text outside the document element"));
            }
            Ok(())
        };
        let find = |from: usize, pat: &[u8]| -> Option<usize> { text[from.min(n)..].windows(pat.len()).position(|w| w == pat).map(|p| p + from) };
        while i < n {
            let Some(lt) = text[i..].iter().position(|&c| c == b'<').map(|p| p + i) else {
                if !open.is_empty() {
                    return Err(err("unexpected end"));
                }
                outside(&text[i..])?;
                break;
            };
            if lt > i {
                let chunk = &text[i..lt];
                if !open.is_empty() {
                    if let Some(tree) = tree.as_mut() {
                        let mut units = Vec::with_capacity(chunk.len());
                        decode_entities(chunk, &mut units)?;
                        let top = *capture.last().unwrap();
                        tree.elements[top].order.push(Ok(units));
                    } else {
                        // Not kept, but entities are still checked.
                        let mut units = Vec::new();
                        if chunk.contains(&b'&') {
                            decode_entities(chunk, &mut units)?;
                        }
                    }
                } else {
                    outside(chunk)?;
                }
            }
            if text[lt..].starts_with(b"<!--") {
                let end = find(lt + 4, b"-->").ok_or_else(|| err("unclosed comment"))?;
                i = end + 3;
                continue;
            }
            if text[lt..].starts_with(b"<![CDATA[") {
                let end = find(lt + 9, b"]]>").ok_or_else(|| err("unclosed CDATA"))?;
                if open.is_empty() {
                    return Err(err("CDATA outside the document element"));
                }
                if let Some(tree) = tree.as_mut() {
                    let units: Units = text[lt + 9..end].iter().map(|&c| c as u16).collect();
                    let top = *capture.last().unwrap();
                    tree.elements[top].order.push(Ok(units));
                }
                i = end + 3;
                continue;
            }
            if text[lt..].starts_with(b"<?") {
                let end = find(lt + 2, b"?>").ok_or_else(|| err("unclosed processing instruction"))?;
                i = end + 2;
                continue;
            }
            if text[lt..].starts_with(b"<!") {
                let end = find(lt + 2, b">").ok_or_else(|| err("unclosed declaration"))?;
                i = end + 1;
                continue;
            }
            if text.get(lt + 1) == Some(&b'/') {
                let end = find(lt + 2, b">").ok_or_else(|| err("unclosed end tag"))?;
                let mut a = lt + 2;
                let mut b = end;
                while a < b && is_space8(text[a]) {
                    a += 1;
                }
                while b > a && is_space8(text[b - 1]) {
                    b -= 1;
                }
                let name = &text[a..b];
                let top = open.pop();
                if top.as_deref() != Some(name) {
                    return Err(err(&format!(
                        "</{}> does not close <{}>",
                        String::from_utf8_lossy(name),
                        top.map(|t| String::from_utf8_lossy(&t).into_owned()).unwrap_or_default()
                    )));
                }
                self.on_end(&mut frames, &mut tree, &mut capture)?;
                i = end + 1;
                continue;
            }
            // A start tag: name, attributes, then / or >.
            let mut j = lt + 1;
            while j < n && !(is_space8(text[j]) || text[j] == b'/' || text[j] == b'>') {
                j += 1;
            }
            let name = text[lt + 1..j].to_vec();
            if name.is_empty() {
                return Err(err("empty tag name"));
            }
            let mut attributes: Vec<(String, Units)> = Vec::new();
            loop {
                while j < n && is_space8(text[j]) {
                    j += 1;
                }
                if j >= n {
                    return Err(err("unclosed start tag"));
                }
                if text[j] == b'>' || text[j] == b'/' {
                    break;
                }
                let mut k = j;
                while k < n && !(is_space8(text[k]) || matches!(text[k], b'=' | b'/' | b'>')) {
                    k += 1;
                }
                let attr: String = text[j..k].iter().map(|&c| c as char).collect();
                while k < n && is_space8(text[k]) {
                    k += 1;
                }
                if text.get(k) != Some(&b'=') {
                    return Err(err(&format!("attribute {attr} without a value")));
                }
                k += 1;
                while k < n && is_space8(text[k]) {
                    k += 1;
                }
                let quote = *text.get(k).ok_or_else(|| err("unquoted attribute"))?;
                if quote != b'"' && quote != b'\'' {
                    return Err(err("unquoted attribute"));
                }
                let close = text[k + 1..].iter().position(|&c| c == quote).map(|p| p + k + 1).ok_or_else(|| err("unclosed attribute"))?;
                let raw: Vec<u8> = text[k + 1..close].iter().map(|&c| if c == b'\t' || c == b'\n' { b' ' } else { c }).collect();
                let mut value = Vec::new();
                decode_entities(&raw, &mut value)?;
                match attributes.iter_mut().find(|(a, _)| *a == attr) {
                    Some(slot) => slot.1 = value,
                    None => attributes.push((attr, value)),
                }
                j = close + 1;
            }
            if open.is_empty() {
                if seen_root {
                    return Err(err("more than one document element"));
                }
                seen_root = true;
            }
            let empty = text[j] == b'/';
            if empty && text.get(j + 1) != Some(&b'>') {
                return Err(err("bad empty tag"));
            }
            self.on_start(&name, attributes, &mut frames, &mut tree, &mut capture, &mut shared_seen)?;
            if empty {
                self.on_end(&mut frames, &mut tree, &mut capture)?;
            } else {
                open.push(name);
            }
            i = if empty { j + 2 } else { j + 1 };
        }
        if let Some(top) = open.last() {
            return Err(err(&format!("<{}> is not closed", String::from_utf8_lossy(top))));
        }
        if !seen_root {
            return Err(err("no document element"));
        }
        Ok(())
    }

    fn on_start(
        &mut self,
        name: &[u8],
        attributes: Vec<(String, Units)>,
        frames: &mut Vec<Kind>,
        tree: &mut Option<Tree>,
        capture: &mut Vec<usize>,
        shared_seen: &mut bool,
    ) -> Result<(), Error> {
        let parent = *frames.last().unwrap();
        let name_text: String = name.iter().map(|&c| c as char).collect();
        if let Some(t) = tree.as_mut() {
            let index = t.elements.len();
            t.elements.push(Element { name: name_text, attributes, children: Vec::new(), order: Vec::new() });
            let top = *capture.last().unwrap();
            t.elements[top].children.push(index);
            t.elements[top].order.push(Err(index));
            capture.push(index);
            frames.push(Kind::Capture);
            return Ok(());
        }
        if parent == Kind::Start {
            frames.push(Kind::Document);
            return Ok(());
        }
        let in_item = matches!(parent, Kind::Item(_));
        if name == b"Item" && (parent == Kind::Document || in_item) {
            let class = attributes.iter().find(|(k, _)| k == "class").map(|(_, v)| units_text(v)).unwrap_or_default();
            let id = self.new_instance(class);
            if let Some((_, referent)) = attributes.iter().find(|(k, _)| k == "referent") {
                if !referent.is_empty() {
                    self.refs.insert(referent.clone(), id);
                    self.resolve(referent, id)?;
                }
            }
            frames.push(Kind::Item(id));
            return Ok(());
        }
        let properties = name == b"Properties" && in_item;
        let shared = name == b"SharedStrings" && parent == Kind::Document && !*shared_seen;
        if properties || shared {
            if shared {
                *shared_seen = true;
            }
            *tree = Some(Tree { elements: vec![Element { name: name_text, attributes, children: Vec::new(), order: Vec::new() }] });
            capture.clear();
            capture.push(0);
            frames.push(match parent {
                Kind::Item(id) if properties => Kind::Properties(id),
                _ => Kind::SharedStrings,
            });
            return Ok(());
        }
        frames.push(Kind::Other);
        Ok(())
    }

    fn on_end(&mut self, frames: &mut Vec<Kind>, tree: &mut Option<Tree>, capture: &mut Vec<usize>) -> Result<(), Error> {
        let frame = frames.pop().unwrap();
        match frame {
            Kind::Capture => {
                capture.pop();
            }
            Kind::Properties(id) => {
                let t = tree.take().unwrap();
                self.properties(id, &t)?;
            }
            Kind::SharedStrings => {
                let t = tree.take().unwrap();
                for &child in &t.elements[0].children {
                    if t.elements[child].name != "SharedString" {
                        continue;
                    }
                    let Some(md5) = t.attribute(child, "md5").cloned() else { continue };
                    let text = t.text_of(child);
                    if let Some(bytes) = atob(trim(&text)) {
                        let value = self.b.strings.intern(&bytes, Encoding::Latin1);
                        let hash: [u8; 16] = atob(&md5).and_then(|h| h.try_into().ok()).unwrap_or([0; 16]);
                        match self.shared_strings.get(&md5) {
                            Some(&i) => self.b.shared[i] = SharedString { md5: hash, value },
                            None => {
                                self.shared_strings.insert(md5, self.b.shared.len());
                                self.b.shared.push(SharedString { md5: hash, value });
                            }
                        }
                    }
                }
            }
            Kind::Item(id) => match frames.last() {
                Some(Kind::Item(parent)) => {
                    self.parents[id as usize] = *parent;
                    self.child_order.push(id);
                }
                _ => self.roots.push(id),
            },
            _ => {}
        }
        Ok(())
    }

    fn new_instance(&mut self, class: String) -> u32 {
        let index = match self.classes.get(&class) {
            Some(&c) => c,
            None => {
                let c = self.b.new_class(class.clone());
                self.classes.insert(class, c);
                let mut types = HashMap::new();
                types.insert("ClassName".to_string(), NodeType::String);
                types.insert("Name".to_string(), NodeType::String);
                self.types.push(types);
                c
            }
        };
        let id = self.insts.len() as u32;
        let class = &mut self.b.classes[index as usize];
        class.rows.push(id);
        class.count += 1;
        self.insts.push((index, class.count - 1));
        self.parents.push(NONE);
        id
    }

    /// Waits for this referent, resolved as place-reader.mjs does (removing
    /// each from the list it walks, which skips the wait after it).
    fn resolve(&mut self, referent: &Units, id: u32) -> Result<(), Error> {
        let Some(list) = self.waiting.remove(referent) else { return Ok(()) };
        let mut skip = END;
        let mut kept = Vec::new();
        for w in list {
            if w == skip {
                kept.push(w);
                continue;
            }
            skip = self.next[w];
            // Unlink.
            let (p, nx) = (self.prev[w], self.next[w]);
            if p != END {
                self.next[p] = nx;
            }
            if nx != END {
                self.prev[nx] = p;
            }
            if self.tail == w {
                self.tail = p;
            }
            let (instance, name) = (self.waits[w].instance, self.waits[w].name.clone());
            self.set(instance, &name, NodeType::Instance, Xv::Ref(id))?;
        }
        if !kept.is_empty() {
            self.waiting.insert(referent.clone(), kept);
        }
        Ok(())
    }

    /// rbx-reader's parseProperties on one <Properties> block.
    fn properties(&mut self, id: u32, t: &Tree) -> Result<(), Error> {
        for &e in &t.elements[0].children {
            let Some(name) = t.attribute(e, "name") else { return Err(err("a property without a name")) };
            let name = units_text(name);
            let tag = t.elements[e].name.to_ascii_lowercase();
            let value = t.text_of(e);
            match tag.as_str() {
                "content" | "string" | "protectedstring" | "binarystring" => self.set(id, &name, NodeType::String, Xv::Str(unescape(trim(&value)), true))?,
                "double" => self.set(id, &name, NodeType::Double, Xv::Number(to_number(&value)))?,
                "float" => self.set(id, &name, NodeType::Float, Xv::Number(to_number(&value)))?,
                "int" => self.set(id, &name, NodeType::Int, Xv::Number(to_number(&value)))?,
                "int64" => self.set(id, &name, NodeType::Int64, Xv::Str(value, false))?,
                "bool" => self.set(id, &name, NodeType::Bool, Xv::Bool(ascii_eq_ignore_case(&value, "true")))?,
                "token" => self.set(id, &name, NodeType::Enum, Xv::Number(to_number(&value)))?,
                "color3" | "color3uint8" => {
                    let u = to_uint32(to_number(&value));
                    let c = |shift: u32| ((u >> shift) & 255) as f64 / 255.0;
                    self.set(id, &name, NodeType::Color3, Xv::Floats(vec![c(16), c(8), c(0)]))?
                }
                "optionalcoordinateframe" | "coordinateframe" => {
                    let node = if tag == "optionalcoordinateframe" {
                        match t.elements[e].children.iter().find(|&&c| t.elements[c].name.eq_ignore_ascii_case("cframe")) {
                            Some(&c) => c,
                            None => continue,
                        }
                    } else {
                        e
                    };
                    const KEYS: [&str; 12] = ["X", "Y", "Z", "R00", "R01", "R02", "R10", "R11", "R12", "R20", "R21", "R22"];
                    let mut cf = vec![0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0., 1.];
                    for &x in &t.elements[node].children {
                        if let Some(at) = KEYS.iter().position(|k| t.elements[x].name.eq_ignore_ascii_case(k)) {
                            cf[at] = to_number(&t.text_of(x));
                        }
                    }
                    self.set(id, &name, NodeType::CFrame, Xv::Floats(cf))?
                }
                "vector2" | "vector3" => {
                    let keys: &[&str] = if tag == "vector2" { &["X", "Y"] } else { &["X", "Y", "Z"] };
                    let mut v = vec![0.0; keys.len()];
                    for &x in &t.elements[e].children {
                        if let Some(at) = keys.iter().position(|k| t.elements[x].name.eq_ignore_ascii_case(k)) {
                            v[at] = to_number(&t.text_of(x));
                        }
                    }
                    let ty = if tag == "vector2" { NodeType::Vector2 } else { NodeType::Vector3 };
                    self.set(id, &name, ty, Xv::Floats(v))?
                }
                "udim2" => {
                    let mut u = [0.0; 4];
                    for &x in &t.elements[e].children {
                        let key = t.elements[x].name.to_ascii_uppercase();
                        let slot = match key.as_str() {
                            "XS" => 0,
                            "XO" => 1,
                            "YS" => 2,
                            "YO" => 1, // rbx-reader's own slip, kept
                            _ => continue,
                        };
                        u[slot] = to_number(&t.text_of(x));
                    }
                    self.set(id, &name, NodeType::UDim2, Xv::UDim2(u))?
                }
                "physicalproperties" => {
                    const KEYS: [&str; 5] = ["Density", "Friction", "Elasticity", "FrictionWeight", "ElasticityWeight"];
                    let mut custom = false;
                    let mut values = [None; 5];
                    for &x in &t.elements[e].children {
                        let n = &t.elements[x].name;
                        if n == "CustomPhysics" {
                            custom = ascii_eq_ignore_case(&t.text_of(x), "true");
                        } else if let Some(at) = KEYS.iter().position(|k| k == n) {
                            values[at] = Some(to_number(&t.text_of(x)));
                        }
                    }
                    self.set(id, &name, NodeType::PhysicalProperties, Xv::Phys(custom, values))?
                }
                "ref" => {
                    let target = self.refs.get(&value).copied();
                    if target.is_none() && !ascii_eq_ignore_case(&value, "null") {
                        let w = self.waits.len();
                        self.waits.push(Wait { instance: id, name: name.clone() });
                        // Append to the wait list.
                        let last = self.tail;
                        self.prev.push(last);
                        self.next.push(END);
                        if last != END {
                            self.next[last] = w;
                        }
                        self.tail = w;
                        self.waiting.entry(value.clone()).or_default().push(w);
                    }
                    self.set(id, &name, NodeType::Instance, Xv::Ref(target.unwrap_or(NONE)))?
                }
                "sharedstring" => {
                    self.shared_waits.push((id, name.clone(), trim(&value).to_vec()));
                    self.set(id, &name, NodeType::SharedString, Xv::Ref(NONE))?
                }
                "uniqueid" => self.set(id, &name, NodeType::UniqueId, Xv::Str(trim(&value).to_vec(), false))?,
                _ => {}
            }
        }
        Ok(())
    }

    /// PlaceInstance.setProperty for an XML value.
    fn set(&mut self, id: u32, name: &str, ty: NodeType, value: Xv) -> Result<(), Error> {
        if name == "Parent" {
            if ty != NodeType::Instance {
                return Err(err(&format!("Property type mismatch: {} !== Instance", ty.name())));
            }
            return Ok(());
        }
        if name == "UniqueId" || name == "HistoryId" {
            return Ok(());
        }
        let (class, row) = self.insts[id as usize];
        let (class, row) = (class as usize, row as usize);
        let rows = self.b.classes[class].rows.len();
        let class_name = self.b.classes[class].name.clone();
        // The first type a class's property is given is its type; another
        // one for an instance that already has it is an error.
        let known = self.types[class].get(name).copied();
        let has = self.b.classes[class].columns.iter().any(|c| c.name == name && c.has(row));
        match known {
            None => {
                self.types[class].insert(name.to_string(), ty);
            }
            Some(k) if k != ty && (has || name == "Name" || name == "ClassName") => {
                return Err(err(&format!("Property type mismatch: {} !== {}", ty.name(), k.name())));
            }
            _ => {}
        }
        let (layout, bytes): (Layout, Vec<u8>) = match value {
            Xv::Str(units, string_type) => {
                let text = string_type && !binary_property(&class_name, name);
                let id = self.intern_units(&units, text);
                (Layout::Str, id.0.to_le_bytes().to_vec())
            }
            Xv::Number(n) => (Layout::F64(1), n.to_le_bytes().to_vec()),
            Xv::Bool(b) => (Layout::Bool, vec![b as u8]),
            Xv::Floats(v) => (Layout::F64(v.len() as u8), v.iter().flat_map(|x| x.to_le_bytes()).collect()),
            Xv::UDim2(u) => (Layout::UDim2F64, u.iter().flat_map(|x| x.to_le_bytes()).collect()),
            Xv::Phys(custom, values) => {
                let mut b = vec![custom as u8, 0];
                for (k, v) in values.iter().enumerate() {
                    if v.is_some() {
                        b[1] |= 1 << k;
                    }
                    b.extend_from_slice(&v.unwrap_or(0.0).to_le_bytes());
                }
                (Layout::PhysF64, b)
            }
            Xv::Ref(target) => (if ty == NodeType::SharedString { Layout::Str } else { Layout::Ref }, target.to_le_bytes().to_vec()),
        };
        // The value replaces the instance's earlier one of this name.
        let columns = &mut self.b.classes[class].columns;
        for c in columns.iter_mut() {
            if c.name == name && c.has(row) && c.layout != layout {
                c.set_present(row, rows, false);
            }
        }
        let index = match columns.iter().position(|c| c.name == name && c.layout == layout) {
            Some(i) => i,
            None => {
                columns.push(Column::new_sparse(name.to_string(), ty, layout));
                columns.len() - 1
            }
        };
        let column = &mut columns[index];
        column.grow(row + 1);
        column.row_mut(row).copy_from_slice(&bytes);
        column.set_present(row, rows, true);
        Ok(())
    }

    /// A JavaScript string's units stored (utf8Text for text properties).
    fn intern_units(&mut self, units: &[u16], text: bool) -> StrId {
        if units.iter().all(|&u| u <= 0xFF) {
            let bytes: Vec<u8> = units.iter().map(|&u| u as u8).collect();
            let encoding = if text && std::str::from_utf8(&bytes).is_ok() { Encoding::Utf8 } else { Encoding::Latin1 };
            self.b.strings.intern(&bytes, encoding)
        } else {
            let mut bytes = Vec::with_capacity(units.len() * 2);
            units_to_wtf8(units, &mut bytes);
            self.b.strings.intern(&bytes, Encoding::Utf8)
        }
    }

    fn finish(mut self) -> Result<Place, Error> {
        // Shared strings, now that the file's table has been read.
        let shared_waits = std::mem::take(&mut self.shared_waits);
        for (id, name, md5) in shared_waits {
            let Some(value) = self.shared_strings.get(&md5).map(|&i| self.b.shared[i].value) else {
                return Err(Error::Format("Cannot read properties of undefined (reading 'value'): an XML shared string is missing".into()));
            };
            let (class, row) = self.insts[id as usize];
            let rows = self.b.classes[class as usize].rows.len();
            let columns = &mut self.b.classes[class as usize].columns;
            let index = match columns.iter().position(|c| c.name == name && c.layout == Layout::Str) {
                Some(i) => i,
                None => {
                    columns.push(Column::new_sparse(name.clone(), NodeType::SharedString, Layout::Str));
                    columns.len() - 1
                }
            };
            for (i, c) in columns.iter_mut().enumerate() {
                if i != index && c.name == name && c.has(row as usize) {
                    c.set_present(row as usize, rows, false);
                }
            }
            let column = &mut columns[index];
            column.grow(row as usize + 1);
            column.row_mut(row as usize).copy_from_slice(&value.0.to_le_bytes());
            column.set_present(row as usize, rows, true);
        }
        for (class, types) in self.b.classes.iter_mut().zip(&self.types) {
            let rows = class.rows.len();
            for column in &mut class.columns {
                column.grow(rows);
                column.fit_present(rows);
                if let Some(&t) = types.get(&column.name) {
                    column.node_type = t;
                }
            }
        }
        let parents = std::mem::take(&mut self.parents);
        let child_order = std::mem::take(&mut self.child_order);
        let roots = std::mem::take(&mut self.roots);
        let file_ids = (0..parents.len() as u32).collect();
        Ok(self.b.finish(Format::Xml, parents, file_ids, child_order, roots, false))
    }
}

/// window.atob as rbx-reader's DOM gives it: base64 with ASCII white space; None when invalid.
fn atob(text: &[u16]) -> Option<Vec<u8>> {
    let clean: Vec<u8> = text.iter().filter(|&&c| !matches!(c, 0x09 | 0x0A | 0x0C | 0x0D | 0x20)).map(|&c| if c > 0xFF { 0 } else { c as u8 }).collect();
    if clean.len() % 4 == 1 || clean.iter().any(|&c| !(c.is_ascii_alphanumeric() || c == b'+' || c == b'/' || c == b'=')) {
        return None;
    }
    if clean.windows(2).any(|w| w[0] == b'=' && w[1] != b'=') {
        return None;
    }
    let value = |c: u8| -> u32 {
        match c {
            b'A'..=b'Z' => (c - b'A') as u32,
            b'a'..=b'z' => (c - b'a') as u32 + 26,
            b'0'..=b'9' => (c - b'0') as u32 + 52,
            b'+' => 62,
            _ => 63,
        }
    };
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    let mut acc = 0u32;
    let mut bits = 0;
    for &c in clean.iter().take_while(|&&c| c != b'=') {
        acc = (acc << 6) | value(c);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Units {
        s.encode_utf16().collect()
    }

    #[test]
    fn escaping_round_trip() {
        // A literal "&#10;" in a string (written &amp;#10;) stays text; a
        // reference &#10; becomes a newline; &#38; is "&".
        let e = escape(b"a&amp;#10;b&#10;c&#38;d&#x26;e");
        let mut units = Vec::new();
        decode_entities(&e, &mut units).unwrap();
        assert_eq!(String::from_utf16(&unescape(&units)).unwrap(), "a&#10;b\nc&d&e");
    }

    #[test]
    fn base64() {
        assert_eq!(atob(&u("aGVsbG8=")).unwrap(), b"hello");
        assert_eq!(atob(&u("aGVs\nbG8")).unwrap(), b"hello");
        assert!(atob(&u("a=b=")).is_none());
        assert!(atob(&u("a")).is_none());
    }

    #[test]
    fn small_model() {
        let xml = br#"<roblox version="4">
  <Item class="Part" referent="RBX1">
    <Properties>
      <string name="Name">Brick &amp; mortar</string>
      <Ref name="Target">RBX2</Ref>
      <Color3uint8 name="Color3uint8">4294901760</Color3uint8>
      <CoordinateFrame name="CFrame"><X>1</X><Y>2</Y><Z>3</Z><R00>1</R00><R01>0</R01><R02>0</R02><R10>0</R10><R11>1</R11><R12>0</R12><R20>0</R20><R21>0</R21><R22>1</R22></CoordinateFrame>
      <bool name="Anchored">TRUE</bool>
    </Properties>
    <Item class="Folder" referent="RBX2"><Properties><string name="Name">F</string></Properties></Item>
  </Item>
</roblox>"#;
        let place = read(xml, &ReadOptions::default()).unwrap();
        assert_eq!(place.len(), 2);
        use crate::InstId;
        let part = place.instances_in_file_order()[0];
        let folder = place.instances_in_file_order()[1];
        assert_eq!(place.class_name(folder), "Folder");
        assert_eq!(place.name(part).text(), "Brick & mortar");
        assert!(matches!(place.get(part, "Target"), Some(crate::Value::Ref(f)) if f == folder));
        assert!(matches!(place.get(part, "Color3uint8"), Some(crate::Value::Color3([1.0, 0.0, 0.0]))));
        assert!(matches!(place.get(part, "Anchored"), Some(crate::Value::Bool(true))));
        assert_eq!(place.children(part), &[folder]);
        let _ = InstId(0);
        assert_eq!(place.roots(), &[part]);
    }
}
