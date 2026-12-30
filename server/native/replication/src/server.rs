//! One server of a place: its DataModel (a copy of the prepared one), the
//! wire ids of what it adds, and its players' joins as `rna-game.mjs` sends
//! them: the world's packets, terrain, the player's character, loose-part
//! ownership, the completion tags, the services' properties.
//!
//! Loose parts (3.4): one session owns them all (the place's records say
//! client-owned, peer 5); every other session is told the server owns
//! them; when the owner leaves, the next session takes over.

use std::collections::HashSet;
use std::rc::Rc;
use std::sync::Arc;

use rbx_model::{DataModel, NodeId, Value};

use crate::character::Identity;
use crate::world::{live_items, Character, WireIds, World};

/// A session's key on this server.
pub type SessionKey = u64;

/// A player's join: what to send, in order (see [`Server::join_packets`]).
pub struct Joining {
    /// Whether it is the prebuilt character (UserId 1, the first server).
    pub prebuilt: bool,
    /// This player's character (its packet, ids, hashes).
    pub character: Arc<Character>,
    /// Loose parts' ownership for this session (server-owned when another session owns them).
    pub loose: Vec<Vec<u8>>,
    /// A phone's connection: it gets `World::lite_packets`.
    pub lite: bool,
}

/// One server of a place (see the module docs).
pub struct Server {
    pub world: Rc<World>,
    pub model: DataModel,
    pub ids: WireIds,
    /// Records every session can reuse (live replication).
    pub cache: crate::live::RecordCache,
    prebuilt_taken: Option<SessionKey>,
    first: bool,
    /// Sessions in join order (rna-game.mjs `source.sessions`).
    sessions: Vec<SessionKey>,
    loose_owner: Option<SessionKey>,
    terrain: Option<Vec<Vec<u8>>>,
    /// The Terrain's SmoothGrid `terrain` was coded from.
    terrain_source: Option<Value>,
    prebuilt: Option<Arc<Character>>,
}

fn env_is(key: &str, value: &str) -> bool {
    std::env::var(key).is_ok_and(|v| v == value)
}

impl Server {
    /// MEMORY_REPORT: what this server holds of its own, by part (bytes or counts).
    pub fn memory_report(&self) -> String {
        let (touched, made, model_bytes, log, journal) = self.model.memory_parts();
        let terrain: usize = self.terrain.as_ref().map_or(0, |t| t.iter().map(|c| c.capacity()).sum());
        let shared = self.cache.shared_with_earlier();
        format!(
            "model {:.1} MB ({touched} place nodes with state, {made} made, {log} log entries, {journal} journal), wire ids {} (~{:.1} MB), record cache {} records {:.1} MB ({:.1} MB its own; {} records, {:.1} MB the same as an earlier server's), terrain {:.1} MB",
            model_bytes as f64 / 1048576.0,
            self.ids.len(),
            self.ids.len() as f64 * 40.0 / 1048576.0,
            self.cache.len(),
            self.cache.held_bytes() as f64 / 1048576.0,
            self.cache.own_bytes() as f64 / 1048576.0,
            shared.0,
            shared.1 as f64 / 1048576.0,
            terrain as f64 / 1048576.0
        )
    }

    /// A server of the place; the first one's first UserId 1 gets the prebuilt character.
    pub fn new(world: Rc<World>, first: bool) -> Server {
        let mut model = world.template.clone();
        model.start_recording();
        let prebuilt = world.prebuilt.clone();
        Server { world, model, ids: WireIds::default(), cache: Default::default(), prebuilt_taken: None, first, sessions: Vec::new(), loose_owner: None, terrain: None, terrain_source: None, prebuilt }
    }

    /// A player's join (`attachRnaGame` after the ticket): their character
    /// (the prebuilt one for the first server's UserId 1 while it is free),
    /// and loose-part ownership.
    pub fn join(&mut self, session: SessionKey, who: &Identity) -> Result<Joining, String> {
        self.join_as(session, who, false)
    }

    /// `join`; `lite` is a phone's connection (the lite initial data, and always a character of its own: the prebuilt
    /// one was made with the full data's shared strings).
    pub fn join_as(&mut self, session: SessionKey, who: &Identity, lite: bool) -> Result<Joining, String> {
        let (prebuilt, character) = match &self.prebuilt {
            // Only the guest "local" in the default avatar (the prebuilt identity) takes it: a site
            // account with UserId 1 (the site's ids start at 1) gets its own, with its name and outfit.
            // Once: when that player leaves, its character is destroyed (scripts see it go), so
            // "local" joining again gets a new one (it got the destroyed one: an empty character).
            Some(c) if !lite && self.first && who.is_prebuilt_guest() && self.prebuilt_taken.is_none() => {
                let c = c.clone();
                self.prebuilt = None;
                self.prebuilt_taken = Some(session);
                (true, c)
            }
            _ => {
                let mut hashes: HashSet<[u8; 16]> = if lite { self.world.lite_hashes.clone() } else { self.world.packet_hashes.clone() };
                let made = self.world.spawn(&mut self.model, &mut self.ids, who, &mut hashes)?;
                (false, Arc::new(made))
            }
        };
        self.sessions.push(session);
        let mut loose = Vec::new();
        if !env_is("LOOSE_SHARED", "0") {
            if self.loose_owner.is_none() {
                self.loose_owner = Some(session);
            } else {
                loose = self.loose_ownership(false);
            }
        }
        Ok(Joining { prebuilt, character, loose, lite })
    }

