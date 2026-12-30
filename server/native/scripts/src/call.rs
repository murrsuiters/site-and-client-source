//! Method calls (`#call`, `#callClass`, `#humanoidCall`, `#callRaw` of
//! server-runtime.mjs): instances, models and parts, Humanoids, seats,
//! Players, animations, HumanoidDescriptions, spatial queries.

use crate::json::{self, Js, Obj};
use crate::runtime::*;
use crate::values::*;
use rbx_model::{sym, DataModel, NodeId, Value};

/// `NO`: the class has no method of that name (`#callClass`).
pub(crate) enum Called {
    Done(Js),
    No,
}
use Called::{Done, No};

/// Why a gear is refused (InsertService:LoadAsset).
const GEARS_OFF: &str = "gears are turned off on this site";

/// `holdsTool`: a Tool (or its forerunner) is this instance or somewhere in it.
fn holds_tool(m: &DataModel, n: NodeId) -> bool {
    m.descendants(n).into_iter().any(|x| m.class_name(x) == "Tool" || m.class_name(x) == "HopperBin")
}

const LIMBS: [&str; 6] = ["Head", "Torso", "LeftArm", "RightArm", "LeftLeg", "RightLeg"];
const ACCESSORY_PROPS: [&str; 8] = ["HatAccessory", "HairAccessory", "FaceAccessory", "NeckAccessory", "ShouldersAccessory", "FrontAccessory", "BackAccessory", "WaistAccessory"];

/// An R6 Head's attachments (where a classic head has them).
const R6_HEAD_ATTACHMENTS: [(&str, [f64; 3]); 4] = [("FaceCenterAttachment", [0.0, 0.0, 0.0]), ("FaceFrontAttachment", [0.0, 0.0, -0.6]), ("HairAttachment", [0.0, 0.6, 0.0]), ("HatAttachment", [0.0, 0.6, 0.0])];
/// R6 body part meshes by HumanoidDescription property (CharacterMesh.BodyPart).
const BODY_PART_OF: [(&str, f64); 5] = [("Torso", 1.0), ("LeftArm", 2.0), ("RightArm", 3.0), ("LeftLeg", 4.0), ("RightLeg", 5.0)];

/// AccessoryType of a rigid accessory by its HumanoidDescription property.
fn accessory_type_of(prop: &str) -> &'static str {
    match prop {
        "HatAccessory" => "Hat",
        "HairAccessory" => "Hair",
        "FaceAccessory" => "Face",
        "NeckAccessory" => "Neck",
        "ShouldersAccessory" => "Shoulder",
        "FrontAccessory" => "Front",
        "BackAccessory" => "Back",
        _ => "Waist",
    }
}

/// A user's accessory adjustment (Roblox's avatar editor: the avatar API's
/// asset "meta" { position, rotation, scale }, in a HumanoidDescription's
/// AccessoryBlob as Position, Rotation, Scale), as server-runtime.mjs.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Adjust {
    position: Option<[f64; 3]>,
    rotation: Option<[f64; 3]>,
    scale: Option<[f64; 3]>,
}

/// `adjustVec(v, fallback)`: {X, Y, Z} (or x, y, z) or [x, y, z].
fn adjust_vec(v: &Js, fallback: f64) -> Option<[f64; 3]> {
    if v.is_nullish() {
        return None;
    }
    if let Js::Arr(a) = v {
        return Some([0, 1, 2].map(|i| a.get(i).map(Js::to_number).unwrap_or(fallback)));
    }
    let get = |a: &str, b: &str| {
        let x = if v.get(a).is_nullish() { v.get(b) } else { v.get(a) };
        if x.is_nullish() { fallback } else { x.to_number() }
    };
    Some([get("X", "x"), get("Y", "y"), get("Z", "z")])
}

/// `accessoryAdjustment(meta)`.
fn accessory_adjustment(meta: &Js) -> Option<Adjust> {
    meta.as_obj()?;
    let pick = |a: &str, b: &str| if meta.get(a).is_nullish() { meta.get(b).clone() } else { meta.get(a).clone() };
    let adjust = Adjust {
        position: adjust_vec(&pick("position", "Position"), 0.0),
        rotation: adjust_vec(&pick("rotation", "Rotation"), 0.0),
        scale: adjust_vec(&pick("scale", "Scale"), 1.0),
    };
    (adjust.position.is_some() || adjust.rotation.is_some() || adjust.scale.is_some()).then_some(adjust)
}

/// `cframeFromDegrees(position, rotation)`: CFrame.new(p) * CFrame.fromEulerAnglesXYZ(r in degrees).
fn cframe_from_degrees(p: [f64; 3], r: [f64; 3]) -> [f64; 12] {
    let m = rotation_from(r, "XYZ");
    [p[0], p[1], p[2], m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]]
}

/// An adjustment's scale on an accessory not yet in the world: the handle,
/// its meshes and its attachment point (gameserver/avatar.mjs wearAccessory).
fn scale_accessory(m: &mut DataModel, handle: NodeId, s: [f64; 3]) {
    let key = if m.get(handle, sym("size")).is_some_and(|v| !v.is_nil()) { "size" } else { "Size" };
    if let Some(n) = m.get(handle, sym(key)).as_ref().and_then(array_numbers).filter(|n| n.len() == 3) {
        m.put(handle, sym(key), Value::Vector3([n[0] * s[0], n[1] * s[1], n[2] * s[2]]));
    }
    for c in m.child_list(handle) {
        if m.class_name(c) == "SpecialMesh" {
            let cur = m.get(c, sym("Scale")).as_ref().and_then(array_numbers).filter(|n| n.len() == 3).unwrap_or_else(|| vec![1.0; 3]);
            m.put(c, sym("Scale"), Value::Vector3([cur[0] * s[0], cur[1] * s[1], cur[2] * s[2]]));
        } else if m.class_name(c) == "Attachment" {
            if let Some(mut cf) = cframe_of(m, c) {
                cf[0] *= s[0];
                cf[1] *= s[1];
                cf[2] *= s[2];
                m.put(c, sym("CFrame"), Value::cframe(cf));
            }
        }
    }
}

fn limb_key(limb: &str) -> String {
    let mut c = limb.chars();
    let f = c.next().unwrap();
    f.to_lowercase().chain(c).collect()
}

/// "LeftArm" -> "Left Arm" (`limb.replace(/([a-z])([A-Z])/, "$1 $2")`, the first such pair).
fn limb_part(limb: &str) -> String {
    let b = limb.as_bytes();
    for i in 0..b.len().saturating_sub(1) {
        if b[i].is_ascii_lowercase() && b[i + 1].is_ascii_uppercase() {
            return format!("{} {}", &limb[..=i], &limb[i + 1..]);
        }
    }
    limb.to_string()
}

/// How long a name lookup that gave a Roblox user's id makes that id mean the Roblox user for
/// GetHumanoidDescriptionFromUserId (scripts ask right after the lookup).
const ROBLOX_LOOKUP_MS: f64 = 10_000.0;

/// Catalog asset types: the name GetCharacterAppearanceInfoAsync gives, and the HumanoidDescription property.
fn asset_type(id: f64) -> Option<(&'static str, Option<&'static str>)> {
    let t = match id as i64 {
        2 => ("TShirt", Some("GraphicTShirt")),
        8 => ("Hat", Some("HatAccessory")),
        11 => ("Shirt", Some("Shirt")),
        12 => ("Pants", Some("Pants")),
        17 => ("Head", Some("Head")),
        18 => ("Face", Some("Face")),
        27 => ("Torso", Some("Torso")),
        28 => ("RightArm", Some("RightArm")),
        29 => ("LeftArm", Some("LeftArm")),
        30 => ("LeftLeg", Some("LeftLeg")),
        31 => ("RightLeg", Some("RightLeg")),
        41 => ("HairAccessory", Some("HairAccessory")),
        42 => ("FaceAccessory", Some("FaceAccessory")),
        43 => ("NeckAccessory", Some("NeckAccessory")),
        44 => ("ShoulderAccessory", Some("ShouldersAccessory")),
        45 => ("FrontAccessory", Some("FrontAccessory")),
        46 => ("BackAccessory", Some("BackAccessory")),
        47 => ("WaistAccessory", Some("WaistAccessory")),
        48 => ("ClimbAnimation", Some("ClimbAnimation")),
        50 => ("FallAnimation", Some("FallAnimation")),
        51 => ("IdleAnimation", Some("IdleAnimation")),
        52 => ("JumpAnimation", Some("JumpAnimation")),
        53 => ("RunAnimation", Some("RunAnimation")),
        54 => ("SwimAnimation", Some("SwimAnimation")),
        55 => ("WalkAnimation", Some("WalkAnimation")),
        61 => ("EmoteAnimation", None),
        78 => ("MoodAnimation", Some("MoodAnimation")),
        79 => ("DynamicHead", Some("Head")),
        64 => ("TShirtAccessory", Some("layered:TShirt")),
        65 => ("ShirtAccessory", Some("layered:Shirt")),
        66 => ("PantsAccessory", Some("layered:Pants")),
        67 => ("JacketAccessory", Some("layered:Jacket")),
        68 => ("SweaterAccessory", Some("layered:Sweater")),
        69 => ("ShortsAccessory", Some("layered:Shorts")),
        70 => ("LeftShoeAccessory", Some("layered:LeftShoe")),
        71 => ("RightShoeAccessory", Some("layered:RightShoe")),
        72 => ("DressSkirtAccessory", Some("layered:DressSkirt")),
        76 => ("EyebrowAccessory", Some("layered:Eyebrow")),
        77 => ("EyelashAccessory", Some("layered:Eyelash")),
        _ => return None,
    };
    (id.fract() == 0.0).then_some(t)
}

fn arg(args: &[Js], i: usize) -> &Js {
    args.get(i).unwrap_or(crate::json::undef())
}

impl Runtime {
    /// The humanoid state the owning client reports in its movement packets (Roblox replicates a
    /// client-owned humanoid's state to the server, so the server's GetState follows the client).
    /// Without this the server keeps whatever a script last set with ChangeState: OHIO sets
    /// GettingUp after ragdolls, and its melee and door checks then refuse the player for good.
    /// Dead is handled by the caller (Health); None (18) and 0 carry no state.
    pub fn client_humanoid_state(&mut self, m: &mut DataModel, h: NodeId, state: f64) {
        if state <= 0.0 || state == 15.0 || state >= 18.0 {
            return;
        }
        let old = self.st(h).and_then(|s| s.state).unwrap_or(8.0);
        if old == state || old == 15.0 {
            return;
        }
        self.state(h).state = Some(state);
        let args = vec![enum_out(&self.api, "HumanoidStateType", old), enum_out(&self.api, "HumanoidStateType", state)];
        self.emit(m, h, "StateChanged", args);
    }

    pub(crate) fn get_v(&self, m: &DataModel, n: NodeId, key: &str) -> Js {
        m.get(n, sym(key)).map(|v| js_of(&v)).unwrap_or(Js::Undef)
    }

    fn children_of(&self, m: &DataModel, n: NodeId) -> Vec<NodeId> {
        m.children(n).collect()
    }

    fn is_a(&self, m: &DataModel, n: NodeId, class: &str) -> bool {
        let c = m.class_name(n);
        is_a_node(&self.api, &c, class)
    }

