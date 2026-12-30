//! The place as read: instances, their tree, and their properties in
//! per-class columns.
//!
//! Instances are numbered class by class ([`InstId`]): a class's instances
//! are one range of ids, and an instance's row in its class's columns is its
//! id minus the class's first. Per instance the place keeps its parent and
//! its id in the file (4 bytes each); children are one list of ids grouped
//! by parent (4 bytes per child), found by binary search.

use std::sync::Arc;

use crate::column::{Column, Layout, NONE};
use crate::spill::Spill;
use crate::strings::{Str, StrId, Strings};
use crate::value::{NodeType, Value};
use crate::InstId;

/// Which kind of file the place came from.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum Format {
    /// `<roblox!`: .rbxl / .rbxm.
    Binary,
    /// `<roblox ...>`: .rbxlx / .rbxmx.
    Xml,
}

/// A shared string of the file (binary SSTR chunk; XML `<SharedStrings>`).
#[derive(Copy, Clone, Debug)]
pub struct SharedString {
    /// The file's MD5 of it (XML: its md5 attribute, base64-decoded).
    pub md5: [u8; 16],
    pub value: StrId,
}

/// The instances of one class (an INST chunk of a binary file; the items
/// of one class in an XML file) and their properties, one [`Column`] per
/// property.
pub struct Class {
    pub(crate) name: String,
    pub(crate) name_id: StrId,
    pub(crate) first: u32,
    pub(crate) count: u32,
    pub(crate) columns: Vec<Column>,
}

impl Class {
    /// The class name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// How many instances it has.
    pub fn len(&self) -> usize {
        self.count as usize
    }

    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    /// Its instances, by row.
    pub fn instances(&self) -> impl Iterator<Item = InstId> + use<> {
        (self.first..self.first + self.count).map(InstId)
    }

    /// The instance of a row.
    pub fn instance(&self, row: usize) -> InstId {
        InstId(self.first + row as u32)
    }

    /// Its properties, in the order the Node.js reader sets them (file
    /// order; in binary files AttributesSerialize last).
    pub fn columns(&self) -> &[Column] {
        &self.columns
    }

    /// A property's column (an XML file may give a property in several
    /// layouts: [`Place::get`] looks in each).
    pub fn column(&self, name: &str) -> Option<&Column> {
        self.columns.iter().find(|c| c.name == name)
    }
}

/// One property of an instance (see [`Place::properties`]).
#[derive(Clone, Debug)]
pub struct Property<'a> {
    pub name: &'a str,
    pub node_type: NodeType,
    pub value: Value<'a>,
}

/// A place or model file as read (see the crate docs).
pub struct Place {
    pub(crate) format: Format,
    pub(crate) strings: Strings,
    pub(crate) classes: Vec<Class>,
    pub(crate) parents: Vec<u32>,
    /// Per instance: its referent (binary) or its index in document order (XML).
    pub(crate) file_ids: Vec<u32>,
    /// Children, grouped by parent (ascending), in file order within a parent.
    pub(crate) child_list: Vec<InstId>,
    /// Per instance: where its children end in `child_list` (they start where the previous instance's end): children() without a search.
    pub(crate) child_end: Vec<u32>,
    pub(crate) roots: Vec<InstId>,
    pub(crate) shared: Vec<SharedString>,
    pub(crate) meta: Vec<(String, String)>,
    pub(crate) instance_name: StrId,
    pub(crate) spill: Option<Arc<Spill>>,
}

impl Place {
    /// Binary or XML.
    pub fn format(&self) -> Format {
        self.format
    }

    /// How many instances there are.
    pub fn len(&self) -> usize {
        self.parents.len()
    }

    pub fn is_empty(&self) -> bool {
        self.parents.is_empty()
    }

    /// Every instance, class by class.
    pub fn instances(&self) -> impl Iterator<Item = InstId> + use<> {
        (0..self.parents.len() as u32).map(InstId)
    }

    /// Every instance in file order (binary: by referent; XML: document order).
    pub fn instances_in_file_order(&self) -> Vec<InstId> {
        let mut ids: Vec<InstId> = self.instances().collect();
        ids.sort_by_key(|id| self.file_ids[id.0 as usize]);
        ids
    }

    /// The instances without a parent, in the order the file gives them
    /// (binary: PRNT order, the Node.js reader's `result`; XML: document order).
    pub fn roots(&self) -> &[InstId] {
        &self.roots
    }

    /// The instance's id in the file: its referent (binary) or its index in
    /// document order (XML).
    pub fn file_id(&self, id: InstId) -> i64 {
        self.file_ids[id.0 as usize] as i64
    }

    fn class_index(&self, id: InstId) -> usize {
        self.classes.partition_point(|c| c.first <= id.0) - 1
    }

