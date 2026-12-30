//! A player's Player and character (`gameserver/local-character.mjs`
//! `makeLocalCharacter`, `avatar.mjs` `applyAvatar`): the client's stock R6
//! rig, dressed in the player's avatar from the local asset store, standing
//! on the place's neutral spawn, owned by the client (NetworkOwnerV3 = its
//! peer), with the stock Animate script; and a Player with its Backpack and
//! PlayerGui. Made as nodes of the server's DataModel, not yet in the game.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use rbx_model::{sym, DataModel, NodeId, Value};
use rbx_place::{Format, Place};
use serde_json::Value as Json;

use crate::assets::root;
use crate::joints::{inverse, multiply};

/// Roblox's verified mark (a private-use character the client's emoji font draws).
pub const VERIFIED_MARK: char = '\u{E000}';

fn env(key: &str) -> Option<String> {
    std::env::var(key).ok()
}

/// A file of the client's content, read once and kept.
fn content_file(path: &str) -> Option<Arc<Place>> {
    static FILES: OnceLock<Mutex<HashMap<String, Option<Arc<Place>>>>> = OnceLock::new();
    let files = FILES.get_or_init(|| Mutex::new(HashMap::new()));
    let mut files = files.lock().unwrap();
    files
        .entry(path.to_string())
        .or_insert_with(|| {
            let file = root().join("..").join("client").join("engine").join("webclient").join("content").join(path);
            let options = rbx_place::ReadOptions { compress_strings: false, spill: false, trim_heap: false, ..Default::default() };
            rbx_place::read_file(&file, &options).map(Arc::new).map_err(|e| eprintln!("[character] {path}: {e}")).ok()
        })
        .clone()
}

/// The top-level instances of a file, as rbx-reader's `result.filter((e) => !e.Parent)`.
fn roots_of(place: &Place) -> Vec<rbx_place::InstId> {
    place.roots().to_vec()
}

/// `animationsStored()`: the stock Animate's animations are in the asset store.
fn character_animate() -> String {
    static MODE: OnceLock<String> = OnceLock::new();
    MODE.get_or_init(|| {
        env("CHARACTER_ANIMATE").filter(|s| !s.is_empty()).unwrap_or_else(|| {
            let stored = crate::assets::has_asset("180426354") && crate::assets::has_asset("180435571");
            if !crate::scripts::compiled_mode() || stored { "stock".into() } else { "small".into() }
        })
    })
    .clone()
}

/// An avatar: body colours and the items' files.
pub struct Avatar {
    pub body_color3s: Json,
    pub body_colors: Json,
    /// (asset: { id, name, assetTypeId, meta }, file bytes)
    pub models: Vec<(Json, Vec<u8>)>,
    pub assets: Vec<Json>,
}

fn models_of(assets: &[Json]) -> Vec<(Json, Vec<u8>)> {
    let mut out = Vec::new();
    for a in assets {
        let id = match a.get("id") {
            Some(Json::Number(n)) => n.to_string(),
            Some(Json::String(s)) => s.clone(),
            _ => continue,
        };
        let Some(file) = crate::assets::asset_file(&id) else { continue };
        if let Ok(bytes) = std::fs::read(&file) {
            out.push((a.clone(), bytes));
        }
    }
    out
}

/// The imported Roblox avatar (`loadAvatar`: AVATAR_USER, else avatars/active.json).
fn default_avatar() -> Option<&'static Avatar> {
    static AVATAR: OnceLock<Option<Avatar>> = OnceLock::new();
    AVATAR
        .get_or_init(|| {
            let mut user = env("AVATAR_USER");
            if user.as_deref() == Some("none") {
                return None;
            }
            if user.is_none() {
                let active: Json = serde_json::from_slice(&std::fs::read(root().join("avatars").join("active.json")).ok()?).ok()?;
                user = active.get("userId").map(|v| match v {
                    Json::String(s) => s.clone(),
                    other => other.to_string(),
                });
            }
            let user = user?;
            let avatar: Json = match std::fs::read(root().join("avatars").join(&user).join("avatar.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()) {
                Some(a) => a,
                None => {
                    eprintln!("[avatar] user {user}: no avatar.json");
                    return None;
                }
            };
            let assets = avatar.get("assets").and_then(|a| a.as_array()).cloned().unwrap_or_default();
            let models = models_of(&assets);
            eprintln!("[avatar] user {user}: {}/{} items in the asset store", models.len(), assets.len());
            Some(Avatar { body_color3s: avatar.get("bodyColor3s").cloned().unwrap_or(Json::Null), body_colors: avatar.get("bodyColors").cloned().unwrap_or(Json::Null), models, assets })
        })
        .as_ref()
}

