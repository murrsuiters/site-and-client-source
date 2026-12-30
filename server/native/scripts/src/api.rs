//! Roblox's API (`gameserver/roblox-api.mjs` over
//! `gameserver/fixtures/roblox-api.json`): classes and their members
//! (properties with types and defaults, methods, events, callbacks), class
//! inheritance, services, and every enum with its items.

use crate::json::{self, Js, Obj};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

/// A property row of a class (`p[name]`: category, type, default text, flags, stored name).
#[derive(Clone, Debug)]
struct Row {
    category: char,
    ty: String,
    def: Option<String>,
    flags: String,
    stored: Option<String>,
}

#[derive(Default, Debug)]
struct Class {
    superclass: Option<String>,
    service: bool,
    /// Properties in the file's order.
    props: Vec<(String, Row)>,
    functions: Vec<String>,
    voids: Vec<String>,
    events: Vec<String>,
    callbacks: Vec<String>,
    /// rbx-dom defaults (`d`).
    defaults: Option<Obj>,
}

/// What `property()` gives.
#[derive(Clone, Debug)]
pub struct PropInfo {
    pub name: String,
    /// "P" primitive, "D" data type, "E" enum, "C" class.
    pub category: char,
    pub ty: String,
    pub def: Option<String>,
    /// This class's default as place files store it (rbx-dom), if known.
    pub value: Option<Js>,
    pub read_only: bool,
    pub not_replicated: bool,
    pub stored: Option<String>,
    pub owner: String,
}

/// Roblox's API (see the module docs).
pub struct Api {
    classes: HashMap<String, Class>,
    /// `enums` as the file has it (the `enums` request answers it whole).
    enums: Js,
    /// enum -> items in the file's order.
    items: HashMap<String, Vec<(String, f64)>>,
    chains: RefCell<HashMap<String, Rc<[String]>>>,
    lower: RefCell<HashMap<String, Rc<HashMap<String, String>>>>,
    by_value: RefCell<HashMap<String, Rc<HashMap<u64, String>>>>,
}