    /// `#call(node, method, args)` (args after #in).
    pub(crate) fn call(&mut self, m: &mut DataModel, n: NodeId, method: &str, args: Vec<Js>) -> R<Js> {
        let name = canonical(method);
        if let Done(v) = self.call_class(m, n, &name, &args)? {
            return Ok(v);
        }
        let a0 = arg(&args, 0).clone();
        match name.as_str() {
            "FindFirstChild" => Ok(m.find_first_child(n, &a0.to_js_string(), arg(&args, 1).truthy()).map(ref_of).unwrap_or(Js::Null)),
            "FindFirstChildOfClass" => {
                let class = a0.as_str().map(str::to_string);
                Ok(m.children(n).find(|&c| class.as_deref() == Some(m.class_name(c).as_str())).map(ref_of).unwrap_or(Js::Null))
            }
            "FindFirstChildWhichIsA" => {
                let class = a0.to_js_string();
                Ok(self.children_of(m, n).into_iter().find(|&c| self.is_a(m, c, &class)).map(ref_of).unwrap_or(Js::Null))
            }
            "GetChildren" | "Children" => Ok(Js::arr(m.children(n).map(ref_of).collect())),
            "GetDescendants" => {
                let mut out = Vec::new();
                fn walk(m: &DataModel, n: NodeId, out: &mut Vec<Js>) {
                    for c in m.children(n) {
                        out.push(ref_of(c));
                        walk(m, c, out);
                    }
                }
                walk(m, n, &mut out);
                Ok(Js::arr(out))
            }
            "Clone" => {
                let c = self.clone_node(m, n);
                Ok(ref_of(c))
            }
            "Destroy" | "Remove" => {
                self.destroy(m, n);
                Ok(Js::Null)
            }
            "ClearAllChildren" => {
                for c in self.children_of(m, n) {
                    self.destroy(m, c);
                }
                Ok(Js::Null)
            }
            "IsA" => Ok(Js::Bool(self.is_a(m, n, &a0.to_js_string()))),
            "IsDescendantOf" => {
                let mut p = m.parent(n);
                while let Some(x) = p {
                    if Js::Node(x) == a0 {
                        return Ok(Js::Bool(true));
                    }
                    p = if x == NodeId::ROOT { None } else { m.parent(x) };
                }
                Ok(Js::Bool(false))
            }
            "GetFullName" => Ok(Js::from(m.full_name(n))),
            "GetService" | "Service" | "FindService" => {
                let service = if name == "FindService" { m.service(&a0.to_js_string()) } else { self.ensure_service(m, &a0.to_js_string()) };
                match service {
                    Some(s) => Ok(ref_of(s)),
                    None if name != "FindService" => Err(format!("'{}' is not a valid Service name", a0.to_js_string())),
                    None => Ok(Js::Null),
                }
            }
            "FindFirstAncestor" => Ok(self.ancestor(m, n, |r, m, p| r.name_js(m, p) == a0)),
            "FindFirstAncestorOfClass" => Ok(self.ancestor(m, n, |_, m, p| Js::str(&m.class_name(p)) == a0)),
            "FindFirstAncestorWhichIsA" => {
                let class = a0.to_js_string();
                Ok(self.ancestor(m, n, |r, m, p| r.is_a(m, p, &class)))
            }
            "FindFirstDescendant" => Ok(m.find_first_child(n, &a0.to_js_string(), true).map(ref_of).unwrap_or(Js::Null)),
            "IsAncestorOf" => {
                let Some(t) = a0.as_node() else { return Ok(Js::Bool(false)) };
                let mut p = m.parent(t);
                while let Some(x) = p {
                    if x == n {
                        return Ok(Js::Bool(true));
                    }
                    p = if x == NodeId::ROOT { None } else { m.parent(x) };
                }
                Ok(Js::Bool(false))
            }
            "GetActor" => Ok(Js::Null),
            "GetDebugId" => Ok(Js::from(n.0.to_string())),
            "MakeJoints" => {
                self.make_joints(m, n);
                Ok(Js::Null)
            }
            "BreakJoints" => {
                fn walk(r: &mut Runtime, m: &mut DataModel, n: NodeId) {
                    for c in m.child_list(n) {
                        if JOINT_CLASSES.contains(&m.class_name(c).as_str()) {
                            r.destroy(m, c);
                        } else {
                            walk(r, m, c);
                        }
                    }
                }
                walk(self, m, n);
                Ok(Js::Null)
            }
            "Play" | "Stop" | "Pause" => Ok(Js::Null),
            "SetNetworkOwner" => {
                self.state(n).net_owner = Some(if a0.as_node().is_some() { a0.clone() } else { Js::Null });
                // Given to a player: the clients simulate it (NetworkOwnerV3 = the client peer; live
                // replication sends it as theirs to the session that owns loose parts). The server has no
                // constraint physics, so an unanchored part it kept would never move: OHIO's doors unanchor
                // the leaf, give it to the nearest player and let the hinge servo swing it on that client.
                let anchored = self.get_v(m, n, "Anchored").truthy();
                // (not a character's part: characters and bots keep the ownership the engine gives them)
                let mut in_character = false;
                let mut up = m.parent(n);
                while let Some(p) = up {
                    if m.children(p).any(|c| m.class_name(c) == "Humanoid") {
                        in_character = true;
                        break;
                    }
                    up = m.parent(p);
                }
                if a0.as_node().is_some() && !anchored && !in_character && self.get_v(m, n, "NetworkOwnerV3").to_number() != rbx_replication::world::client_peer() {
                    self.set(m, n, "NetworkOwnerV3", Value::Number(rbx_replication::world::client_peer()));
                }
                Ok(Js::Null)
            }
            "SetNetworkOwnershipAuto" => {
                self.state(n).net_owner = None;
                Ok(Js::Null)
            }
            "SetPrimaryPartCFrame" | "PivotTo" | "TranslateBy" | "MoveTo" | "SetPrimaryPartCFrameAsync" => {
                let Some(pivot) = self.pivot_of(m, n) else { return Ok(Js::Null) };
                let target: Vec<f64> = match name.as_str() {
                    "TranslateBy" => {
                        let d = a0.numbers().unwrap_or_default();
                        let g = |i| d.get(i).copied().unwrap_or(f64::NAN);
                        let mut t = vec![pivot[0] + g(0), pivot[1] + g(1), pivot[2] + g(2)];
                        t.extend_from_slice(&pivot[3..]);
                        t
                    }
                    "MoveTo" => {
                        let d = a0.numbers().unwrap_or_default();
                        let g = |i| d.get(i).copied().unwrap_or(f64::NAN);
                        let mut t = vec![g(0), g(1), g(2)];
                        t.extend_from_slice(&pivot[3..]);
                        t
                    }
                    _ => match a0.numbers() {
                        Some(t) => t,
                        None => return Ok(Js::Null),
                    },
                };
                if target.len() < 12 {
                    return Ok(Js::Null);
                }
                let delta = cf_multiply(&cf_of(&target).unwrap(), &cf_inverse(&pivot));
                self.move_by(m, n, &delta);
                Ok(Js::Null)
            }
            "GetPrimaryPartCFrame" | "GetPivot" | "GetModelCFrame" => Ok(match self.pivot_of(m, n) {
                Some(p) => self.out(&Js::nums(&p), "CFrame"),
                None => Js::Null,
            }),
            "GetMass" => Ok(Js::Num(self.mass_of(m, n))),
            "LoadCharacter" => {
                self.load_character(m, n)?;
                Ok(Js::Null)
            }
            "IsInGroup" | "IsFriendsWith" | "IsBestFriendsWith" | "IsInGroupAsync" | "IsFriendsWithAsync" => Ok(Js::Bool(false)),
            "GetRankInGroup" | "GetRankInGroupAsync" => Ok(Js::Num(0.0)),
            "GetRoleInGroup" | "GetRoleInGroupAsync" => Ok(Js::str("Guest")),
            "HasAppearanceLoaded" => Ok(Js::Bool(true)),
            "Kick" => {
                let text = format!("[luau] {} kicked: {}", self.name_of(m, n), if a0.is_nullish() { String::new() } else { a0.to_js_string() });
                self.log(&text);
                Ok(Js::Null)
            }
            "GetNetworkOwner" => Ok(self.st(n).and_then(|s| s.net_owner.clone()).unwrap_or(Js::Null)),
            "CanSetNetworkOwnership" => Ok(Js::Bool(!self.get_v(m, n, "Anchored").truthy())),
            "GetAttribute" => {
                let key = a0.to_js_string();
                self.ensure_attributes(m, n);
                let st = self.st(n);
                let has = st.and_then(|s| s.attributes.as_ref()).is_some_and(|a| a.iter().any(|(k, _)| *k == key));
                if !has {
                    return Ok(Js::Null);
                }
                let raw = st.and_then(|s| s.attr_raw.as_ref()).and_then(|a| a.iter().find(|(k, _)| *k == key)).map(|(_, v)| v.clone());
                match raw {
                    Some(v) if !v.is_nullish() => Ok(v),
                    _ => {
                        let plain = st.and_then(|s| s.attributes.as_ref()).and_then(|a| a.iter().find(|(k, _)| *k == key)).map(|(_, v)| v.clone()).unwrap();
                        Ok(self.out(&plain, &key))
                    }
                }
            }
            "GetAttributes" => {
                self.ensure_attributes(m, n);
                let mut out = Obj::new();
                let st = self.st(n).cloned().unwrap_or_default();
                for (k, v) in st.attributes.iter().flatten() {
                    let raw = st.attr_raw.as_ref().and_then(|a| a.iter().find(|(x, _)| x == k)).map(|(_, v)| v.clone());
                    let value = match raw {
                        Some(r) if !r.is_nullish() => r,
                        _ => self.out(v, k),
                    };
                    out.set(k, value);
                }
                Ok(Js::object(out))
            }
            "SetAttribute" => {
                self.ensure_attributes(m, n);
                let key = a0.to_js_string();
                let value = arg(&args, 1).clone();
                let attrs = self.state(n).attributes.get_or_insert_with(Vec::new);
                if value.is_nullish() {
                    attrs.retain(|(k, _)| *k != key);
                } else {
                    match attrs.iter_mut().find(|(k, _)| *k == key) {
                        Some(e) => e.1 = value,
                        None => attrs.push((key.clone(), value)),
                    }
                }
                let raw = self.st(n).and_then(|s| s.attr_raw.as_ref()).and_then(|a| a.iter().find(|(k, _)| *k == key)).map(|(_, v)| v.clone());
                let attribute = raw.as_ref().and_then(attribute_of);
                m.set_attribute(n, &key, attribute);
                self.pump(m);
                Ok(Js::Null)
            }
            "AddTag" | "RemoveTag" => {
                m.change_tag(n, &a0.to_js_string(), name == "AddTag");
                self.pump(m);
                Ok(Js::Null)
            }
            "HasTag" => Ok(Js::Bool(m.tags(n).contains(&a0.to_js_string()))),
            "GetTags" => Ok(Js::arr(m.tags(n).into_iter().map(Js::from).collect())),
            "Raycast" => self.raycast(m, &a0, arg(&args, 1), arg(&args, 2)).map(|h| h.unwrap_or(Js::Null)),
            "GetPartsInPart" => {
                let Some(target) = box_of(m, n) else { return Ok(Js::arr(vec![])) };
                let parts = self.query_parts(m, arg(&args, 1));
                Ok(Js::arr(parts.into_iter().filter(|&p| p != n && box_of(m, p).is_some_and(|b| boxes_overlap(&b, &target, 0.0))).map(ref_of).collect()))
            }
            "GetPartBoundsInRadius" => {
                let center = a0.numbers().unwrap_or_default();
                let radius = arg(&args, 1).to_number();
                let parts = self.query_parts(m, arg(&args, 2));
                let out = parts
                    .into_iter()
                    .filter(|&p| {
                        let b = box_of(m, p).unwrap();
                        let d: Vec<f64> = b.center.iter().enumerate().map(|(i, v)| v - center.get(i).copied().unwrap_or(f64::NAN)).collect();
                        rbx_net::js::hypot(&d) <= radius + rbx_net::js::hypot(&b.half)
                    })
                    .map(ref_of)
                    .collect();
                Ok(Js::arr(out))
            }
            "GetMinutesAfterMidnight" => Ok(Js::Num(self.minutes_of(m, n))),
            "SetMinutesAfterMidnight" => {
                self.set_minutes(m, n, a0.to_number());
                Ok(Js::Null)
            }
            "GetPlayers" => Ok(Js::arr(m.children(n).filter(|&c| m.class_name(c) == "Player").map(ref_of).collect())),
            "GetPlayerFromCharacter" | "PlayerFromCharacter" => {
                let players = m.service("Players");
                let found = players.and_then(|ps| m.children(ps).find(|&p| m.get(p, sym("Character")).map(|v| js_of(&v)) == Some(a0.clone()) || (a0.is_nullish() && m.get(p, sym("Character")).is_none_or(|v| v.is_nil()) && false)));
                Ok(found.map(ref_of).unwrap_or(Js::Null))
            }
            "TakeDamage" => {
                if let Some(p) = m.parent(n) {
                    if m.children(p).any(|c| m.class_name(c) == "ForceField") {
                        return Ok(Js::Null);
                    }
                }
                let h = self.get_v(m, n, "Health_XML");
                let health = (if h.is_nullish() { 100.0 } else { h.to_number() }) - (if a0.is_nullish() { 0.0 } else { a0.to_number() });
                self.set(m, n, "Health_XML", Value::Number(rbx_net::js::max(0.0, health)));
                Ok(Js::Null)
            }
            _ => {
                let class = m.class_name(n);
                let owner = self.api.has_function(&class, method);
                let label = format!("{}:{method}", owner.clone().unwrap_or_else(|| class.to_string()));
                let count = match self.stats.missing.iter_mut().find(|(k, _)| *k == label) {
                    Some(e) => {
                        e.1 += 1;
                        e.1
                    }
                    None => {
                        self.stats.missing.push((label.clone(), 1));
                        1
                    }
                };
                if owner.is_some() && self.api.is_void_function(&class, method).is_some() {
                    if count == 1 {
                        self.log(&format!("[luau] {label}() does nothing on this server yet"));
                    }
                    return Ok(Js::Null);
                }
                Err(if owner.is_some() { format!("{label}() is not implemented on this server yet") } else { format!("{method} is not a valid member of {class} \"{}\"", m.full_name(n)) })
            }
        }
    }

    fn ancestor(&self, m: &DataModel, n: NodeId, test: impl Fn(&Runtime, &DataModel, NodeId) -> bool) -> Js {
        let mut p = m.parent(n);
        while let Some(x) = p {
            if test(self, m, x) {
                return ref_of(x);
            }
            p = if x == NodeId::ROOT { None } else { m.parent(x) };
        }
        Js::Null
    }

    /// `ensureService(className)`: a service, created the first time it is asked for if Roblox has it.
    pub(crate) fn ensure_service(&mut self, m: &mut DataModel, class: &str) -> Option<NodeId> {
        if let Some(s) = m.service(class) {
            return Some(s);
        }
        if !self.api.is_service(class) {
            return None;
        }
        Some(m.synthesize(class, vec![("Name", Value::str(class))], Some(NodeId::ROOT)))
    }

    /// The node's attributes as the runtime keeps them, from the place's when first used.
    pub(crate) fn ensure_attributes(&mut self, m: &DataModel, n: NodeId) {
        if self.st(n).is_some_and(|s| s.attributes.is_some() || s.attr_raw.is_some()) {
            return;
        }
        let decoded = m.attributes(n);
        if decoded.is_empty() {
            return;
        }
        let raw: Vec<(String, Js)> = decoded.iter().map(|(k, a)| (k.clone(), attribute_raw(a, &self.api))).collect();
        let plain = raw.iter().map(|(k, v)| (k.clone(), plain_attribute(v))).collect();
        let s = self.state(n);
        s.attr_raw = Some(raw);
        s.attributes = Some(plain);
    }

    /// `#callRaw(node, name, args, n)`: event payloads passed on unchanged.
    pub(crate) fn call_raw(&mut self, m: &mut DataModel, n: NodeId, name: &str, args: &[Js], count: usize) -> R<Js> {
        let slice = |from: usize| -> Vec<Js> { (from..count).map(|i| args.get(i).cloned().unwrap_or(Js::Undef)).collect() };
        match name {
            "Fire" => {
                self.fire_raw(n, "Event", args, count);
                Ok(Js::Null)
            }
            "FireClient" => {
                let target = args.first().and_then(|a| a.get("$i").as_num());
                let client = target.and_then(|id| self.clients.iter().copied().find(|p| p.0 as f64 == id));
                if !args.first().is_some_and(|a| a.truthy()) || !args[0].get("$i").truthy() {
                    return Err("FireClient: player argument must be a Player object".into());
                }
                if let Some(player) = client {
                    let values = slice(1);
                    self.outbound.push_back(Outbound::Fire { player, node: n, values });
                }
                Ok(Js::Null)
            }
            "FireAllClients" => {
                for player in self.clients.clone() {
                    let values = slice(0);
                    self.outbound.push_back(Outbound::Fire { player, node: n, values });
                }
                Ok(Js::Null)
            }
            "InvokeClient" => {
                let target = args.first().and_then(|a| a.get("$i").as_num());
                let Some(player) = target.and_then(|id| self.clients.iter().copied().find(|p| p.0 as f64 == id)) else {
                    return Err("InvokeClient: player is not connected".into());
                };
                let token = self.next_token;
                self.next_token += 1;
                self.outbound.push_back(Outbound::Invoke { player, node: n, values: slice(1), token });
                Ok(Js::Num(token as f64))
            }
            _ => {
                let _ = m;
                Ok(Js::Null)
            }
        }
    }

    /// The answer of a client to InvokeClient (remotes): the prelude hears it (`V`).
    pub fn invoke_client_done(&mut self, token: u64, result: Result<Js, String>) {
        let message = match result {
            Ok(values) => json::obj([("token", Js::Num(token as f64)), ("ok", Js::Bool(true)), ("values", values)]),
            Err(e) => json::obj([("token", Js::Num(token as f64)), ("ok", Js::Bool(false)), ("error", Js::from(e))]),
        };
        self.send('V', message);
    }

