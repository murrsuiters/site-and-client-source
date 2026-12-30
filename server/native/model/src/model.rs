//! The DataModel: the server's instance tree over a [`Place`].
//!
//! Every instance of the place is a node from the start ([`NodeId::of_place`]),
//! but costs nothing until it is written to: its class, parent, children
//! and property values are read from the place. A node gets state of its
//! own ([`Node`]) the first time something changes it (a property, its
//! parent, its children, attributes, tags); its unchanged values are still
//! read from the place (copy on write). Instances made later (by the
//! server, scripts, clones, files read on their own) are nodes with all
//! their state here; a clone of a place instance keeps reading the values it
//! did not change from the place too.
//!
//! This is `gameserver/server-runtime.mjs`'s `ServerDataModel` and `Node`:
//! the same operations (setParent with its checks and events, clone with
//! references remapped into the copy, destroy, set, attributes, tags,
//! services) and the same change records for the replicator.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;

use rbx_place::attributes::Attribute;
use rbx_place::{InstId, Place};

use crate::names::{sym, Sym};
use crate::value::{Text, Value};

/// An instance of the DataModel.
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub struct NodeId(pub u32);

impl NodeId {
    /// The DataModel itself (`game`).
    pub const ROOT: NodeId = NodeId(0);

    /// The node of a place instance.
    pub fn of_place(id: InstId) -> NodeId {
        NodeId(id.0 + 1)
    }
}

/// A node's link to its parent.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
enum Link {
    /// The place's parent (place instances that were never moved).
    Base,
    To(NodeId),
    None,
}

/// One property set on a node (a value, or deleted).
#[derive(Clone, Debug)]
struct Prop {
    name: Sym,
    value: Option<Value>,
    /// The place instance the node reads from has this property: it keeps
    /// that property's place in the order.
    in_base: bool,
}

const DESTROYED: u16 = 1;
const LOCKED: u16 = 2;
/// The node was in the DataModel as the place was prepared (a place
/// instance, a synthesized service, a character file): changes to it are
/// recorded per key (Node.js: `node.source`).
const SOURCE: u16 = 4;
const DEAD: u16 = 8;
/// Kept on the server only (Node.js `serverOnly`: a SeatWeld).
const SERVER_ONLY: u16 = 16;
/// Made for the game but not put in it yet (a player's character before
/// the server adds it: Node.js has it outside its DataModel until then).
const UNADOPTED: u16 = 32;

/// A node's own state (see the module docs).
#[derive(Clone, Debug)]
struct Node {
    class: Sym,
    /// The place instance unset properties (and, for a place node, the
    /// parent and children) are read from.
    base: Option<InstId>,
    parent: Link,
    /// None: the place's children (place nodes that were never changed).
    children: Option<Vec<NodeId>>,
    props: Vec<Prop>,
    /// None: decoded from the AttributesSerialize property when asked for.
    /// A removed attribute stays as None in its place (Node.js `attrRaw`
    /// keeps it, null), so one set again keeps its place in the order.
    attributes: Option<Vec<(String, Option<Attribute>)>>,
    /// None: read from the Tags property when asked for.
    tags: Option<Vec<String>>,
    flags: u16,
    rev: u32,
    /// Since the place was prepared: properties and attributes set on a
    /// SOURCE node (the replicator sends them to joining players).
    changed_keys: Vec<Sym>,
    changed_attrs: Vec<String>,
    /// When it was released (a leaving player's Player and character), ms.
    released: f64,
}

impl Node {
    fn new(class: Sym, base: Option<InstId>) -> Node {
        Node {
            class,
            base,
            parent: Link::None,
            children: Some(Vec::new()),
            props: Vec::new(),
            attributes: None,
            tags: None,
            flags: 0,
            rev: 0,
            changed_keys: Vec::new(),
            changed_attrs: Vec::new(),
            released: 0.0,
        }
    }
}

/// A change, for the replicator (`ServerDataModel.#record`): what changed, not the values.
#[derive(Clone, Debug, PartialEq)]
pub enum Change {
    /// A new instance (Instance.new).
    New(NodeId),
    /// A node's parent changed (from, to; None is nil).
    Parent { node: NodeId, from: Option<NodeId>, to: Option<NodeId> },
    /// A property was set.
    Prop { node: NodeId, key: Sym },
    /// An attribute was set or removed.
    Attr { node: NodeId, name: String },
    /// Terrain voxels changed: these network chunks (16-cell chunk coordinates).
    Terrain { node: NodeId, keys: Vec<[i32; 3]> },
}

impl Change {
    pub fn node(&self) -> NodeId {
        match self {
            Change::New(n) => *n,
            Change::Parent { node, .. } | Change::Prop { node, .. } | Change::Attr { node, .. } | Change::Terrain { node, .. } => *node,
        }
    }
}

/// An event a node fired (`ServerDataModel.emit`): ChildAdded, Changed, Died, ...
#[derive(Clone, Debug)]
pub struct Event {
    pub node: NodeId,
    pub name: &'static str,
    pub args: Vec<Value>,
}

/// A change or an event, in the order they happened ([`DataModel::take_journal`]).
#[derive(Clone, Debug)]
pub enum Entry {
    Change(Change),
    Event(Event),
}

/// A subscriber to the changes ([`DataModel::subscribe`]).
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug)]
pub struct Subscriber(u32);

