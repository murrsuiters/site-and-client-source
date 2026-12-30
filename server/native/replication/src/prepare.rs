//! A place made ready to serve, as `place-source.mjs` `loadPlaceSource`
//! and the first steps of `world-replication.mjs` `buildWorldReplication`
//! do it, on a [`DataModel`]:
//!
//! - linked sources (legacy scripts whose code is an asset: vendor/linked),
//!   and a TargetPointRelay for linked tools;
//! - the services clients see ([`CLIENT_SERVICES`], the first of each class
//!   among the place's top-level instances; [`SERVER_ONLY_SERVICES`] never);
//! - Workspace physics: surface joints (joints.rs) and loose unanchored
//!   parts given to a client to simulate (NetworkOwnerV3 = 5);
//! - defaults (`ensureDefaults`): missing services, a Terrain, Roblox's own
//!   remotes in RobloxReplicatedStorage, StarterPlayer settings and its two
//!   script folders, TextChatService's channels and chat configuration;
//! - union geometry from the local asset store;
//! - the client scripts the server installs in StarterPlayerScripts (the
//!   top bar, the velocity relay for legacy places, the stock PlayerModule).
//!
//! Nothing here is recorded as a change: this is the place every player
//! gets in the initial data.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use rbx_model::{sym, DataModel, FontFace, NodeId, Text, Value};
use rbx_place::{Format, Place};

use crate::assets::root;

/// Services the client is allowed to see, in bind order (Workspace first: id 1).
pub const CLIENT_SERVICES: [&str; 15] = [
    "Workspace", "Players", "Lighting", "ReplicatedFirst", "ReplicatedStorage", "StarterGui", "StarterPack", "StarterPlayer", "SoundService", "Teams", "Chat",
    "TextChatService", "RobloxReplicatedStorage",
    // The client's friend cache (what Player:RevokeFriendship / RequestFriendship check before they send anything) is filled by this
    // service's RemoteFriendStatusSignal, which the server fires (players.rs friend_notify).
    "FriendService",
    // A place's own materials (MaterialVariants) and which built-in materials they replace.
    "MaterialService",
];

/// Never read, never replicated.
pub const SERVER_ONLY_SERVICES: [&str; 2] = ["ServerScriptService", "ServerStorage"];

/// What a Roblox server's CoreScripts create in RobloxReplicatedStorage (`ROBLOX_REMOTES`).
pub const ROBLOX_REMOTES: [(&str, &[&str]); 3] = [
    ("RemoteFunction", &["GetServerVersion", "GetServerChannel", "GetServerType"]),
    (
        "RemoteEvent",
        &[
            "SetPlayerBlockList", "UpdatePlayerBlockList", "SendPlayerBlockList", "NewPlayerGroupDetails", "NewPlayerCanManageDetails", "CanChatWith",
            "SendPlayerProfileSettings", "ReferredPlayerJoin", "ShowFriendJoinedPlayerToast", "SetDialogInUse", "ModerateChat",
            "ServerSideBulkPurchaseEvent", "RequestDeviceCameraOrientationCapability", "RequestDeviceCameraCFrame",
        ],
    ),
    ("UnreliableRemoteEvent", &["ReplicateDeviceCameraCFrame"]),
];

pub const PART_CLASSES: [&str; 11] = [
    "Part", "WedgePart", "CornerWedgePart", "TrussPart", "SpawnLocation", "Seat", "VehicleSeat", "MeshPart", "UnionOperation", "SkateboardPlatform", "FlagStand",
];

const UNION_CLASSES: [&str; 4] = ["UnionOperation", "NegateOperation", "IntersectOperation", "PartOperation"];

fn env(key: &str) -> Option<String> {
    std::env::var(key).ok()
}

/// A service's instances, flattened as `place-source.mjs` `flatten` does
/// (breadth first; each with its parent's index in the list).
#[derive(Clone, Debug)]
pub struct ServiceList {
    pub class: &'static str,
    pub root: NodeId,
    /// (node, parent index); the root is first with parent usize::MAX.
    pub instances: Vec<(NodeId, usize)>,
}