    /// `#callClass(node, name, args)`.
    fn call_class(&mut self, m: &mut DataModel, n: NodeId, name: &str, args: &[Js]) -> R<Called> {
        let class = m.class_name(n);
        let class = class.as_str();
        if class == "Humanoid" {
            return self.humanoid_call(m, n, name, args);
        }
        if class == "Terrain" || class == "TerrainRegion" {
            if let Some(v) = crate::terrain_api::terrain_call(self, m, n, name, args)? {
                return Ok(Done(v));
            }
        }
        let a0 = arg(args, 0);
        if class == "InsertService" {
            match name {
                // The catalog item as a Model holding its objects, from the
                // asset store; one not there yet is downloaded first (the call waits).
                "LoadAsset" | "LoadAssetVersion" => {
                    let id = asset_id_of(a0, &format!("InsertService:{name}()"))?;
                    let mut nodes = self.asset_template(m, id);
                    if nodes.is_none() {
                        let state = self.need("asset", &crate::json::number_to_string(id));
                        if matches!(state, Fetch::Pending) {
                            return Ok(Done(wait_marker()));
                        }
                        nodes = self.asset_template(m, id);
                        if nodes.is_none() {
                            let why = match state {
                                Fetch::Failed(e) => format!(" ({e})"),
                                _ => String::new(),
                            };
                            return Err(format!("InsertService:LoadAsset() failed because the asset could not be downloaded{why}"));
                        }
                    }
                    // Gears are off: players gave themselves any gear by its id through a game's own item box. Whatever holds a Tool is
                    // refused, a gear put into a model too; the tools a place has itself are not loaded this way.
                    let nodes = nodes.unwrap_or_default();
                    if nodes.iter().any(|&n| holds_tool(m, n)) {
                        return Err(format!("InsertService:LoadAsset() failed because {}", GEARS_OFF));
                    }
                    let model = self.new_instance(m, "Model");
                    m.put(model, sym("Name"), Value::str("Model"));
                    for n in nodes {
                        let copy = self.clone_node(m, n);
                        self.set_parent(m, copy, Some(model))?;
                    }
                    return Ok(Done(ref_of(model)));
                }
                "GetFreeModels" | "GetFreeDecals" => return Ok(Done(Js::arr(vec![]))),
                "ApproveAssetId" | "ApproveAssetVersionId" => return Ok(Done(Js::Null)),
                _ => return Ok(No),
            }
        }
        if class == "Players" {
            let by_id = |m: &DataModel, id: &Js| -> Option<NodeId> {
                let want = id.to_number();
                m.children(n).find(|&p| m.class_name(p) == "Player" && js_of(&m.get(p, sym("UserId")).unwrap_or(Value::Nil)).to_number() == want)
            };
            match name {
                "GetPlayerByUserId" => return Ok(Done(by_id(m, a0).map(ref_of).unwrap_or(Js::Null))),
                "GetUserIdFromNameAsync" => {
                    let want = a0.to_js_string().to_lowercase();
                    let player = m.children(n).find(|&p| m.class_name(p) == "Player" && self.name_of(m, p).to_lowercase() == want);
                    let id = match player {
                        Some(p) => Js::Num(self.get_v(m, p, "UserId").to_number()),
                        None => self.lookup_user.as_ref().map(|f| f(&Js::from(a0.to_js_string()))).unwrap_or(Js::Undef),
                    };
                    // Whose id it is, for GetHumanoidDescriptionFromUserId: a guest's
                    // id here (1, 2, ...) can also be a Roblox user's ("Roblox" is 1).
                    if id.truthy() {
                        let n = id.to_number();
                        let clock = self.clock;
                        self.looked_up.retain(|(k, _, _)| !same_value_zero(*k, n));
                        self.looked_up.push((n, false, clock));
                        return Ok(Done(id));
                    }
                    // Not a player here nor an account of this site: a Roblox user.
                    match self.need("user-id", &a0.to_js_string()) {
                        Fetch::Pending => return Ok(Done(wait_marker())),
                        Fetch::Done(v) if v.get("id").truthy() => {
                            let id = v.get("id").to_number();
                            let name = v.get("name").to_js_string();
                            self.roblox_users.retain(|(k, _)| !same_value_zero(*k, id));
                            self.roblox_users.push((id, name));
                            let clock = self.clock;
                            self.looked_up.retain(|(k, _, _)| !same_value_zero(*k, id));
                            self.looked_up.push((id, true, clock));
                            return Ok(Done(Js::Num(id)));
                        }
                        _ => return Err("Players:GetUserIdFromNameAsync() failed because HTTP 400 (Bad Request)".into()),
                    }
                }
                "GetNameFromUserIdAsync" => {
                    let user_id = a0.to_number();
                    let name = match by_id(m, a0) {
                        Some(p) => self.name_js(m, p),
                        None => match self.roblox_users.iter().find(|(k, _)| same_value_zero(*k, user_id)) {
                            Some((_, n)) => Js::from(n.clone()),
                            None => self.lookup_user.as_ref().map(|f| f(&Js::Num(user_id))).unwrap_or(Js::Undef),
                        },
                    };
                    if name.truthy() {
                        return Ok(Done(name));
                    }
                    match self.need("user-name", &crate::json::number_to_string(user_id)) {
                        Fetch::Pending => return Ok(Done(wait_marker())),
                        Fetch::Done(v) if v.get("name").truthy() => {
                            let name = v.get("name").to_js_string();
                            self.roblox_users.retain(|(k, _)| !same_value_zero(*k, user_id));
                            self.roblox_users.push((user_id, name.clone()));
                            return Ok(Done(Js::from(name)));
                        }
                        _ => return Err("Players:GetNameFromUserIdAsync() failed because HTTP 400 (Bad Request)".into()),
                    }
                }
                // A player in this game: what they wear. A Roblox user (a name a
                // script looked up, or an id no account here has): their avatar on Roblox.
                "GetHumanoidDescriptionFromUserId" | "GetHumanoidDescriptionFromUserIdAsync" => {
                    let user_id = a0.to_number();
                    let outfit = self.outfit_of(user_id);
                    let player = by_id(m, a0);
                    // The id's latest name lookup was a Roblox user's, just now: theirs, even if a player here
                    // has the same id (site ids start at 1; "Roblox" is Roblox's user 1). Only for a little
                    // while: GOATED(ECH) looks up "Roblox" every time someone loads an avatar by username,
                    // and site user 1 then got Roblox's avatar at every later spawn in that server.
                    let clock = self.clock;
                    let roblox = self.looked_up.iter().any(|(k, r, at)| *r && same_value_zero(*k, user_id) && clock - at <= ROBLOX_LOOKUP_MS);
                    if !roblox && (outfit.is_some() || player.is_some()) {
                        let d = match outfit {
                            Some(o) => self.outfit_description(m, &o),
                            None => {
                                let character = player.and_then(|p| m.get(p, sym("Character"))).and_then(|v| v.as_ref());
                                self.describe(m, character)
                            }
                        };
                        return Ok(Done(ref_of(d)));
                    }
                    let looked_up = self.roblox_users.iter().any(|(k, _)| same_value_zero(*k, user_id));
                    let site_account = self.lookup_user.as_ref().map(|f| f(&Js::Num(user_id)).truthy()).unwrap_or(false);
                    if looked_up || !site_account {
                        match self.need("avatar", &crate::json::number_to_string(user_id)) {
                            Fetch::Pending => return Ok(Done(wait_marker())),
                            Fetch::Done(v) => {
                                let outfit = roblox_outfit(&v);
                                let d = self.outfit_description(m, &outfit);
                                return Ok(Done(ref_of(d)));
                            }
                            Fetch::Failed(_) => return Err("Players:GetHumanoidDescriptionFromUserId() failed because HTTP 400 (Bad Request)".into()),
                        }
                    }
                    let d = self.describe(m, None);
                    return Ok(Done(ref_of(d)));
                }
                "GetHumanoidDescriptionFromOutfitId" | "GetHumanoidDescriptionFromOutfitIdAsync" => {
                    let d = self.describe(m, None);
                    return Ok(Done(ref_of(d)));
                }
                "CreateHumanoidModelFromDescription" | "CreateHumanoidModelFromDescriptionAsync" | "CreateHumanoidModelFromUserId" | "CreateHumanoidModelFromUserIdAsync" => {
                    let Some(&(_, template)) = self.templates.first() else {
                        return Err(format!("Players:{name}() failed: no character to copy on this server yet"));
                    };
                    let model = self.clone_node(m, template);
                    let model_name = if name.contains("UserId") { by_id(m, a0).map(|p| self.name_js(m, p)).unwrap_or(Js::str("Player")) } else { Js::str("Player") };
                    m.put(model, sym("Name"), value_of(&model_name));
                    let humanoid = m.children(model).find(|&c| m.class_name(c) == "Humanoid");
                    let outfit = if a0.as_node().is_some() { None } else { self.outfit_of(a0.to_number()) };
                    let description = match a0.as_node() {
                        Some(d) if m.class_name(d) == "HumanoidDescription" => d,
                        _ => match outfit {
                            Some(o) => self.outfit_description(m, &o),
                            None => {
                                let character = by_id(m, a0).and_then(|p| m.get(p, sym("Character"))).and_then(|v| v.as_ref());
                                self.describe(m, character)
                            }
                        },
                    };
                    if let Some(h) = humanoid {
                        self.apply_description(m, h, &Js::Node(description), false)?;
                    }
                    return Ok(Done(ref_of(model)));
                }
                "GetCharacterAppearanceInfoAsync" => {
                    let player = by_id(m, a0);
                    return Ok(Done(self.appearance_info(m, a0.to_number(), player)));
                }
                _ => return Ok(No),
            }
        }
        if class == "Player" {
            match name {
                "DistanceFromCharacter" => {
                    let character = m.get(n, sym("Character")).and_then(|v| v.as_ref());
                    let head = character.and_then(|c| m.children(c).find(|&x| m.name(x).is("Head")).or_else(|| m.children(c).find(|&x| m.name(x).is("HumanoidRootPart"))));
                    let cf = head.and_then(|h| m.get(h, sym("CFrame"))).as_ref().and_then(array_numbers);
                    return Ok(Done(match (cf, a0) {
                        (Some(cf), Js::Arr(a)) => {
                            let d: Vec<f64> = a.iter().enumerate().map(|(i, v)| v.to_number() - cf.get(i).copied().unwrap_or(f64::NAN)).collect();
                            Js::Num(rbx_net::js::hypot(&d))
                        }
                        _ => Js::Num(0.0),
                    }));
                }
                "GetJoinData" => {
                    return Ok(Done(json::obj([("SourceGameId", Js::Num(0.0)), ("SourcePlaceId", Js::Num(0.0)), ("Members", Js::arr(vec![])), ("TeleportData", Js::Null)])));
                }
                "GetFriendsOnline" | "GetFriendsOnlineAsync" => return Ok(Done(Js::arr(vec![]))),
                "IsVerified" => return Ok(Done(Js::Bool(false))),
                "GetMouse" => return Ok(Done(Js::Null)),
                "LoadCharacterWithHumanoidDescription" | "LoadCharacterWithHumanoidDescriptionAsync" => {
                    if !self.description_ready(m, a0) {
                        return Ok(Done(wait_marker()));
                    }
                    let character = self.load_character(m, n)?;
                    if let Some(h) = m.children(character).find(|&c| m.class_name(c) == "Humanoid") {
                        self.apply_description(m, h, a0, false)?;
                    }
                    return Ok(Done(Js::Null));
                }
                "ClearCharacterAppearance" => {
                    let character = m.get(n, sym("Character")).and_then(|v| v.as_ref());
                    if let Some(c) = character {
                        for x in m.child_list(c) {
                            let cls = m.class_name(x);
                            if self.api.is_a(&cls, "Accoutrement") || ["Shirt", "Pants", "ShirtGraphic", "BodyColors", "CharacterMesh"].contains(&cls.as_str()) {
                                self.destroy(m, x);
                            }
                        }
                    }
                    return Ok(Done(Js::Null));
                }
                _ => return Ok(No),
            }
        }
        let kids = |r: &Runtime, m: &DataModel, cls: &str| -> Vec<NodeId> { m.children(n).filter(|&c| { let k = m.class_name(c); k == cls || r.api.is_a(&k, cls) }).collect() };
        if class == "KeyframeSequence" {
            match name {
                "GetKeyframes" => {
                    let mut list = kids(self, m, "Keyframe");
                    let time = |c: NodeId| { let t = self.get_v(m, c, "Time"); if t.is_nullish() { 0.0 } else { t.to_number() } };
                    sort_stable_by(&mut list, |a, b| time(*a) - time(*b));
                    return Ok(Done(Js::arr(list.into_iter().map(ref_of).collect())));
                }
                "AddKeyframe" => {
                    if let Some(k) = a0.as_node() {
                        self.set_parent(m, k, Some(n))?;
                    }
                    return Ok(Done(Js::Null));
                }
                "RemoveKeyframe" => {
                    if let Some(k) = a0.as_node().filter(|&k| m.parent(k) == Some(n)) {
                        self.set_parent(m, k, None)?;
                    }
                    return Ok(Done(Js::Null));
                }
                _ => {}
            }
        }
        if class == "Keyframe" {
            match name {
                "GetPoses" => return Ok(Done(Js::arr(kids(self, m, "PoseBase").into_iter().map(ref_of).collect()))),
                "GetMarkers" => return Ok(Done(Js::arr(kids(self, m, "KeyframeMarker").into_iter().map(ref_of).collect()))),
                "AddPose" | "AddMarker" => {
                    if let Some(k) = a0.as_node() {
                        self.set_parent(m, k, Some(n))?;
                    }
                    return Ok(Done(Js::Null));
                }
                "RemovePose" | "RemoveMarker" => {
                    if let Some(k) = a0.as_node().filter(|&k| m.parent(k) == Some(n)) {
                        self.set_parent(m, k, None)?;
                    }
                    return Ok(Done(Js::Null));
                }
                _ => {}
            }
        }
        if class == "Pose" || class == "NumberPose" || class == "PoseBase" {
            match name {
                "GetSubPoses" => return Ok(Done(Js::arr(kids(self, m, "PoseBase").into_iter().map(ref_of).collect()))),
                "AddSubPose" => {
                    if let Some(k) = a0.as_node() {
                        self.set_parent(m, k, Some(n))?;
                    }
                    return Ok(Done(Js::Null));
                }
                "RemoveSubPose" => {
                    if let Some(k) = a0.as_node().filter(|&k| m.parent(k) == Some(n)) {
                        self.set_parent(m, k, None)?;
                    }
                    return Ok(Done(Js::Null));
                }
                _ => {}
            }
        }
        if class == "KeyframeSequenceProvider" {
            match name {
                "RegisterKeyframeSequence" | "RegisterActiveKeyframeSequence" => {
                    let Some(seq) = a0.as_node() else {
                        return Err("KeyframeSequenceProvider:RegisterKeyframeSequence() expects a KeyframeSequence".into());
                    };
                    let id = format!("rbxtemp://{}", self.temp_animations.len() + 1);
                    match self.temp_animations.iter_mut().find(|(k, _)| *k == id) {
                        Some(e) => e.1 = seq,
                        None => self.temp_animations.push((id.clone(), seq)),
                    }
                    return Ok(Done(Js::from(id)));
                }
                "GetKeyframeSequenceAsync" | "GetKeyframeSequence" | "GetKeyframeSequenceById" => {
                    let key = if a0.is_nullish() { String::new() } else { a0.to_js_string() };
                    if let Some(&(_, temp)) = self.temp_animations.iter().find(|(k, _)| *k == key) {
                        let c = self.clone_node(m, temp);
                        return Ok(Done(ref_of(c)));
                    }
                    let id = first_digits(&key).map(|d| Js::str(&d).to_number()).unwrap_or(f64::NAN);
                    let sequence = if id != 0.0 && !id.is_nan() { self.asset_template(m, id).and_then(|nodes| nodes.into_iter().find(|&x| m.class_name(x) == "KeyframeSequence")) } else { None };
                    let Some(seq) = sequence else {
                        return Err(format!("KeyframeSequenceProvider:{name}() failed: animation {key} is not in this server's asset store"));
                    };
                    let c = self.clone_node(m, seq);
                    return Ok(Done(ref_of(c)));
                }
                _ => {}
            }
        }
        if class == "HumanoidDescription" {
            let type_of_prop = [("HatAccessory", "Hat"), ("HairAccessory", "Hair"), ("FaceAccessory", "Face"), ("NeckAccessory", "Neck"), ("ShouldersAccessory", "Shoulder"), ("FrontAccessory", "Front"), ("BackAccessory", "Back"), ("WaistAccessory", "Waist")];
            let layered = |r: &Runtime, m: &DataModel| -> Vec<Js> {
                let blob = r.get_v(m, n, "AccessoryBlob");
                let text = if blob.truthy() { blob.to_js_string() } else { "[]".into() };
                match json::parse(&text) {
                    Ok(Js::Arr(a)) => a.to_vec(),
                    Ok(other) => iterable_of(&other),
                    Err(_) => vec![],
                }
            };
            match name {
                "GetAccessories" => {
                    let mut out = Vec::new();
                    if a0.truthy() {
                        for (p, ty) in type_of_prop {
                            let text = { let v = self.get_v(m, n, p); if v.is_nullish() { String::new() } else { v.to_js_string() } };
                            for part in text.split(',') {
                                let id = Js::str(part).to_number();
                                if id != 0.0 && !id.is_nan() {
                                    let tv = self.api.enum_item_value("AccessoryType", ty).unwrap_or(0.0);
                                    out.push(json::obj([("AssetId", Js::Num(id)), ("AccessoryType", enum_out(&self.api, "AccessoryType", tv)), ("IsLayered", Js::Bool(false))]));
                                }
                            }
                        }
                    }
                    for a in layered(self, m) {
                        let value = match a.get("AccessoryType") {
                            Js::Num(v) => *v,
                            t => self.api.enum_item_value("AccessoryType", &t.to_js_string()).unwrap_or(0.0),
                        };
                        let or = |x: &Js, d: f64| if x.is_nullish() { Js::Num(d) } else { x.clone() };
                        out.push(json::obj([
                            ("AssetId", Js::Num(a.get("AssetId").to_number())),
                            ("AccessoryType", enum_out(&self.api, "AccessoryType", value)),
                            ("IsLayered", Js::Bool(true)),
                            ("Order", or(a.get("Order"), 0.0)),
                            ("Puffiness", or(a.get("Puffiness"), 1.0)),
                        ]));
                    }
                    return Ok(Done(Js::arr(out)));
                }
                "SetAccessories" => {
                    let list: Vec<Js> = a0.as_arr().map(|a| a.to_vec()).unwrap_or_default();
                    let type_name = |r: &Runtime, a: &Js| -> String {
                        match a.get("AccessoryType") {
                            Js::Num(v) => r.api.enum_item_name("AccessoryType", *v).unwrap_or_else(|| "null".into()),
                            t if t.get("$enum").as_str().is_some() => t.get("$enum").as_str().unwrap().split('.').nth(1).unwrap_or("undefined").to_string(),
                            t if t.is_nullish() => String::new(),
                            t => t.to_js_string(),
                        }
                    };
                    if arg(args, 1).truthy() {
                        for (p, ty) in type_of_prop {
                            let ids: Vec<String> = list
                                .iter()
                                .filter(|a| !a.get("IsLayered").truthy() && type_name(self, a) == ty)
                                .map(|a| a.get("AssetId").to_number())
                                .filter(|id| *id != 0.0 && !id.is_nan())
                                .map(crate::json::number_to_string)
                                .collect();
                            self.set(m, n, p, Value::str(&ids.join(",")));
                        }
                    }
                    let blob: Vec<Js> = list
                        .iter()
                        .filter(|a| a.get("IsLayered").truthy())
                        .map(|a| {
                            let or = |x: &Js, d: f64| if x.is_nullish() { Js::Num(d) } else { x.clone() };
                            json::obj([("AssetId", Js::Num(a.get("AssetId").to_number())), ("AccessoryType", Js::from(type_name(self, a))), ("Order", or(a.get("Order"), 0.0)), ("Puffiness", or(a.get("Puffiness"), 1.0))])
                        })
                        .collect();
                    self.set(m, n, "AccessoryBlob", Value::str(&Js::arr(blob).to_json()));
                    return Ok(Done(Js::Null));
                }
                _ => return Ok(No),
            }
        }
        if (class == "Seat" || class == "VehicleSeat") && name == "Sit" {
            // A player's character sits at once (scripts read SeatPart right
            // after); in a seat placed just now, Seat.Occupant follows once the
            // seat has reached their client (NEW_SEAT_MS), as Roblox sets it
            // when the client sits. An NPC: everything at once.
            if let Some(h) = a0.as_node().filter(|&h| m.class_name(h) == "Humanoid") {
                if let (Some(due), Some(_)) = (self.seat_ready_at(n), self.player_of(m, m.parent(h))) {
                    if self.sit_with(m, n, a0, true)? {
                        self.timers.push((due, crate::runtime::Timer::Sit { seat: n, humanoid: h }));
                    }
                    return Ok(Done(Js::Null));
                }
            }
            self.sit_now(m, n, a0)?;
            return Ok(Done(Js::Null));
        }
        if class == "Model" || class == "Tool" || class == "Workspace" || self.api.is_a(class, "Model") {
            match name {
                "ScaleTo" => {
                    self.scale_model(m, n, a0);
                    return Ok(Done(Js::Null));
                }
                "GetScale" => return Ok(Done(Js::Num(self.st(n).and_then(|s| s.scale).unwrap_or(1.0)))),
                "GetBoundingBox" => {
                    let (cf, size) = self.bounding_box(m, n);
                    return Ok(Done(json::obj([("$tuple", Js::arr(vec![json::obj([("$cf", Js::nums(&cf))]), json::obj([("$v3", Js::nums(&size))])])), ("n", Js::Num(2.0))])));
                }
                "GetExtentsSize" => {
                    let (_, size) = self.bounding_box(m, n);
                    return Ok(Done(json::obj([("$v3", Js::nums(&size))])));
                }
                _ => {}
            }
        }
        if class == "Workspace" {
            let filter = |list: &[Js], include: bool| -> Js {
                json::obj([
                    ("FilterDescendantsInstances", Js::arr(list.iter().filter_map(Js::as_node).map(ref_of).collect())),
                    ("FilterType", json::obj([("v", Js::Num(if include { 1.0 } else { 0.0 }))])),
                ])
            };
            match name {
                "GetServerTimeNow" => return Ok(Done(Js::Num(self.clock / 1000.0))),
                "GetRealPhysicsFPS" => return Ok(Done(Js::Num(60.0))),
                "GetNumAwakeParts" => return Ok(Done(Js::Num(0.0))),
                "GetPhysicsThrottling" => return Ok(Done(Js::Num(100.0))),
                "FindPartOnRay" | "FindPartOnRayWithIgnoreList" | "FindPartOnRayWithWhitelist" => {
                    let ray = a0;
                    if !matches!(ray, Js::Arr(_)) || !matches!(ray.at(0), Js::Arr(_)) {
                        return Err(format!("Workspace:{name}(): Unable to cast value to Ray"));
                    }
                    let list: Vec<Js> = if name == "FindPartOnRay" { vec![arg(args, 1).clone()] } else { arg(args, 1).as_arr().map(|a| a.to_vec()).unwrap_or_default() };
                    let whitelist = name.ends_with("Whitelist");
                    let ignore_water = if whitelist { arg(args, 2).truthy() } else { arg(args, 3).truthy() };
                    let mut params = filter(&list, whitelist);
                    if let Js::Obj(o) = &mut params {
                        std::rc::Rc::make_mut(o).set("IgnoreWater", Js::Bool(ignore_water));
                    }
                    let hit = self.raycast(m, ray.at(0), ray.at(1), &params)?;
                    return Ok(Done(match hit {
                        None => {
                            let o = ray.at(0).numbers().unwrap_or_default();
                            let d = ray.at(1);
                            let end: Vec<f64> = o.iter().enumerate().map(|(i, v)| v + d.at(i).to_number()).collect();
                            json::obj([("$tuple", Js::arr(vec![Js::Null, json::obj([("$v3", Js::nums(&end))]), json::obj([("$v3", Js::nums(&[0., 0., 0.]))]), enum_out(&self.api, "Material", 1792.0)])), ("n", Js::Num(4.0))])
                        }
                        Some(h) => json::obj([("$tuple", Js::arr(vec![h.get("Instance").clone(), h.get("Position").clone(), h.get("Normal").clone(), h.get("Material").clone()])), ("n", Js::Num(4.0))]),
                    }));
                }
                "FindPartsInRegion3" | "FindPartsInRegion3WithIgnoreList" | "FindPartsInRegion3WithWhiteList" => {
                    let region = a0;
                    if !matches!(region, Js::Arr(_)) || !matches!(region.at(0), Js::Arr(_)) {
                        return Err(format!("Workspace:{name}(): Unable to cast value to Region3"));
                    }
                    let lo = region.at(0).numbers().unwrap_or_default();
                    let hi = region.at(1).numbers().unwrap_or_default();
                    let g = |v: &Vec<f64>, i: usize| v.get(i).copied().unwrap_or(f64::NAN);
                    let area = Box3 {
                        center: [(g(&lo, 0) + g(&hi, 0)) / 2.0, (g(&lo, 1) + g(&hi, 1)) / 2.0, (g(&lo, 2) + g(&hi, 2)) / 2.0],
                        half: (0..lo.len()).map(|i| (g(&hi, i) - g(&lo, i)).abs() / 2.0).collect(),
                        axes: [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]],
                    };
                    let list: Vec<Js> = if name == "FindPartsInRegion3" { vec![arg(args, 1).clone()] } else { arg(args, 1).as_arr().map(|a| a.to_vec()).unwrap_or_default() };
                    let max = { let x = arg(args, 2).to_number(); if x == 0.0 || x.is_nan() { 20.0 } else { x } };
                    let parts = self.query_parts(m, &filter(&list, name.ends_with("WhiteList")));
                    let found: Vec<Js> = parts.into_iter().filter(|&p| box_of(m, p).is_some_and(|b| boxes_overlap(&b, &area, 0.0))).take(js_slice_count(max)).map(ref_of).collect();
                    return Ok(Done(Js::arr(found)));
                }
                "GetPartBoundsInBox" => {
                    let (Some(cf), Some(size)) = (a0.numbers(), arg(args, 1).numbers()) else {
                        return Err("Workspace:GetPartBoundsInBox(): expects a CFrame and a size".into());
                    };
                    let g = |v: &Vec<f64>, i: usize| v.get(i).copied().unwrap_or(f64::NAN);
                    let area = Box3 {
                        center: [g(&cf, 0), g(&cf, 1), g(&cf, 2)],
                        half: size.iter().map(|v| v / 2.0).collect(),
                        axes: [[g(&cf, 3), g(&cf, 6), g(&cf, 9)], [g(&cf, 4), g(&cf, 7), g(&cf, 10)], [g(&cf, 5), g(&cf, 8), g(&cf, 11)]],
                    };
                    let parts = self.query_parts(m, arg(args, 2));
                    return Ok(Done(Js::arr(parts.into_iter().filter(|&p| box_of(m, p).is_some_and(|b| boxes_overlap(&b, &area, 0.0))).map(ref_of).collect())));
                }
                "BulkMoveTo" => {
                    if let (Js::Arr(parts), Js::Arr(frames)) = (a0, arg(args, 1)) {
                        for (i, p) in parts.iter().enumerate() {
                            if let (Some(p), Js::Arr(_)) = (p.as_node(), frames.get(i).unwrap_or(&Js::Undef)) {
                                self.set(m, p, "CFrame", value_of(&frames[i]));
                            }
                        }
                    }
                    return Ok(Done(Js::Null));
                }
                _ => {}
            }
        }
        if is_part_class(class) || self.api.is_a(class, "BasePart") {
            match name {
                "GetTouchingParts" => {
                    let Some(own) = box_of(m, n) else { return Ok(Done(Js::arr(vec![]))) };
                    let parts = self.query_parts(m, &Js::Null);
                    return Ok(Done(Js::arr(parts.into_iter().filter(|&p| p != n && box_of(m, p).is_some_and(|b| boxes_overlap(&b, &own, 0.0))).map(ref_of).collect())));
                }
                "GetConnectedParts" => return Ok(Done(Js::arr(self.assembly(m, n, a0.truthy()).into_iter().map(ref_of).collect()))),
                "GetRootPart" => return Ok(Done(ref_of(n))),
                "CanCollideWith" => {
                    let other = a0.as_node().map(|o| self.get_v(m, o, "CanCollide"));
                    return Ok(Done(Js::Bool(self.get_v(m, n, "CanCollide") != Js::Bool(false) && other != Some(Js::Bool(false)))));
                }
                "GetVelocityAtPosition" => {
                    let v = self.get_v(m, n, "Velocity");
                    return Ok(Done(json::obj([("$v3", if v.is_nullish() { Js::nums(&[0., 0., 0.]) } else { v })])));
                }
                "GetNetworkOwnershipAuto" => return Ok(Done(Js::Bool(self.st(n).map_or(true, |s| s.net_owner.is_none())))),
                _ => {}
            }
        }
        if class == "TextChatService" {
            match name {
                "CanUserChatAsync" | "CanUsersChatAsync" => return Ok(Done(Js::Bool(true))),
                "CanUsersDirectChatAsync" => return Ok(Done(if matches!(arg(args, 1), Js::Arr(_)) { arg(args, 1).clone() } else { Js::arr(vec![]) })),
                _ => {}
            }
        }
        if class == "TextChannel" && name == "AddUserAsync" {
            let user_id = a0.to_number();
            let existing = m.children(n).find(|&c| m.class_name(c) == "TextSource" && self.get_v(m, c, "UserIdReplicated").to_number() == user_id);
            let source = match existing {
                Some(s) => s,
                None => {
                    let player = m.service("Players").and_then(|ps| m.children(ps).find(|&p| m.class_name(p) == "Player" && self.get_v(m, p, "UserId").to_number() == user_id));
                    let s = self.new_instance(m, "TextSource");
                    let name = match player {
                        Some(p) => self.name_js(m, p),
                        None => Js::from(crate::json::number_to_string(user_id)),
                    };
                    m.put(s, sym("Name"), value_of(&name));
                    m.put(s, sym("UserIdReplicated"), Value::Number(user_id));
                    m.put(s, sym("CanSend"), Value::Bool(true));
                    self.set_parent(m, s, Some(n))?;
                    s
                }
            };
            return Ok(Done(json::obj([("$tuple", Js::arr(vec![ref_of(source), Js::Bool(true)])), ("n", Js::Num(2.0))])));
        }
        if class == "DataModel" || n == NodeId::ROOT {
            if name == "IsLoaded" {
                return Ok(Done(Js::Bool(true)));
            }
            if name == "GetMessage" {
                return Ok(Done(Js::str("")));
            }
        }
        Ok(No)
    }

    /// `#humanoidCall(h, name, args)`.
    fn humanoid_call(&mut self, m: &mut DataModel, h: NodeId, name: &str, args: &[Js]) -> R<Called> {
        let character = m.parent(h);
        let a0 = arg(args, 0);
        let is_accessory = |r: &Runtime, m: &DataModel, c: NodeId| {
            let k = m.class_name(c);
            k == "Accessory" || k == "Hat" || r.api.is_a(&k, "Accoutrement")
        };
        match name {
            "GetAccessories" => Ok(Done(Js::arr(character.map(|c| m.children(c).filter(|&x| is_accessory(self, m, x)).map(ref_of).collect()).unwrap_or_default()))),
            "AddAccessory" => {
                self.add_accessory(m, character, a0)?;
                Ok(Done(Js::Null))
            }
            "RemoveAccessories" => {
                if let Some(c) = character {
                    for x in m.child_list(c) {
                        if is_accessory(self, m, x) {
                            self.destroy(m, x);
                        }
                    }
                }
                Ok(Done(Js::Null))
            }
            "GetAppliedDescription" => {
                let d = match self.st(h).and_then(|s| s.description) {
                    Some(d) => self.clone_node(m, d),
                    None => self.describe(m, character),
                };
                Ok(Done(ref_of(d)))
            }
            "ApplyDescription" | "ApplyDescriptionAsync" | "ApplyDescriptionReset" | "ApplyDescriptionResetAsync" => {
                if !self.description_ready(m, a0) {
                    return Ok(Done(wait_marker()));
                }
                self.apply_description(m, h, a0, name.contains("Reset"))?;
                Ok(Done(Js::Null))
            }
            "MoveTo" => {
                self.humanoid_move_to(m, h, a0, arg(args, 1))?;
                Ok(Done(Js::Null))
            }
            "Move" => Ok(Done(Js::Null)),
            "ChangeState" => {
                let state = match a0 {
                    Js::Num(x) => *x,
                    other => self.api.enum_value("HumanoidStateType", other)?.to_number(),
                };
                let old = self.st(h).and_then(|s| s.state).unwrap_or(8.0);
                if self.st(h).and_then(|s| s.disabled_states.as_ref()).is_some_and(|d| d.iter().any(|x| same_value_zero(*x, state))) {
                    return Ok(Done(Js::Null));
                }
                self.state(h).state = Some(state);
                if state == 15.0 {
                    self.set(m, h, "Health_XML", Value::Number(0.0));
                }
                if old != state {
                    let args = vec![enum_out(&self.api, "HumanoidStateType", old), enum_out(&self.api, "HumanoidStateType", state)];
                    self.emit(m, h, "StateChanged", args);
                }
                Ok(Done(Js::Null))
            }
            "GetState" => {
                let health = self.get_v(m, h, "Health_XML");
                let dead = (if health.is_nullish() { 100.0 } else { health.to_number() }) <= 0.0;
                let state = if dead { 15.0 } else { self.st(h).and_then(|s| s.state).unwrap_or(8.0) };
                Ok(Done(enum_out(&self.api, "HumanoidStateType", state)))
            }
            "SetStateEnabled" => {
                let state = match a0 {
                    Js::Num(x) => *x,
                    other => self.api.enum_value("HumanoidStateType", other)?.to_number(),
                };
                let on = arg(args, 1).truthy();
                let list = self.state(h).disabled_states.get_or_insert_with(Vec::new);
                if on {
                    list.retain(|x| !same_value_zero(*x, state));
                } else if !list.iter().any(|x| same_value_zero(*x, state)) {
                    list.push(state);
                }
                Ok(Done(Js::Null))
            }
            "GetStateEnabled" => {
                let state = match a0 {
                    Js::Num(x) => *x,
                    other => self.api.enum_value("HumanoidStateType", other)?.to_number(),
                };
                Ok(Done(Js::Bool(!self.st(h).and_then(|s| s.disabled_states.as_ref()).is_some_and(|d| d.iter().any(|x| same_value_zero(*x, state))))))
            }
            "EquipTool" => {
                if let (Some(t), Some(c)) = (a0.as_node(), character) {
                    self.set_parent(m, t, Some(c))?;
                }
                Ok(Done(Js::Null))
            }
            "UnequipTools" => {
                let backpack = self.player_of(m, character).and_then(|p| m.children(p).find(|&c| m.class_name(c) == "Backpack"));
                if let Some(c) = character {
                    for x in m.child_list(c) {
                        let k = m.class_name(x);
                        if (k == "Tool" || k == "HopperBin") && backpack.is_some() {
                            self.set_parent(m, x, backpack)?;
                        }
                    }
                }
                Ok(Done(Js::Null))
            }
            "GetMoveVelocity" => Ok(Done(json::obj([("$v3", Js::nums(&[0., 0., 0.]))]))),
            "PlayEmote" => Ok(Done(Js::Bool(false))),
            _ => Ok(No),
        }
    }

    /// `#playerOf(character)`.
    pub(crate) fn player_of(&self, m: &DataModel, character: Option<NodeId>) -> Option<NodeId> {
        let c = character?;
        let players = m.service("Players")?;
        m.children(players).find(|&p| m.class_name(p) == "Player" && m.get(p, sym("Character")) == Some(Value::Ref(c)))
    }

    /// Humanoid:MoveTo().
    fn humanoid_move_to(&mut self, m: &mut DataModel, h: NodeId, target: &Js, part: &Js) -> R<()> {
        let Js::Arr(_) = target else { return Err("Humanoid:MoveTo(): expects a Vector3".into()) };
        let mut target_v: Vec<Js> = target.as_arr().unwrap().to_vec();
        if let Some(p) = part.as_node() {
            if let Some(cf) = m.get(p, sym("CFrame")).as_ref().and_then(array_numbers).filter(|_| is_array(&m.get(p, sym("CFrame")).unwrap())) {
                target_v = cf.iter().take(3).map(|&x| Js::Num(x)).collect();
            }
        }
        let target_js = Js::arr(target_v.clone());
        m.put(h, sym("WalkToPoint"), value_of(&target_js));
        m.put(h, sym("WalkToPart"), match part.as_node() {
            Some(p) => Value::Ref(p),
            None => Value::Nil,
        });
        let token = self.st(h).map(|s| s.move_token).unwrap_or(0.0) + 1.0;
        self.state(h).move_token = token;
        let character = m.parent(h);
        let root = character.and_then(|c| m.children(c).find(|&x| m.name(x).is("HumanoidRootPart")).or_else(|| m.children(c).find(|&x| m.name(x).is("Torso"))));
        let start = root.and_then(|r| m.get(r, sym("CFrame"))).filter(is_array).as_ref().and_then(array_numbers);
        let ws = self.get_v(m, h, "WalkSpeed");
        let speed = if ws.is_nullish() { 16.0 } else { ws.to_number() };
        let t = |i: usize| target_v.get(i).map(Js::to_number).unwrap_or(f64::NAN);
        let (Some(start), true) = (start.clone(), speed > 0.0) else {
            self.timers.push((self.clock + 8000.0, Timer::MoveToFinish { humanoid: h, token, reached: false }));
            return Ok(());
        };
        let g = |i: usize| start.get(i).copied().unwrap_or(f64::NAN);
        let distance = rbx_net::js::hypot(&[t(0) - g(0), t(2) - g(2)]);
        if self.player_of(m, character).is_some() {
            let seconds = distance / speed;
            self.timers.push((self.clock + rbx_net::js::min(8.0, seconds) * 1000.0, Timer::MoveToFinish { humanoid: h, token, reached: seconds < 8.0 }));
            return Ok(());
        }
        let begin = self.clock;
        self.move_to_tick(m, h, token, [t(0), t(1), t(2)], character.unwrap(), root.unwrap(), begin, speed);
        Ok(())
    }

    /// One step of an NPC's walk (`tick` in #humanoidMoveTo).
    pub(crate) fn move_to_tick(&mut self, m: &mut DataModel, h: NodeId, token: f64, target: [f64; 3], character: NodeId, root: NodeId, begin: f64, speed: f64) {
        let health = self.get_v(m, h, "Health_XML");
        if self.st(h).map(|s| s.move_token) != Some(token) || m.is_destroyed(h) || m.parent(character).is_none() || (if health.is_nullish() { 100.0 } else { health.to_number() }) <= 0.0 {
            return;
        }
        let Some(now) = cframe_of(m, root) else { return };
        let (dx, dz) = (target[0] - now[0], target[2] - now[2]);
        let remaining = rbx_net::js::hypot(&[dx, dz]);
        if remaining < 0.1 {
            self.move_to_finish(m, h, token, true);
            return;
        }
        if self.clock - begin >= 8000.0 {
            self.move_to_finish(m, h, token, false);
            return;
        }
        let ws = self.get_v(m, h, "WalkSpeed");
        let ws = if ws.is_nullish() { speed } else { ws.to_number() };
        let step = rbx_net::js::min(remaining, ws * 0.2);
        let (ux, uz) = (dx / remaining, dz / remaining);
        let next = [now[0] + ux * step, now[1], now[2] + uz * step, -uz, 0.0, -ux, 0.0, 1.0, 0.0, ux, 0.0, -uz];
        self.move_by(m, character, &cf_multiply(&next, &cf_inverse(&now)));
        self.timers.push((self.clock + 200.0, Timer::MoveToTick { humanoid: h, token, target, character, root, begin, speed }));
    }

    pub(crate) fn move_to_finish(&mut self, m: &mut DataModel, h: NodeId, token: f64, reached: bool) {
        if self.st(h).map(|s| s.move_token) == Some(token) && !m.is_destroyed(h) {
            self.emit(m, h, "MoveToFinished", vec![Js::Bool(reached)]);
        }
    }

    /// `#sit(seat, humanoid)`: a SeatWeld, Occupant, Humanoid.Sit and Seated.
    pub(crate) fn sit_now(&mut self, m: &mut DataModel, seat: NodeId, humanoid: &Js) -> R<()> {
        self.sit_with(m, seat, humanoid, false).map(|_| ())
    }

    /// `#sit(seat, humanoid, laterOccupant)`: true when it sat (Occupant left
    /// for the caller to set later when `later_occupant`).
    pub(crate) fn sit_with(&mut self, m: &mut DataModel, seat: NodeId, humanoid: &Js, later_occupant: bool) -> R<bool> {
        let Some(h) = humanoid.as_node().filter(|&h| m.class_name(h) == "Humanoid") else {
            return Err("Seat:Sit(): expects a Humanoid".into());
        };
        let character = m.parent(h);
        let root = character.and_then(|c| m.children(c).find(|&x| m.name(x).is("HumanoidRootPart")).or_else(|| m.children(c).find(|&x| m.name(x).is("Torso"))));
        let seat_frame = cframe_of(m, seat).filter(|_| m.get(seat, sym("CFrame")).as_ref().is_some_and(is_array));
        let (Some(root), Some(seat_frame)) = (root, seat_frame) else { return Ok(false) };
        // Sitting in this seat already: nothing to do.
        if self.st(h).and_then(|s| s.seat_part) == Some(seat) {
            return Ok(false);
        }
        // Taken: someone in the game sits in it (their Occupant may still be to come, NEW_SEAT_MS).
        let occupied = self.seated.iter().any(|&o| o != h && self.st(o).and_then(|s| s.seat_part) == Some(seat) && in_tree(m, o));
        if occupied {
            return Ok(false);
        }
        // A ghost: an Occupant or SeatWeld left by nobody who sits here now. It made the seat look taken for good
        // (GOATED's autoseat then seated nobody), so it is cleared.
        if m.get(seat, sym("Occupant")).is_some_and(|v| v.as_ref().is_some()) {
            self.set(m, seat, "Occupant", Value::Nil);
        }
        let ghosts: Vec<NodeId> = m.children(seat).filter(|&c| m.class_name(c) == "Weld" && m.name(c).is("SeatWeld")).collect();
        for w in ghosts {
            if !m.is_destroyed(w) {
                self.destroy(m, w);
            }
        }
        // Sitting in another seat: stands up from it first (else that seat kept this SeatWeld and Occupant).
        if self.st(h).and_then(|s| s.seat_part).is_some() {
            self.unsit(m, h);
        }
        let size = size_of(m, seat).unwrap_or_else(|| vec![2.0, 1.0, 2.0]);
        let height = size.get(1).copied().unwrap_or(f64::NAN);
        // The SeatWeld goes to the clients too (`#sit`): it holds the character in the seat on its own client.
        let weld = self.new_instance(m, "Weld");
        m.put(weld, sym("Name"), Value::str("SeatWeld"));
        m.put(weld, sym("Part0"), Value::Ref(seat));
        m.put(weld, sym("Part1"), Value::Ref(root));
        m.put(weld, sym("C0"), Value::cframe([0., height / 2.0, 0., 1., 0., 0., 0., 1., 0., 0., 0., 1.]));
        m.put(weld, sym("C1"), Value::cframe([0., -1.5, 0., 1., 0., 0., 0., 1., 0., 0., 0., 1.]));
        if let Some(root_frame) = cframe_of(m, root) {
            let to = cf_multiply(&seat_frame, &[0., height / 2.0 + 1.5, 0., 1., 0., 0., 0., 1., 0., 0., 0., 1.]);
            self.move_by(m, character.unwrap(), &cf_multiply(&to, &cf_inverse(&root_frame)));
        }
        self.set_parent(m, weld, Some(seat))?;
        if !later_occupant {
            self.set(m, seat, "Occupant", Value::Ref(h));
        }
        self.set(m, h, "Sit", Value::Bool(true));
        let clock = self.clock;
        let s = self.state(h);
        s.seat_part = Some(seat);
        s.seat_weld = Some(weld);
        s.sat_at = Some(clock);
        if !self.seated.contains(&h) {
            self.seated.push(h);
        }
        self.emit(m, h, "Seated", vec![Js::Bool(true), Js::Node(seat)]);
        Ok(true)
    }

    /// A character touched a seat (touch.mjs): it sits, as Roblox seats do.
    pub fn sit(&mut self, m: &mut DataModel, seat: NodeId, humanoid: NodeId) {
        let health = self.get_v(m, humanoid, "Health_XML");
        if self.st(humanoid).and_then(|s| s.seat_part).is_some() || m.get(seat, sym("Disabled")) == Some(Value::Bool(true)) || (if health.is_nullish() { 100.0 } else { health.to_number() }) <= 0.0 {
            return;
        }
        if self.clock - self.st(humanoid).and_then(|s| s.left_seat_at).unwrap_or(0.0) < 3000.0 {
            return;
        }
        let _ = self.sit_now(m, seat, &Js::Node(humanoid));
    }

    /// The humanoid leaves its seat.
    pub fn unsit(&mut self, m: &mut DataModel, humanoid: NodeId) {
        let Some(seat) = self.st(humanoid).and_then(|s| s.seat_part) else { return };
        self.seated.retain(|&h| h != humanoid);
        let clock = self.clock;
        let s = self.state(humanoid);
        s.seat_part = None;
        s.left_seat_at = Some(clock);
        let weld = s.seat_weld.take();
        if let Some(w) = weld {
            if !m.is_destroyed(w) {
                self.destroy(m, w);
            }
        }
        if m.get(seat, sym("Occupant")) == Some(Value::Ref(humanoid)) {
            self.set(m, seat, "Occupant", Value::Nil);
        }
        if !in_tree(m, humanoid) {
            return;
        }
        if m.get(humanoid, sym("Sit")) != Some(Value::Bool(false)) {
            self.set(m, humanoid, "Sit", Value::Bool(false));
        }
        self.emit(m, humanoid, "Seated", vec![Js::Bool(false), Js::Null]);
    }

    /// Puts an accessory on a character (`#addAccessory`).
    pub(crate) fn add_accessory(&mut self, m: &mut DataModel, character: Option<NodeId>, accessory: &Js) -> R<()> {
        self.add_accessory_adjusted(m, character, accessory, None)
    }

    /// `#addAccessory(character, accessory, adjust)`: with a user's accessory adjustment.
    pub(crate) fn add_accessory_adjusted(&mut self, m: &mut DataModel, character: Option<NodeId>, accessory: &Js, adjust: Option<Adjust>) -> R<()> {
        let (Some(character), Some(acc)) = (character, accessory.as_node()) else { return Ok(()) };
        let handle = m.children(acc).find(|&c| m.name(c).is("Handle"));
        // The scale first, before the accessory is in the world.
        if let (Some(h), Some(s)) = (handle, adjust.and_then(|a| a.scale)) {
            if s.iter().any(|&v| v != 1.0) && s.iter().all(|&v| v > 0.0) {
                scale_accessory(m, h, s);
            }
        }
        if m.parent(acc) != Some(character) {
            self.set_parent(m, acc, Some(character))?;
        }
        let Some(handle) = handle else { return Ok(()) };
        let attachment = m.children(handle).find(|&c| m.class_name(c) == "Attachment");
        let mut found: Option<(NodeId, [f64; 12], [f64; 12])> = None;
        if let Some(att) = attachment {
            let att_name = m.name(att);
            for p in m.children(character) {
                let matched = m.children(p).find(|&c| m.class_name(c) == "Attachment" && m.name(c) == att_name);
                if let (Some(mt), Some(_)) = (matched, cframe_of(m, p)) {
                    found = Some((p, cframe_of(m, att).unwrap_or(IDENTITY), cframe_of(m, mt).unwrap_or(IDENTITY)));
                    break;
                }
            }
        }
        let (part, c0, mut c1) = match found {
            Some(f) => f,
            None => {
                let Some(head) = m.children(character).find(|&c| m.name(c).is("Head")) else { return Ok(()) };
                if cframe_of(m, head).is_none() {
                    return Ok(());
                }
                let head_size = size_of(m, head).unwrap_or_else(|| vec![2.0, 1.0, 1.0]);
                let c0 = m.get(acc, sym("AttachmentPoint")).as_ref().and_then(array_numbers).and_then(|v| cf_of(&v)).unwrap_or(IDENTITY);
                (head, c0, [0., head_size.get(1).copied().unwrap_or(f64::NAN) / 2.0, 0., 1., 0., 0., 0., 1., 0., 0., 0., 1.])
            }
        };
        // The adjustment's offset and turn, in the character attachment's space.
        if let Some(a) = adjust.filter(|a| a.position.is_some() || a.rotation.is_some()) {
            c1 = cf_multiply(&c1, &cframe_from_degrees(a.position.unwrap_or([0.0; 3]), a.rotation.unwrap_or([0.0; 3])));
        }
        let weld = self.new_instance(m, "Weld");
        m.put(weld, sym("Name"), Value::str("AccessoryWeld"));
        m.put(weld, sym("Part0"), Value::Ref(handle));
        m.put(weld, sym("Part1"), Value::Ref(part));
        m.put(weld, sym("C0"), Value::cframe(c0));
        m.put(weld, sym("C1"), Value::cframe(c1));
        let part_frame = cframe_of(m, part).unwrap();
        self.set(m, handle, "CFrame", Value::cframe(cf_multiply(&cf_multiply(&part_frame, &c1), &cf_inverse(&c0))));
        self.set_parent(m, weld, Some(handle))?;
        Ok(())
    }

    /// `#descriptionReady(description)`: every item the description lists is
    /// in the asset store or couldn't be downloaded (false: some are on their way).
    pub(crate) fn description_ready(&mut self, m: &mut DataModel, description: &Js) -> bool {
        let Some(d) = description.as_node().filter(|&d| m.class_name(d) == "HumanoidDescription") else { return true };
        let mut ids: Vec<f64> = Vec::new();
        let mut add = |x: f64| {
            if x > 0.0 && !ids.iter().any(|y| same_value_zero(*y, x)) {
                ids.push(x);
            }
        };
        for p in ["Shirt", "Pants", "GraphicTShirt", "Face", "Head"].iter().chain(BODY_PART_OF.iter().map(|(p, _)| p)).chain(ACCESSORY_PROPS.iter()) {
            let v = self.get_v(m, d, p);
            let text = if v.is_nullish() { String::new() } else { v.to_js_string() };
            for part in text.split(',') {
                add(Js::str(part).to_number());
            }
        }
        let blob = self.get_v(m, d, "AccessoryBlob");
        let text = if blob.truthy() { blob.to_js_string() } else { "[]".into() };
        if let Ok(list) = json::parse(&text) {
            for a in iterable_of(&list) {
                add(a.get("AssetId").to_number());
            }
        }
        let mut ready = true;
        for id in ids {
            if self.asset_template(m, id).is_none() && matches!(self.need("asset", &crate::json::number_to_string(id)), Fetch::Pending) {
                ready = false;
            }
        }
        ready
    }

    pub(crate) fn outfit_of(&self, user_id: f64) -> Option<Js> {
        self.outfits.as_ref()?.iter().find(|(k, _)| same_value_zero(*k, user_id)).map(|(_, v)| v.clone())
    }

    /// `#outfitDescription(outfit)`.
    pub(crate) fn outfit_description(&mut self, m: &mut DataModel, outfit: &Js) -> NodeId {
        let d = self.new_instance(m, "HumanoidDescription");
        for limb in LIMBS {
            if let Js::Arr(c) = outfit.get("colors").get(&limb_key(limb)) {
                let v: Vec<f64> = c.iter().map(|x| x.to_number() / 255.0).collect();
                m.put(d, sym(&format!("{limb}Color")), value_of(&Js::nums(&v)));
            }
        }
        let mut lists: Vec<(&'static str, Vec<Js>)> = Vec::new();
        let mut layered: Vec<Js> = Vec::new();
        for asset in outfit.get("assets").as_arr().unwrap_or(&[]) {
            let Some((_, Some(p))) = asset_type(asset.get("assetTypeId").to_number()) else { continue };
            if let Some(ty) = p.strip_prefix("layered:") {
                layered.push(json::obj([("AssetId", asset.get("id").clone()), ("AccessoryType", Js::str(ty)), ("Order", Js::Num(layered.len() as f64)), ("Puffiness", Js::Num(1.0))]));
            } else if ACCESSORY_PROPS.contains(&p) {
                match lists.iter_mut().find(|(k, _)| *k == p) {
                    Some(e) => e.1.push(asset.get("id").clone()),
                    None => lists.push((p, vec![asset.get("id").clone()])),
                }
                // Adjusted in the avatar editor: in AccessoryBlob too, with the adjustment.
                if let Some(a) = accessory_adjustment(asset.get("meta")) {
                    let xyz = |v: Option<[f64; 3]>| v.map(|v| json::obj([("X", Js::Num(v[0])), ("Y", Js::Num(v[1])), ("Z", Js::Num(v[2]))])).unwrap_or(Js::Null);
                    layered.push(json::obj([
                        ("AssetId", asset.get("id").clone()),
                        ("AccessoryType", Js::str(accessory_type_of(p))),
                        ("IsLayered", Js::Bool(false)),
                        ("Order", Js::Num(layered.len() as f64)),
                        ("Position", xyz(a.position)),
                        ("Rotation", xyz(a.rotation)),
                        ("Scale", xyz(a.scale)),
                    ]));
                }
            } else {
                m.put(d, sym(p), value_of(asset.get("id")));
            }
        }
        for (p, ids) in lists {
            m.put(d, sym(p), Value::str(&ids.iter().map(Js::to_js_string).collect::<Vec<_>>().join(",")));
        }
        if !layered.is_empty() {
            m.put(d, sym("AccessoryBlob"), Value::str(&Js::arr(layered).to_json()));
        }
        d
    }

    /// `#wearsOutfit(character, userId)`.
    pub(crate) fn wears_outfit(&mut self, m: &mut DataModel, character: Option<NodeId>, user_id: f64) {
        let outfit = self.outfit_of(user_id);
        let humanoid = character.and_then(|c| m.children(c).find(|&x| m.class_name(x) == "Humanoid"));
        if let (Some(o), Some(h)) = (outfit, humanoid) {
            let d = self.outfit_description(m, &o);
            self.state(h).description = Some(d);
        }
    }

    /// `#appearanceInfo(userId, player)`.
    fn appearance_info(&mut self, m: &mut DataModel, user_id: f64, player: Option<NodeId>) -> Js {
        let outfit = self.outfit_of(user_id);
        let mut colors: Obj = outfit.as_ref().and_then(|o| o.get("colors").as_obj().cloned()).unwrap_or_default();
        if outfit.is_none() {
            let character = player.and_then(|p| m.get(p, sym("Character"))).and_then(|v| v.as_ref());
            for limb in LIMBS {
                let part = character.and_then(|c| m.children(c).find(|&x| m.name(x).is(&limb_part(limb))));
                if let Some(c) = part.and_then(|p| m.get(p, sym("Color3uint8"))).as_ref().and_then(array_numbers) {
                    let v: Vec<f64> = if c.iter().all(|&x| x <= 1.0) { c.iter().map(|x| x * 255.0).collect() } else { c };
                    colors.set(&limb_key(limb), Js::nums(&v));
                }
            }
        }
        let mut body = Obj::new();
        for limb in LIMBS {
            let c = colors.get(&limb_key(limb)).cloned().unwrap_or(Js::Undef);
            let id = match &c {
                Js::Arr(a) => {
                    let rgb: Vec<f64> = a.iter().map(|x| x.to_number() / 255.0).collect();
                    self.brick_color_of_rgb(&rgb)
                }
                _ => 194.0,
            };
            body.set(&format!("{}ColorId", limb_key(limb)), Js::Num(id));
        }
        let assets: Vec<Js> = outfit
            .as_ref()
            .and_then(|o| o.get("assets").as_arr().map(|a| a.to_vec()))
            .unwrap_or_default()
            .iter()
            .map(|a| {
                let tid = a.get("assetTypeId").clone();
                let tname = asset_type(tid.to_number()).map(|t| t.0).unwrap_or("Unknown");
                json::obj([("id", a.get("id").clone()), ("name", a.get("name").clone()), ("assetType", json::obj([("id", tid), ("name", Js::str(tname))])), ("currentVersionId", Js::Num(0.0))])
            })
            .collect();
        json::obj([
            ("assets", Js::arr(assets)),
            ("bodyColors", Js::object(body)),
            ("scales", json::obj([("height", Js::Num(1.0)), ("width", Js::Num(1.0)), ("depth", Js::Num(1.0)), ("head", Js::Num(1.0)), ("proportion", Js::Num(0.0)), ("bodyType", Js::Num(0.0))])),
            ("playerAvatarType", Js::str("R6")),
            ("defaultShirtApplied", Js::Bool(false)),
            ("defaultPantsApplied", Js::Bool(false)),
            ("emotes", Js::arr(vec![])),
        ])
    }

    /// `#describe(character)`: a HumanoidDescription of a character as it looks.
    pub(crate) fn describe(&mut self, m: &mut DataModel, character: Option<NodeId>) -> NodeId {
        let d = self.new_instance(m, "HumanoidDescription");
        let colors = character.and_then(|c| m.children(c).find(|&x| m.class_name(x) == "BodyColors"));
        for limb in LIMBS {
            if let Some(v) = colors.and_then(|c| m.get(c, sym(&format!("{limb}Color3")))).filter(is_array) {
                m.put(d, sym(&format!("{limb}Color")), v);
            }
        }
        if let Some(c) = character {
            let hats: Vec<String> = m
                .children(c)
                .filter(|&x| self.st(x).and_then(|s| s.asset_id).is_some_and(|a| a != 0.0 && !a.is_nan()) && self.api.is_a(&m.class_name(x), "Accoutrement"))
                .map(|x| crate::json::number_to_string(self.st(x).unwrap().asset_id.unwrap()))
                .collect();
            if !hats.is_empty() {
                m.put(d, sym("HatAccessory"), Value::str(&hats.join(",")));
            }
            for (cls, p) in [("Shirt", "Shirt"), ("Pants", "Pants"), ("ShirtGraphic", "GraphicTShirt")] {
                let item = m.children(c).find(|&x| m.class_name(x) == cls);
                if let Some(a) = item.and_then(|i| self.st(i)).and_then(|s| s.asset_id).filter(|a| *a != 0.0 && !a.is_nan()) {
                    m.put(d, sym(p), Value::Number(a));
                }
            }
        }
        d
    }

    /// `#applyBody`: ApplyDescription's head (a classic or dynamic head in its
    /// R6 form, a SpecialMesh and Vector3Values with the head's attachment
    /// positions; 0 is the classic head) and R6 body part meshes (the item's
    /// R6 folder of CharacterMesh), as a player's own avatar is dressed.
    /// Accessories already on the head follow its attachments.
    fn apply_body(&mut self, m: &mut DataModel, character: NodeId, desc: NodeId, applied: NodeId, reset: bool) -> R<()> {
        let num = |r: &Runtime, m: &DataModel, n: NodeId, p: &str| {
            let v = r.get_v(m, n, p);
            if v.is_nullish() { 0.0 } else { v.to_number() }
        };
        let head = m.children(character).find(|&c| m.name(c).is("Head"));
        let head_id = num(self, m, desc, "Head");
        let head_id = if head_id.is_nan() { 0.0 } else { head_id };
        if let Some(head) = head.filter(|_| reset || !same_value_zero(head_id, num(self, m, applied, "Head"))) {
            let roots = if head_id != 0.0 { self.asset_template(m, head_id) } else { Some(Vec::new()) };
            match roots {
                None => self.log(&format!("[luau] ApplyDescription: head {} is not in the asset store", crate::json::number_to_string(head_id))),
                Some(roots) => {
                    let before: Vec<(String, [f64; 12])> = m
                        .children(head)
                        .filter(|&c| m.class_name(c) == "Attachment")
                        .map(|a| (m.name(a).to_string_lossy().into_owned(), cframe_of(m, a).unwrap_or(IDENTITY)))
                        .collect();
                    for old in m.child_list(head) {
                        if m.class_name(old) == "SpecialMesh" {
                            self.destroy(m, old);
                        }
                    }
                    let template = roots.iter().copied().find(|&n| m.class_name(n) == "SpecialMesh");
                    let next = match template {
                        Some(t) => self.clone_node(m, t),
                        None => {
                            let n = self.new_instance(m, "SpecialMesh");
                            m.put(n, sym("MeshType"), Value::Number(0.0));
                            m.put(n, sym("Scale"), Value::Vector3([1.25, 1.25, 1.25]));
                            n
                        }
                    };
                    m.put(next, sym("Name"), Value::str("Mesh"));
                    self.set_parent(m, next, Some(head))?;
                    let mut positions: Vec<(String, [f64; 3])> = R6_HEAD_ATTACHMENTS.iter().map(|(k, v)| (k.to_string(), *v)).collect();
                    for &v in roots.iter().filter(|&&v| m.class_name(v) == "Vector3Value") {
                        if let Some(Value::Vector3(p)) = m.get(v, sym("Value")) {
                            let name = m.name(v).to_string_lossy().into_owned();
                            match positions.iter_mut().find(|(k, _)| *k == name) {
                                Some(e) => e.1 = p,
                                None => positions.push((name, p)),
                            }
                        }
                    }
                    for a in m.child_list(head) {
                        if m.class_name(a) != "Attachment" {
                            continue;
                        }
                        let name = m.name(a).to_string_lossy().into_owned();
                        let Some((_, p)) = positions.iter().find(|(k, _)| *k == name) else { continue };
                        let mut cf = cframe_of(m, a).unwrap_or(IDENTITY);
                        cf[..3].copy_from_slice(p);
                        self.set(m, a, "CFrame", Value::cframe(cf));
                    }
                    // A dynamic head has its face in the mesh (or as face accessories).
                    let dynamic = self.asset_entry(&crate::json::number_to_string(head_id)).is_some_and(|e| e.get("assetTypeId").to_number() == 79.0);
                    if let Some(face) = m.children(head).find(|&c| m.class_name(c) == "Decal" && m.name(c).is("face")) {
                        self.set(m, face, "Transparency", Value::Number(if dynamic { 1.0 } else { 0.0 }));
                    }
                    // Accessories on the head keep their place relative to the attachment they're on.
                    let head_frame = cframe_of(m, head);
                    for acc in m.child_list(character) {
                        let Some(handle) = m.children(acc).find(|&c| m.name(c).is("Handle")) else { continue };
                        let weld = m.children(handle).find(|&c| m.class_name(c) == "Weld" && m.name(c).is("AccessoryWeld") && m.get(c, sym("Part1")) == Some(Value::Ref(head)));
                        let own = m.children(handle).find(|&c| m.class_name(c) == "Attachment").map(|a| m.name(a).to_string_lossy().into_owned());
                        let (Some(weld), Some(own)) = (weld, own) else { continue };
                        let Some(now) = m.children(head).find(|&c| m.class_name(c) == "Attachment" && m.name(c).is(&own)).and_then(|a| cframe_of(m, a)) else { continue };
                        let Some((_, old)) = before.iter().find(|(k, _)| *k == own) else { continue };
                        let c1_old = match m.get(weld, sym("C1")) {
                            Some(Value::CFrame(c)) => *c,
                            _ => IDENTITY,
                        };
                        let c1 = cf_multiply(&now, &cf_multiply(&cf_inverse(old), &c1_old));
                        self.set(m, weld, "C1", Value::cframe(c1));
                        if let Some(hf) = head_frame {
                            let c0 = match m.get(weld, sym("C0")) {
                                Some(Value::CFrame(c)) => *c,
                                _ => IDENTITY,
                            };
                            self.set(m, handle, "CFrame", Value::cframe(cf_multiply(&cf_multiply(&hf, &c1), &cf_inverse(&c0))));
                        }
                    }
                }
            }
        }
        for (prop, body_part) in BODY_PART_OF {
            let id = num(self, m, desc, prop);
            let id = if id.is_nan() { 0.0 } else { id };
            if same_value_zero(id, num(self, m, applied, prop)) && !reset {
                continue;
            }
            let roots = if id != 0.0 { self.asset_template(m, id) } else { Some(Vec::new()) };
            let Some(roots) = roots else {
                self.log(&format!("[luau] ApplyDescription: {prop} {} is not in the asset store", crate::json::number_to_string(id)));
                continue;
            };
            for old in m.child_list(character) {
                if m.class_name(old) == "CharacterMesh" && m.get(old, sym("BodyPart")).map_or(f64::NAN, |v| v.to_js_number()) == body_part {
                    self.destroy(m, old);
                }
            }
            let r6 = roots.iter().copied().find(|&n| m.class_name(n) == "Folder" && m.name(n).is("R6"));
            let source: Vec<NodeId> = match r6 {
                Some(f) => m.child_list(f),
                None => roots.clone(),
            };
            let meshes: Vec<NodeId> = source.into_iter().filter(|&n| m.class_name(n) == "CharacterMesh").collect();
            for mesh in meshes {
                let copy = self.clone_node(m, mesh);
                self.set_parent(m, copy, Some(character))?;
            }
        }
        Ok(())
    }

    /// Humanoid:ApplyDescription() (`#applyDescription`).
    pub(crate) fn apply_description(&mut self, m: &mut DataModel, humanoid: NodeId, description: &Js, reset: bool) -> R<()> {
        let Some(desc) = description.as_node().filter(|&d| m.class_name(d) == "HumanoidDescription") else {
            return Err("Humanoid:ApplyDescription(): expects a HumanoidDescription".into());
        };
        let Some(character) = m.parent(humanoid) else {
            return Err("Humanoid:ApplyDescription(): the Humanoid must be in a character model".into());
        };
        let applied = match self.st(humanoid).and_then(|s| s.description) {
            Some(d) => d,
            None => self.describe(m, Some(character)),
        };
        let copy = self.clone_node(m, desc);
        self.state(humanoid).description = Some(copy);
        // Body colours.
        if LIMBS.iter().any(|l| m.has(desc, sym(&format!("{l}Color")))) {
            let colors = match m.children(character).find(|&c| m.class_name(c) == "BodyColors") {
                Some(c) => c,
                None => {
                    let c = self.new_instance(m, "BodyColors");
                    m.put(c, sym("Name"), Value::str("Body Colors"));
                    self.set_parent(m, c, Some(character))?;
                    c
                }
            };
            for limb in LIMBS {
                let Some(value) = m.get(desc, sym(&format!("{limb}Color"))).filter(is_array) else { continue };
                self.set(m, colors, &format!("{limb}Color3"), value.clone());
                if let Some(part) = m.children(character).find(|&c| m.name(c).is(&limb_part(limb))) {
                    self.set(m, part, "Color3uint8", value);
                }
            }
        }
        // Clothing.
        for (p, cls) in [("Shirt", "Shirt"), ("Pants", "Pants"), ("GraphicTShirt", "ShirtGraphic")] {
            let num = |r: &Runtime, m: &DataModel, n: NodeId| { let v = r.get_v(m, n, p); if v.is_nullish() { 0.0 } else { v.to_number() } };
            let id = num(self, m, desc);
            let before = num(self, m, applied);
            if id == before && !reset {
                continue;
            }
            let existing = m.children(character).find(|&c| m.class_name(c) == cls);
            if id == 0.0 || id.is_nan() {
                if let Some(e) = existing {
                    if reset || self.st(e).and_then(|s| s.asset_id).is_some_and(|a| a != 0.0 && !a.is_nan()) {
                        self.destroy(m, e);
                    }
                }
                continue;
            }
            let item = self.asset_template(m, id).and_then(|nodes| nodes.into_iter().find(|&x| m.class_name(x) == cls));
            let Some(item) = item else {
                self.log(&format!("[luau] ApplyDescription: {p} {} is not in the asset store", crate::json::number_to_string(id)));
                continue;
            };
            if let Some(e) = existing {
                self.destroy(m, e);
            }
            let copy = self.clone_node(m, item);
            self.state(copy).asset_id = Some(id);
            self.set_parent(m, copy, Some(character))?;
        }
        // Face.
        let face_id = { let v = self.get_v(m, desc, "Face"); if v.is_nullish() { 0.0 } else { v.to_number() } };
        let applied_face = { let v = self.get_v(m, applied, "Face"); if v.is_nullish() { 0.0 } else { v.to_number() } };
        if face_id != 0.0 && !face_id.is_nan() && (face_id != applied_face || reset) {
            let decal = self.asset_template(m, face_id).and_then(|nodes| nodes.into_iter().find(|&x| m.class_name(x) == "Decal"));
            let face = m.children(character).find(|&c| m.name(c).is("Head")).and_then(|h| m.children(h).find(|&c| m.class_name(c) == "Decal"));
            match (decal, face) {
                (None, _) => self.log(&format!("[luau] ApplyDescription: face {} is not in the asset store", crate::json::number_to_string(face_id))),
                (Some(d), Some(f)) => {
                    let texture = m.get(d, sym("Texture")).unwrap_or(Value::Nil);
                    self.set(m, f, "Texture", texture);
                }
                _ => {}
            }
        }
        // Head and body part meshes (before the accessories, which go on the head's attachments).
        self.apply_body(m, character, desc, applied, reset)?;
        // Accessories.
        let listed = |r: &Runtime, m: &DataModel, d: NodeId| -> Vec<f64> {
            let mut ids: Vec<f64> = Vec::new();
            let mut add = |x: f64| {
                if x != 0.0 && !x.is_nan() && !ids.iter().any(|y| same_value_zero(*y, x)) {
                    ids.push(x);
                }
            };
            for p in ACCESSORY_PROPS {
                let v = r.get_v(m, d, p);
                let text = if v.is_nullish() { String::new() } else { v.to_js_string() };
                for part in text.split(',') {
                    add(Js::str(part).to_number());
                }
            }
            let blob = r.get_v(m, d, "AccessoryBlob");
            let text = if blob.truthy() { blob.to_js_string() } else { "[]".into() };
            if let Ok(list) = json::parse(&text) {
                for a in iterable_of(&list) {
                    add(a.get("AssetId").to_number());
                }
            }
            ids
        };
        let wanted = listed(self, m, desc);
        let had = if reset { Vec::new() } else { listed(self, m, applied) };
        let mut adjustments: Vec<(f64, Adjust)> = Vec::new();
        {
            let blob = self.get_v(m, desc, "AccessoryBlob");
            let text = if blob.truthy() { blob.to_js_string() } else { "[]".into() };
            if let Ok(list) = json::parse(&text) {
                for a in iterable_of(&list) {
                    if a.get("IsLayered").truthy() {
                        continue;
                    }
                    if let Some(adj) = accessory_adjustment(&a) {
                        adjustments.push((a.get("AssetId").to_number(), adj));
                    }
                }
            }
        }
        for c in m.child_list(character) {
            if !self.api.is_a(&m.class_name(c), "Accoutrement") {
                continue;
            }
            let asset = self.st(c).and_then(|s| s.asset_id).filter(|a| *a != 0.0 && !a.is_nan());
            if reset || asset.is_some_and(|a| !wanted.iter().any(|w| same_value_zero(*w, a))) {
                self.destroy(m, c);
            }
        }
        let have: Vec<f64> = m.children(character).filter_map(|c| self.st(c).and_then(|s| s.asset_id)).filter(|a| *a != 0.0 && !a.is_nan()).collect();
        for id in wanted {
            if have.iter().any(|h| same_value_zero(*h, id)) || had.iter().any(|h| same_value_zero(*h, id)) {
                continue;
            }
            let accessory = self.asset_template(m, id).and_then(|nodes| nodes.into_iter().find(|&x| self.api.is_a(&m.class_name(x), "Accoutrement")));
            let Some(acc) = accessory else {
                self.log(&format!("[luau] ApplyDescription: accessory {} is not in the asset store", crate::json::number_to_string(id)));
                continue;
            };
            let copy = self.clone_node(m, acc);
            self.state(copy).asset_id = Some(id);
            let adjust = adjustments.iter().find(|(k, _)| same_value_zero(*k, id)).map(|(_, a)| *a);
            self.add_accessory_adjusted(m, Some(character), &Js::Node(copy), adjust)?;
        }
        Ok(())
    }

    /// An asset's instances (`#assetTemplate`): detached, made once; None if not stored.
    pub(crate) fn asset_template(&mut self, m: &mut DataModel, id: f64) -> Option<Vec<NodeId>> {
        let key = crate::json::number_to_string(id);
        if let Some(v) = self.asset_templates.get(&key) {
            return v.clone();
        }
        let mut nodes = None;
        let entry = self.asset_entry(&key);
        let hash = entry.as_ref().map(|e| e.get("hash").to_js_string()).unwrap_or_default();
        if entry.is_some() && (16..=64).contains(&hash.len()) && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            let path = rbx_replication::assets::root().join("assets/blobs").join(&hash);
            let read = std::fs::read(&path).map_err(|e| e.to_string()).and_then(|bytes| {
                let bytes = if bytes.starts_with(&[0x1f, 0x8b]) { crate::gzip::gunzip(&bytes)? } else { bytes };
                rbx_place::read_bytes(&bytes, &Default::default()).map_err(|e| e.to_string())
            });
            match read {
                Ok(place) => {
                    let roots: Vec<NodeId> = place.roots().to_vec().into_iter().map(|r| m.import(&place, r)).collect();
                    for &r in &roots {
                        self.mark_assets(m, r, &place);
                    }
                    nodes = Some(roots);
                }
                Err(e) => self.log(&format!("[luau] asset {key} could not be read: {e}")),
            }
        }
        self.asset_templates.insert(key, nodes.clone());
        nodes
    }

    fn mark_assets(&mut self, _m: &DataModel, _root: NodeId, _place: &rbx_place::Place) {}

    /// require(<asset id>): the asset's MainModule (`#moduleAsset`).
    pub(crate) fn module_asset(&mut self, m: &mut DataModel, id: f64) -> R<NodeId> {
        let Some(nodes) = self.asset_template(m, id) else {
            return Err(format!("Unable to load module {}: it is not in this server's asset store (tools/assets/extract.mjs downloads the modules a place requires)", crate::json::number_to_string(id)));
        };
        let main = nodes.iter().copied().find(|&n| m.class_name(n) == "ModuleScript" && m.name(n).is("MainModule")).or_else(|| nodes.iter().copied().find(|&n| m.class_name(n) == "ModuleScript"));
        main.ok_or_else(|| format!("Unable to load module {}: the asset has no MainModule", crate::json::number_to_string(id)))
    }

    // ---- models and parts in space -----------------------------------------------------------

    /// `#pivotOf(node)`: its CFrame, else its PrimaryPart's, else its first part's.
    pub(crate) fn pivot_of(&self, m: &DataModel, n: NodeId) -> Option<[f64; 12]> {
        if let Some(cf) = m.get(n, sym("CFrame")).filter(is_array).as_ref().and_then(array_numbers) {
            return cf_of(&cf).or(Some(pad12(&cf)));
        }
        if let Some(Value::Ref(p)) = m.get(n, sym("PrimaryPart")) {
            if let Some(cf) = m.get(p, sym("CFrame")).filter(is_array).as_ref().and_then(array_numbers) {
                return Some(pad12(&cf));
            }
        }
        fn first(m: &DataModel, n: NodeId) -> Option<Vec<f64>> {
            for c in m.children(n) {
                if let Some(cf) = m.get(c, sym("CFrame")).filter(is_array).as_ref().and_then(array_numbers) {
                    return Some(cf);
                }
                if let Some(f) = first(m, c) {
                    return Some(f);
                }
            }
            None
        }
        first(m, n).map(|cf| pad12(&cf))
    }

    /// `#moveBy(node, delta)`: every part under node (and node) moved, as changes.
    pub(crate) fn move_by(&mut self, m: &mut DataModel, n: NodeId, delta: &[f64; 12]) {
        let mut parts = Vec::new();
        if m.get(n, sym("CFrame")).as_ref().is_some_and(is_array) && m.class_name(n) != "Attachment" {
            parts.push(n);
        }
        fn walk(r: &Runtime, m: &DataModel, n: NodeId, parts: &mut Vec<NodeId>) {
            for c in m.children(n) {
                let k = m.class_name(c);
                if m.get(c, sym("CFrame")).as_ref().is_some_and(is_array) && (is_part_class(&k) || r.api.is_a(&k, "BasePart")) {
                    parts.push(c);
                }
                walk(r, m, c, parts);
            }
        }
        walk(self, m, n, &mut parts);
        for p in parts {
            let cf = m.get(p, sym("CFrame")).as_ref().and_then(array_numbers).map(|v| pad12(&v)).unwrap();
            self.set(m, p, "CFrame", Value::cframe(cf_multiply(delta, &cf)));
        }
    }

    /// `#boundingBox(node)`: { cframe, size }.
    fn bounding_box(&self, m: &DataModel, n: NodeId) -> ([f64; 12], [f64; 3]) {
        let pivot = self.pivot_of(m, n).unwrap_or(IDENTITY);
        let mut parts = Vec::new();
        if is_part_class(&m.class_name(n)) {
            parts.push(n);
        }
        fn walk(r: &Runtime, m: &DataModel, n: NodeId, parts: &mut Vec<NodeId>) {
            for c in m.children(n) {
                let k = m.class_name(c);
                if is_part_class(&k) || r.api.is_a(&k, "BasePart") {
                    parts.push(c);
                }
                walk(r, m, c, parts);
            }
        }
        walk(self, m, n, &mut parts);
        let inverse = cf_inverse(&pivot);
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for p in parts {
            let Some(b) = box_of(m, p) else { continue };
            let h = |i: usize| b.half.get(i).copied().unwrap_or(f64::NAN);
            for sx in [-1.0, 1.0] {
                for sy in [-1.0, 1.0] {
                    for sz in [-1.0, 1.0] {
                        let world: Vec<f64> = (0..3).map(|i| b.center[i] + b.axes[0][i] * h(0) * sx + b.axes[1][i] * h(1) * sy + b.axes[2][i] * h(2) * sz).collect();
                        let local = cf_multiply(&inverse, &[world[0], world[1], world[2], 1., 0., 0., 0., 1., 0., 0., 0., 1.]);
                        for i in 0..3 {
                            lo[i] = rbx_net::js::min(lo[i], local[i]);
                            hi[i] = rbx_net::js::max(hi[i], local[i]);
                        }
                    }
                }
            }
        }
        if lo[0] == f64::INFINITY {
            return (pivot, [0.0; 3]);
        }
        let centre = [(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0, (lo[2] + hi[2]) / 2.0];
        (cf_multiply(&pivot, &[centre[0], centre[1], centre[2], 1., 0., 0., 0., 1., 0., 0., 0., 1.]), [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]])
    }

    /// Model:ScaleTo().
    fn scale_model(&mut self, m: &mut DataModel, n: NodeId, scale: &Js) {
        let current = self.st(n).and_then(|s| s.scale).unwrap_or(1.0);
        let target = scale.to_number();
        let factor = target / current;
        if !(factor > 0.0) || factor == 1.0 {
            let v = if target != 0.0 && !target.is_nan() { Some(target) } else { self.st(n).and_then(|s| s.scale) };
            self.state(n).scale = v;
            return;
        }
        let pivot = self.pivot_of(m, n).unwrap_or(IDENTITY);
        fn walk(r: &mut Runtime, m: &mut DataModel, n: NodeId, factor: f64, pivot: &[f64; 12]) {
            for c in m.child_list(n) {
                let k = m.class_name(c);
                if is_part_class(&k) || r.api.is_a(&k, "BasePart") {
                    let key = if m.has(c, sym("size")) { "size" } else { "Size" };
                    if let Some(v) = m.get(c, sym(key)).filter(is_array).as_ref().and_then(array_numbers) {
                        let scaled: Vec<f64> = v.iter().map(|x| x * factor).collect();
                        r.set(m, c, key, value_of(&Js::nums(&scaled)));
                    }
                    if let Some(cf) = m.get(c, sym("CFrame")).filter(is_array).as_ref().and_then(array_numbers) {
                        let mut out: Vec<f64> = (0..3).map(|i| pivot[i] + (cf[i] - pivot[i]) * factor).collect();
                        out.extend_from_slice(&cf[3..]);
                        r.set(m, c, "CFrame", value_of(&Js::nums(&out)));
                    }
                } else if JOINT_CLASSES.contains(&k.as_str()) {
                    for key in ["C0", "C1"] {
                        if let Some(cf) = m.get(c, sym(key)).filter(is_array).as_ref().and_then(array_numbers) {
                            let mut out: Vec<f64> = cf.iter().take(3).map(|v| v * factor).collect();
                            out.extend_from_slice(&cf[3..]);
                            r.set(m, c, key, value_of(&Js::nums(&out)));
                        }
                    }
                } else if k == "Attachment" {
                    if let Some(cf) = m.get(c, sym("CFrame")).filter(is_array).as_ref().and_then(array_numbers) {
                        let mut out: Vec<f64> = cf.iter().take(3).map(|v| v * factor).collect();
                        out.extend_from_slice(&cf[3..]);
                        r.set(m, c, "CFrame", value_of(&Js::nums(&out)));
                    }
                } else if k == "SpecialMesh" || k == "BlockMesh" || k == "CylinderMesh" {
                    // A built-in shape (the classic head: MeshType Head, Scale 1.25) is drawn at the part's size times Scale, and the part
                    // was just scaled: scaling Scale too made a head 0.8 big 0.64 (small, sunk into the torso). Only a mesh file is drawn
                    // at its own size and needs its Scale scaled; the Offset is in studs either way.
                    let file_mesh = k == "SpecialMesh"
                        && (m.get(c, sym("MeshId")).and_then(|v| v.as_text().map(|t| !t.raw().is_empty())).unwrap_or(false)
                            || m.get(c, sym("MeshType")).and_then(|v| v.as_number()) == Some(5.0));
                    for key in ["Scale", "Offset"] {
                        if key == "Scale" && !file_mesh {
                            continue;
                        }
                        if let Some(v) = m.get(c, sym(key)).filter(is_array).as_ref().and_then(array_numbers) {
                            let scaled: Vec<f64> = v.iter().map(|x| x * factor).collect();
                            r.set(m, c, key, value_of(&Js::nums(&scaled)));
                        }
                    }
                }
                walk(r, m, c, factor, pivot);
            }
        }
        walk(self, m, n, factor, &pivot);
        self.state(n).scale = Some(target);
    }

    /// Model:MakeJoints() (legacy surface joints, joints.mjs).
    fn make_joints(&mut self, m: &mut DataModel, n: NodeId) {
        let mut own = Vec::new();
        if is_part_class(&m.class_name(n)) {
            own.push(n);
        }
        fn walk(m: &DataModel, n: NodeId, out: &mut Vec<NodeId>) {
            for c in m.children(n) {
                if is_part_class(&m.class_name(c)) {
                    out.push(c);
                }
                walk(m, c, out);
            }
        }
        walk(m, n, &mut own);
        if own.is_empty() {
            return;
        }
        let sz = |p: NodeId| size_of(m, p);
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for &p in &own {
            let (Some(cf), Some(size)) = (m.get(p, sym("CFrame")).filter(is_array).as_ref().and_then(array_numbers), sz(p)) else { continue };
            let r = rbx_net::js::hypot(&size) / 2.0 + 1.0;
            for i in 0..3 {
                lo[i] = rbx_net::js::min(lo[i], cf[i] - r);
                hi[i] = rbx_net::js::max(hi[i], cf[i] + r);
            }
        }
        let mine: std::collections::HashSet<NodeId> = own.iter().copied().collect();
        let mut near = Vec::new();
        fn scan(m: &DataModel, n: NodeId, mine: &std::collections::HashSet<NodeId>, lo: &[f64; 3], hi: &[f64; 3], near: &mut Vec<NodeId>) {
            for c in m.children(n) {
                if is_part_class(&m.class_name(c)) && !mine.contains(&c) {
                    if let (Some(cf), Some(size)) = (m.get(c, sym("CFrame")).filter(is_array).as_ref().and_then(array_numbers), size_of(m, c)) {
                        let r = rbx_net::js::hypot(&size) / 2.0;
                        if (0..3).all(|i| cf[i] + r >= lo[i] && cf[i] - r <= hi[i]) {
                            near.push(c);
                        }
                    }
                }
                scan(m, c, mine, lo, hi, near);
            }
        }
        if let (Some(ws), Some(_)) = (m.service("Workspace"), m.parent(n)) {
            scan(m, ws, &mine, &lo, &hi, &mut near);
        }
        let all: Vec<NodeId> = own.iter().chain(near.iter()).copied().collect();
        let pair = |a: NodeId, b: NodeId| if a.0 < b.0 { (a, b) } else { (b, a) };
        let mut existing: std::collections::HashSet<(NodeId, NodeId)> = std::collections::HashSet::new();
        for &p in &all {
            for c in m.children(p) {
                if !JOINT_CLASSES.contains(&m.class_name(c).as_str()) {
                    continue;
                }
                if let (Some(Value::Ref(a)), Some(Value::Ref(b))) = (m.get(c, sym("Part0")), m.get(c, sym("Part1"))) {
                    existing.insert(pair(a, b));
                }
            }
        }
        let views: Vec<rbx_replication::joints::PartView> = all
            .iter()
            .map(|&p| {
                let surf = |name: &str| { let v = self.get_v(m, p, name); if v.is_nullish() { 0.0 } else { v.to_number() } };
                rbx_replication::joints::PartView {
                    cframe: m.get(p, sym("CFrame")).as_ref().and_then(array_numbers).and_then(|v| cf_of(&v)),
                    size: sz(p),
                    surfaces: [surf("RightSurface"), surf("TopSurface"), surf("BackSurface"), surf("LeftSurface"), surf("BottomSurface"), surf("FrontSurface")],
                    anchored: self.get_v(m, p, "Anchored").truthy(),
                }
            })
            .collect();
        let joints = rbx_replication::joints::find_surface_joints(&views);
        for j in joints {
            let (a, b) = (all[j.a], all[j.b]);
            if !mine.contains(&a) && !mine.contains(&b) {
                continue;
            }
            if !existing.insert(pair(a, b)) {
                continue;
            }
            let joint = self.new_instance(m, j.class);
            m.put(joint, sym("Name"), Value::str(j.class));
            m.put(joint, sym("Part0"), Value::Ref(a));
            m.put(joint, sym("Part1"), Value::Ref(b));
            m.put(joint, sym("C0"), Value::cframe(j.c0));
            m.put(joint, sym("C1"), Value::cframe(IDENTITY));
            let _ = self.set_parent(m, joint, Some(a));
        }
    }

    /// Parts a spatial query looks at, after RaycastParams / OverlapParams filtering (`#queryParts`).
    pub(crate) fn query_parts(&self, m: &DataModel, params: &Js) -> Vec<NodeId> {
        let list: Vec<NodeId> = params.get("FilterDescendantsInstances").as_arr().unwrap_or(&[]).iter().filter_map(|v| v.get("$i").as_num()).filter_map(|i| (i >= 0.0 && m.exists(NodeId(i as u32))).then_some(NodeId(i as u32))).collect();
        let include = params.get("FilterType").get("v").as_num() == Some(1.0);
        let under = |n: NodeId| {
            let mut p = Some(n);
            while let Some(x) = p {
                if list.contains(&x) {
                    return true;
                }
                p = if x == NodeId::ROOT { None } else { m.parent(x) };
            }
            false
        };
        let mut out = Vec::new();
        fn walk(m: &DataModel, n: NodeId, out: &mut Vec<NodeId>, ok: &dyn Fn(NodeId) -> bool) {
            if is_part_class(&m.class_name(n)) && box_of(m, n).is_some() && ok(n) {
                out.push(n);
            }
            for c in m.children(n) {
                walk(m, c, out, ok);
            }
        }
        let Some(ws) = m.service("Workspace") else { return out };
        if include {
            // Only what is under the listed instances (OHIO's safe zones ask with the players' roots, 29 times a
            // pass: walking the whole map each time took the server 1.5 s a step). A listed instance under another
            // listed one is walked once, through that one; one outside the Workspace is left out.
            for (i, &root) in list.iter().enumerate() {
                let covered = list.iter().enumerate().any(|(j, &other)| j != i && other != root && m.is_within(root, other))
                    || list[..i].contains(&root);
                if !covered && m.is_within(root, ws) {
                    walk(m, root, &mut out, &|_| true);
                }
            }
        } else {
            walk(m, ws, &mut out, &|x| !under(x));
        }
        out
    }

    /// `#raycast(origin, direction, params)`.
    pub(crate) fn raycast(&mut self, m: &mut DataModel, origin: &Js, direction: &Js, params: &Js) -> R<Option<Js>> {
        let (Js::Arr(_), Js::Arr(_)) = (origin, direction) else { return Err("Raycast expects origin and direction".into()) };
        let o: Vec<f64> = origin.as_arr().unwrap().iter().map(Js::to_number).collect();
        let d: Vec<f64> = direction.as_arr().unwrap().iter().map(Js::to_number).collect();
        let g = |v: &Vec<f64>, i: usize| v.get(i).copied().unwrap_or(f64::NAN);
        let mut best: Option<(f64, NodeId, [f64; 3])> = None;
        for part in self.query_parts(m, params) {
            let b = box_of(m, part).unwrap();
            let rel = [g(&o, 0) - b.center[0], g(&o, 1) - b.center[1], g(&o, 2) - b.center[2]];
            let lo: Vec<f64> = b.axes.iter().map(|a| a[0] * rel[0] + a[1] * rel[1] + a[2] * rel[2]).collect();
            let r: Vec<f64> = b.axes.iter().map(|a| a[0] * g(&d, 0) + a[1] * g(&d, 1) + a[2] * g(&d, 2)).collect();
            let half = |i: usize| b.half.get(i).copied().unwrap_or(f64::NAN);
            let (mut t_min, mut t_max, mut axis, mut sign) = (0.0f64, 1.0f64, -1i32, 1.0f64);
            let mut miss = false;
            for i in 0..3 {
                if r[i].abs() < 1e-12 {
                    if lo[i].abs() > half(i) {
                        miss = true;
                        break;
                    }
                    continue;
                }
                let mut t1 = (-half(i) - lo[i]) / r[i];
                let mut t2 = (half(i) - lo[i]) / r[i];
                let mut s = -1.0;
                if t1 > t2 {
                    std::mem::swap(&mut t1, &mut t2);
                    s = 1.0;
                }
                if t1 > t_min {
                    t_min = t1;
                    axis = i as i32;
                    sign = s;
                }
                if t2 < t_max {
                    t_max = t2;
                }
                if t_min > t_max {
                    miss = true;
                    break;
                }
            }
            if miss || axis < 0 {
                continue;
            }
            if best.as_ref().is_none_or(|(t, _, _)| t_min < *t) {
                let ax = b.axes[axis as usize];
                best = Some((t_min, part, [ax[0] * sign, ax[1] * sign, ax[2] * sign]));
            }
        }
        let terrain = m.service("Workspace").and_then(|w| m.children(w).find(|&c| m.class_name(c) == "Terrain"));
        let mut terrain_hit = None;
        if let Some(t) = terrain {
            if self.queries(m, t, params) {
                terrain_hit = crate::terrain_api::raycast_terrain(self, m, t, [g(&o, 0), g(&o, 1), g(&o, 2)], [g(&d, 0), g(&d, 1), g(&d, 2)], params.get("IgnoreWater").truthy());
                if let (Some(th), Some((bt, _, _))) = (&terrain_hit, &best) {
                    if *bt <= th.t {
                        terrain_hit = None;
                    }
                }
            }
        }
        if best.is_none() && terrain_hit.is_none() {
            return Ok(None);
        }
        let round = |v: f64| rbx_net::js::round(v * 1e6) / 1e6;
        let t = match (&terrain_hit, &best) {
            (Some(th), _) => th.t,
            (None, Some((bt, _, _))) => *bt,
            _ => unreachable!(),
        };
        let position: Vec<f64> = (0..o.len()).map(|i| round(g(&o, i) + g(&d, i) * t)).collect();
        let length = rbx_net::js::hypot(&d);
        if let Some(th) = terrain_hit {
            return Ok(Some(json::obj([
                ("Instance", ref_of(terrain.unwrap())),
                ("Position", json::obj([("$v3", Js::nums(&position))])),
                ("Normal", json::obj([("$v3", Js::nums(&th.normal))])),
                ("Distance", Js::Num(t * length)),
                ("Material", th.material),
            ])));
        }
        let (bt, part, normal) = best.unwrap();
        let mat = self.get_v(m, part, "Material");
        let mat = if mat.is_nullish() { 256.0 } else { mat.to_number() };
        Ok(Some(json::obj([
            ("Instance", ref_of(part)),
            ("Position", json::obj([("$v3", Js::nums(&position))])),
            ("Normal", json::obj([("$v3", Js::nums(&normal.map(round)))])),
            ("Distance", Js::Num(bt * length)),
            ("Material", enum_out(&self.api, "Material", mat)),
        ])))
    }

    /// `#queries(node, params)`.
    fn queries(&self, m: &DataModel, n: NodeId, params: &Js) -> bool {
        let list: Vec<NodeId> = params.get("FilterDescendantsInstances").as_arr().unwrap_or(&[]).iter().filter_map(|v| v.get("$i").as_num()).map(|i| NodeId(i as u32)).collect();
        let mut under = false;
        let mut p = Some(n);
        while let Some(x) = p {
            if list.contains(&x) {
                under = true;
                break;
            }
            p = if x == NodeId::ROOT { None } else { m.parent(x) };
        }
        if params.get("FilterType").get("v").as_num() == Some(1.0) {
            under
        } else {
            !under
        }
    }
}