#[derive(Clone, Default)]
struct ChangeLog {
    entries: VecDeque<Change>,
    /// Sequence number of entries[0].
    first: u64,
    cursors: HashMap<u32, u64>,
    next: u32,
}

impl ChangeLog {
    fn push(&mut self, change: Change) {
        if self.cursors.is_empty() {
            self.first += 1;
            return;
        }
        self.entries.push_back(change);
    }

    fn end(&self) -> u64 {
        self.first + self.entries.len() as u64
    }

    fn trim(&mut self) {
        let min = self.cursors.values().copied().min().unwrap_or(self.end());
        while self.first < min && !self.entries.is_empty() {
            self.entries.pop_front();
            self.first += 1;
        }
        if self.cursors.is_empty() {
            self.first += self.entries.len() as u64;
            self.entries.clear();
        }
    }
}

/// Default property values of instances scripts make (server-runtime.mjs `DEFAULTS`).
fn defaults(class: &str) -> Vec<(&'static str, Value)> {
    let grey = [163.0 / 255.0, 162.0 / 255.0, 165.0 / 255.0];
    match class {
        "Part" => vec![
            ("Anchored", Value::Bool(false)),
            ("CanCollide", Value::Bool(true)),
            ("Transparency", Value::Number(0.0)),
            ("Reflectance", Value::Number(0.0)),
            ("size", Value::Vector3([4.0, 1.2, 2.0])),
            ("CFrame", Value::identity()),
            ("Color3uint8", Value::Color3(grey)),
            ("BrickColor", Value::Number(194.0)),
        ],
        "Humanoid" => vec![
            ("Health_XML", Value::Number(100.0)),
            ("MaxHealth", Value::Number(100.0)),
            ("WalkSpeed", Value::Number(16.0)),
            ("JumpPower", Value::Number(50.0)),
            ("JumpHeight", Value::Number(7.2f32 as f64)),
        ],
        "Message" | "Hint" => vec![("Text", Value::str(""))],
        "IntValue" | "NumberValue" => vec![("Value", Value::Number(0.0))],
        "StringValue" => vec![("Value", Value::str(""))],
        "BoolValue" => vec![("Value", Value::Bool(false))],
        "ObjectValue" => vec![("Value", Value::Nil)],
        "Color3Value" => vec![("Value", Value::Color3([0.0; 3]))],
        "Vector3Value" => vec![("Value", Value::Vector3([0.0; 3]))],
        "BodyPosition" => vec![("position", Value::Vector3([0.0; 3])), ("maxForce", Value::Vector3([4000.0; 3]))],
        "BodyVelocity" => vec![("velocity", Value::Vector3([0.0; 3]))],
        "Sound" => vec![("SoundId", Value::str("")), ("Volume", Value::Number(0.5)), ("Looped", Value::Bool(false))],
        _ => Vec::new(),
    }
}

/// Children of a node, in order.
pub enum Children<'a> {
    Place(std::slice::Iter<'a, InstId>),
    Nodes(std::slice::Iter<'a, NodeId>),
}

impl Iterator for Children<'_> {
    type Item = NodeId;
    fn next(&mut self) -> Option<NodeId> {
        match self {
            Children::Place(it) => it.next().map(|&i| NodeId::of_place(i)),
            Children::Nodes(it) => it.next().copied(),
        }
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        match self {
            Children::Place(it) => it.size_hint(),
            Children::Nodes(it) => it.size_hint(),
        }
    }
}

impl ExactSizeIterator for Children<'_> {}

/// The server's DataModel (see the module docs and the crate docs).
#[derive(Clone)]
pub struct DataModel {
    place: Arc<Place>,
    place_count: u32,
    /// Place nodes that have state of their own.
    touched: HashMap<u32, Node>,
    /// Nodes made later: NodeId(place_count + 1 + index).
    made: Vec<Node>,
    root: Node,
    log: ChangeLog,
    /// Whether changes are recorded (off while the place is prepared:
    /// that is the state every player gets in the initial data).
    recording: bool,
    events: Option<Vec<Event>>,
    /// Changes and events in order, for the script runtime (rbx-scripts).
    journal: Option<Vec<Entry>>,
}

impl DataModel {
    /// A DataModel of the place: the game's children are the place's
    /// top-level instances, in the file's order.
    pub fn new(place: Arc<Place>) -> DataModel {
        let place_count = place.len() as u32;
        let mut root = Node::new(sym("DataModel"), None);
        root.props.push(Prop { name: sym("Name"), value: Some(Value::str("Game")), in_base: false });
        root.children = Some(place.roots().iter().map(|&i| NodeId::of_place(i)).collect());
        DataModel { place, place_count, touched: HashMap::new(), made: Vec::new(), root, log: ChangeLog::default(), recording: false, events: None, journal: None }
    }

    /// The place it reads from.
    pub fn place(&self) -> &Arc<Place> {
        &self.place
    }

    /// From now on changes are recorded for subscribers and marked on the
    /// nodes that came with the place (the place as prepared is what every
    /// player's initial data has).
    pub fn start_recording(&mut self) {
        self.recording = true;
    }

    pub fn is_recording(&self) -> bool {
        self.recording
    }

    /// Keeps the events nodes fire ([`DataModel::take_events`]) from now on.
    pub fn keep_events(&mut self, on: bool) {
        self.events = if on { Some(self.events.take().unwrap_or_default()) } else { None };
    }