fn strings(v: &Js) -> Vec<String> {
    v.as_arr().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

fn num_key(n: f64) -> u64 {
    if n == 0.0 {
        0
    } else {
        n.to_bits()
    }
}

impl Api {
    /// Reads the API file.
    pub fn from_json(text: &str) -> Result<Api, String> {
        let root = json::parse(text)?;
        let mut classes = HashMap::new();
        if let Some(o) = root.get("classes").as_obj() {
            for (name, c) in o.iter() {
                let mut class = Class {
                    superclass: c.get("s").as_str().map(str::to_string),
                    service: c.get("service").truthy(),
                    functions: strings(c.get("f")),
                    voids: strings(c.get("v")),
                    events: strings(c.get("e")),
                    callbacks: strings(c.get("cb")),
                    defaults: c.get("d").as_obj().cloned(),
                    ..Default::default()
                };
                if let Some(p) = c.get("p").as_obj() {
                    for (pname, row) in p.iter() {
                        let s = |i: usize| row.at(i).as_str().map(str::to_string);
                        class.props.push((
                            pname.to_string(),
                            Row { category: s(0).and_then(|x| x.chars().next()).unwrap_or('P'), ty: s(1).unwrap_or_default(), def: s(2), flags: s(3).unwrap_or_default(), stored: s(4) },
                        ));
                    }
                }
                classes.insert(name.to_string(), class);
            }
        }
        let enums = root.get("enums").clone();
        let mut items = HashMap::new();
        if let Some(o) = enums.as_obj() {
            for (name, list) in o.iter() {
                let v: Vec<(String, f64)> = list.as_obj().map(|l| l.iter().map(|(k, v)| (k.to_string(), v.to_number())).collect()).unwrap_or_default();
                items.insert(name.to_string(), v);
            }
        }
        Ok(Api { classes, enums, items, chains: Default::default(), lower: Default::default(), by_value: Default::default() })
    }

    /// The API of this repository (gameserver/fixtures/roblox-api.json).
    pub fn load() -> Result<Api, String> {
        let path = rbx_replication::assets::root().join("gameserver/fixtures/roblox-api.json");
        let text = std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        Api::from_json(&text)
    }

    /// The class and its superclasses, nearest first (unknown classes: just itself and Instance).
    pub fn chain(&self, class: &str) -> Rc<[String]> {
        if let Some(c) = self.chains.borrow().get(class) {
            return c.clone();
        }
        let mut out: Vec<String> = Vec::new();
        let mut c = Some(class.to_string());
        while let Some(name) = c {
            if name.is_empty() {
                break;
            }
            out.push(name.clone());
            match self.classes.get(&name) {
                Some(k) => c = k.superclass.clone(),
                None => {
                    if name != "Instance" {
                        out.push("Instance".into());
                    }
                    break;
                }
            }
        }
        let rc: Rc<[String]> = out.into();
        self.chains.borrow_mut().insert(class.to_string(), rc.clone());
        rc
    }

    /// `isA(className, target)`.
    pub fn is_a(&self, class: &str, target: &str) -> bool {
        target == "Instance" || self.chain(class).iter().any(|c| c == target)
    }

    pub fn is_service(&self, class: &str) -> bool {
        self.classes.get(class).is_some_and(|c| c.service)
    }

    pub fn known_class(&self, class: &str) -> bool {
        self.classes.contains_key(class)
    }

    fn lower_names(&self, class: &str) -> Rc<HashMap<String, String>> {
        if let Some(m) = self.lower.borrow().get(class) {
            return m.clone();
        }
        let mut map = HashMap::new();
        if let Some(c) = self.classes.get(class) {
            for name in c.props.iter().map(|(n, _)| n).chain(&c.functions).chain(&c.events).chain(&c.callbacks) {
                map.insert(name.to_lowercase(), name.clone());
            }
        }
        let rc = Rc::new(map);
        self.lower.borrow_mut().insert(class.to_string(), rc.clone());
        rc
    }

    /// `property(className, name)`.
    pub fn property(&self, class: &str, name: &str) -> Option<PropInfo> {
        let chain = self.chain(class);
        for c in chain.iter() {
            let Some(k) = self.classes.get(c) else { continue };
            if let Some((_, row)) = k.props.iter().find(|(n, _)| n == name) {
                let mut value = None;
                for d in chain.iter() {
                    if let Some(v) = self.classes.get(d).and_then(|k| k.defaults.as_ref()).and_then(|o| o.get(name)) {
                        value = Some(v.clone());
                        break;
                    }
                }
                return Some(PropInfo {
                    name: name.to_string(),
                    category: row.category,
                    ty: row.ty.clone(),
                    def: row.def.clone(),
                    value,
                    read_only: row.flags.contains('r'),
                    not_replicated: row.flags.contains('n'),
                    stored: row.stored.clone(),
                    owner: c.clone(),
                });
            }
        }
        let lower = name.to_lowercase();
        for c in chain.iter() {
            if let Some(real) = self.lower_names(c).get(&lower) {
                if self.classes.get(c).is_some_and(|k| k.props.iter().any(|(n, _)| n == real)) {
                    return self.property(class, real);
                }
            }
        }
        None
    }

    fn member(&self, class: &str, name: &str, list: impl Fn(&Class) -> &Vec<String>) -> Option<String> {
        let lower = name.to_lowercase();
        for c in self.chain(class).iter() {
            let Some(k) = self.classes.get(c) else { continue };
            let l = list(k);
            if l.iter().any(|x| x == name) {
                return Some(c.clone());
            }
            if let Some(real) = self.lower_names(c).get(&lower) {
                if l.iter().any(|x| x == real) {
                    return Some(c.clone());
                }
            }
        }
        None
    }

    /// The class that declares the method, or None.
    pub fn has_function(&self, class: &str, name: &str) -> Option<String> {
        self.member(class, name, |c| &c.functions)
    }

    /// The class that declares a method with no return value, or None.
    pub fn is_void_function(&self, class: &str, name: &str) -> Option<String> {
        self.member(class, name, |c| &c.voids)
    }

    pub fn has_event(&self, class: &str, name: &str) -> Option<String> {
        self.member(class, name, |c| &c.events)
    }

    pub fn has_callback(&self, class: &str, name: &str) -> Option<String> {
        self.member(class, name, |c| &c.callbacks)
    }

    /// Whether the class has a member spelled exactly so.
    pub fn has_exact_member(&self, class: &str, name: &str) -> bool {
        self.chain(class).iter().any(|c| {
            self.classes.get(c).is_some_and(|k| {
                k.props.iter().any(|(n, _)| n == name) || k.functions.iter().any(|x| x == name) || k.events.iter().any(|x| x == name) || k.callbacks.iter().any(|x| x == name)
            })
        })
    }

    /// `api.enums` as the file has it.
    pub fn enums(&self) -> &Js {
        &self.enums
    }

    /// An enum's items in the file's order.
    pub fn enum_items(&self, enum_name: &str) -> &[(String, f64)] {
        self.items.get(enum_name).map(|v| &v[..]).unwrap_or(&[])
    }

    /// `enums[enumName][item]`.
    pub fn enum_item_value(&self, enum_name: &str, item: &str) -> Option<f64> {
        self.enum_items(enum_name).iter().find(|(n, _)| n == item).map(|(_, v)| *v)
    }

    /// `enumItemName(enumName, value)`: the (last) item with this value.
    pub fn enum_item_name(&self, enum_name: &str, value: f64) -> Option<String> {
        if value.is_nan() {
            return None;
        }
        let map = {
            let cached = self.by_value.borrow().get(enum_name).cloned();
            match cached {
                Some(m) => m,
                None => {
                    let mut m = HashMap::new();
                    for (k, v) in self.enum_items(enum_name) {
                        m.insert(num_key(*v), k.clone());
                    }
                    let rc = Rc::new(m);
                    self.by_value.borrow_mut().insert(enum_name.to_string(), rc.clone());
                    rc
                }
            }
        };
        map.get(&num_key(value)).cloned()
    }

    /// `enumValue(enumName, given)`: a number for an EnumItem value, a name or a number.
    pub fn enum_value(&self, enum_name: &str, given: &Js) -> Result<Js, String> {
        match given {
            Js::Num(_) => Ok(given.clone()),
            Js::Str(s) => {
                if let Some(v) = self.enum_item_value(enum_name, s) {
                    return Ok(Js::Num(v));
                }
                let lower = s.to_lowercase();
                if let Some((_, v)) = self.enum_items(enum_name).iter().find(|(k, _)| k.to_lowercase() == lower) {
                    return Ok(Js::Num(*v));
                }
                Err(format!("Invalid value \"{s}\" for enum {enum_name}"))
            }
            _ => Ok(given.clone()),
        }
    }

    /// `defaultValue(info)`: a property's default in place-file shapes, or Undef if unknown.
    pub fn default_value(&self, info: &PropInfo) -> Js {
        if let Some(v) = &info.value {
            return v.clone();
        }
        let d = info.def.as_deref();
        match info.category {
            'C' => return Js::Null,
            'E' => {
                let items = self.enum_items(&info.ty);
                let v = d.and_then(|d| items.iter().find(|(k, _)| k == d).map(|(_, v)| *v)).or_else(|| items.first().map(|(_, v)| *v)).unwrap_or(0.0);
                return Js::Num(v);
            }
            'P' => {
                return match info.ty.as_str() {
                    "bool" => Js::Bool(d == Some("true")),
                    "string" => Js::str(d.unwrap_or("")),
                    _ => match d {
                        None => Js::Num(0.0),
                        Some(s) => Js::Num(Js::str(s).to_number()),
                    },
                };
            }
            _ => {}
        }
        let nums = || -> Vec<f64> { numbers_in(d.unwrap_or("")) };
        let n = |v: &[f64], i: usize| v.get(i).copied().unwrap_or(0.0);
        match info.ty.as_str() {
            "Vector3" | "Vector3int16" | "Color3" | "Color3uint8" => {
                let v = nums();
                Js::nums(&[n(&v, 0), n(&v, 1), n(&v, 2)])
            }
            "Vector2" | "Vector2int16" | "UDim" => {
                let v = nums();
                Js::nums(&[n(&v, 0), n(&v, 1)])
            }
            "CFrame" | "OptionalCoordinateFrame" => {
                let v = nums();
                if v.len() == 12 {
                    Js::nums(&v)
                } else {
                    Js::nums(&[0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0., 1.])
                }
            }
            "UDim2" => {
                let v = nums();
                Js::arr(vec![Js::nums(&[n(&v, 0), n(&v, 1)]), Js::nums(&[n(&v, 2), n(&v, 3)])])
            }
            "Rect" => {
                let v = nums();
                Js::nums(&[n(&v, 0), n(&v, 1), n(&v, 2), n(&v, 3)])
            }
            "NumberRange" => {
                let v = nums();
                json::obj([("Min", Js::Num(n(&v, 0))), ("Max", Js::Num(v.get(1).or(v.first()).copied().unwrap_or(0.0)))])
            }
            "NumberSequence" => {
                let v = nums();
                let mut out = Vec::new();
                let mut i = 0;
                while i + 2 < v.len() {
                    out.push(json::obj([("Time", Js::Num(v[i])), ("Value", Js::Num(v[i + 1])), ("Envelope", Js::Num(v[i + 2]))]));
                    i += 3;
                }
                if out.is_empty() {
                    for t in [0.0, 1.0] {
                        out.push(json::obj([("Time", Js::Num(t)), ("Value", Js::Num(0.0)), ("Envelope", Js::Num(0.0))]));
                    }
                }
                Js::arr(out)
            }
            "ColorSequence" => {
                let v = nums();
                let mut out = Vec::new();
                let mut i = 0;
                while i + 4 < v.len() {
                    out.push(json::obj([("Time", Js::Num(v[i])), ("Color", Js::nums(&v[i + 1..i + 4])), ("EnvelopeMaybe", Js::Num(v[i + 4]))]));
                    i += 5;
                }
                if out.is_empty() {
                    for t in [0.0, 1.0] {
                        out.push(json::obj([("Time", Js::Num(t)), ("Color", Js::nums(&[1., 1., 1.])), ("EnvelopeMaybe", Js::Num(0.0))]));
                    }
                }
                Js::arr(out)
            }
            "Faces" | "Axes" => {
                let names: Vec<&str> = d.unwrap_or("").split(',').map(str::trim_start).filter(|s| !s.is_empty()).collect();
                let keys: &[&str] = if info.ty == "Faces" { &["Right", "Top", "Back", "Left", "Bottom", "Front"] } else { &["X", "Y", "Z"] };
                let mut o = Obj::new();
                for k in keys {
                    o.set(k, Js::Bool(names.contains(k)));
                }
                Js::object(o)
            }
            "BrickColor" => match d {
                None => Js::Num(194.0),
                Some(s) => {
                    let v = Js::str(s).to_number();
                    Js::Num(if v != 0.0 && !v.is_nan() { v } else { 194.0 })
                }
            },
            "Font" => json::obj([("Family", Js::str("rbxasset://fonts/families/SourceSansPro.json")), ("Weight", Js::Num(400.0)), ("Style", Js::str("Normal"))]),
            "PhysicalProperties" => Js::Null,
            "Ray" => {
                let v = nums();
                Js::arr(vec![Js::nums(&[n(&v, 0), n(&v, 1), n(&v, 2)]), Js::nums(&[n(&v, 3), n(&v, 4), n(&v, 5)])])
            }
            "Content" | "ContentId" | "ProtectedString" | "BinaryString" | "SharedString" => Js::str(d.unwrap_or("")),
            _ => d.map(Js::str).unwrap_or(Js::Null),
        }
    }
}

/// `String(s).match(/-?[\d.]+(e-?\d+)?/gi)?.map(Number) ?? []`.
pub fn numbers_in(s: &str) -> Vec<f64> {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        let start = i;
        let mut j = i;
        if b[j] == b'-' {
            j += 1;
        }
        let body = j;
        while j < b.len() && (b[j].is_ascii_digit() || b[j] == b'.') {
            j += 1;
        }
        if j == body {
            i += 1;
            continue;
        }
        if j < b.len() && (b[j] == b'e' || b[j] == b'E') {
            let mut k = j + 1;
            if k < b.len() && b[k] == b'-' {
                k += 1;
            }
            let digits = k;
            while k < b.len() && b[k].is_ascii_digit() {
                k += 1;
            }
            if k > digits {
                j = k;
            }
        }
        out.push(Js::str(&s[start..j]).to_number());
        i = j;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers() {
        assert_eq!(numbers_in("1, -2.5, 3e2 x 4e"), vec![1.0, -2.5, 300.0, 4.0]);
        let v = numbers_in("1.2.3");
        assert!(v[0].is_nan());
    }
}