pub(crate) fn is_a_node(api: &crate::api::Api, class: &str, target: &str) -> bool {
    if class == target || target == "Instance" || api.is_a(class, target) {
        return true;
    }
    match target {
        "BasePart" => is_part_class(class),
        "PVInstance" => is_part_class(class) || class == "Model" || class == "Workspace",
        "Model" => class == "Model" || class == "Workspace" || class == "Tool",
        "ValueBase" => ["IntValue", "NumberValue", "StringValue", "BoolValue", "ObjectValue", "Color3Value", "Vector3Value"].contains(&class),
        "BaseScript" => class == "Script" || class == "LocalScript",
        "LuaSourceContainer" => class == "Script" || class == "LocalScript" || class == "ModuleScript",
        _ => false,
    }
}

/// SameValueZero for numbers.
pub(crate) fn same_value_zero(a: f64, b: f64) -> bool {
    a == b || (a.is_nan() && b.is_nan())
}

fn pad12(v: &[f64]) -> [f64; 12] {
    let mut out = [f64::NAN; 12];
    for (i, x) in v.iter().take(12).enumerate() {
        out[i] = *x;
    }
    out
}

/// `.slice(0, max)` with a JavaScript number.
fn js_slice_count(max: f64) -> usize {
    if max.is_nan() {
        0
    } else if max < 0.0 {
        0
    } else if max.is_infinite() {
        usize::MAX
    } else {
        max.trunc() as usize
    }
}