/// An account's outfit from a ticket (`withModels(spec)`).
pub fn avatar_from_spec(spec: &Json) -> Avatar {
    let assets = spec.get("assets").and_then(|a| a.as_array()).cloned().unwrap_or_default();
    Avatar { body_color3s: spec.get("bodyColor3s").cloned().unwrap_or(Json::Null), body_colors: Json::Null, models: models_of(&assets), assets }
}

fn cframe_of(m: &DataModel, n: NodeId) -> Option<[f64; 12]> {
    match m.get(n, sym("CFrame")) {
        Some(Value::CFrame(c)) => Some(*c),
        _ => None,
    }
}

fn children_where(m: &DataModel, n: NodeId, f: impl Fn(&DataModel, NodeId) -> bool) -> Vec<NodeId> {
    m.children(n).filter(|&c| f(m, c)).collect()
}

fn name_of(m: &DataModel, n: NodeId) -> String {
    m.name(n).to_string_lossy().into_owned()
}

fn is_part_class(m: &DataModel, n: NodeId) -> bool {
    m.class_name(n).ends_with("Part")
}

/// `hex(s)`: "rrggbb" -> [r, g, b].
fn hex_color(v: Option<&Json>) -> Option<[f64; 3]> {
    let s = v?.as_str()?;
    if s.len() != 6 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some([0, 2, 4].map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap() as f64))
}

fn brick_rgb(id: Option<&Json>) -> Option<[f64; 3]> {
    let id = id?.as_f64()?;
    let table: [(u32, [u8; 3]); 23] = [
        (1001, [248, 248, 248]), (1, [242, 243, 243]), (208, [229, 228, 223]), (194, [163, 162, 165]), (199, [99, 95, 98]), (26, [27, 42, 53]),
        (21, [196, 40, 28]), (23, [13, 105, 172]), (24, [245, 205, 48]), (28, [40, 127, 71]), (106, [218, 133, 65]), (125, [234, 184, 146]),
        (18, [204, 142, 105]), (38, [160, 95, 53]), (192, [105, 64, 40]), (217, [124, 92, 70]), (226, [253, 234, 141]), (5, [215, 197, 154]),
        (1030, [255, 204, 153]), (101, [218, 134, 122]), (9, [232, 186, 200]), (330, [255, 152, 220]), (1003, [17, 17, 17]),
    ];
    table.iter().find(|(k, _)| *k as f64 == id).map(|(_, c)| c.map(|x| x as f64))
}

const PARTS: [(&str, &str); 6] = [("head", "Head"), ("torso", "Torso"), ("rightArm", "Right Arm"), ("leftArm", "Left Arm"), ("rightLeg", "Right Leg"), ("leftLeg", "Left Leg")];
/// BodyColors' property for each of [`PARTS`].
const BODY_COLOR_KEYS: [(&str, &str); 6] =
    [("head", "HeadColor3"), ("torso", "TorsoColor3"), ("rightArm", "RightArmColor3"), ("leftArm", "LeftArmColor3"), ("rightLeg", "RightLegColor3"), ("leftLeg", "LeftLegColor3")];

fn accessory_type(asset_type: f64) -> Option<f64> {
    let t = [(8, 1), (41, 2), (42, 3), (43, 4), (44, 5), (45, 6), (46, 7), (47, 8), (64, 9), (65, 10), (66, 11), (67, 12), (68, 13), (69, 14), (70, 15), (71, 16), (72, 17), (76, 18), (77, 19)];
    t.iter().find(|(k, _)| *k as f64 == asset_type).map(|(_, v)| *v as f64)
}

/// CFrame.new(position) * CFrame.fromEulerAnglesXYZ(rotation in degrees).
fn cframe_from(p: [f64; 3], r: [f64; 3]) -> [f64; 12] {
    let deg = std::f64::consts::PI / 180.0;
    let (rx, ry, rz) = (r[0] * deg, r[1] * deg, r[2] * deg);
    let (cx, sx, cy, sy, cz, sz) = (rx.cos(), rx.sin(), ry.cos(), ry.sin(), rz.cos(), rz.sin());
    [p[0], p[1], p[2], cy * cz, -cy * sz, sy, cx * sz + sx * sy * cz, cx * cz - sx * sy * sz, -sx * cy, sx * sz - cx * sy * cz, sx * cz + cx * sy * sz, cx * cy]
}

