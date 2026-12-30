//! The canonical text dump of a place, the same format as
//! `tools/rust/place-dump.mjs` prints for the Node.js reader, so the two can
//! be compared line by line (`tools/rust/compare-place.mjs`).
//!
//! ```text
//! .roots\t@<id>,...
//! <id>\t<ClassName>\t<property>\t<type>\t<value>      (properties sorted by name)
//! <id>\t<ClassName>\t.attrs\t\t<name>=<value>;...     (AttributesSerialize decoded)
//! <id>\t<ClassName>\t.parent\t\t@<id> | nil
//! <id>\t<ClassName>\t.children\t\t@<id>,...
//! ```
//!
//! Names and strings are JSON (`JSON.stringify` of the JavaScript string),
//! numbers the hex of their f64 bits (`NaN` for any NaN), references
//! `@<file id>`, no value `nil`. Lines for values the Node.js reader leaves
//! out have a `+` before the property name.

use std::io::Write;

use crate::attributes::{self, Attribute};
use crate::js::{json_quote_units, number_text};
use crate::value::{NodeType, Value};
use crate::{InstId, Place};

fn quote(s: &str, out: &mut String) {
    json_quote_units(s.encode_utf16(), out);
}

fn numbers(values: &[f64], out: &mut String) {
    out.push('[');
    for (i, v) in values.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        number_text(*v, out);
    }
    out.push(']');
}

/// A value as the Node.js dump prints it.
pub fn value_text(place: &Place, value: &Value, out: &mut String) {
    match value {
        Value::Nil => out.push_str("nil"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => number_text(*n, out),
        Value::Str(s) => json_quote_units(s.units(), out),
        Value::Int64(v) => quote(&v.to_string(), out),
        Value::UniqueId(b) => {
            let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
            quote(&hex, out);
        }
        Value::Font(f) => quote(&f.node_json(), out),
        Value::Placeholder(text) => quote(text, out),
        Value::UDim(v) => numbers(v, out),
        Value::UDim2([a, b]) => {
            out.push('[');
            numbers(a, out);
            out.push(',');
            numbers(b, out);
            out.push(']');
        }
        Value::Ray([a, b]) => {
            out.push('[');
            numbers(a, out);
            out.push(',');
            numbers(b, out);
            out.push(']');
        }
        Value::Faces(bits) => {
            out.push('{');
            for (i, name) in ["Right", "Top", "Back", "Left", "Bottom", "Front"].iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(name);
                out.push(':');
                out.push_str(if bits & (1 << i) != 0 { "true" } else { "false" });
            }
            out.push('}');
        }
        Value::Axes(bits) => {
            out.push('{');
            for (i, name) in ["X", "Y", "Z"].iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(name);
                out.push(':');
                out.push_str(if bits & (1 << i) != 0 { "true" } else { "false" });
            }
            out.push('}');
        }
        Value::Color3(v) | Value::Vector3(v) => numbers(v, out),
        Value::NumberRange(v) => {
            out.push_str("{Min:");
            number_text(v[0], out);
            out.push_str(",Max:");
            number_text(v[1], out);
            out.push('}');
        }
        Value::Vector2(v) => numbers(v, out),
        Value::Vector3int16(v) => numbers(&[v[0] as f64, v[1] as f64, v[2] as f64], out),
        Value::Vector2int16(v) => numbers(&[v[0] as f64, v[1] as f64], out),
        Value::CFrame(v) => numbers(v, out),
        Value::Rect(v) => numbers(v, out),
        Value::Ref(id) => {
            out.push('@');
            out.push_str(&place.file_id(*id).to_string());
        }
        Value::NumberSequence(keys) => {
            out.push('[');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str("{Time:");
                number_text(k[0] as f64, out);
                out.push_str(",Value:");
                number_text(k[1] as f64, out);
                out.push_str(",Envelope:");
                number_text(k[2] as f64, out);
                out.push('}');
            }
            out.push(']');
        }
        Value::ColorSequence(keys) => {
            out.push('[');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str("{Time:");
                number_text(k[0] as f64, out);
                out.push_str(",Color:");
                numbers(&[k[1] as f64, k[2] as f64, k[3] as f64], out);
                out.push_str(",EnvelopeMaybe:");
                number_text(k[4] as f64, out);
                out.push('}');
            }
            out.push(']');
        }
        Value::PhysicalProperties(p) => {
            out.push_str("{CustomPhysics:");
            out.push_str(if p.custom { "true" } else { "false" });
            for (i, name) in ["Density", "Friction", "Elasticity", "FrictionWeight", "ElasticityWeight"].iter().enumerate() {
                out.push(',');
                out.push_str(name);
                out.push(':');
                match p.values[i] {
                    Some(v) => number_text(v, out),
                    None => out.push_str("nil"),
                }
            }
            out.push('}');
        }
        Value::Raw(type_id, bytes) => {
            if type_id & 0x80 != 0 {
                let n = u32::from_le_bytes(bytes[..4].try_into().unwrap());
                out.push_str(&format!("raw:0x{:02x}:{} zero bytes", type_id & 0x7F, n));
            } else {
                out.push_str(&format!("raw:0x{:02x}:{} bytes", type_id, bytes.len()));
            }
        }
    }
}