/// A place ready to serve.
pub struct Prepared {
    /// The prepared DataModel (every server's starts as a copy of it).
    pub model: DataModel,
    /// The client services in bind order with their instances (the client
    /// scripts the server installs are at the end of StarterPlayer's).
    pub services: Vec<ServiceList>,
    /// Unanchored place parts given to a client to simulate.
    pub loose_parts: Vec<NodeId>,
    pub legacy_physics: bool,
    pub file: PathBuf,
    /// Top-level instances that are not client services (unions there are filled later).
    pub other_roots: Vec<NodeId>,
}

/// Places built before network ownership (legacy physics: the velocity relay).
pub fn legacy_physics(place_id: f64) -> bool {
    match env("VELOCITY_RELAY").as_deref() {
        Some("1") => return true,
        Some("0") => return false,
        _ => {}
    }
    place_id == 1818.0 && env("PLACE_FILE").is_none()
}

/// `placeFileFor(placeId)`: Crossroads, the capture test place, `places/places.json`, `places/<id>.rbxl(x)`.
pub fn place_file_for(place_id: f64) -> Option<PathBuf> {
    let root = root();
    let place_file = env("PLACE_FILE").map(|p| root.join(p));
    if place_id == 1818.0 {
        return Some(place_file.unwrap_or_else(|| root.join("vendor").join("places").join("Crossroads.rbxl")));
    }
    if place_id == 9000100.0 {
        return Some(root.join("tools").join("capture").join("test-place").join("PrivateServerTest.rbxlx"));
    }
    let key = rbx_net::js::number_to_string(place_id);
    let places = root.join("places");
    if let Ok(text) = std::fs::read(places.join("places.json")) {
        if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&text) {
            if let Some(entry) = json.get(&key) {
                let file = entry.get("file").and_then(|f| f.as_str()).or(entry.as_str());
                if let Some(f) = file {
                    return Some(places.join(f));
                }
            }
        }
    }
    for ext in ["rbxl", "rbxlx"] {
        let f = places.join(format!("{key}.{ext}"));
        if f.is_file() {
            return Some(f);
        }
    }
    None
}

/// The Name property's text, as `child.Properties?.Name?.value ?? child.Name`.
fn name_is(m: &DataModel, id: NodeId, name: &str) -> bool {
    matches!(m.get(id, sym("Name")), Some(Value::Str(t)) if t.is(name))
}

/// `resolveLinkedSources`: legacy scripts with an empty Source and a LinkedSource
/// asset get their code from vendor/linked/<id>.lua. Over `result` as the
/// Node.js reader returns it: every instance of an XML file, only the
/// top-level ones of a binary file.
fn resolve_linked_sources(m: &mut DataModel, place: &Place) -> (usize, usize) {
    let list: Vec<NodeId> = match place.format() {
        Format::Xml => place.instances_in_file_order().into_iter().map(NodeId::of_place).collect(),
        Format::Binary => place.roots().iter().map(|&i| NodeId::of_place(i)).collect(),
    };
    let dir = root().join("vendor").join("linked");
    let (mut resolved, mut missing) = (0, 0);
    for id in list {
        let Some(link) = m.get(id, sym("LinkedSource")) else { continue };
        if !link.truthy() || !m.class_name(id).ends_with("Script") {
            continue;
        }
        if let Some(Value::Str(current)) = m.get(id, sym("Source")) {
            if !current.js_trim().is_empty() {
                continue;
            }
        }
        let link_text = match &link {
            Value::Str(t) => t.to_string_lossy().into_owned(),
            Value::Number(n) => rbx_net::js::number_to_string(*n),
            other => format!("{other:?}"),
        };
        // /(\d+)\s*$/.exec(String(link).split("?").pop())?.[1] ?? /\d+/.exec(String(link))?.[0]
        let last = link_text.rsplit('?').next().unwrap_or("");
        let t = last.trim_end();
        let tail: String = t.chars().rev().take_while(|c| c.is_ascii_digit()).collect::<Vec<_>>().into_iter().rev().collect();
        let asset = if !tail.is_empty() {
            Some(tail)
        } else {
            let start = link_text.find(|c: char| c.is_ascii_digit());
            start.map(|s| link_text[s..].chars().take_while(|c| c.is_ascii_digit()).collect())
        };
        let file = asset.as_ref().map(|a| dir.join(format!("{a}.lua")));
        let Some(file) = file.filter(|f| f.is_file()) else {
            missing += 1;
            continue;
        };
        let code = String::from_utf8_lossy(&std::fs::read(&file).unwrap_or_default()).into_owned();
        m.put(id, sym("Source"), Value::str(&code));
        m.remove(id, sym("LinkedSource"));
        resolved += 1;
        // A linked tool's client half reports the mouse through TargetPointRelay.
        if m.is_class(id, "LocalScript") {
            if let Some(tool) = m.parent(id).filter(|&t| m.is_class(t, "Tool")) {
                // tool.Children: for XML files every place descendant (rbx-reader's
                // getDescendants() adds them), for binary files the children;
                // relays made here have no Name field there, so they never count.
                let place_kids: Vec<NodeId> = match place.format() {
                    Format::Xml => m.descendants(tool).into_iter().skip(1).filter(|&n| m.base(n).is_some() && m.is_source(n) && (n.0 as usize) <= place.len()).collect(),
                    Format::Binary => m.children(tool).filter(|n| (n.0 as usize) <= place.len()).collect(),
                };
                if !place_kids.iter().any(|&c| name_is(m, c, "TargetPointRelay")) {
                    m.synthesize("RemoteEvent", vec![("Name", Value::str("TargetPointRelay"))], Some(tool));
                }
            }
        }
    }
    (resolved, missing)
}