    /// The instance's class.
    pub fn class(&self, id: InstId) -> &Class {
        &self.classes[self.class_index(id)]
    }

    /// Its class name.
    pub fn class_name(&self, id: InstId) -> &str {
        &self.class(id).name
    }

    /// Its row in its class's columns.
    pub fn row(&self, id: InstId) -> usize {
        (id.0 - self.class(id).first) as usize
    }

    /// Its parent.
    pub fn parent(&self, id: InstId) -> Option<InstId> {
        match self.parents[id.0 as usize] {
            NONE => None,
            p => Some(InstId(p)),
        }
    }

    /// Its children, in file order.
    pub fn children(&self, id: InstId) -> &[InstId] {
        let i = id.0 as usize;
        let start = if i == 0 { 0 } else { self.child_end[i - 1] as usize };
        &self.child_list[start..self.child_end[i] as usize]
    }

    /// Its Name ("Instance" when the file gives none).
    pub fn name(&self, id: InstId) -> Str<'_> {
        match self.get(id, "Name") {
            Some(Value::Str(s)) => s,
            _ => self.strings.get(self.instance_name),
        }
    }

    /// A property's value, as the Node.js reader gives it (ClassName and Name included).
    pub fn get(&self, id: InstId, name: &str) -> Option<Value<'_>> {
        let class = self.class(id);
        if name == "ClassName" {
            return Some(Value::Str(self.strings.get(class.name_id)));
        }
        let row = (id.0 - class.first) as usize;
        match class.columns.iter().filter(|c| c.name == name).find_map(|c| c.value(row, &self.strings, &self.shared)) {
            Some(v) => Some(v),
            None if name == "Name" => Some(Value::Str(self.strings.get(self.instance_name))),
            None => None,
        }
    }

    /// Its properties, in the Node.js reader's order: ClassName, Name, the
    /// file's properties (in binary files AttributesSerialize last). Values
    /// of types the Node.js reader leaves out are included
    /// ([`NodeType::RustOnly`], [`Value::rust_only`]).
    pub fn properties(&self, id: InstId) -> impl Iterator<Item = Property<'_>> + '_ {
        let class = self.class(id);
        let row = (id.0 - class.first) as usize;
        let head = [
            Property { name: "ClassName", node_type: NodeType::String, value: Value::Str(self.strings.get(class.name_id)) },
            Property { name: "Name", node_type: NodeType::String, value: self.get(id, "Name").unwrap() },
        ];
        let rest = class
            .columns
            .iter()
            .filter(|c| c.name != "Name")
            .filter_map(move |c| c.value(row, &self.strings, &self.shared).map(|value| Property { name: &c.name, node_type: c.node_type, value }));
        head.into_iter().chain(rest)
    }

    /// The classes and their columns.
    pub fn classes(&self) -> &[Class] {
        &self.classes
    }

    /// The place's strings.
    pub fn strings(&self) -> &Strings {
        &self.strings
    }

    /// A string of the place.
    pub fn string(&self, id: StrId) -> Str<'_> {
        self.strings.get(id)
    }

    /// The file's shared strings.
    pub fn shared_strings(&self) -> &[SharedString] {
        &self.shared
    }

    /// The file's META entries (binary files).
    pub fn meta(&self) -> &[(String, String)] {
        &self.meta
    }

    /// What the place holds in memory, and on disk, in bytes.
    pub fn memory(&self) -> Memory {
        let (strings, strings_raw, string_index) = self.strings.memory();
        let all = || self.classes.iter().flat_map(|c| c.columns.iter());
        let columns = all().map(|c| c.memory()).sum::<usize>();
        let classes = self.classes.iter().map(|c| c.name.capacity() + std::mem::size_of::<Class>()).sum::<usize>();
        let instances = self.parents.capacity() * 4 + self.file_ids.capacity() * 4 + self.child_list.capacity() * 4 + self.roots.capacity() * 4 + classes;
        let spilled = self.spill.as_ref().map_or(0, |s| s.size() as usize);
        Memory { strings, strings_raw, string_index, columns, instances, spilled, total: strings + string_index + columns + instances }
    }
}

/// [`Place::memory`].
#[derive(Copy, Clone, Debug)]
pub struct Memory {
    /// The string arena (long strings compressed).
    pub strings: usize,
    /// The strings' own length (uncompressed).
    pub strings_raw: usize,
    pub string_index: usize,
    /// Property columns.
    pub columns: usize,
    /// Parents, file ids, children, classes.
    pub instances: usize,
    /// Bytes in the spill file (on disk, not in memory).
    pub spilled: usize,
    /// In memory.
    pub total: usize,
}

/// A class being read.
pub(crate) struct ClassBuild {
    pub name: String,
    pub name_id: StrId,
    /// How many instances it has.
    pub count: u32,
    /// The ids the reader gave its instances, by row (XML; binary files
    /// number them class by class already).
    pub rows: Vec<u32>,
    pub columns: Vec<Column>,
}