    /// The events fired since the last call.
    pub fn take_events(&mut self) -> Vec<Event> {
        self.events.as_mut().map(std::mem::take).unwrap_or_default()
    }

    /// Keeps every change and event in one list, in the order they happen
    /// ([`DataModel::take_journal`]): the script runtime's listeners (Node.js
    /// `onChange` and `onEvent`, which run as things happen) handle them in
    /// that order.
    pub fn keep_journal(&mut self, on: bool) {
        self.journal = if on { Some(self.journal.take().unwrap_or_default()) } else { None };
    }

    /// The changes and events since the last call, in order.
    pub fn take_journal(&mut self) -> Vec<Entry> {
        self.journal.as_mut().map(std::mem::take).unwrap_or_default()
    }

    fn listening(&self) -> bool {
        self.events.is_some() || self.journal.is_some()
    }

    // ---- nodes ---------------------------------------------------------------

    fn place_inst(&self, id: NodeId) -> Option<InstId> {
        (id.0 >= 1 && id.0 <= self.place_count).then(|| InstId(id.0 - 1))
    }

    fn node(&self, id: NodeId) -> Option<&Node> {
        if id == NodeId::ROOT {
            return Some(&self.root);
        }
        if id.0 <= self.place_count {
            return self.touched.get(&id.0);
        }
        self.made.get((id.0 - self.place_count - 1) as usize)
    }

    /// The node's state, made on first use for a place node.
    fn node_mut(&mut self, id: NodeId) -> &mut Node {
        if id == NodeId::ROOT {
            return &mut self.root;
        }
        if id.0 <= self.place_count {
            let place = &self.place;
            return self.touched.entry(id.0).or_insert_with(|| {
                let inst = InstId(id.0 - 1);
                let mut n = Node::new(sym(place.class_name(inst)), Some(inst));
                n.parent = Link::Base;
                n.children = None;
                n.flags = SOURCE;
                n
            });
        }
        &mut self.made[(id.0 - self.place_count - 1) as usize]
    }

    /// Whether the id is a node of this DataModel.
    pub fn exists(&self, id: NodeId) -> bool {
        id == NodeId::ROOT || id.0 <= self.place_count || ((id.0 - self.place_count - 1) as usize) < self.made.len()
    }

    /// How many nodes there are (place instances included).
    pub fn len(&self) -> usize {
        1 + self.place_count as usize + self.made.len()
    }

    pub fn is_empty(&self) -> bool {
        false
    }

    /// Nodes with state of their own (place nodes written to, and every node made later).
    pub fn nodes_with_state(&self) -> usize {
        self.touched.len() + self.made.len()
    }

    /// The node made after these: ids of nodes made from now on are higher.
    pub fn next_id(&self) -> NodeId {
        NodeId(self.place_count + 1 + self.made.len() as u32)
    }

    fn add(&mut self, node: Node) -> NodeId {
        self.made.push(node);
        NodeId(self.place_count + self.made.len() as u32)
    }

    /// The node's class name.
    pub fn class_name(&self, id: NodeId) -> Sym {
        match self.node(id) {
            Some(n) => n.class,
            None => match self.place_inst(id) {
                Some(i) => sym(self.place.class_name(i)),
                None => sym(""),
            },
        }
    }

    /// Whether the node's class is this one.
    pub fn is_class(&self, id: NodeId, class: &str) -> bool {
        match self.node(id) {
            Some(n) => n.class == class,
            None => self.place_inst(id).is_some_and(|i| self.place.class_name(i) == class),
        }
    }

    /// The place instance the node reads unset values from (its own, or the original's for a clone).
    pub fn base(&self, id: NodeId) -> Option<InstId> {
        match self.node(id) {
            Some(n) => n.base,
            None => self.place_inst(id),
        }
    }

    /// The node's parent (None: nil, or the DataModel itself).
    pub fn parent(&self, id: NodeId) -> Option<NodeId> {
        let link = match self.node(id) {
            Some(n) => n.parent,
            None if self.place_inst(id).is_some() => Link::Base,
            None => Link::None,
        };
        match link {
            Link::To(p) => Some(p),
            Link::None => None,
            Link::Base => match self.place.parent(InstId(id.0 - 1)) {
                Some(p) => Some(NodeId::of_place(p)),
                None => Some(NodeId::ROOT),
            },
        }
    }