/// `prepareWorkspacePhysics`: surface joints, and loose parts owned by a client.
fn prepare_workspace_physics(m: &mut DataModel, workspace: NodeId) -> Vec<NodeId> {
    let mut parts = Vec::new();
    fn walk(m: &DataModel, e: NodeId, parts: &mut Vec<NodeId>) {
        for c in m.child_list(e) {
            if PART_CLASSES.contains(&m.class_name(c).as_str()) {
                parts.push(c);
            }
            walk(m, c, parts);
        }
    }
    walk(m, workspace, &mut parts);
    if env("JOIN_SURFACES").as_deref() != Some("0") {
        const SURFACES: [&str; 6] = ["RightSurface", "TopSurface", "BackSurface", "LeftSurface", "BottomSurface", "FrontSurface"];
        let views: Vec<crate::joints::PartView> = parts
            .iter()
            .map(|&p| {
                let cframe = match m.get(p, sym("CFrame")) {
                    Some(Value::CFrame(c)) => Some(*c),
                    _ => None,
                };
                let size = m.get(p, sym("size")).filter(|v| !v.is_nil()).or_else(|| m.get(p, sym("Size")));
                let size = size.and_then(|v| v.numbers().map(|n| n.to_vec()));
                let surfaces = SURFACES.map(|s| m.get(p, sym(s)).filter(|v| !v.is_nil()).map_or(0.0, |v| v.to_js_number()));
                let anchored = m.get(p, sym("Anchored")).is_some_and(|v| v.truthy());
                crate::joints::PartView { cframe, size, surfaces, anchored }
            })
            .collect();
        for j in crate::joints::find_surface_joints(&views) {
            let (a, b) = (parts[j.a], parts[j.b]);
            m.synthesize(
                j.class,
                vec![
                    ("Name", Value::str(j.class)),
                    ("Part0", Value::Ref(a)),
                    ("Part1", Value::Ref(b)),
                    ("C0", Value::cframe(j.c0)),
                    ("C1", Value::cframe(crate::joints::IDENTITY)),
                ],
                Some(a),
            );
        }
    }
    let mut loose = Vec::new();
    if env("LOOSE_OWNER").as_deref() != Some("none") {
        let owner = env("LOOSE_OWNER").map(|v| Value::str(&v).to_js_number()).unwrap_or(5.0);
        for &p in &parts {
            let anchored = m.get(p, sym("Anchored")).is_some_and(|v| v.truthy());
            let owned = m.get(p, sym("NetworkOwnerV3")).is_some_and(|v| !v.is_nil());
            if !anchored && !owned {
                m.put(p, sym("NetworkOwnerV3"), Value::Number(owner));
                loose.push(p);
            }
        }
    }
    loose
}