/// Builds a [`Place`] (both readers). The readers number instances as they
/// make them ("build ids"); finish() renumbers them class by class.
pub(crate) struct Builder {
    pub strings: Strings,
    pub classes: Vec<ClassBuild>,
    pub shared: Vec<SharedString>,
    pub meta: Vec<(String, String)>,
    cold_min: usize,
}

impl Builder {
    pub fn new(options: &crate::ReadOptions) -> Builder {
        let spill = if options.spill { Spill::create().ok() } else { None };
        Builder { strings: Strings::building(spill, options.compress_strings), classes: Vec::new(), shared: Vec::new(), meta: Vec::new(), cold_min: options.cold_column_min }
    }

    /// Packs a finished column (into the spill file when it is very large).
    pub fn pack(&mut self, column: &mut Column, rows: usize) {
        column.pack(rows, self.strings.spill_mut(), self.cold_min);
    }

    pub fn new_class(&mut self, name: String) -> u32 {
        let name_id = self.strings.intern(name.as_bytes(), crate::strings::Encoding::Utf8);
        self.classes.push(ClassBuild { name, name_id, count: 0, rows: Vec::new(), columns: Vec::new() });
        self.classes.len() as u32 - 1
    }

    /// The place. By build id: parents (NONE: none), file ids; children in
    /// the order given (each with a parent), roots. `class_major`: build ids
    /// already number the instances class by class (binary files).
    #[allow(clippy::too_many_arguments)]
    pub fn finish(
        mut self,
        format: Format,
        parents: Vec<u32>,
        file_ids: Vec<u32>,
        child_order: Vec<u32>,
        roots: Vec<u32>,
        class_major: bool,
    ) -> Place {
        let n = parents.len();
        // Build id -> instance id.
        let remap: Option<Vec<u32>> = (!class_major).then(|| {
            let mut remap = vec![NONE; n];
            let mut next = 0u32;
            for class in &self.classes {
                for &b in &class.rows {
                    remap[b as usize] = next;
                    next += 1;
                }
            }
            remap
        });
        let map = |b: u32| -> u32 {
            match &remap {
                Some(r) if b != NONE => r[b as usize],
                _ => b,
            }
        };
        let (parents, file_ids) = match &remap {
            None => (parents, file_ids),
            Some(r) => {
                let mut p = vec![NONE; n];
                let mut f = vec![0u32; n];
                for b in 0..n {
                    p[r[b] as usize] = map(parents[b]);
                    f[r[b] as usize] = file_ids[b];
                }
                (p, f)
            }
        };
        // Children grouped by parent, in the order given within a parent.
        let mut count = vec![0u32; n + 1];
        for &c in &child_order {
            count[parents[map(c) as usize] as usize + 1] += 1;
        }
        for i in 0..n {
            count[i + 1] += count[i];
        }
        let mut child_list = vec![InstId(0); child_order.len()];
        for &c in &child_order {
            let c = map(c);
            let p = parents[c as usize] as usize;
            child_list[count[p] as usize] = InstId(c);
            count[p] += 1;
        }
        let child_end = count; // (after filling, count[p] is where p's children end)
        let roots = roots.into_iter().map(|r| InstId(map(r))).collect();
        crate::trace("tree built");
        let mut classes = Vec::with_capacity(self.classes.len());
        let mut first = 0u32;
        for class in std::mem::take(&mut self.classes) {
            let rows = class.count as usize;
            let mut columns = class.columns;
            for column in &mut columns {
                if column.layout == Layout::Ref && remap.is_some() {
                    for row in 0..rows {
                        if column.has(row) {
                            let cell = column.row_mut(row);
                            let b = u32::from_le_bytes(cell[..4].try_into().unwrap());
                            cell.copy_from_slice(&map(b).to_le_bytes());
                        }
                    }
                }
                column.pack(rows, self.strings.spill_mut(), self.cold_min);
            }
            columns.shrink_to_fit();
            classes.push(Class { name: class.name, name_id: class.name_id, first, count: rows as u32, columns });
            first += rows as u32;
        }
        crate::trace("columns packed");
        let instance_name = self.strings.intern(b"Instance", crate::strings::Encoding::Latin1);
        let spill = self.strings.finish();
        crate::trace("strings packed");
        if let Some(s) = &spill {
            for class in &mut classes {
                for column in &mut class.columns {
                    column.attach_spill(s);
                }
            }
        }
        Place {
            format,
            strings: self.strings,
            classes,
            parents,
            file_ids,
            child_list,
            child_end,
            roots,
            shared: self.shared,
            meta: self.meta,
            instance_name,
            spill,
        }
    }
}
