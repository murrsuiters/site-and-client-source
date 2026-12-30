# rbx-model: the server's DataModel

The server's instance tree, as `gameserver/server-runtime.mjs`'s
`ServerDataModel` and `Node`, over a place read by `rbx-place`:

    let place = Arc::new(rbx_place::read_file(path, &Default::default())?);
    let mut m = rbx_model::DataModel::new(place);
    let ws = m.service("Workspace").unwrap();
    let part = m.new_instance("Part");
    m.set(part, sym("Anchored"), Value::Bool(true));
    m.set_parent(part, Some(ws))?;

The full API is in the rustdoc (`cargo doc -p rbx-model --open`).

## Nodes over the place, copy on write

Every instance of the place is a node from the start
(`NodeId::of_place(InstId)`, the DataModel itself is `NodeId::ROOT`), but
has no state of its own until something changes it: its class, parent,
children and values are read from the `Place`. A node written to keeps only
what changed (its own property values in the place's order, its children
list once it changes, attributes, tags); the rest is still read from the
place. Nodes made later (`new_instance`, `clone_node`, `import` of another
file's instances, what the server adds as it prepares a place) keep their
state here; a clone of a place instance keeps reading the values it did
not change from the place.

| | GOATED(ECH) |
|---|---|
| place instances | 1,376,432 (the place: 31 MB, `rbx-place`) |
| nodes with state after preparing the place (services, defaults, joints, scripts, characters) | a few thousand |
| reading a value | the place's column, or the node's own value |

`DataModel` is `Clone`: a server's DataModel is a copy of the prepared one
(K.9: the servers of a place share the `Place`; each copy keeps only its
own nodes and changes).

## What it does (server-runtime.mjs)

- properties: `get`, `set` (records the change, fires Changed; a
  Humanoid's Died), `props` (all, in Node.js's order), `put`/`remove`
  (values the server keeps without a change: preparation, client physics);
- the tree: `parent`, `children`, `set_parent` (locked, descendant checks;
  ChildAdded, ChildRemoved, DescendantAdded, PlayerAdded, a Tool's
  Equipped/Unequipped), `clone_node` (references inside the copy remapped
  to the copies), `destroy` (Destroying, locked Parent), `service`,
  `find_first_child`, `full_name`, `descendants`;
- attributes (`attributes`, `set_attribute`; removed ones keep their place,
  as Node.js's `attrRaw`), tags (`tags`, `change_tag`, `tagged`);
- changes for the replicator (`subscribe`, `take_changes`: new, parent,
  property, attribute, terrain), recorded once the place is prepared
  (`start_recording`); nodes that came with the place remember which
  properties and attributes changed since (`changed_keys`, `changed_attrs`)
  and how often (`rev`);
- events for scripts (`keep_events`, `take_events`).

Values (`Value`) keep the place file's shapes, as the Node.js server does
(numbers, JavaScript strings as `Text`: bytes read as UTF-8 text or one
character per byte, arrays of numbers, NumberRange/sequence/physical
objects, references as `NodeId`s): replication encodes them by shape.
`Blob`s (Buffers: a union's mesh, AttributesReplicate) can stay on disk.

## Checks

    cargo test --release -p rbx-model

The DataModel's behaviour is checked through replication: the joins and
live changes of tools/rust/join-compare.mjs and live-compare.mjs are byte
for byte the Node.js server's (native/replication/README.md).