/// An attribute value as the Node.js dump prints it.
pub fn attribute_text(value: &Attribute, out: &mut String) {
    let f = |v: f32| v as f64;
    match value {
        Attribute::String(s) => quote(s, out),
        Attribute::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Attribute::Number(n) => number_text(*n, out),
        Attribute::UDim(s, o) => {
            out.push_str("{$ud:");
            numbers(&[f(*s), *o as f64], out);
            out.push('}');
        }
        Attribute::UDim2(a, b, c, d) => {
            out.push_str("{$ud2:");
            numbers(&[f(*a), *b as f64, f(*c), *d as f64], out);
            out.push('}');
        }
        Attribute::BrickColor(v) => {
            out.push_str("{$bc:");
            number_text(*v as f64, out);
            out.push('}');
        }
        Attribute::Color3(v) => {
            out.push_str("{$c3:");
            numbers(&v.map(f), out);
            out.push('}');
        }
        Attribute::Vector2(v) => {
            out.push_str("{$v2:");
            numbers(&v.map(f), out);
            out.push('}');
        }
        Attribute::Vector3(v) => {
            out.push_str("{$v3:");
            numbers(&v.map(f), out);
            out.push('}');
        }
        Attribute::CFrame(v) => {
            out.push_str("{$cf:");
            numbers(v, out);
            out.push('}');
        }
        Attribute::Enum(name, v) => {
            out.push_str("{$enum:");
            quote(name, out);
            out.push_str(",v:");
            number_text(*v as f64, out);
            out.push('}');
        }
        Attribute::NumberSequence(keys) => {
            out.push_str("{$ns:[");
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                numbers(&k.map(f), out);
            }
            out.push_str("]}");
        }
        Attribute::ColorSequence(keys) => {
            out.push_str("{$cs:[");
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                numbers(&k.map(f), out);
            }
            out.push_str("]}");
        }
        Attribute::NumberRange(v) => {
            out.push_str("{$nr:");
            numbers(v, out);
            out.push('}');
        }
        Attribute::Rect(v) => {
            out.push_str("{$rect:");
            numbers(&v.map(f), out);
            out.push('}');
        }
        Attribute::Font(family, weight, italic) => {
            out.push_str("{$font:[");
            quote(family, out);
            out.push(',');
            number_text(*weight as f64, out);
            out.push(',');
            quote(if *italic { "Italic" } else { "Normal" }, out);
            out.push_str("]}");
        }
    }
}

fn utf16_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Writes the dump of a place.
pub fn dump<W: Write>(place: &Place, out: &mut W) -> std::io::Result<()> {
    let mut line = String::from(".roots\t");
    for (i, r) in place.roots().iter().enumerate() {
        if i > 0 {
            line.push(',');
        }
        line.push('@');
        line.push_str(&place.file_id(*r).to_string());
    }
    line.push('\n');
    out.write_all(line.as_bytes())?;
    let mut text = String::new();
    for id in place.instances_in_file_order() {
        text.clear();
        instance(place, id, &mut text);
        out.write_all(text.as_bytes())?;
    }
    Ok(())
}

/// One instance's lines.
pub fn instance(place: &Place, id: InstId, text: &mut String) {
    let file_id = place.file_id(id).to_string();
    let mut class = String::new();
    quote(place.class_name(id), &mut class);
    let mut props: Vec<_> = place.properties(id).collect();
    props.sort_by(|a, b| utf16_cmp(a.name, b.name));
    let head = |text: &mut String| {
        text.push_str(&file_id);
        text.push('\t');
        text.push_str(&class);
        text.push('\t');
    };
    for p in &props {
        let rust_only = p.node_type == NodeType::RustOnly || p.value.rust_only();
        head(text);
        if rust_only {
            text.push('+');
        }
        quote(p.name, text);
        text.push('\t');
        text.push_str(p.node_type.name());
        text.push('\t');
        value_text(place, &p.value, text);
        text.push('\n');
        if let Value::PhysicalProperties(phys) = &p.value {
            if let Some(a) = phys.acoustic {
                head(text);
                text.push('+');
                quote(&format!("{}.AcousticAbsorption", p.name), text);
                text.push_str("\tfloat\t");
                number_text(a as f64, text);
                text.push('\n');
            }
        }
        if p.name == "AttributesSerialize" {
            if let Value::Str(s) = &p.value {
                head(text);
                text.push_str(".attrs\t\t");
                for (i, (name, value)) in attributes::decode(&s.latin1_bytes()).iter().enumerate() {
                    if i > 0 {
                        text.push(';');
                    }
                    quote(name, text);
                    text.push('=');
                    attribute_text(value, text);
                }
                text.push('\n');
            }
        }
    }
    head(text);
    text.push_str(".parent\t\t");
    match place.parent(id) {
        Some(p) => {
            text.push('@');
            text.push_str(&place.file_id(p).to_string());
        }
        None => text.push_str("nil"),
    }
    text.push('\n');
    let children = place.children(id);
    if !children.is_empty() {
        head(text);
        text.push_str(".children\t\t");
        for (i, c) in children.iter().enumerate() {
            if i > 0 {
                text.push(',');
            }
            text.push('@');
            text.push_str(&place.file_id(*c).to_string());
        }
        text.push('\n');
    }
}