/// The first run of 3 or more digits (`/(\d{3,})/.exec(key)?.[1]`).
fn first_digits(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i].is_ascii_digit() {
            let start = i;
            while i < b.len() && b[i].is_ascii_digit() {
                i += 1;
            }
            if i - start >= 3 {
                return Some(s[start..i].to_string());
            }
        } else {
            i += 1;
        }
    }
    None
}

/// What `for (const a of value)` goes through (arrays; strings by character; else nothing).
fn iterable_of(v: &Js) -> Vec<Js> {
    match v {
        Js::Arr(a) => a.to_vec(),
        Js::Str(s) => s.chars().map(|c| Js::from(c.to_string())).collect(),
        _ => vec![],
    }
}

/// A stable sort by a JavaScript comparator's sign.
fn sort_stable_by<T>(v: &mut [T], cmp: impl Fn(&T, &T) -> f64) {
    v.sort_by(|a, b| {
        let c = cmp(a, b);
        if c < 0.0 {
            std::cmp::Ordering::Less
        } else if c > 0.0 {
            std::cmp::Ordering::Greater
        } else {
            std::cmp::Ordering::Equal
        }
    });
}

/// A call the host can't answer yet (it is getting something from Roblox):
/// the prelude waits a moment and asks again (`WAIT`).
fn wait_marker() -> Js {
    json::obj([("$wait", Js::Bool(true))])
}

