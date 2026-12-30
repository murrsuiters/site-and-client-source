//! The engine's replication schema: the 0x97 packet of the client build the
//! server speaks to (`gameserver/schema/<build>.bin`), read as
//! `world-replication.mjs` `readDescriptors` / `readEnumNames` read it:
//! classes (their wire ids) with their properties (index, wire type) and
//! events, and the enums' names (an Enum value's wire id is its index).

use std::collections::HashMap;
use std::sync::OnceLock;

use rbx_model::{sym, Sym};

/// The build this schema belongs to.
pub const BUILD: &str = "version-1ef59424f70d4932";

/// The schema packet, as sent to every joining client.
pub fn packet() -> &'static [u8] {
    rbx_place::schema::SCHEMA
}

/// A property of a class.
#[derive(Clone, Debug)]
pub struct Property {
    pub name: Sym,
    /// `name` in lower case (replication matches names that way).
    pub lower: Sym,
    pub index: u16,
    pub wire_type: u8,
}

/// An event of a class.
#[derive(Clone, Debug)]
pub struct EventInfo {
    pub name: String,
    pub index: usize,
    /// Three bytes per parameter; the first is its wire type.
    pub args: Vec<[u8; 3]>,
}

/// A class.
#[derive(Clone, Debug)]
pub struct ClassInfo {
    pub name: Sym,
    /// Its wire id.
    pub id: u16,
    pub properties: Vec<Property>,
    pub events: Vec<EventInfo>,
    /// The global id of its first property (0x93 items: classes by id, properties by index).
    pub global_first: u32,
}

impl ClassInfo {
    /// A property by name, as Node.js finds it (`p.name.toLowerCase() === lower`).
    pub fn property(&self, name: &str) -> Option<&Property> {
        let lower = sym(name).lower();
        self.properties.iter().find(|p| p.lower == lower)
    }
}

/// The schema.
pub struct Schema {
    pub classes: Vec<ClassInfo>,
    by_name: HashMap<Sym, usize>,
    pub enums: Vec<String>,
}

impl Schema {
    /// A class by name.
    pub fn class(&self, name: Sym) -> Option<&ClassInfo> {
        self.by_name.get(&name).map(|&i| &self.classes[i])
    }

    pub fn class_named(&self, name: &str) -> Option<&ClassInfo> {
        self.class(sym(name))
    }

    /// A class by wire id.
    pub fn class_by_id(&self, id: u16) -> Option<&ClassInfo> {
        self.classes.get(id as usize).filter(|c| c.id == id)
    }
}

/// Reads a schema packet.
pub fn read(packet: &[u8]) -> Result<Schema, String> {
    if packet.len() < 9 || packet[0] != 0x97 || u32::from_le_bytes(packet[1..5].try_into().unwrap()) as usize != packet.len() - 9 {
        return Err("Invalid replication schema packet".into());
    }
    let raw = crate::zstd::decompress(&packet[9..]).ok_or("Invalid replication schema packet")?;
    let mut p = 0usize;
    let byte = |p: &mut usize| -> Result<u8, String> {
        let b = *raw.get(*p).ok_or("Truncated schema")?;
        *p += 1;
        Ok(b)
    };
    let varint = |p: &mut usize| -> Result<u64, String> {
        let mut value = 0u64;
        let mut shift = 0;
        while shift <= 28 {
            let b = byte(p)?;
            value += ((b & 0x7F) as u64) << shift;
            if b & 0x80 == 0 {
                return Ok(value);
            }
            shift += 7;
        }
        Err("Invalid schema integer".into())
    };
    let name = |p: &mut usize| -> Result<String, String> {
        let n = varint(p)? as usize;
        let s = raw.get(*p..*p + n).ok_or("Truncated schema name")?;
        *p += n;
        Ok(String::from_utf8_lossy(s).into_owned())
    };
    if varint(&mut p)? != 3 {
        return Err("Unexpected replication schema version".into());
    }
    p += 8;
    let enum_count = varint(&mut p)?;
    let mut enums = Vec::with_capacity(enum_count as usize);
    for _ in 0..enum_count {
        enums.push(name(&mut p)?);
        p += 1;
    }
    let class_count = varint(&mut p)? as usize;
    let expected_properties = varint(&mut p)?;
    let expected_events = varint(&mut p)?;
    let mut classes = Vec::with_capacity(class_count);
    let mut by_name = HashMap::new();
    let (mut properties_read, mut events_read, mut global) = (0u64, 0u64, 0u32);
    for id in 0..class_count {
        let class_name = name(&mut p)?;
        let count = varint(&mut p)? as usize;
        let mut properties = Vec::with_capacity(count);
        for index in 0..count {
            let n = name(&mut p)?;
            let wire_type = byte(&mut p)?;
            if wire_type == 7 {
                p += 2;
            }
            if wire_type == 60 {
                varint(&mut p)?;
            }
            let s = sym(&n);
            properties.push(Property { name: s, lower: s.lower(), index: index as u16, wire_type });
        }
        properties_read += count as u64;
        p += 2;
        let event_count = varint(&mut p)? as usize;
        events_read += event_count as u64;
        let mut events = Vec::with_capacity(event_count);
        for index in 0..event_count {
            let n = name(&mut p)?;
            let argc = varint(&mut p)? as usize;
            let mut args = Vec::with_capacity(argc);
            for _ in 0..argc {
                let a = raw.get(p..p + 3).ok_or("Truncated schema")?;
                args.push([a[0], a[1], a[2]]);
                p += 3;
            }
            events.push(EventInfo { name: n, index, args });
        }
        let s = sym(&class_name);
        by_name.insert(s, id);
        classes.push(ClassInfo { name: s, id: id as u16, properties, events, global_first: global });
        global += count as u32;
    }
    if properties_read != expected_properties || events_read != expected_events {
        return Err("Invalid replication schema totals".into());
    }
    Ok(Schema { classes, by_name, enums })
}

/// The built-in schema (the build the server speaks to).
pub fn schema() -> &'static Schema {
    static CACHED: OnceLock<Schema> = OnceLock::new();
    CACHED.get_or_init(|| read(packet()).expect("the built-in replication schema"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads() {
        let s = super::schema();
        assert_eq!(s.classes.len(), 633);
        let part = s.class_named("Part").unwrap();
        assert_eq!(part.id, 362);
        assert_eq!(part.property("size").unwrap().wire_type, 22);
        assert_eq!(s.class_named("Workspace").unwrap().id, 626);
        assert!(s.enums.len() > 100);
    }
}