    /// The node's children, in order.
    pub fn children(&self, id: NodeId) -> Children<'_> {
        if let Some(n) = self.node(id) {
            if let Some(list) = &n.children {
                return Children::Nodes(list.iter());
            }
        }
        match self.place_inst(id) {
            Some(i) => Children::Place(self.place.children(i).iter()),
            None => Children::Nodes([].iter()),
        }
    }

    pub fn child_count(&self, id: NodeId) -> usize {
        self.children(id).len()
    }

    /// The children as a list (to change the tree while going through them).
    pub fn child_list(&self, id: NodeId) -> Vec<NodeId> {
        self.children(id).collect()
    }

    /// The node's own children list, made from the place's on first change.
    fn children_mut(&mut self, id: NodeId) -> &mut Vec<NodeId> {
        let inst = self.place_inst(id);
        let place = self.place.clone();
        let node = self.node_mut(id);
        if node.children.is_none() {
            let list = inst.map(|i| place.children(i).iter().map(|&c| NodeId::of_place(c)).collect()).unwrap_or_default();
            node.children = Some(list);
        }
        node.children.as_mut().unwrap()
    }

    /// The Name property, or the class name.
    pub fn name(&self, id: NodeId) -> Text {
        match self.get(id, sym("Name")) {
            Some(Value::Str(t)) => t,
            _ => Text::new(self.class_name(id).as_str()),
        }
    }

    /// The names from the DataModel down, joined with "." (`fullName`).
    pub fn full_name(&self, id: NodeId) -> String {
        let mut parts = Vec::new();
        let mut n = Some(id);
        while let Some(x) = n {
            if x == NodeId::ROOT {
                break;
            }
            parts.push(self.name(x).to_string_lossy().into_owned());
            n = self.parent(x);
        }
        parts.reverse();
        parts.join(".")
    }

    /// Whether `ancestor` is the node or one of its ancestors.
    pub fn is_within(&self, id: NodeId, ancestor: NodeId) -> bool {
        let mut n = Some(id);
        while let Some(x) = n {
            if x == ancestor {
                return true;
            }
            n = self.parent(x);
        }
        false
    }

    /// The service (a child of the DataModel) of this class or name.
    pub fn service(&self, name: &str) -> Option<NodeId> {
        self.children(NodeId::ROOT).find(|&c| self.class_name(c) == name || self.name(c).is(name))
    }

    /// The service under the DataModel a node is in (its top-level ancestor), if it is in the game.
    pub fn top_service(&self, id: NodeId) -> Option<NodeId> {
        let mut top = id;
        loop {
            match self.parent(top) {
                Some(NodeId::ROOT) => return Some(top),
                Some(p) => top = p,
                None => return None,
            }
        }
    }

    /// The first child with this name (and, recursive, the first descendant, depth first).
    pub fn find_first_child(&self, id: NodeId, name: &str, recursive: bool) -> Option<NodeId> {
        for c in self.children(id) {
            if self.name(c).is(name) {
                return Some(c);
            }
            // (Not into a KeyframeSequence: its Keyframes and Poses, 1,600 nodes an animation, are never what a script looking for a name
            // in an animation folder wants, and the game's animation handler searches the folders of 900 animations on every play.)
            if recursive && !self.is_class(c, "KeyframeSequence") {
                if let Some(found) = self.find_first_child(c, name, true) {
                    return Some(found);
                }
            }
        }
        None
    }

    /// The first child of this class.
    pub fn find_first_child_of_class(&self, id: NodeId, class: &str) -> Option<NodeId> {
        self.children(id).find(|&c| self.is_class(c, class))
    }

    /// The node and its descendants, parents before children (breadth first).
    pub fn descendants(&self, id: NodeId) -> Vec<NodeId> {
        let mut out = vec![id];
        let mut i = 0;
        while i < out.len() {
            let n = out[i];
            out.extend(self.children(n));
            i += 1;
        }
        out
    }

    // ---- properties ----------------------------------------------------------

    /// A property's value (None: the node has no such property).
    pub fn get(&self, id: NodeId, key: Sym) -> Option<Value> {
        let (props, base) = match self.node(id) {
            Some(n) => (&n.props[..], n.base),
            None => (&[][..], self.place_inst(id)),
        };
        if let Some(p) = props.iter().find(|p| p.name == key) {
            return p.value.clone();
        }
        let base = base?;
        self.place.get(base, key.as_str()).and_then(Value::from_place)
    }

    /// Whether the node has the property.
    pub fn has(&self, id: NodeId, key: Sym) -> bool {
        self.get(id, key).is_some()
    }

    /// Every property and its value, in the order Node.js keeps them (the
    /// place's: ClassName, Name, the file's properties; then those set later).
    pub fn props(&self, id: NodeId) -> Vec<(Sym, Value)> {
        let (props, base) = match self.node(id) {
            Some(n) => (&n.props[..], n.base),
            None => (&[][..], self.place_inst(id)),
        };
        let mut out = Vec::new();
        if let Some(base) = base {
            for p in self.place.properties(base) {
                let name = sym(p.name);
                match props.iter().find(|q| q.name == name) {
                    Some(q) => {
                        if let Some(v) = &q.value {
                            out.push((name, v.clone()));
                        }
                    }
                    None => {
                        if let Some(v) = Value::from_place(p.value) {
                            out.push((name, v));
                        }
                    }
                }
            }
        }
        for p in props {
            if !p.in_base {
                if let Some(v) = &p.value {
                    out.push((p.name, v.clone()));
                }
            }
        }
        out
    }

    /// Whether the place instance has the property (with a value the Node.js reader keeps).
    fn base_has(&self, base: Option<InstId>, key: Sym) -> bool {
        base.is_some_and(|b| self.place.get(b, key.as_str()).is_some_and(|v| !v.rust_only()))
    }

    /// Stores a value without recording a change (the place being prepared,
    /// values the server keeps in step with the clients: client physics).
    pub fn put(&mut self, id: NodeId, key: Sym, value: Value) {
        let base = self.base(id);
        let in_base = self.base_has(base, key);
        let node = self.node_mut(id);
        match node.props.iter_mut().find(|p| p.name == key) {
            Some(p) => p.value = Some(value),
            None => node.props.push(Prop { name: key, value: Some(value), in_base }),
        }
    }

    /// Removes a property without recording a change.
    pub fn remove(&mut self, id: NodeId, key: Sym) {
        let base = self.base(id);
        let in_base = self.base_has(base, key);
        let node = self.node_mut(id);
        match node.props.iter_mut().find(|p| p.name == key) {
            Some(p) => p.value = None,
            None if in_base => node.props.push(Prop { name: key, value: None, in_base }),
            None => {}
        }
    }

    /// Sets a property (`ServerDataModel.set`): its record is rebuilt, the
    /// replicator hears of it, Changed fires (Humanoid Died when Health
    /// reaches 0).
    pub fn set(&mut self, id: NodeId, key: Sym, value: Value) {
        let dies = self.is_class(id, "Humanoid") && key == "Health_XML" && value.to_js_number() <= 0.0;
        self.put(id, key, value);
        let recording = self.recording;
        let node = self.node_mut(id);
        node.rev = node.rev.wrapping_add(1);
        if recording && node.flags & SOURCE != 0 && !node.changed_keys.contains(&key) {
            node.changed_keys.push(key);
        }
        let dead = node.flags & DEAD != 0;
        self.record(Change::Prop { node: id, key });
        let shown = if key == "Health_XML" { "Health" } else { key.as_str() };
        self.emit(id, "Changed", vec![Value::str(shown)]);
        if dies && !dead {
            self.node_mut(id).flags |= DEAD;
            self.emit(id, "Died", vec![]);
        }
    }

    /// How many times the node's properties or attributes changed (records are rebuilt when it moves).
    pub fn rev(&self, id: NodeId) -> u32 {
        self.node(id).map_or(0, |n| n.rev)
    }

    /// Properties set since the place was prepared, on a node that came with it.
    pub fn changed_keys(&self, id: NodeId) -> &[Sym] {
        self.node(id).map_or(&[], |n| &n.changed_keys)
    }

    /// Attributes set since the place was prepared, on a node that came with it.
    pub fn changed_attrs(&self, id: NodeId) -> &[String] {
        self.node(id).map_or(&[], |n| &n.changed_attrs)
    }

    /// Whether the node came with the place as prepared (Node.js: it has a `source`).
    pub fn is_source(&self, id: NodeId) -> bool {
        match self.node(id) {
            Some(n) => n.flags & SOURCE != 0,
            None => self.place_inst(id).is_some(),
        }
    }

    // ---- attributes and tags --------------------------------------------------

    /// The node's attributes, in order (decoded from AttributesSerialize until changed).
    pub fn attributes(&self, id: NodeId) -> Vec<(String, Attribute)> {
        self.raw_attributes(id).into_iter().filter_map(|(n, v)| v.map(|v| (n, v))).collect()
    }

    /// The attributes with the removed ones in their places (None), as
    /// replication encodes them (`encodeAttributes(node.attrRaw)`).
    pub fn raw_attributes(&self, id: NodeId) -> Vec<(String, Option<Attribute>)> {
        if let Some(Some(a)) = self.node(id).map(|n| n.attributes.as_ref()) {
            return a.clone();
        }
        self.decoded_attributes(id).into_iter().map(|(n, v)| (n, Some(v))).collect()
    }

    /// Whether the node's attributes are its own (set since, or decoded from the place and kept).
    pub fn has_attributes(&self, id: NodeId) -> bool {
        self.node(id).is_some_and(|n| n.attributes.is_some()) || !self.decoded_attributes(id).is_empty()
    }

    fn decoded_attributes(&self, id: NodeId) -> Vec<(String, Attribute)> {
        match self.get(id, sym("AttributesSerialize")) {
            Some(Value::Str(t)) if t.js_len() > 4 => rbx_place::attributes::decode(&t.latin1_bytes()),
            _ => Vec::new(),
        }
    }

    /// One attribute.
    pub fn attribute(&self, id: NodeId, name: &str) -> Option<Attribute> {
        self.raw_attributes(id).into_iter().find(|(n, _)| n == name).and_then(|(_, v)| v)
    }

    /// Sets (Some) or removes (None) an attribute (SetAttribute, then `attributeChanged`).
    pub fn set_attribute(&mut self, id: NodeId, name: &str, value: Option<Attribute>) {
        if self.node(id).is_none_or(|n| n.attributes.is_none()) {
            let decoded = self.decoded_attributes(id).into_iter().map(|(n, v)| (n, Some(v))).collect();
            self.node_mut(id).attributes = Some(decoded);
        }
        let recording = self.recording;
        let node = self.node_mut(id);
        let list = node.attributes.as_mut().unwrap();
        match list.iter().position(|(n, _)| n == name) {
            Some(i) => list[i].1 = value,
            None => list.push((name.to_string(), value)),
        }
        node.rev = node.rev.wrapping_add(1);
        if recording && node.flags & SOURCE != 0 && !node.changed_attrs.iter().any(|n| n == name) {
            node.changed_attrs.push(name.to_string());
        }
        self.record(Change::Attr { node: id, name: name.to_string() });
        self.emit(id, "AttributeChanged", vec![Value::str(name)]);
    }

    /// The node's CollectionService tags (from the Tags property until changed).
    pub fn tags(&self, id: NodeId) -> Vec<String> {
        if let Some(Some(t)) = self.node(id).map(|n| n.tags.as_ref()) {
            return t.clone();
        }
        match self.get(id, sym("Tags")) {
            Some(Value::Str(t)) if !t.is_empty() => {
                let mut out: Vec<String> = Vec::new();
                for tag in String::from_utf8_lossy(&t.latin1_bytes()).split('\0').filter(|s| !s.is_empty()) {
                    if !out.iter().any(|x| x == tag) {
                        out.push(tag.to_string());
                    }
                }
                out
            }
            _ => Vec::new(),
        }
    }

    /// Replaces the node's tags (the Tags property is the caller's: scripts set it with [`DataModel::set`]).
    pub fn set_tags(&mut self, id: NodeId, tags: Vec<String>) {
        self.node_mut(id).tags = Some(tags);
    }

    /// CollectionService AddTag / RemoveTag: the tag set, then the Tags
    /// property set to the tags joined with NUL (a recorded change).
    pub fn change_tag(&mut self, id: NodeId, tag: &str, add: bool) {
        let mut tags = self.tags(id);
        if add {
            if !tags.iter().any(|t| t == tag) {
                tags.push(tag.to_string());
            }
        } else {
            tags.retain(|t| t != tag);
        }
        let joined = tags.join("\0");
        self.node_mut(id).tags = Some(tags);
        self.set(id, sym("Tags"), Value::str(&joined));
    }

    /// Nodes in the game with the tag.
    pub fn tagged(&self, tag: &str) -> Vec<NodeId> {
        let mut out = Vec::new();
        let mut stack = vec![NodeId::ROOT];
        while let Some(n) = stack.pop() {
            if self.tags(n).iter().any(|t| t == tag) {
                out.push(n);
            }
            let kids: Vec<NodeId> = self.children(n).collect();
            stack.extend(kids.into_iter().rev());
        }
        out
    }

    // ---- the tree --------------------------------------------------------------

    /// A new instance of a class (`newInstance`): the class's defaults and its Name.
    pub fn new_instance(&mut self, class: &str) -> NodeId {
        let mut node = Node::new(sym(class), None);
        if !self.recording {
            node.flags |= SOURCE;
        }
        for (k, v) in defaults(class) {
            node.props.push(Prop { name: sym(k), value: Some(v), in_base: false });
        }
        let id = self.add(node);
        self.put(id, sym("Name"), Value::str(class));
        self.record(Change::New(id));
        id
    }

    /// A new instance with these properties (Name first if given, as
    /// place-source.mjs `newInstance`: `{ Name: className, ...properties }`),
    /// not recorded as a change, under `parent`: what the server adds to the
    /// place as it prepares it.
    pub fn synthesize(&mut self, class: &str, props: Vec<(&str, Value)>, parent: Option<NodeId>) -> NodeId {
        let mut node = Node::new(sym(class), None);
        node.flags |= SOURCE;
        node.props.push(Prop { name: sym("Name"), value: Some(Value::str(class)), in_base: false });
        for (k, v) in props {
            let k = sym(k);
            match node.props.iter_mut().find(|p| p.name == k) {
                Some(p) => p.value = Some(v),
                None => node.props.push(Prop { name: k, value: Some(v), in_base: false }),
            }
        }
        let id = self.add(node);
        if let Some(p) = parent {
            self.attach(id, p);
        }
        id
    }

    /// Puts a node (with no parent) under `parent` at the end, without recording a change or firing events.
    pub fn attach(&mut self, id: NodeId, parent: NodeId) {
        if let Some(old) = self.parent(id) {
            let list = self.children_mut(old);
            if let Some(i) = list.iter().position(|&c| c == id) {
                list.remove(i);
            }
        }
        self.node_mut(id).parent = Link::To(parent);
        self.children_mut(parent).push(id);
    }

    /// Takes a node out of the tree without recording a change (preparation, files read on their own).
    pub fn detach(&mut self, id: NodeId) {
        if let Some(old) = self.parent(id) {
            let list = self.children_mut(old);
            if let Some(i) = list.iter().position(|&c| c == id) {
                list.remove(i);
            }
        }
        self.node_mut(id).parent = Link::None;
    }

    /// Sets a node's parent (`setParent`), with Roblox's checks; records the
    /// change and fires ChildRemoved, ChildAdded, DescendantAdded (and a
    /// Tool's Equipped / Unequipped, Players.PlayerAdded).
    pub fn set_parent(&mut self, id: NodeId, parent: Option<NodeId>) -> Result<(), String> {
        if id == NodeId::ROOT {
            return Err("The DataModel cannot be reparented".into());
        }
        if self.node(id).is_some_and(|n| n.flags & LOCKED != 0) {
            let to = parent.map(|p| self.name(p).to_string_lossy().into_owned()).unwrap_or_else(|| "NULL".into());
            return Err(format!("The Parent property of {} is locked, current parent: NULL, new parent {to}", self.name(id).to_string_lossy()));
        }
        if let Some(p) = parent {
            if self.is_within(p, id) {
                return Err("Attempt to set parent to a descendant".into());
            }
        }
        let old = self.parent(id);
        if let Some(o) = old {
            let list = self.children_mut(o);
            if let Some(i) = list.iter().position(|&c| c == id) {
                list.remove(i);
            }
        }
        self.node_mut(id).flags &= !UNADOPTED;
        self.node_mut(id).parent = match parent {
            Some(p) => Link::To(p),
            None => Link::None,
        };
        if let Some(p) = parent {
            self.children_mut(p).push(id);
        }
        self.record(Change::Parent { node: id, from: old, to: parent });
        if self.listening() {
            if let Some(o) = old {
                self.emit(o, "ChildRemoved", vec![Value::Ref(id)]);
            }
            if self.is_class(id, "Tool") {
                let is_character = |m: &DataModel, n: Option<NodeId>| n.is_some_and(|n| m.is_class(n, "Model") && m.children(n).any(|c| m.is_class(c, "Humanoid")));
                let (was, is) = (is_character(self, old), is_character(self, parent));
                if was && !is {
                    self.emit(id, "Unequipped", vec![]);
                }
                if is && !was {
                    self.emit(id, "Equipped", vec![Value::Nil]);
                }
            }
            if let Some(p) = parent {
                self.emit(p, "ChildAdded", vec![Value::Ref(id)]);
                if self.is_class(id, "Player") && self.is_class(p, "Players") {
                    self.emit(p, "PlayerAdded", vec![Value::Ref(id)]);
                }
                let mut a = Some(p);
                while let Some(x) = a {
                    self.emit(x, "DescendantAdded", vec![Value::Ref(id)]);
                    a = if x == NodeId::ROOT { None } else { self.parent(x) };
                }
            }
        }
        Ok(())
    }

    /// A copy of the node and what is under it (`clone`): references inside
    /// the copy to instances inside it point at the copies (Motor6D
    /// Part0/Part1, Model.PrimaryPart, ObjectValue.Value). The copy has no
    /// parent; values it shares with a place instance stay in the place.
    pub fn clone_node(&mut self, id: NodeId) -> NodeId {
        let mut map: HashMap<NodeId, NodeId> = HashMap::new();
        let mut order: Vec<NodeId> = Vec::new();
        let copy = self.copy_tree(id, &mut map, &mut order);
        for &c in &order {
            let refs: Vec<(Sym, NodeId)> = self.props(c).into_iter().filter_map(|(k, v)| match v {
                Value::Ref(t) => map.get(&t).map(|&to| (k, to)),
                _ => None,
            }).collect();
            for (k, to) in refs {
                self.put(c, k, Value::Ref(to));
            }
        }
        copy
    }

    fn copy_tree(&mut self, id: NodeId, map: &mut HashMap<NodeId, NodeId>, order: &mut Vec<NodeId>) -> NodeId {
        let mut node = match self.node(id) {
            Some(n) => n.clone(),
            None => {
                let inst = self.place_inst(id).expect("a node");
                Node::new(sym(self.place.class_name(inst)), Some(inst))
            }
        };
        node.parent = Link::None;
        node.children = Some(Vec::new());
        node.flags &= !(DESTROYED | LOCKED | SOURCE | DEAD | SERVER_ONLY);
        if !self.recording {
            node.flags |= SOURCE;
        }
        node.rev = 0;
        node.changed_keys.clear();
        node.changed_attrs.clear();
        node.released = 0.0;
        let copy = self.add(node);
        map.insert(id, copy);
        order.push(copy);
        for child in self.child_list(id) {
            let c = self.copy_tree(child, map, order);
            self.node_mut(c).parent = Link::To(copy);
            self.node_mut(copy).children.as_mut().unwrap().push(c);
        }
        copy
    }

    /// Destroys a node and what is under it (`destroy`): Destroying fires,
    /// it leaves its parent, and its Parent is locked.
    pub fn destroy(&mut self, id: NodeId) {
        if id == NodeId::ROOT || self.is_destroyed(id) {
            return;
        }
        self.node_mut(id).flags |= DESTROYED;
        self.emit(id, "Destroying", vec![]);
        for child in self.child_list(id) {
            self.destroy(child);
        }
        if self.parent(id).is_some() {
            let _ = self.set_parent(id, None);
        }
        self.node_mut(id).flags |= LOCKED;
    }

    /// A made tree joins the game under `parent` (Node.js `adoptInto` of a
    /// new instance): recorded as a parent change, and only ChildAdded fires.
    pub fn adopt(&mut self, id: NodeId, parent: NodeId) {
        self.node_mut(id).flags &= !UNADOPTED;
        self.attach(id, parent);
        self.record(Change::Parent { node: id, from: None, to: Some(parent) });
        self.emit(parent, "ChildAdded", vec![Value::Ref(id)]);
    }

    /// Whether a Humanoid has died (its Health reached 0; Node.js `node.dead`).
    pub fn is_dead(&self, id: NodeId) -> bool {
        self.node(id).is_some_and(|n| n.flags & DEAD != 0)
    }

    pub fn is_destroyed(&self, id: NodeId) -> bool {
        self.node(id).is_some_and(|n| n.flags & DESTROYED != 0)
    }

    /// Kept on the server only (not replicated: a SeatWeld).
    pub fn set_server_only(&mut self, id: NodeId, on: bool) {
        let n = self.node_mut(id);
        if on {
            n.flags |= SERVER_ONLY;
        } else {
            n.flags &= !SERVER_ONLY;
        }
    }

    /// Marks a tree made for the game but not put in it yet (a player's
    /// character): until its root gets a parent, the replicator leaves it alone.
    pub fn mark_unadopted(&mut self, id: NodeId) {
        self.node_mut(id).flags |= UNADOPTED;
    }

    /// Whether the node is in a tree [`DataModel::mark_unadopted`] marked.
    pub fn is_unadopted(&self, id: NodeId) -> bool {
        let mut top = id;
        while let Some(p) = self.parent(top) {
            top = p;
        }
        self.node(top).is_some_and(|n| n.flags & UNADOPTED != 0)
    }

    pub fn is_server_only(&self, id: NodeId) -> bool {
        self.node(id).is_some_and(|n| n.flags & SERVER_ONLY != 0)
    }

    /// Marks a leaving player's Player and character (ms): the ids clients
    /// had for them belong to whoever adopts them next.
    pub fn release(&mut self, id: NodeId, at_ms: f64) {
        self.node_mut(id).released = at_ms;
    }

    pub fn released(&self, id: NodeId) -> f64 {
        self.node(id).map_or(0.0, |n| n.released)
    }

    /// Reads a file's instance and what is under it into new nodes (rigs,
    /// avatar items, assets): every value copied, references inside the
    /// subtree made nodes (others nil). The new nodes have no parent and
    /// count as part of the prepared place (their changes are tracked per key).
    pub fn import(&mut self, file: &Place, root: InstId) -> NodeId {
        let mut map: HashMap<InstId, NodeId> = HashMap::new();
        let mut order: Vec<InstId> = Vec::new();
        let mut stack = vec![root];
        while let Some(i) = stack.pop() {
            order.push(i);
            let kids = file.children(i);
            stack.extend(kids.iter().rev());
        }
        for &i in &order {
            let mut node = Node::new(sym(file.class_name(i)), None);
            node.flags |= SOURCE;
            let id = self.add(node);
            map.insert(i, id);
        }
        for &i in &order {
            let id = map[&i];
            let mut props = Vec::new();
            for p in file.properties(i) {
                let value = match p.value {
                    rbx_place::Value::Ref(r) => Some(map.get(&r).map(|&n| Value::Ref(n)).unwrap_or(Value::Nil)),
                    other => Value::from_place(other),
                };
                if let Some(v) = value {
                    props.push(Prop { name: sym(p.name), value: Some(v), in_base: false });
                }
            }
            let kids: Vec<NodeId> = file.children(i).iter().map(|c| map[c]).collect();
            let parent = if i == root { Link::None } else { Link::To(map[&file.parent(i).unwrap()]) };
            let node = self.node_mut(id);
            node.props = props;
            node.children = Some(kids);
            node.parent = parent;
        }
        map[&root]
    }

    // ---- changes and events ----------------------------------------------------

    /// A subscriber to changes from now on ([`DataModel::take_changes`]).
    pub fn subscribe(&mut self) -> Subscriber {
        let id = self.log.next;
        self.log.next += 1;
        let end = self.log.end();
        self.log.cursors.insert(id, end);
        Subscriber(id)
    }

    pub fn unsubscribe(&mut self, s: Subscriber) {
        self.log.cursors.remove(&s.0);
        self.log.trim();
    }

    /// The changes since the subscriber's last call, in order.
    pub fn take_changes(&mut self, s: Subscriber) -> Vec<Change> {
        let Some(&at) = self.log.cursors.get(&s.0) else { return Vec::new() };
        let start = (at - self.log.first) as usize;
        let out: Vec<Change> = self.log.entries.iter().skip(start).cloned().collect();
        self.log.cursors.insert(s.0, self.log.end());
        self.log.trim();
        out
    }

    /// Whether the subscriber has changes waiting.
    pub fn has_changes(&self, s: Subscriber) -> bool {
        self.log.cursors.get(&s.0).is_some_and(|&at| at < self.log.end())
    }

    fn record(&mut self, change: Change) {
        if let Some(j) = self.journal.as_mut() {
            j.push(Entry::Change(change.clone()));
        }
        if self.recording {
            self.log.push(change);
        }
    }

    /// Terrain voxels of a Terrain changed (network chunk keys): the replicator sends them.
    pub fn terrain_changed(&mut self, id: NodeId, keys: Vec<[i32; 3]>) {
        self.record(Change::Terrain { node: id, keys });
    }

    /// Fires an event on a node (kept for [`DataModel::take_events`] when on).
    pub fn emit(&mut self, node: NodeId, name: &'static str, args: Vec<Value>) {
        if let Some(j) = self.journal.as_mut() {
            j.push(Entry::Event(Event { node, name, args: args.clone() }));
        }
        if let Some(events) = self.events.as_mut() {
            events.push(Event { node, name, args });
        }
    }

    /// Nodes made since `from` ([`DataModel::next_id`]), for tests and reports.
    pub fn made_since(&self, from: NodeId) -> impl Iterator<Item = NodeId> + '_ {
        (from.0.max(self.place_count + 1)..self.place_count + 1 + self.made.len() as u32).map(NodeId)
    }

    /// MEMORY_REPORT: (place nodes with state, nodes made, their bytes, change-log entries, journal entries).
    pub fn memory_parts(&self) -> (usize, usize, usize, usize, usize) {
        (self.touched.len(), self.made.len(), self.memory(), self.log.entries.len(), self.journal.as_ref().map_or(0, |j| j.len()))
    }

    /// The memory the DataModel's own state holds, roughly (bytes).
    pub fn memory(&self) -> usize {
        let node = std::mem::size_of::<Node>();
        let per = |n: &Node| node + n.props.capacity() * std::mem::size_of::<Prop>() + n.children.as_ref().map_or(0, |c| c.capacity() * 4);
        self.touched.values().map(|n| per(n) + 16).sum::<usize>() + self.made.iter().map(per).sum::<usize>()
    }
}

/// Distinct values: a small helper for callers that keep sets of nodes.
pub type NodeSet = HashSet<NodeId>;