/// `assetIdOf(value, method)`: an asset id from a number or a string of digits.
fn asset_id_of(v: &Js, method: &str) -> R<f64> {
    let id = match v {
        Js::Num(n) => Some(*n),
        Js::Str(s) => {
            let t = s.trim();
            if !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit()) {
                t.parse::<f64>().ok()
            } else {
                None
            }
        }
        _ => None,
    };
    match id {
        Some(n) if n > 0.0 && n.fract() == 0.0 && n <= 9_007_199_254_740_991.0 => Ok(n),
        _ => {
            let kind = match v {
                Js::Str(_) => "string",
                Js::Num(_) => "number",
                Js::Bool(_) => "boolean",
                _ => "object",
            };
            Err(format!("{method}: Unable to cast {kind} to int64"))
        }
    }
}

/// `#robloxOutfit(avatar)`: a Roblox user's avatar (avatar.roblox.com) as an outfit ({ colors, assets }).
fn roblox_outfit(avatar: &Js) -> Js {
    let mut colors: Vec<(String, Js)> = Vec::new();
    for limb in LIMBS {
        let key = limb_key(limb);
        let hex = avatar.get("bodyColor3s").get(&format!("{key}Color3"));
        let rgb = match hex {
            Js::Str(h) if {
                let t = h.strip_prefix('#').unwrap_or(h);
                t.len() == 6 && t.bytes().all(|b| b.is_ascii_hexdigit())
            } =>
            {
                u32::from_str_radix(h.strip_prefix('#').unwrap_or(h), 16).ok()
            }
            _ => crate::runtime::brick_rgb_js(avatar.get("bodyColors").get(&format!("{key}ColorId"))),
        };
        if let Some(rgb) = rgb {
            colors.push((key, Js::nums(&[((rgb >> 16) & 255) as f64, ((rgb >> 8) & 255) as f64, (rgb & 255) as f64])));
        }
    }
    let assets: Vec<Js> = avatar
        .get("assets")
        .as_arr()
        .unwrap_or(&[])
        .iter()
        .map(|a| json::obj([("id", Js::Num(a.get("id").to_number())), ("name", a.get("name").clone()), ("assetTypeId", Js::Num(a.get("assetType").get("id").to_number())), ("meta", a.get("meta").clone())]))
        .collect();
    let mut c = json::Obj::new();
    for (k, v) in colors {
        c.set(&k, v);
    }
    json::obj([("colors", Js::object(c)), ("assets", Js::arr(assets))])
}
