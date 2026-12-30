# rbx-place: place files in compact storage

Reads binary (`.rbxl`/`.rbxm`) and XML (`.rbxlx`/`.rbxmx`) place and model
files with exactly the values the Node.js game server's reader gives
(`gameserver/place-reader.mjs`, `rbx-binary.mjs`, `rbx-reader-patch.mjs`
and rbx-reader's own decoding), into storage made for a long-running
server: per-class property columns, one copy of each string, and what is
large and rarely read in a temporary file.

    let place = rbx_place::read_file(path, &rbx_place::ReadOptions::default())?;
    for &root in place.roots() {
        println!("{} {}", place.class_name(root), place.name(root).text());
        for child in place.children(root) { /* ... */ }
    }
    if let Some(rbx_place::Value::CFrame(cf)) = place.get(id, "CFrame") { /* 12 numbers */ }

The full API is in the rustdoc (`cargo doc -p rbx-place --open`); the
crate root's documentation is the overview for later stages (DataModel,
replication, scripts).

## Storage

| what | how | GOATED(ECH) |
|---|---|---|
| instances | numbered class by class ([`InstId`]); per instance its parent and file id (4 + 4 bytes); children one list grouped by parent (4 bytes per child) | 1,376,432 instances, 18.5 MB |
| properties | a column per class and property: one fixed-size record per row, one record when all rows are equal, or a dictionary of the records and a 1/2/4-byte index; columns of 8 MB or more of different records (the 666,000 animation Poses' CFrames, 32 MB) in the spill file in zstd blocks of 1,024 rows | 9.3 MB (+17.4 MB on disk) |
| strings | each different string once in one arena; 512 bytes or more zstd-compressed when that saves a quarter (script sources); binary strings of 1 KB or more (MeshPart/Union physics data, terrain) in the spill file | 0.7 of 16.5 MB (+14.6 MB on disk) |
| spill file | a temporary file of the process, deleted when closed (`spill.rs`, as `gameserver/spill.mjs`) | 32 MB |

Reading, against the Node.js reader (`readPlace` with ServerStorage packed,
`node --expose-gc`, after a collection; `compare-place.mjs --measure`):

| place | Node.js: time, peak, after (JS heap) | rbx-place: time, peak, after (storage + on disk) |
|---|---|---|
| GOATED(ECH), 36 MB | 3.3-4.0 s, 661 MB, 329-521 MB (132 MB) | 1.3 s, 110 MB, 31 MB (28.8 + 32 MB) |
| NepGame, 41.5 MB | 2.8-3.1 s, 742 MB, 365-698 MB (52 MB) | 1.0 s, 64 MB, 28 MB (23.6 + 33.3 MB) |
| OHIO, 35 MB | 3.1-3.4 s, 745 MB, 424-703 MB (57 MB) | 1.2 s, 66 MB, 29 MB (24.0 + 23.1 MB) |
| Crossroads (XML), 4 MB | 0.1-0.2 s, 86-88 MB, 82-85 MB (15 MB) | 0.08 s, 15 MB, 5 MB (0.3 MB) |

(A Node.js process with the reader's modules loaded is 52 MB before it
reads anything; its figures after reading vary from run to run with when
native memory is let go. The Rust figures are the whole `place-dump`
process.)

`ReadOptions { compress_strings, spill, trim_heap }` turn these off.
Reading frees about as much memory as it keeps; `trim_heap` hands it back
to the system (glibc `malloc_trim`).

What `gameserver/packed-storage.mjs` does for ServerStorage (objects kept
in compressed blobs until a script uses them) is not needed here: a
column of a class costs a few bytes per instance whether or not the
instance is under ServerStorage, and the one large exception (Pose CFrames)
is on disk. The DataModel (L.2) can make nodes for packed subtrees when they
are first used and read their values from here.

## Values: the Node.js reader's

Numbers are JavaScript numbers (f64), strings JavaScript strings ([`Str`]:
the bytes and whether they read as Latin-1 or UTF-8: text properties are
UTF-8 when they are valid UTF-8, binary ones (by name, and every property
the engine's schema sends as a binary string) keep their bytes), and the
type names are rbx-reader's ([`NodeType`]). Where the Node.js reader leaves
data out, this one keeps it and marks it ([`NodeType::RustOnly`],
[`Value::rust_only`]): Vector2int16, SecurityCapabilities and other types it
does not know, PhysicalProperties' AcousticAbsorption, Font's cached face
id. UniqueId and HistoryId are left out by both (16 random bytes per
instance nothing reads).

Quirks of the Node.js reader that are kept, so that later stages can be
checked against the Node.js server byte for byte (each a candidate for a
fix in both):

Binary files

- int (also UDim and UDim2 offsets, reference deltas): rbx-reader reads the
  interleaved word as a signed number before undoing the zigzag, so values
  of 2^30 or more in size come out as half the signed word (possibly x.5);
  BrickColor and Enum values of 2^31 or more are negative (`js::rbx_int`,
  `js::rbx_uint`).
- double: every zero is -0, -Infinity is +Infinity, subnormal numbers are
  half their value (`js::rbx_double`).
- Ray: rbx-reader reads its six floats as "RBX floats" (sign bit at the
  end); rbx-dom's description of the format has plain floats, which would
  make every Ray value wrong (no test file has a Ray to tell).
- Optional types whose presence array is missing: every value is the text
  `<Optional>`; Bytecode (0x1D): `<UnknownScriptFormat>`.
- Color3uint8 is a Color3 of byte/255; Vector3int16 a Vector3 of its numbers;
  Content a string (the URI, or "" for none and object references); Font
  the JSON text `{"family":..,"weight":..,"italic":..}`.
- AttributesSerialize is kept as its bytes and put after the other
  properties (`attributes::decode` reads it, as `gameserver/attributes.mjs`).

XML files

- The file is text one character per byte, escaped as rbx-reader's
  `escapeXml` does: `&amp;` is doubled and numeric character references
  other than `&#38;` stay text until string values are unescaped. Inside
  CDATA (script sources) that changes the text: `&amp;` becomes
  `&amp;&amp;`, `&#10;` becomes `&amp;#10;`.
- Color3 is read as one number: Color3 properties written as R/G/B elements
  come out black; Color3uint8 is right.
- UDim2: YO goes into the x offset, the y offset stays 0.
- int64 is the element's text, untrimmed; bool and Ref are compared
  untrimmed (" true" is false).
- BinaryString values (AttributesSerialize, Tags) stay their base64 text.
- Of two forward references in a row to the same item, the second stays
  null (place-reader.mjs walks the list it removes from).
- NumberSequence, ColorSequence, NumberRange, Rect2D, UDim, Faces, Axes,
  Font, Vector3int16 and other element types rbx-reader does not read are
  left out.
- An unknown entity (`&nbsp;`) or a SharedString whose md5 is not in the
  file fails the whole file, as in Node.js.

Not the same (in no file seen): an XML property named Parent (Node.js moves
the item) or ClassName (Node.js changes its ClassName value); a
PhysicalProperties element named after an Object.prototype member;
malformed binary chunks (Node.js reads past their end into NaN and
undefined, rbx-place fails the file). Node.js's `undefined` and `null` (no
value) are both [`Value::Nil`].

## Checks

    cd native && cargo build --release && cargo test --release
    node tools/rust/compare-place.mjs --places --rigs --vendor --data <checkout with places/ and assets/>
    node tools/rust/compare-place.mjs --xml-assets 150 --bin-assets 150 --data <checkout>
    node tools/rust/compare-place.mjs --places --measure --data <checkout>

`tools/rust/place-dump.mjs` prints the Node.js reader's canonical dump of a
file (`readPlace` with ServerStorage packed, as the game server reads it;
packed objects decoded from their blobs) and `native/target/release/place-dump`
the same for this reader (`rbx_place::dump`); `compare-place.mjs` runs both
and compares them line by line. Lines with `+` before the property are what
only this reader keeps ("Rust only", not differences).