    /// `setLooseOwnership(peer, mine)`: NetworkOwnerV3 of every loose part, 256 items a packet.
    fn loose_ownership(&self, mine: bool) -> Vec<Vec<u8>> {
        let owner = if mine { crate::world::client_peer() } else { 1.0 };
        let items: Vec<Vec<u8>> = self
            .world
            .loose_parts
            .iter()
            .filter_map(|&p| self.world.property_update(&self.model, &self.ids, p, "NetworkOwnerV3", &Value::Number(owner)).map(|i| i.bytes))
            .collect();
        items.chunks(256).map(|c| live_items(c.iter().map(|i| i.as_slice()))).collect()
    }

    /// How many loose parts there are.
    pub fn loose_count(&self) -> usize {
        self.world.loose_parts.iter().filter(|&&p| self.world.wire_id(&self.ids, p).is_some()).count()
    }

    /// A session left: the prebuilt character is free again; if it owned the
    /// loose parts, the next session takes them over (returned: that session and its packets).
    pub fn leave(&mut self, session: SessionKey) -> Option<(SessionKey, Vec<Vec<u8>>)> {
        if self.prebuilt_taken == Some(session) {
            self.prebuilt_taken = None;
        }
        self.sessions.retain(|&s| s != session);
        if self.loose_owner == Some(session) && !env_is("LOOSE_SHARED", "0") {
            self.loose_owner = self.sessions.first().copied();
            if let Some(next) = self.loose_owner {
                return Some((next, self.loose_ownership(true)));
            }
        }
        None
    }

    /// Terrain cluster packets as the Terrain is now (coded again only after
    /// the server's scripts changed its voxels; Node.js codes them from the
    /// runtime's grid, `gridOf`, which holds the same voxels).
    pub fn terrain_packets(&mut self) -> &[Vec<u8>] {
        let now = self.world.terrain.and_then(|t| self.model.get(t, rbx_model::sym("SmoothGrid")));
        if self.terrain.is_none() || self.terrain_source != now {
            let place = self.world.terrain.and_then(|t| self.world.template.get(t, rbx_model::sym("SmoothGrid")));
            self.terrain = Some(if now == place { self.world.terrain_packets(&self.ids, None, None) } else { self.world.terrain_packets_of(&self.ids, now.clone()) });
            self.terrain_source = now;
        }
        self.terrain.as_deref().unwrap()
    }

    /// What a joining player gets first, in order: the world's packets,
    /// terrain, the character, loose ownership. Then (after live
    /// replication's catch-up, when it runs) [`Server::completion_packets`].
    pub fn join_packets<'a>(&'a mut self, joining: &'a Joining) -> Vec<&'a [u8]> {
        self.terrain_packets();
        let world = &self.world;
        let packets = if joining.lite { &world.lite_packets } else { &world.packets };
        let mut out: Vec<&[u8]> = packets.iter().map(|p| p.as_slice()).collect();
        out.extend(self.terrain.as_ref().unwrap().iter().map(|p| p.as_slice()));
        if !std::env::var("LATE_CHARACTER").is_ok_and(|v| v.parse::<f64>().unwrap_or(0.0) != 0.0) {
            out.push(&joining.character.packet);
        }
        out.extend(joining.loose.iter().map(|p| p.as_slice()));
        out
    }

    /// The completion tags (they end the client's loading screen), then the
    /// services' properties (`complete()` in rna-game.mjs).
    pub fn completion_packets(&self) -> Vec<Vec<u8>> {
        self.completion_packets_for(false)
    }

    /// [`Server::completion_packets`] for a phone (`lite`): its Lighting is `crate::world::phone_lighting`'s.
    pub fn completion_packets_for(&self, lite: bool) -> Vec<Vec<u8>> {
        let mut out = vec![self.world.completion.clone()];
        if !env_is("SERVICE_PROPS", "0") {
            // From the live DataModel: a service property a script changed before this player joined (a collision group
            // registered at startup is Workspace.CollisionGroupData) is not a change this player's replication sees.
            let items = self.world.service_items_of(&self.model, lite);
            out.extend(items.chunks(64).map(|c| live_items(c.iter().map(|i| i.bytes.as_slice()))));
        }
        out
    }

    /// Whether some session simulates the loose parts.
    pub fn has_loose_owner(&self) -> bool {
        self.loose_owner.is_some()
    }

    /// Whether this session simulates the loose parts.
    pub fn is_loose_owner(&self, session: SessionKey) -> bool {
        !env_is("LOOSE_SHARED", "0") && self.loose_owner == Some(session)
    }

    /// The services' properties after the completion tags (64 items a packet).
    pub fn service_packets(&self) -> Vec<Vec<u8>> {
        if env_is("SERVICE_PROPS", "0") {
            return Vec::new();
        }
        self.world.service_items.chunks(64).map(|c| live_items(c.iter().map(|i| i.bytes.as_slice()))).collect()
    }

    /// The node of a wire id.
    pub fn node_of(&self, id: u32) -> Option<NodeId> {
        self.world.node_of(&self.ids, id)
    }
}