fn c3(r: f64, g: f64, b: f64) -> Value {
    Value::Color3([r / 255.0, g / 255.0, b / 255.0])
}

/// `ensureDefaults(byClass)`.
fn ensure_defaults(m: &mut DataModel, by_class: &mut Vec<(&'static str, NodeId)>) {
    for class in CLIENT_SERVICES {
        if !by_class.iter().any(|(c, _)| *c == class) {
            let s = m.synthesize(class, vec![], None);
            by_class.push((class, s));
        }
    }
    let get = |by_class: &Vec<(&'static str, NodeId)>, c: &str| by_class.iter().find(|(k, _)| *k == c).map(|(_, n)| *n).unwrap();
    let workspace = get(by_class, "Workspace");
    if !m.children(workspace).any(|c| m.is_class(c, "Terrain")) {
        m.synthesize(
            "Terrain",
            vec![
                ("Anchored", true.into()),
                ("Locked", true.into()),
                ("CanCollide", true.into()),
                ("CastShadow", true.into()),
                ("Decoration", true.into()),
                ("CFrame", Value::identity()),
                ("size", Value::Vector3([2044.0, 252.0, 2044.0])),
                ("Color3uint8", c3(163.0, 162.0, 165.0)),
                ("BottomSurface", 4.0.into()),
                ("TopSurface", 3.0.into()),
                ("GrassLength", 0.7.into()),
                ("WaterColor", c3(12.0, 84.0, 92.0)),
                ("WaterReflectance", 1.0.into()),
                ("WaterTransparency", 0.3.into()),
                ("WaterWaveSize", 0.15.into()),
                ("WaterWaveSpeed", 10.0.into()),
            ],
            Some(workspace),
        );
    }
    let storage = get(by_class, "RobloxReplicatedStorage");
    for (class, names) in ROBLOX_REMOTES {
        for name in names {
            if !m.children(storage).any(|c| name_is(m, c, name)) {
                m.synthesize(class, vec![("Name", Value::str(name))], Some(storage));
            }
        }
    }
    let starter = get(by_class, "StarterPlayer");
    let defaults: [(&str, Value); 13] = [
        ("CameraMaxZoomDistance", 400.0.into()),
        ("CameraMinZoomDistance", 0.5.into()),
        ("CharacterWalkSpeed", 16.0.into()),
        ("CharacterJumpPower", 50.0.into()),
        ("CharacterJumpHeight", 7.2.into()),
        ("CharacterUseJumpPower", true.into()),
        ("CharacterMaxSlopeAngle", 89.0.into()),
        ("AutoJumpEnabled", true.into()),
        ("LoadCharacterAppearance", false.into()),
        ("CreateDefaultPlayerModule", true.into()),
        ("EnableMouseLockOption", true.into()),
        ("HealthDisplayDistance", 100.0.into()),
        ("NameDisplayDistance", 100.0.into()),
    ];
    for (k, v) in defaults {
        // `Properties[key] ??= { value }`: a property that is there (even nil) stays.
        if !m.has(starter, sym(k)) {
            m.put(starter, sym(k), v);
        }
    }
    for class in ["StarterPlayerScripts", "StarterCharacterScripts"] {
        if !m.children(starter).any(|c| m.is_class(c, class)) {
            m.synthesize(class, vec![], Some(starter));
        }
    }
    if env("CHAT").as_deref() != Some("0") {
        let chat = get(by_class, "TextChatService");
        m.put(chat, sym("ChatVersion"), 1.0.into());
        if !m.has(chat, sym("CreateDefaultTextChannels")) {
            m.put(chat, sym("CreateDefaultTextChannels"), true.into());
        }
        let channels = match m.children(chat).find(|&c| name_is(m, c, "TextChannels")) {
            Some(c) => c,
            None => m.synthesize("Folder", vec![("Name", Value::str("TextChannels"))], Some(chat)),
        };
        for name in ["RBXGeneral", "RBXSystem"] {
            if !m.children(channels).any(|c| name_is(m, c, name)) {
                m.synthesize("TextChannel", vec![("Name", Value::str(name))], Some(channels));
            }
        }
        let bubbles_custom = env("BUBBLES").as_deref() == Some("custom");
        for class in ["ChatWindowConfiguration", "ChatInputBarConfiguration", "BubbleChatConfiguration", "ChannelTabsConfiguration"] {
            if m.children(chat).any(|c| m.is_class(c, class)) {
                continue;
            }
            let enabled = if class == "BubbleChatConfiguration" { !bubbles_custom } else { class != "ChannelTabsConfiguration" };
            let mut props: Vec<(&str, Value)> = vec![("Enabled", enabled.into())];
            if class == "BubbleChatConfiguration" {
                props.extend([
                    ("AdorneeName", Value::str("HumanoidRootPart")),
                    ("BackgroundColor3", c3(250.0, 250.0, 250.0)),
                    ("BackgroundTransparency", 0.1.into()),
                    ("BubbleDuration", 15.0.into()),
                    ("BubblesSpacing", 6.0.into()),
                    (
                        "FontFace",
                        Value::Font(Box::new(FontFace { family: Text::new("rbxasset://fonts/families/BuilderSans.json"), weight: Some(500.0), italic: false, cached_face_id: None })),
                    ),
                    ("LocalPlayerStudsOffset", Value::Vector3([0.0; 3])),
                    ("MaxBubbles", 3.0.into()),
                    ("MaxDistance", 100.0.into()),
                    ("MinimizeDistance", 40.0.into()),
                    ("TailVisible", true.into()),
                    ("TextColor3", c3(57.0, 59.0, 61.0)),
                    ("TextSize", 16.0.into()),
                    ("VerticalStudsOffset", 0.0.into()),
                ]);
            }
            m.synthesize(class, props, Some(chat));
        }
    }
}

/// `flatten(root)`: breadth first, each with its parent's index.
pub fn flatten(m: &DataModel, root: NodeId) -> Vec<(NodeId, usize)> {
    let mut out = vec![(root, usize::MAX)];
    let mut seen: HashSet<NodeId> = HashSet::from([root]);
    let mut i = 0;
    while i < out.len() {
        let n = out[i].0;
        for c in m.children(n) {
            if seen.insert(c) {
                out.push((c, i));
            }
        }
        i += 1;
    }
    out
}

/// A union asset's geometry from the asset store (read once per asset).
/// Union geometry stays on disk (K.8: GOATED(ECH)'s 1,793 unions use 33 MB
/// of it, needed only while a union's record is encoded).
type MeshCache = std::sync::Mutex<std::collections::HashMap<String, Option<rbx_model::Blob>>>;

fn mesh_file() -> Option<&'static Arc<std::sync::Mutex<rbx_place::spill::Spill>>> {
    static FILE: std::sync::OnceLock<Option<Arc<std::sync::Mutex<rbx_place::spill::Spill>>>> = std::sync::OnceLock::new();
    FILE.get_or_init(|| rbx_place::spill::Spill::create().ok().map(|s| Arc::new(std::sync::Mutex::new(s)))).as_ref()
}

fn mesh_cache() -> &'static MeshCache {
    static CACHE: std::sync::OnceLock<MeshCache> = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// Bytes of union geometry kept.
pub fn mesh_bytes() -> usize {
    mesh_cache().lock().unwrap().values().flatten().map(|m| m.in_memory()).sum()
}

fn union_mesh(asset: &str) -> Option<rbx_model::Blob> {
    let cache = mesh_cache();
    if let Some(found) = cache.lock().unwrap().get(asset) {
        return found.clone();
    }
    let mesh = (|| {
        let file = crate::assets::asset_file(asset)?;
        let options = rbx_place::ReadOptions { compress_strings: false, spill: false, trim_heap: false, ..Default::default() };
        let place = rbx_place::read_file(&file, &options).ok()?;
        let all: Vec<rbx_place::InstId> = match place.format() {
            Format::Binary => place.roots().to_vec(),
            Format::Xml => place.instances_in_file_order(),
        };
        let asset = all.iter().copied().find(|&i| place.class_name(i) == "PartOperationAsset").or(all.first().copied())?;
        match place.get(asset, "MeshData") {
            Some(rbx_place::Value::Str(s)) if !s.is_empty() => Some(match mesh_file() {
                Some(f) if std::env::var("SPILL").as_deref() != Ok("memory") => rbx_model::Blob::store(f, &s.latin1_bytes()),
                _ => rbx_model::Blob::from(&*s.latin1_bytes()),
            }),
            _ => None,
        }
    })();
    cache.lock().unwrap().insert(asset.to_string(), mesh.clone());
    mesh
}

/// `walkUnions`: unions under these roots without MeshData get it from the
/// asset store (their AssetId). Returns (unions, filled, missing).
pub fn fill_unions(m: &mut DataModel, roots: &[NodeId]) -> (usize, usize, usize) {
    let (mut unions, mut filled, mut missing) = (0, 0, 0);
    let mut stack: Vec<NodeId> = roots.iter().rev().copied().collect();
    let mut seen = HashSet::new();
    while let Some(e) = stack.pop() {
        if !seen.insert(e) {
            continue;
        }
        if UNION_CLASSES.contains(&m.class_name(e).as_str()) {
            unions += 1;
            let inline = m.get(e, sym("MeshData")).is_some_and(|v| match &v {
                Value::Str(t) => !t.is_empty(),
                Value::Bytes(b) => !b.is_empty(),
                Value::Nil => false,
                _ => true,
            });
            if !inline {
                let asset = match m.get(e, sym("AssetId")) {
                    Some(Value::Str(t)) => t.to_string_lossy().into_owned(),
                    Some(Value::Number(n)) => rbx_net::js::number_to_string(n),
                    Some(Value::Int64(n)) => n.to_string(),
                    _ => String::new(),
                };
                // /(\d{3,})/: the first run of three digits or more.
                let digits = asset.split(|c: char| !c.is_ascii_digit()).find(|d| d.len() >= 3).map(str::to_string);
                match digits.and_then(|d| union_mesh(&d)) {
                    Some(mesh) => {
                        m.put(e, sym("MeshData"), Value::Bytes(mesh));
                        filled += 1;
                    }
                    None => missing += 1,
                }
            }
        }
        let kids = m.child_list(e);
        stack.extend(kids.into_iter().rev());
    }
    if std::env::var_os("UNION_REPORT").is_some() {
        eprintln!("[unions] {unions} unions, {filled} filled, {missing} missing; meshes kept: {} bytes", mesh_bytes());
    }
    (unions, filled, missing)
}

/// `loadClientScript(dir, parent)`: `tools/client-scripts/<dir>`: one
/// LocalScript (`<Name>.client.luau`) with ModuleScript children (`<Part>.module.luau`).
pub fn load_client_script(m: &mut DataModel, dir: &str, parent: NodeId) -> Option<NodeId> {
    let base = root().join("tools").join("client-scripts").join(dir);
    let mut files: Vec<String> = std::fs::read_dir(&base).ok()?.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    files.sort();
    let main: Vec<&String> = files.iter().filter(|f| f.ends_with(".client.luau")).collect();
    if main.len() != 1 {
        eprintln!("[scripts] {dir}: expected one .client.luau file, found {}", main.len());
        return None;
    }
    let read = |f: &str| String::from_utf8_lossy(&std::fs::read(base.join(f)).unwrap_or_default()).into_owned();
    let name = main[0].trim_end_matches(".client.luau").to_string();
    let script = m.synthesize("LocalScript", vec![("Name", Value::str(&name)), ("Source", Value::str(&read(main[0]))), ("Disabled", false.into())], Some(parent));
    for f in files.iter().filter(|f| f.ends_with(".module.luau")) {
        let module = f.trim_end_matches(".module.luau");
        m.synthesize("ModuleScript", vec![("Name", Value::str(module)), ("Source", Value::str(&read(f)))], Some(script));
    }
    // <Name>.remote (empty): a RemoteEvent the script and the server share (client-scripts.mjs).
    for f in files.iter().filter(|f| f.ends_with(".remote")) {
        m.synthesize("RemoteEvent", vec![("Name", Value::str(f.trim_end_matches(".remote")))], Some(script));
    }
    Some(script)
}

/// The stock player scripts' folder.
fn player_scripts_dir() -> PathBuf {
    root().join("vendor").join("playerscripts").join("0.748.0.7481526")
}

/// `DEFAULT_PLAYER_SCRIPTS`: on in compiled script mode when the stock scripts are there.
pub fn default_player_scripts() -> bool {
    env("DEFAULT_PLAYER_SCRIPTS").as_deref() != Some("0") && crate::scripts::compiled_mode() && player_scripts_dir().exists()
}

/// `addTree(dir, parent)` (default-scripts.mjs).
fn add_tree(m: &mut DataModel, dir: &Path, parent: NodeId) {
    let mut entries: Vec<String> = match std::fs::read_dir(dir) {
        Ok(r) => r.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect(),
        Err(_) => return,
    };
    entries.sort();
    let lua: Vec<&String> = entries.iter().filter(|n| n.ends_with(".lua")).collect();
    for file in &lua {
        let base = file.trim_end_matches(".lua");
        let name = base.strip_suffix(".module").unwrap_or(base);
        let local = name == "PlayerScriptsLoader" || name == "RbxCharacterSounds";
        let source = String::from_utf8_lossy(&std::fs::read(dir.join(file.as_str())).unwrap_or_default()).into_owned();
        let mut props = vec![("Name", Value::str(name)), ("Source", Value::str(&source))];
        if local {
            props.push(("Disabled", false.into()));
        }
        let script = m.synthesize(if local { "LocalScript" } else { "ModuleScript" }, props, Some(parent));
        for child in [base, name] {
            let d = dir.join(child);
            if d.is_dir() {
                add_tree(m, &d, script);
                break;
            }
        }
    }
    let claimed: HashSet<String> = lua.iter().flat_map(|f| {
        let base = f.trim_end_matches(".lua").to_string();
        let name = base.strip_suffix(".module").unwrap_or(&base).to_string();
        [base, name]
    }).collect();
    for name in entries.iter().filter(|e| !claimed.contains(*e) && dir.join(e.as_str()).is_dir()) {
        let folder = m.synthesize("Folder", vec![("Name", Value::str(name))], Some(parent));
        add_tree(m, &dir.join(name), folder);
    }
}

/// The DataModel of a place file, prepared (see the module docs).
pub fn prepare(file: &Path, place_id: f64) -> Result<Prepared, String> {
    let place = rbx_place::read_file(file, &rbx_place::ReadOptions::default()).map_err(|e| format!("{}: {e}", file.display()))?;
    prepare_place(Arc::new(place), file, place_id)
}

/// [`prepare`] for a place already read.
pub fn prepare_place(place: Arc<Place>, file: &Path, place_id: f64) -> Result<Prepared, String> {
    let mut m = DataModel::new(place.clone());
    let (linked, missing) = resolve_linked_sources(&mut m, &place);
    if linked + missing > 0 {
        eprintln!("[place] linked sources: {linked} resolved, {missing} missing");
    }
    let mut by_class: Vec<(&'static str, NodeId)> = Vec::new();
    for &r in place.roots() {
        let id = NodeId::of_place(r);
        let class = m.class_name(id);
        if let Some(&known) = CLIENT_SERVICES.iter().find(|&&c| class == c) {
            if !by_class.iter().any(|(c, _)| *c == known) {
                by_class.push((known, id));
            }
        }
    }
    let workspace = by_class.iter().find(|(c, _)| *c == "Workspace").map(|(_, n)| *n).ok_or("The place has no Workspace.")?;
    let loose_parts = prepare_workspace_physics(&mut m, workspace);
    ensure_defaults(&mut m, &mut by_class);
    // The synthesized services under the DataModel, after the place's own (the server runtime's roots).
    for class in CLIENT_SERVICES {
        let (_, n) = *by_class.iter().find(|(c, _)| *c == class).unwrap();
        if m.parent(n).is_none() {
            m.attach(n, NodeId::ROOT);
        }
    }
    let mut services: Vec<ServiceList> = CLIENT_SERVICES
        .iter()
        .map(|&class| {
            let root = by_class.iter().find(|(c, _)| *c == class).unwrap().1;
            ServiceList { class, root, instances: flatten(&m, root) }
        })
        .collect();
    // Unions clients see now: their geometry from the asset store.
    let visible: Vec<NodeId> = services.iter().map(|s| s.root).collect();
    fill_unions(&mut m, &visible);
    // And those in server-only containers (ServerStorage: maps, morphs), so
    // a copy a script puts in Workspace has its geometry (Node.js:
    // `prepareUnionsLater`, in the background; here at once).
    let later: Vec<NodeId> = place.roots().iter().map(|&r| NodeId::of_place(r)).filter(|n| !visible.contains(n)).collect();
    let t0 = std::time::Instant::now();
    let (unions, filled, missing) = fill_unions(&mut m, &later);
    if unions > 0 {
        eprintln!("[place] {}: {filled} more unions ready in {:.1} s ({missing} without geometry)", rbx_net::js::number_to_string(place_id), t0.elapsed().as_secs_f64());
    }
    // Client scripts the server installs in StarterPlayerScripts, at the end of StarterPlayer's list.
    let legacy = legacy_physics(place_id);
    {
        let sp = services.iter().position(|s| s.class == "StarterPlayer").unwrap();
        let index = services[sp].instances.iter().position(|&(n, _)| m.is_class(n, "StarterPlayerScripts")).unwrap();
        let folder = services[sp].instances[index].0;
        let before = m.child_count(folder);
        for dir in env("STARTER_PLAYER_SCRIPTS").unwrap_or_default().split(',').filter(|d| !d.is_empty()) {
            load_client_script(&mut m, dir, folder);
        }
        if env("TOPBAR").as_deref() != Some("classic") {
            load_client_script(&mut m, "topbar", folder);
        }
        // Our chat input bar where Roblox's own doesn't draw (CHAT_BAR=0: none).
        if env("CHAT").as_deref() != Some("0") && env("CHAT_BAR").as_deref() != Some("0") {
            load_client_script(&mut m, "chat-bar", folder);
        }
        // Touch screens: game TextBoxes under Roblox's thumbstick area can be tapped (tools/client-scripts/touch-textboxes).
        if env("TOUCH_TEXTBOXES").as_deref() != Some("0") {
            load_client_script(&mut m, "touch-textboxes", folder);
        }
        // Phones: screen effects off, no light shadows, fewer particles, unused Roblox menus hidden (tools/client-scripts/phone-graphics).
        if env("PHONE_GRAPHICS").as_deref() != Some("0") {
            load_client_script(&mut m, "phone-graphics", folder);
        }
        // Phones get only the map parts near them (live.rs Near): held in place until the floor of a new spot is there.
        if env("NEAR_RADIUS").as_deref() != Some("0") && env("NEAR_GROUND").as_deref() != Some("0") {
            load_client_script(&mut m, "near-ground", folder);
        }
        if env("GUI_CLICK_RELAY").as_deref() != Some("0") {
            load_client_script(&mut m, "gui-click-relay", folder);
        }
        if env("CHAT").as_deref() != Some("0") && env("BUBBLES").as_deref() == Some("custom") {
            load_client_script(&mut m, "bubbles", folder);
        }
        if legacy {
            load_client_script(&mut m, "velocity-relay", folder);
        }
        // Name tags (display name, age, gender) in the places that have them on (PLAYER_TAGS: the admin panel's switch).
        let id = rbx_net::js::number_to_string(place_id);
        if env("PLAYER_TAGS").unwrap_or_default().split(',').any(|p| p.trim() == id) {
            load_client_script(&mut m, "player-tags", folder);
        }
        if default_player_scripts() {
            add_tree(&mut m, &player_scripts_dir().join("StarterPlayerScripts"), folder);
            add_tree(&mut m, &player_scripts_dir().join("StarterPlayerScriptsCommon"), folder);
        }
        let added: Vec<NodeId> = m.child_list(folder).into_iter().skip(before).collect();
        fn add(m: &DataModel, list: &mut Vec<(NodeId, usize)>, n: NodeId, parent: usize) {
            list.push((n, parent));
            let at = list.len() - 1;
            for c in m.child_list(n) {
                add(m, list, c, at);
            }
        }
        for n in added {
            add(&m, &mut services[sp].instances, n, index);
        }
    }
    let other_roots: Vec<NodeId> = place.roots().iter().map(|&r| NodeId::of_place(r)).filter(|r| !visible.contains(r)).collect();
    Ok(Prepared { model: m, services, loose_parts, legacy_physics: legacy, file: file.to_path_buf(), other_roots })
}
