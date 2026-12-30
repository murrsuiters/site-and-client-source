//! The engine's replication schema (the 0x97 packet of the client build the
//! server speaks to, `gameserver/schema/<build>.bin`), as
//! `gameserver/schema.mjs` reads it: classes with their properties' wire
//! types and their events. The reader uses it to tell binary strings from
//! text (`binaryProperty` in `rbx-reader-patch.mjs`); later stages use it
//! for replication.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::sync::OnceLock;

/// The schema of the build the server speaks to.
pub const SCHEMA: &[u8] = include_bytes!("../../../gameserver/schema/version-1ef59424f70d4932.bin");

/// A property in the schema.
#[derive(Clone, Debug)]
pub struct SchemaProperty {
    pub index: usize,
    /// Wire type (8: binary string).
    pub wire_type: u8,
}

/// A class in the schema.
#[derive(Clone, Debug)]
pub struct SchemaClass {
    pub id: usize,
    pub name: String,
    pub properties: Vec<(String, SchemaProperty)>,
    pub events: Vec<String>,
}

/// The schema's classes.
pub struct Schema {
    pub classes: Vec<SchemaClass>,
    pub by_name: HashMap<String, usize>,
}

/// Reads a schema packet (`readSchema`).
pub fn read_schema(packet: &[u8]) -> Result<Schema, String> {
    if packet.len() < 9 {
        return Err("schema packet too short".into());
    }
    let mut raw = Vec::new();
    ruzstd::decoding::StreamingDecoder::new(&packet[9..]).map_err(|e| e.to_string())?.read_to_end(&mut raw).map_err(|e| e.to_string())?;
    let mut p = 0usize;
    let byte = |p: &mut usize| -> Result<u8, String> {
        let b = *raw.get(*p).ok_or("schema: unexpected end")?;
        *p += 1;
        Ok(b)
    };
    let varint = |p: &mut usize| -> Result<u64, String> {
        let mut value = 0u64;
        let mut shift = 0;
        loop {
            let b = byte(p)?;
            value += ((b & 0x7F) as u64) << shift;
            if b & 0x80 == 0 {
                return Ok(value);
            }
            shift += 7;
        }
    };
    let name = |p: &mut usize| -> Result<String, String> {
        let n = varint(p)? as usize;
        let s = raw.get(*p..*p + n).ok_or("schema: unexpected end")?;
        *p += n;
        Ok(String::from_utf8_lossy(s).into_owned())
    };
    if varint(&mut p)? != 3 {
        return Err("Unexpected schema version".into());
    }
    p += 8;
    let enums = varint(&mut p)?;
    for _ in 0..enums {
        name(&mut p)?;
        p += 1;
    }
    let class_count = varint(&mut p)? as usize;
    varint(&mut p)?;
    varint(&mut p)?;
    let mut classes = Vec::with_capacity(class_count);
    let mut by_name = HashMap::new();
    for id in 0..class_count {
        let class_name = name(&mut p)?;
        let property_count = varint(&mut p)? as usize;
        let mut properties = Vec::with_capacity(property_count);
        for index in 0..property_count {
            let property_name = name(&mut p)?;
            let wire_type = byte(&mut p)?;
            if wire_type == 7 {
                p += 2;
            }
            if wire_type == 60 {
                varint(&mut p)?;
            }
            properties.push((property_name, SchemaProperty { index, wire_type }));
        }
        p += 2;
        let event_count = varint(&mut p)?;
        let mut events = Vec::new();
        for _ in 0..event_count {
            events.push(name(&mut p)?);
            let arguments = varint(&mut p)? as usize;
            p += 3 * arguments;
        }
        by_name.insert(class_name.clone(), id);
        classes.push(SchemaClass { id, name: class_name, properties, events });
    }
    Ok(Schema { classes, by_name })
}

/// The built-in schema ([`SCHEMA`]).
pub fn schema() -> &'static Schema {
    static CACHED: OnceLock<Schema> = OnceLock::new();
    CACHED.get_or_init(|| read_schema(SCHEMA).expect("the built-in schema"))
}

/// Properties kept as binary strings whatever their class (`BINARY_STRINGS`).
pub const BINARY_STRINGS: [&str; 14] = [
    "AttributesSerialize",
    "AttributesSerializeRaw",
    "AttributesReplicate",
    "Tags",
    "MeshData",
    "PhysicsData",
    "ChildData",
    "SmoothGrid",
    "PhysicsGrid",
    "MaterialColors",
    "ClusterGridV3",
    "PhysicalConfigData",
    "ModelMeshData",
    "LODData",
];

/// Whether a string property holds binary data rather than text
/// (`binaryProperty`): the names above, and every "Class.Property" the
/// schema sends as a binary string (wire type 8; the class itself, not its
/// bases). Its bytes are kept as they are (Latin-1); other strings are read
/// as UTF-8 when they are valid UTF-8.
pub fn binary_property(class: &str, name: &str) -> bool {
    static BY_CLASS: OnceLock<HashSet<String>> = OnceLock::new();
    if BINARY_STRINGS.contains(&name) {
        return true;
    }
    let set = BY_CLASS.get_or_init(|| {
        let mut set = HashSet::new();
        for class in &schema().classes {
            for (property, p) in &class.properties {
                if p.wire_type == 8 {
                    set.insert(format!("{}.{}", class.name, property));
                }
            }
        }
        set
    });
    if set.is_empty() {
        return false;
    }
    let mut key = String::with_capacity(class.len() + name.len() + 1);
    key.push_str(class);
    key.push('.');
    key.push_str(name);
    set.contains(&key)
}

#[cfg(test)]
mod tests {
    #[test]
    fn schema_reads() {
        let s = super::schema();
        assert!(s.classes.len() > 300);
        assert!(s.by_name.contains_key("Workspace"));
        assert!(super::binary_property("BinaryStringValue", "Value"));
        assert!(!super::binary_property("Script", "Source"));
        assert!(super::binary_property("Part", "Tags"));
    }
}