/// `vec(v, fallback)` of an accessory adjustment.
fn meta_vec(v: Option<&Json>, fallback: f64) -> Option<[f64; 3]> {
    let v = v?;
    if v.is_null() {
        return None;
    }
    let get = |a: &str, b: &str| {
        let x = v.get(a).filter(|x| !x.is_null()).or_else(|| v.get(b).filter(|x| !x.is_null()));
        match x {
            None => fallback,
            Some(Json::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
            Some(Json::String(s)) => Value::str(s).to_js_number(),
            Some(Json::Bool(b)) => *b as u8 as f64,
            Some(_) => f64::NAN,
        }
    };
    Some([get("X", "x"), get("Y", "y"), get("Z", "z")])
}

/// `wearAccessory`: the accessory welded at its attachment (or a legacy hat on the head).
fn wear_accessory(m: &mut DataModel, model: NodeId, accessory: NodeId, parts: &HashMap<String, NodeId>, attachments: &HashMap<String, (Option<NodeId>, NodeId)>, meta: Option<&Json>) -> bool {
    let Some(handle) = m.children(accessory).find(|&c| name_of(m, c) == "Handle" && is_part_class(m, c)) else { return false };
    for c in children_where(m, accessory, |m, c| m.is_class(c, "Configuration") || m.is_class(c, "Camera")) {
        m.detach(c);
    }
    for c in children_where(m, handle, |m, c| m.is_class(c, "Camera")) {
        m.detach(c);
    }
    let own = m.children(handle).find(|&c| m.is_class(c, "Attachment") && attachments.contains_key(&name_of(m, c)));
    let (target_part, mut c0, mut c1);
    if let Some(own) = own {
        let (attachment, part) = attachments[&name_of(m, own)];
        target_part = Some(part);
        c0 = cframe_of(m, own);
        c1 = attachment.and_then(|a| cframe_of(m, a));
    } else {
        let (attachment, part) = match attachments.get("HatAttachment") {
            Some(&(a, p)) => (a, Some(p)),
            None => (None, parts.get("Head").copied()),
        };
        let Some(part) = part else { return false };
        target_part = Some(part);
        c0 = Some(match m.get(accessory, sym("AttachmentPoint")) {
            Some(Value::CFrame(c)) => *c,
            _ => crate::joints::IDENTITY,
        });
        c1 = Some(attachment.and_then(|a| cframe_of(m, a)).unwrap_or([0., 0.5, 0., 1., 0., 0., 0., 1., 0., 0., 0., 1.]));
    }
    let target = target_part.unwrap();
    let part_frame = cframe_of(m, target);
    let (Some(mut c0v), Some(mut c1v), Some(part_frame)) = (c0.take(), c1.take(), part_frame) else { return false };
    let position = meta_vec(meta.and_then(|x| x.get("position")), 0.0);
    let rotation = meta_vec(meta.and_then(|x| x.get("rotation")), 0.0);
    let scale = meta_vec(meta.and_then(|x| x.get("scale")), 1.0);
    if position.is_some() || rotation.is_some() {
        c1v = multiply(&c1v, &cframe_from(position.unwrap_or([0.0; 3]), rotation.unwrap_or([0.0; 3])));
    }
    if let Some(s) = scale {
        if s.iter().any(|&v| v != 1.0) && s.iter().all(|&v| v > 0.0) {
            c0v[0] *= s[0];
            c0v[1] *= s[1];
            c0v[2] *= s[2];
            let size = m.get(handle, sym("size")).filter(|v| !v.is_nil()).or_else(|| m.get(handle, sym("Size")));
            if let Some(n) = size.as_ref().and_then(|v| v.numbers()) {
                let scaled: Vec<f64> = n.iter().enumerate().map(|(i, v)| v * s.get(i).copied().unwrap_or(f64::NAN)).collect();
                if scaled.len() == 3 {
                    m.put(handle, sym("size"), Value::Vector3([scaled[0], scaled[1], scaled[2]]));
                }
            }
            for mesh in children_where(m, handle, |m, c| m.is_class(c, "SpecialMesh")) {
                let cur = match m.get(mesh, sym("Scale")) {
                    Some(v) => v.numbers().map(|n| n.to_vec()).unwrap_or_else(|| vec![1.0; 3]),
                    None => vec![1.0; 3],
                };
                let v: Vec<f64> = cur.iter().enumerate().map(|(i, x)| x * s.get(i).copied().unwrap_or(f64::NAN)).collect();
                if v.len() == 3 {
                    m.put(mesh, sym("Scale"), Value::Vector3([v[0], v[1], v[2]]));
                }
            }
        }
    }
    m.put(handle, sym("CFrame"), Value::cframe(multiply(&multiply(&part_frame, &c1v), &inverse(&c0v))));
    for (k, v) in [("Anchored", false), ("CanCollide", false), ("CanTouch", false), ("CanQuery", false), ("Massless", true)] {
        m.put(handle, sym(k), Value::Bool(v));
    }
    m.remove(handle, sym("NetworkOwnerV3"));
    m.synthesize(
        "Weld",
        vec![("Name", Value::str("AccessoryWeld")), ("Part0", Value::Ref(handle)), ("Part1", Value::Ref(target)), ("C0", Value::cframe(c0v)), ("C1", Value::cframe(c1v))],
        Some(handle),
    );
    m.attach(accessory, model);
    true
}

/// `applyAvatar(model, spec)`.
/// What an avatar put on a character (avatar.mjs `applyAvatar`'s result):
/// the catalog item each worn accessory or clothing came from, and the
/// outfit the game's appearance APIs answer from (`{ colors, assets }`).
#[derive(Default)]
struct Worn {
    asset_ids: Vec<(NodeId, f64)>,
    outfit: Option<Json>,
}

fn apply_avatar(m: &mut DataModel, model: NodeId, avatar: Option<&Avatar>) -> Worn {
    let mut worn = Worn::default();
    let Some(avatar) = avatar else { return worn };
    let asset_number = |a: &Json| match a.get("id") {
        Some(Json::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Json::String(s)) => Value::str(s).to_js_number(),
        Some(Json::Bool(b)) => *b as u8 as f64,
        Some(Json::Null) => 0.0,
        _ => f64::NAN,
    };
    let mut parts: HashMap<String, NodeId> = HashMap::new();
    for c in children_where(m, model, is_part_class) {
        parts.insert(name_of(m, c), c);
    }
    let mut attachments: HashMap<String, (Option<NodeId>, NodeId)> = HashMap::new();
    // Map iteration: names in first-seen order, each with its last part.
    let mut seen: Vec<String> = Vec::new();
    for p in children_where(m, model, is_part_class) {
        let n = name_of(m, p);
        if !seen.contains(&n) {
            seen.push(n);
        }
    }
    for name in &seen {
        let part = parts[name];
        for c in children_where(m, part, |m, c| m.is_class(c, "Attachment")) {
            attachments.insert(name_of(m, c), (Some(c), part));
        }
    }
    for (key, part_name) in PARTS {
        let color = hex_color(avatar.body_color3s.get(format!("{key}Color3"))).or_else(|| brick_rgb(avatar.body_colors.get(format!("{key}ColorId"))));
        if let (Some(c), Some(&part)) = (color, parts.get(part_name)) {
            m.put(part, sym("Color3uint8"), Value::Color3(c));
        }
    }
    // A "Body Colors" BodyColors with the parts' colours, as a Roblox character has (OHIO's framework waits for
    // character:WaitForChild("Body Colors") before it sets the camera on a new character).
    if !m.children(model).any(|c| m.is_class(c, "BodyColors")) {
        let mut props: Vec<(&str, Value)> = vec![("Name", Value::str("Body Colors"))];
        for (key, part_name) in PARTS {
            let rgb = parts.get(part_name).and_then(|&p| m.get(p, sym("Color3uint8"))).and_then(|v| v.numbers().map(|n| n.to_vec()));
            if let Some(c) = rgb.filter(|c| c.len() == 3) {
                let unit = if c.iter().all(|&v| v <= 1.0) { [c[0], c[1], c[2]] } else { [c[0] / 255.0, c[1] / 255.0, c[2] / 255.0] };
                props.push((BODY_COLOR_KEYS.iter().find(|(k, _)| *k == key).map(|(_, p)| *p).unwrap_or("HeadColor3"), Value::Color3(unit)));
            }
        }
        m.synthesize("BodyColors", props, Some(model));
    }
    let first = |t: f64| [17.0, 79.0, 27.0, 28.0, 29.0, 30.0, 31.0].contains(&t);
    let type_of = |a: &Json| a.get("assetTypeId").and_then(|t| t.as_f64()).unwrap_or(f64::NAN);
    let mut face_done = false;
    let mut models: Vec<&(Json, Vec<u8>)> = avatar.models.iter().collect();
    models.sort_by_key(|(a, _)| !first(type_of(a)));
    for (asset, bytes) in models {
        let asset_type = type_of(asset);
        let options = rbx_place::ReadOptions { compress_strings: false, spill: false, trim_heap: false, ..Default::default() };
        let Ok(file) = rbx_place::read_bytes(bytes, &options) else { continue };
        let mut roots: Vec<rbx_place::InstId> = roots_of(&file);
        let name_in = |i: rbx_place::InstId| file.name(i).text().into_owned();
        if roots.iter().any(|&r| file.class_name(r) == "Folder" && name_in(r) == "R6") {
            roots.retain(|&r| name_in(r) == "R6");
        }
        let roots: Vec<rbx_place::InstId> = roots
            .into_iter()
            .flat_map(|r| if matches!(file.class_name(r), "Model" | "Folder") { file.children(r).to_vec() } else { vec![r] })
            .collect();
        for &r in &roots {
            let class = file.class_name(r).to_string();
            match class.as_str() {
                "Accessory" | "Hat" | "Accoutrement" => {
                    let id = m.import(&file, r);
                    let current = m.get(id, sym("AccessoryType")).map_or(f64::NAN, |v| v.to_js_number());
                    if class == "Accessory" && (current == 0.0 || current.is_nan()) {
                        if let Some(t) = accessory_type(asset_type) {
                            m.put(id, sym("AccessoryType"), Value::Number(t));
                        }
                    }
                    worn.asset_ids.push((id, asset_number(asset)));
                    wear_accessory(m, model, id, &parts, &attachments, asset.get("meta").filter(|x| !x.is_null()));
                }
                "Shirt" | "Pants" | "ShirtGraphic" => {
                    let id = m.import(&file, r);
                    for old in children_where(m, model, |m, c| m.class_name(c) == class.as_str()) {
                        m.detach(old);
                    }
                    worn.asset_ids.push((id, asset_number(asset)));
                    m.attach(id, model);
                }
                "Decal" if asset_type == 18.0 => {
                    let head = parts.get("Head").copied();
                    if let Some(face) = head.and_then(|h| m.children(h).find(|&c| m.is_class(c, "Decal") && name_of(m, c) == "face")) {
                        let texture = file.get(r, "Texture").and_then(Value::from_place).unwrap_or(Value::Nil);
                        m.put(face, sym("Texture"), texture);
                        face_done = true;
                    }
                }
                "CharacterMesh" => {
                    let id = m.import(&file, r);
                    let body = m.get(id, sym("BodyPart")).map_or(f64::NAN, |v| v.to_js_number());
                    for old in children_where(m, model, |m, c| m.is_class(c, "CharacterMesh") && m.get(c, sym("BodyPart")).map_or(f64::NAN, |v| v.to_js_number()) == body) {
                        m.detach(old);
                    }
                    m.attach(id, model);
                }
                "SpecialMesh" if asset_type == 17.0 || asset_type == 79.0 => {
                    let id = m.import(&file, r);
                    let head = parts.get("Head").copied();
                    if let Some(h) = head {
                        if let Some(mesh) = m.children(h).find(|&c| m.is_class(c, "SpecialMesh")) {
                            m.detach(mesh);
                        }
                        m.put(id, sym("Name"), Value::str("Mesh"));
                        m.attach(id, h);
                    }
                    // A dynamic head's attachment positions (Vector3Values among the item's roots).
                    for &v in roots.iter().filter(|&&v| file.class_name(v) == "Vector3Value") {
                        let vname = name_in(v);
                        let Some(h) = head else { continue };
                        let Some(att) = m.children(h).find(|&c| m.is_class(c, "Attachment") && name_of(m, c) == vname) else { continue };
                        let Some(rbx_place::Value::Vector3(p)) = file.get(v, "Value") else { continue };
                        let mut out = cframe_of(m, att).unwrap_or(crate::joints::IDENTITY);
                        out[..3].copy_from_slice(&p);
                        m.put(att, sym("CFrame"), Value::cframe(out));
                    }
                    if asset_type == 79.0 {
                        if let Some(face) = head.and_then(|h| m.children(h).find(|&c| m.is_class(c, "Decal") && name_of(m, c) == "face")) {
                            m.detach(face);
                        }
                    }
                }
                _ => {}
            }
        }
    }
    // A dynamic-head avatar draws its face with face accessories.
    if !face_done && avatar.assets.iter().any(|a| type_of(a) == 42.0) {
        if let Some(face) = parts.get("Head").and_then(|&h| m.children(h).find(|&c| m.is_class(c, "Decal") && name_of(m, c) == "face")) {
            m.detach(face);
        }
    }
    // The colours the body ended up with (0-255) and the items worn.
    let mut colors = serde_json::Map::new();
    for (key, part_name) in PARTS {
        let Some(v) = parts.get(part_name).and_then(|&p| m.get(p, sym("Color3uint8"))) else { continue };
        let Some(c) = v.numbers().filter(|n| n.len() == 3) else { continue };
        let out: Vec<f64> = if c.iter().all(|&x| x <= 1.0) { c.iter().map(|x| rbx_net::js::round(x * 255.0)).collect() } else { c.to_vec() };
        colors.insert(key.to_string(), Json::Array(out.into_iter().map(|x| serde_json::Number::from_f64(x).map(Json::Number).unwrap_or(Json::Null)).collect()));
    }
    let assets: Vec<Json> = avatar
        .assets
        .iter()
        .filter(|a| { let n = asset_number(a); n != 0.0 && !n.is_nan() })
        .map(|a| {
            let name = match a.get("name") {
                None | Some(Json::Null) => String::new(),
                Some(Json::String(s)) => s.clone(),
                Some(other) => other.to_string(),
            };
            let tid = a.get("assetTypeId").map(|t| match t {
                Json::Number(n) => n.as_f64().unwrap_or(f64::NAN),
                Json::String(s) => Value::str(s).to_js_number(),
                _ => f64::NAN,
            }).unwrap_or(f64::NAN);
            let num = |x: f64| serde_json::Number::from_f64(x).map(Json::Number).unwrap_or(Json::Null);
            serde_json::json!({ "id": num(asset_number(a)), "name": name, "assetTypeId": num(tid) })
        })
        .collect();
    worn.outfit = Some(serde_json::json!({ "colors": Json::Object(colors), "assets": assets }));
    worn
}

/// Who the character is for.
#[derive(Clone, Debug)]
pub struct Identity {
    pub name: String,
    pub display_name: Option<String>,
    pub user_id: f64,
    /// The ticket's avatar (an account's outfit), or None for the imported default.
    pub avatar: Option<Json>,
    pub verified: bool,
    /// The name tag's age (16 to 99) and gender (the join's `tag`), as the Player's attributes.
    pub tag_age: Option<f64>,
    pub tag_gender: Option<String>,
    /// Top / Switch / Bottom (the join's `tag.preference`, an adult profile's): the Player's attribute ReggiePreference.
    pub tag_preference: Option<String>,
    /// Saved play minutes (the join's `tag.minutes`, from the site): the Player's attribute ReggieMinutes.
    pub tag_minutes: Option<f64>,
    /// The account has free use on (the join's `tag.freeUse`, which the site passes on only for a verified adult): the Player's
    /// attribute ReggieFreeUse, which tools/server-scripts/rooms acts on.
    pub tag_free_use: bool,
}

impl Identity {
    /// The prebuilt character's identity (World): the guest "local", UserId 1, the default avatar.
    pub fn is_prebuilt_guest(&self) -> bool {
        self.user_id == 1.0 && self.name == "local" && self.avatar.is_none() && !self.verified && self.display_name.as_deref().is_none_or(|d| d == "local")
    }
}

/// A character and Player made for a player.
pub struct Made {
    pub model: NodeId,
    pub player: NodeId,
    pub root: NodeId,
    /// (node, parent): parent None is the service root ("Workspace" for the
    /// model, "Players" for the Player), in parent-before-child order.
    pub entries: Vec<(NodeId, Option<NodeId>)>,
    /// The catalog item each worn accessory and clothing came from (Node.js `assetId`).
    pub asset_ids: Vec<(NodeId, f64)>,
    /// What the avatar wears for the game's appearance APIs (`{ colors, assets }`), if it has an avatar.
    pub outfit: Option<Json>,
}

/// `findSpawn`: the neutral SpawnLocation nearest the origin (x, z), among Workspace's instances in order.
fn find_spawn(m: &DataModel, workspace: &[(NodeId, usize)]) -> Option<NodeId> {
    let mut best: Option<(NodeId, f64)> = None;
    for &(n, _) in workspace {
        if !m.is_class(n, "SpawnLocation") || !m.get(n, sym("Neutral")).is_some_and(|v| v.truthy()) {
            continue;
        }
        let Some(cf) = cframe_of(m, n) else { continue };
        if !cf[..3].iter().all(|v| v.is_finite()) {
            continue;
        }
        let d = rbx_net::js::hypot(&[cf[0], cf[2]]);
        match best {
            None => best = Some((n, d)),
            Some((_, bd)) if d < bd => best = Some((n, d)),
            _ => {}
        }
    }
    best.map(|(n, _)| n)
}

fn to_uint8(v: &Value) -> Value {
    match v.numbers() {
        Some(n) if n.len() == 3 && n.iter().all(|&c| c <= 1.0) => Value::Color3([0, 1, 2].map(|i| rbx_net::js::round(n[i] * 255.0))),
        _ => v.clone(),
    }
}

/// `makeLocalCharacter`: the player's character and Player as new nodes of `m` (no parent yet).
/// What a place's StarterPlayer.StarterCharacter carries besides the body, copied onto the character built from the
/// player's avatar (Roblox would make the character a copy of StarterCharacter; here it wears the site avatar): the
/// folders under its HumanoidRootPart that the rig does not have (GOATED(ECH): Moan, Sex and LocalMoans, the sounds its
/// animation and audio scripts play: without them no plap, sucking or moan sounds) and its own folders and values
/// (GOATED(ECH): Values with IsSitting, IsPlayingAnimation, IsClose). Body parts, the Humanoid, scripts and effects
/// (GOATED(ECH)'s Highlight outline) are not copied. CHARACTER_EXTRAS=0: nothing.
fn starter_character_extras(m: &mut DataModel, model: NodeId, root_part: NodeId) {
    if env("CHARACTER_EXTRAS").as_deref() == Some("0") {
        return;
    }
    let Some(starter_player) = m.children(NodeId::ROOT).find(|&s| m.is_class(s, "StarterPlayer")) else { return };
    let Some(starter) = m.children(starter_player).find(|&c| name_of(m, c) == "StarterCharacter" && m.is_class(c, "Model")) else { return };
    let kept = |m: &DataModel, n: NodeId| {
        let class = m.class_name(n);
        matches!(class.as_str(), "Folder" | "Configuration" | "BoolValue" | "IntValue" | "NumberValue" | "StringValue" | "ObjectValue" | "Vector3Value" | "CFrameValue" | "Color3Value")
    };
    let mut copies: Vec<(NodeId, NodeId)> = Vec::new();
    for c in m.child_list(starter) {
        if kept(m, c) && !m.children(model).any(|x| name_of(m, x) == name_of(m, c)) {
            copies.push((c, model));
        }
    }
    if let Some(starter_root) = m.children(starter).find(|&c| name_of(m, c) == "HumanoidRootPart") {
        for c in m.child_list(starter_root) {
            if kept(m, c) && !m.children(root_part).any(|x| name_of(m, x) == name_of(m, c)) {
                copies.push((c, root_part));
            }
        }
    }
    for (from, to) in copies {
        let copy = m.clone_node(from);
        m.attach(copy, to);
    }
}

pub fn make_character(m: &mut DataModel, workspace: &[(NodeId, usize)], who: &Identity, drop_height: f64) -> Result<Made, String> {
    let mut display = who.display_name.clone().filter(|d| !d.is_empty()).unwrap_or_else(|| who.name.clone());
    if who.verified && !display.ends_with(VERIFIED_MARK) {
        display = format!("{display} {VERIFIED_MARK}");
    }
    let spawn = find_spawn(m, workspace);
    let (x, y, z) = match spawn.and_then(|s| cframe_of(m, s)) {
        Some(cf) => (cf[0], cf[1], cf[2]),
        None => (0.0, 8.0, 0.0),
    };
    let size_y = spawn.and_then(|s| m.get(s, sym("size"))).and_then(|v| v.numbers().and_then(|n| n.get(1).copied())).unwrap_or(0.0);
    let floor = y + size_y / 2.0;

    let rig = content_file("avatar/morpherEditorR6.rbxmx").ok_or("the R6 rig is missing")?;
    let rig_model = roots_of(&rig).into_iter().find(|&r| rig.class_name(r) == "Model").ok_or("the rig has no Model")?;
    let model = m.import(&rig, rig_model);
    let torso = m.children(model).find(|&c| name_of(m, c) == "Torso");
    let root_part = m.children(model).find(|&c| name_of(m, c) == "HumanoidRootPart");
    let humanoid = m.children(model).find(|&c| m.is_class(c, "Humanoid"));
    let (Some(torso), Some(root_part), Some(humanoid)) = (torso, root_part, humanoid) else {
        return Err("the rig is missing Torso, HumanoidRootPart or Humanoid".into());
    };
    let spec_avatar = who.avatar.as_ref().map(avatar_from_spec);
    let worn = apply_avatar(m, model, spec_avatar.as_ref().or_else(|| default_avatar()));

    let tf = cframe_of(m, torso).unwrap_or(crate::joints::IDENTITY);
    let slot = (who.user_id - 1.0).max(0.0);
    let offset = if slot != 0.0 { [(slot * 2.4).cos() * 4.0, (slot * 2.4).sin() * 4.0] } else { [0.0, 0.0] };
    let shift = [x + offset[0] - tf[0], floor + 3.0 + drop_height - tf[1], z + offset[1] - tf[2]];
    let all = m.descendants(model);
    for &p in &all {
        if !m.is_class(p, "Part") && !m.is_class(p, "MeshPart") {
            continue;
        }
        if let Some(mut cf) = cframe_of(m, p) {
            for i in 0..3 {
                cf[i] += shift[i];
            }
            m.put(p, sym("CFrame"), Value::cframe(cf));
        }
        m.put(p, sym("Anchored"), Value::Bool(false));
        if let Some(c) = m.get(p, sym("Color3uint8")) {
            m.put(p, sym("Color3uint8"), to_uint8(&c));
        }
    }
    m.put(root_part, sym("CanCollide"), Value::Bool(false));
    let owner = env("CHARACTER_OWNER").unwrap_or_else(|| env("GLOBALS_PEER").filter(|s| !s.is_empty()).unwrap_or_else(|| "5".into()));
    if owner != "none" {
        let n = Value::str(&owner).to_js_number();
        for &p in &all {
            if m.is_class(p, "Part") || m.is_class(p, "MeshPart") {
                m.put(p, sym("NetworkOwnerV3"), Value::Number(n));
            }
        }
    }
    for &h in &all {
        if !m.is_class(h, "Humanoid") {
            continue;
        }
        for k in ["MaxHealth", "Health_XML"] {
            let v = m.get(h, sym(k)).map_or(f64::NAN, |v| v.to_js_number());
            if v == 0.0 || v.is_nan() {
                m.put(h, sym(k), Value::Number(100.0));
            }
        }
    }
    m.put(model, sym("Name"), Value::str(&who.name));
    m.put(model, sym("PrimaryPart"), Value::Ref(root_part));
    starter_character_extras(m, model, root_part);
    m.put(humanoid, sym("DisplayName"), Value::str(&display));
    if !m.children(humanoid).any(|c| m.is_class(c, "Animator")) {
        m.synthesize("Animator", vec![], Some(humanoid));
    }
    match character_animate().as_str() {
        "small" => {
            crate::prepare::load_client_script(m, "animate", model);
        }
        "stock" => {
            if let Some(file) = content_file("avatar/unification/humanoidAnimateR6WithFace.rbxm") {
                if let Some(script) = roots_of(&file).into_iter().find(|&r| file.class_name(r) == "LocalScript") {
                    let animate = m.import(&file, script);
                    m.attach(animate, model);
                }
            }
            if env("REMOTE_ANIMATE").as_deref() == Some("1") {
                crate::prepare::load_client_script(m, "remote-animate", model);
            }
        }
        _ => {}
    }
    let character_scripts = env("CHARACTER_SCRIPTS").unwrap_or_else(|| if crate::scripts::compiled_mode() && !crate::prepare::default_player_scripts() { "control,camera".into() } else { String::new() });
    for dir in character_scripts.split(',').filter(|d| !d.is_empty()) {
        crate::prepare::load_client_script(m, dir, model);
    }
    if env("CHAT").as_deref() != Some("0") && env("CHAT_UI").as_deref() == Some("1") {
        crate::prepare::load_client_script(m, "chat-ui", model);
    }
    let mut props: Vec<(&str, Value)> = vec![("Name", Value::str(&who.name)), ("DisplayName", Value::str(&display)), ("UserId", Value::Number(who.user_id)), ("Character", Value::Ref(model))];
    if who.verified {
        props.push(("HasVerifiedBadge", Value::Bool(true)));
    }
    // ReggieAge, ReggieGender and ReggieFreeUse (the player-tags client script draws them, in games with tags on).
    let mut tag: Vec<(String, Option<rbx_model::Attribute>)> = Vec::new();
    if let Some(age) = who.tag_age.filter(|a| a.fract() == 0.0 && (16.0..=99.0).contains(a)) {
        tag.push(("ReggieAge".into(), Some(rbx_model::Attribute::Number(age))));
    }
    if let Some(g) = who.tag_gender.as_ref().filter(|g| !g.is_empty()) {
        tag.push(("ReggieGender".into(), Some(rbx_model::Attribute::String(g.chars().take(20).collect()))));
    }
    if let Some(p) = who.tag_preference.as_ref().filter(|p| matches!(p.as_str(), "Top" | "Switch" | "Bottom")) {
        tag.push(("ReggiePreference".into(), Some(rbx_model::Attribute::String(p.clone()))));
    }
    if let Some(m) = who.tag_minutes.filter(|m| m.fract() == 0.0 && *m > 0.0 && *m < 1e8) {
        tag.push(("ReggieMinutes".into(), Some(rbx_model::Attribute::Number(m))));
    }
    if who.tag_free_use {
        tag.push(("ReggieFreeUse".into(), Some(rbx_model::Attribute::Bool(true))));
    }
    if let Some(bytes) = crate::attributes::encode_all(&tag) {
        props.push(("AttributesSerialize", Value::Str(rbx_model::Text::latin1(&bytes))));
    }
    props.extend([
        ("CameraMinZoomDistance", Value::Number(0.5)),
        ("CameraMaxZoomDistance", Value::Number(400.0)),
        ("ChatPrivacyMode", Value::Number(0.0)),
        ("SuperSafeChatReplicate", Value::Bool(false)),
    ]);
    let player = m.synthesize("Player", props, None);
    m.synthesize("Backpack", vec![], Some(player));
    m.synthesize("PlayerGui", vec![], Some(player));
    m.mark_unadopted(model);
    m.mark_unadopted(player);
    let mut entries = Vec::new();
    for n in m.descendants(model) {
        entries.push((n, if n == model { None } else { m.parent(n) }));
    }
    for n in m.descendants(player) {
        entries.push((n, if n == player { None } else { m.parent(n) }));
    }
    Ok(Made { model, player, root: root_part, entries, asset_ids: worn.asset_ids, outfit: worn.outfit })
}

/// The rig's file (for checks).
pub fn rig_path() -> PathBuf {
    root().join("..").join("client").join("engine").join("webclient").join("content").join("avatar").join("morpherEditorR6.rbxmx")
}

#[allow(dead_code)]
fn is_xml(p: &Place) -> bool {
    p.format() == Format::Xml
}
