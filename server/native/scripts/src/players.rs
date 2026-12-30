//! Players joining and leaving, characters, chat and friend notices,
//! shutdown, barriers, callbacks and timers (server-runtime.mjs
//! `addPlayer`, `copyStarterContent`, `removePlayer`, `loadCharacter`,
//! `chatMessage`, `friendNotify`, `shutdown`, `settled`, `invokeCallback`,
//! `fireEvent`, and its `setTimeout`s).

use crate::json::{self, Js};
use crate::runtime::*;
use crate::values::*;
use rbx_model::{sym, DataModel, NodeId, Value};

/// Places built before network ownership, whose server scripts set
/// velocities on player characters (game-host.mjs `legacyPhysics`).
/// VELOCITY_RELAY=1/0 forces legacy physics on or off.
pub fn legacy_physics(place_id: f64) -> bool {
    match std::env::var("VELOCITY_RELAY").as_deref() {
        Ok("1") => return true,
        Ok("0") => return false,
        _ => {}
    }
    place_id == 1818.0 && std::env::var("PLACE_FILE").is_err()
}

impl Runtime {
    /// The runtime takes on a server's DataModel (game-host.mjs
    /// `startServerScripts`): it hears its changes and events from now on,
    /// legacy physics for the places that need it, SERVER_SET.
    pub fn setup(&mut self, m: &mut DataModel) {
        m.keep_journal(true);
        self.legacy_physics = self.place_id.is_some_and(legacy_physics);
        // SERVER_SET=Name=Value,... overrides the Value of every instance with that name (tests).
        let set = std::env::var("SERVER_SET").unwrap_or_default();
        for pair in set.split(',').filter(|p| !p.is_empty()) {
            let mut it = pair.splitn(3, '=');
            let name = it.next().unwrap_or("");
            let value = it.next().unwrap_or("undefined");
            let number = Js::str(value).to_number();
            let v = if number.is_nan() { Value::str(value) } else { Value::Number(number) };
            for i in 0..m.len() as u32 {
                let n = NodeId(i);
                if !m.exists(n) || m.is_unadopted(n) {
                    continue;
                }
                if self.name_js(m, n) == Js::str(name) && m.has(n, sym("Value")) {
                    m.put(n, sym("Value"), v.clone());
                }
            }
        }
    }

    /// `addPlayer`: a joining client's Player and character (made by the
    /// server, not in the game yet) join the game.
    pub fn add_player(&mut self, m: &mut DataModel, name: &str, user_id: f64, character: Option<NodeId>, player_node: Option<NodeId>, outfit: Option<Js>) -> NodeId {
        // A player with this id is here now: the id is theirs, not a Roblox user's a script looked up.
        self.looked_up.retain(|(k, _, _)| !crate::call::same_value_zero(*k, user_id));
        let outfits = self.outfits.get_or_insert_with(Vec::new);
        if let Some(o) = outfit {
            match outfits.iter_mut().find(|(k, _)| crate::call::same_value_zero(*k, user_id)) {
                Some(e) => e.1 = o,
                None => outfits.push((user_id, o)),
            }
        }
        let players = m.service("Players");
        let player = match player_node {
            Some(p) => {
                let known = !m.is_unadopted(p);
                self.adopt_into(m, p, players);
                if !known {
                    if let Some(ps) = players {
                        self.emit(m, ps, "PlayerAdded", vec![Js::Node(p)]);
                    }
                }
                p
            }
            None => {
                let p = self.new_instance(m, "Player");
                m.put(p, sym("Name"), Value::str(name));
                m.put(p, sym("UserId"), Value::Number(user_id));
                let _ = self.set_parent(m, p, players);
                p
            }
        };
        let mut character_node = None;
        if let Some(c) = character {
            let ws = m.service("Workspace");
            self.adopt_into(m, c, ws);
            character_node = Some(c);
            self.set(m, player, "Character", Value::Ref(c));
            self.wears_outfit(m, Some(c), user_id);
            if !self.templates.iter().any(|(p, _)| *p == player) {
                let t = self.clone_node(m, c);
                self.templates.push((player, t));
            }
            self.hold_spawn(m, c);
        }
        // Chat (3.6): a TextSource per default channel.
        let channels = m.service("TextChatService").and_then(|t| m.children(t).find(|&c| m.name(c).is("TextChannels")));
        if let Some(chs) = channels {
            let user = self.get_v(m, player, "UserId");
            for channel in m.child_list(chs) {
                if m.class_name(channel) != "TextChannel" || m.children(channel).any(|c| m.class_name(c) == "TextSource" && self.get_v(m, c, "UserIdReplicated") == user) {
                    continue;
                }
                let source = self.new_instance(m, "TextSource");
                let pname = self.name_js(m, player);
                m.put(source, sym("Name"), value_of(&pname));
                let uid = if user.is_nullish() { user_id } else { user.to_number() };
                m.put(source, sym("UserIdReplicated"), Value::Number(uid));
                m.put(source, sym("CanSend"), Value::Bool(!m.name(channel).is("RBXSystem")));
                let _ = self.set_parent(m, source, Some(channel));
            }
        }
        if !self.st(player).is_some_and(|s| s.starter_copies) {
            self.state(player).starter_copies = true;
            self.copy_starter_content(m, player, character_node, false);
        }
        player
    }

    /// The client has loaded (the join's completion): CharacterAdded 200 ms later.
    pub fn player_loaded(&mut self, player: NodeId, character: NodeId) {
        self.timers.push((self.clock + 200.0, Timer::CharacterAdded { player, character }));
    }

    /// A new character stays where it is (its HumanoidRootPart anchored) until the game's CharacterAdded scripts have had their
    /// chance to move it, SPAWN_HOLD_MS (default 500) after CharacterAdded (`release_spawn_later`); SPAWN_HOLD_MS=0: no hold.
    /// A joining player's character is made at the spawn (or the origin, when the place has no SpawnLocation) and reaches their
    /// client with the join, but CharacterAdded fires only once the client has loaded, seconds later on a big place: GOATED(ECH),
    /// whose map is far from the origin and whose MapManager moves the character there on CharacterAdded, had the character
    /// falling through nothing meanwhile (players fell out of the world or, on a phone, floated and then fell).
    fn hold_spawn(&mut self, m: &mut DataModel, character: NodeId) {
        if spawn_hold_ms() <= 0.0 {
            return;
        }
        let Some(root) = m.children(character).find(|&c| m.name(c).is("HumanoidRootPart")) else { return };
        if m.get(root, sym("Anchored")).is_some_and(|v| v.truthy()) {
            return; // (anchored by its maker: not ours to let go)
        }
        self.set(m, root, "Anchored", Value::Bool(true));
        self.spawn_held.insert(root);
    }

    fn release_spawn_later(&mut self, m: &DataModel, character: NodeId) {
        if let Some(root) = m.children(character).find(|&c| m.name(c).is("HumanoidRootPart")) {
            if self.spawn_held.contains(&root) {
                self.timers.push((self.clock + spawn_hold_ms(), Timer::SpawnRelease { root }));
            }
        }
    }

    /// `adoptInto(instance, parent)`: a made tree joins the game (only ChildAdded fires), or a known one moves.
    fn adopt_into(&mut self, m: &mut DataModel, n: NodeId, parent: Option<NodeId>) {
        if !m.is_unadopted(n) {
            if m.parent(n) != parent {
                let _ = self.set_parent(m, n, parent);
            }
            return;
        }
        if let Some(p) = parent {
            m.adopt(n, p);
            self.pump(m);
        }
    }

    /// `copyStarterContent(player, character)`: StarterPack, StarterGui and StarterCharacterScripts copies.
    /// `copyStarterContent`; `respawn`: GUIs with ResetOnSpawn off are left
    /// out of StarterGui's copy (they are still there from the first spawn).
    pub fn copy_starter_content(&mut self, m: &mut DataModel, player: NodeId, character: Option<NodeId>, respawn: bool) {
        let child_of = |m: &DataModel, n: Option<NodeId>, class: &str| n.and_then(|n| m.children(n).find(|&c| m.class_name(c) == class));
        let backpack = child_of(m, Some(player), "Backpack");
        let gui = child_of(m, Some(player), "PlayerGui");
        let starter_pack = m.service("StarterPack");
        let starter_gui = m.service("StarterGui");
        let char_scripts = child_of(m, m.service("StarterPlayer"), "StarterCharacterScripts");
        for (from, to) in [(starter_pack, backpack), (starter_gui, gui), (char_scripts, character)] {
            let (Some(from), Some(to)) = (from, to) else { continue };
            let is_gui = Some(from) == starter_gui;
            for child in m.child_list(from) {
                if m.get(child, sym("Archivable")) == Some(Value::Bool(false)) {
                    continue;
                }
                if is_gui && respawn && kept_on_spawn(m, child) {
                    continue;
                }
                // A StarterCharacterScripts script takes the place of the character's own of that name, as on Roblox: the
                // game's "Animate" replaces the stock one the rig came with. With both, OHIO's walk, run and idle lost to
                // the stock R6 ones and the character walked stiff and upright.
                if Some(from) == char_scripts {
                    let name = m.name(child);
                    for old in m.child_list(to) {
                        if m.name(old) == name && m.is_class(old, "LuaSourceContainer") {
                            self.destroy(m, old);
                        }
                    }
                }
                let copy = self.clone_node(m, child);
                let _ = self.set_parent(m, copy, Some(to));
            }
        }
        if self.started {
            self.run_scripts_in_inner(m, backpack);
            self.run_scripts_in_inner(m, character);
        }
    }

    /// `removePlayer(player)`: PlayerRemoving, the character and the Player leave the game.
    pub fn remove_player(&mut self, m: &mut DataModel, player: NodeId) {
        if m.is_destroyed(player) || self.st(player).and_then(|s| s.removed_at).is_some() {
            return;
        }
        if let Some(ps) = m.service("Players") {
            self.emit(m, ps, "PlayerRemoving", vec![Js::Node(player)]);
        }
        if let Some(Value::Ref(character)) = m.get(player, sym("Character")) {
            self.emit(m, player, "CharacterRemoving", vec![Js::Node(character)]);
            self.destroy(m, character);
        }
        let channels = m.service("TextChatService").and_then(|t| m.children(t).find(|&c| m.name(c).is("TextChannels")));
        if let Some(chs) = channels {
            let user = self.get_v(m, player, "UserId");
            for channel in m.child_list(chs) {
                for source in m.child_list(channel) {
                    if m.class_name(source) == "TextSource" && self.get_v(m, source, "UserIdReplicated") == user {
                        self.destroy(m, source);
                    }
                }
            }
        }
        let clock = self.clock;
        self.state(player).removed_at = Some(clock);
        let _ = self.set_parent(m, player, None);
        self.templates.retain(|(p, _)| *p != player);
        for n in m.descendants(player) {
            m.release(n, clock);
        }
        if let Some(Value::Ref(character)) = m.get(player, sym("Character")) {
            for n in m.descendants(character) {
                m.release(n, clock);
            }
        }
        self.timers.push((self.clock + 30000.0, Timer::DestroyPlayer { player }));
        let name = self.name_of(m, player);
        self.log(&format!("[luau] player {name} left"));
    }

    /// A player that left is destroyed in pieces, about 500 nodes (DESTROY_BUDGET) a step, 20 ms apart: its PlayerGui (the animation menu's lists
    /// alone hold thousands of buttons) took 300 to 500 ms in one go, and nobody's movement was relayed meanwhile.
    fn destroy_chunked(&mut self, m: &mut DataModel, mut stack: Vec<(NodeId, bool)>) {
        const DESTROY_BUDGET: usize = 500;
        let mut spent = 0usize;
        while spent < DESTROY_BUDGET {
            let Some((n, expanded)) = stack.pop() else { break };
            if m.is_destroyed(n) {
                continue;
            }
            if expanded {
                self.destroy(m, n);
                spent += 1;
                continue;
            }
            let size = m.descendants(n).len() + 1;
            let children = m.child_list(n);
            if size <= DESTROY_BUDGET || children.is_empty() {
                self.destroy(m, n);
                spent += size;
            } else {
                stack.push((n, true));
                for c in children {
                    stack.push((c, false));
                }
            }
        }
        if !stack.is_empty() {
            self.timers.push((self.clock + 20.0, Timer::DestroyChunks { stack }));
        }
    }

    /// Player:LoadCharacter(): a fresh copy of the player's first character.
    pub fn load_character(&mut self, m: &mut DataModel, player: NodeId) -> R<NodeId> {
        let Some(&(_, template)) = self.templates.iter().find(|(p, _)| *p == player) else {
            return Err("LoadCharacter: this player has no character template".into());
        };
        if let Some(Value::Ref(old)) = m.get(player, sym("Character")) {
            self.emit(m, player, "CharacterRemoving", vec![Js::Node(old)]);
            if m.parent(old).is_some() {
                self.set_parent(m, old, None)?;
            }
        }
        let character = self.clone_node(m, template);
        let pname = self.name_js(m, player);
        m.put(character, sym("Name"), value_of(&pname));
        let uid = self.get_v(m, player, "UserId").to_number();
        self.wears_outfit(m, Some(character), uid);
        // Player.RespawnLocation: the character stands on that SpawnLocation (OHIO's menu sets it, then LoadCharacter).
        if let Some(Value::Ref(spawn)) = m.get(player, sym("RespawnLocation")) {
            if m.exists(spawn) && !m.is_destroyed(spawn) && m.parent(spawn).is_some() {
                if let (Some(scf), Some(pivot)) = (self.pivot_of(m, spawn), self.pivot_of(m, character)) {
                    let half = m.get(spawn, sym("size")).or_else(|| m.get(spawn, sym("Size"))).and_then(|v| v.numbers().and_then(|n| n.get(1).copied())).unwrap_or(1.0);
                    // (position, then rotation rows: 3 studs over the spawn's top, its own facing)
                    let up = [0.0, half / 2.0 + 3.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
                    let target = cf_multiply(&scf, &up);
                    let delta = cf_multiply(&target, &cf_inverse(&pivot));
                    self.move_by(m, character, &delta);
                }
            }
        }
        let ws = m.service("Workspace");
        self.set_parent(m, character, ws)?;
        self.set(m, player, "Character", Value::Ref(character));
        let clock = self.clock;
        self.state(character).spawned_at = Some(clock);
        if let Some(bp) = m.children(player).find(|&c| m.class_name(c) == "Backpack") {
            for c in m.child_list(bp) {
                self.destroy(m, c);
            }
        }
        // The PlayerGui starts over too, but for the GUIs with ResetOnSpawn off (server-runtime.mjs).
        if let Some(pg) = m.children(player).find(|&c| m.class_name(c) == "PlayerGui") {
            for c in m.child_list(pg) {
                if !kept_on_spawn(m, c) {
                    self.destroy(m, c);
                }
            }
        }
        self.copy_starter_content(m, player, Some(character), true);
        self.hold_spawn(m, character);
        self.emit(m, player, "CharacterAdded", vec![Js::Node(character)]);
        self.release_spawn_later(m, character);
        Ok(character)
    }

    /// `runServerScripts()`: every enabled server Script in Workspace and ServerScriptService.
    pub fn run_server_scripts(&mut self, m: &mut DataModel) -> usize {
        self.run_server_scripts_inner(m)
    }

    /// A server Script the server adds itself (the core script, SERVER_TEST_SCRIPT): made in parent and run.
    pub fn add_server_script(&mut self, m: &mut DataModel, name: &str, source: &str, parent: Option<NodeId>) -> NodeId {
        let n = self.new_instance(m, "Script");
        m.put(n, sym("Name"), Value::str(name));
        m.put(n, sym("Source"), Value::str(source));
        let _ = self.set_parent(m, n, parent);
        self.run_script_inner(m, n);
        n
    }

    /// `settled()`: a barrier the scripts queued so far answer once they have had their first run.
    pub fn settled(&mut self) -> Option<u64> {
        if !self.started {
            return None;
        }
        let token = self.next_token;
        self.next_token += 1;
        self.add_barrier(token);
        self.send('B', json::obj([("token", Js::Num(token as f64))]));
        Some(token)
    }

    /// `shutdown()`: players leave, then game:BindToClose handlers run (up to timeout ms).
    pub fn shutdown(&mut self, m: &mut DataModel, timeout_ms: f64) -> Option<u64> {
        if self.closing.is_some() || !self.started {
            return self.closing;
        }
        if let Some(ps) = m.service("Players") {
            for p in m.child_list(ps) {
                if m.class_name(p) == "Player" {
                    self.remove_player(m, p);
                }
            }
        }
        let token = self.next_token;
        self.next_token += 1;
        self.closing = Some(token);
        self.timers.push((self.clock + timeout_ms, Timer::ShutdownTimeout { token }));
        self.add_barrier(token);
        self.send('X', json::obj([("token", Js::Num(token as f64))]));
        Some(token)
    }

    /// Fires a script event with already-marshalled arguments (remotes).
    pub fn fire_event(&mut self, n: NodeId, event: &str, args: &[Js]) {
        self.fire_raw(n, event, args, args.len());
    }

    /// Calls a callback property (OnServerInvoke) in the scripts: a token,
    /// answered by an [`Outbound::Invoked`]; Err when it is not set.
    /// Whether a callback property (OnServerInvoke) is set in the scripts, and they run.
    pub fn has_callback(&self, n: NodeId, key: &str) -> bool {
        self.started && self.st(n).is_some_and(|s| s.callbacks.iter().any(|k| k == key))
    }

    pub fn invoke_callback(&mut self, n: NodeId, key: &str, args: Vec<Js>) -> Result<u64, String> {
        if !self.started || !self.st(n).is_some_and(|s| s.callbacks.iter().any(|k| k == key)) {
            return Err(format!("{key} is not set"));
        }
        let token = self.next_token;
        self.next_token += 1;
        self.add_invoke(token);
        let count = args.len();
        self.send('I', json::obj([("token", Js::Num(token as f64)), ("id", Js::Num(n.0 as f64)), ("k", Js::str(key)), ("args", Js::arr(args)), ("n", Js::Num(count as f64))]));
        Ok(token)
    }

    /// Chat (3.6): a client sent a message; every client hears it and scripts get Player.Chatted.
    pub fn chat_message(&mut self, m: &mut DataModel, player: NodeId, chat_service: NodeId, text: &Js, message_id: &Js, channel: &Js, source: &Js) {
        let Js::Str(text) = text else { return };
        if text.trim().is_empty() {
            return;
        }
        let text = rbx_net::js::slice_utf16(text, 200);
        let pname = self.name_of(m, player);
        self.log(&format!("[chat] {pname}: {text}"));
        let display = self.get_v(m, player, "DisplayName");
        let name = if display.truthy() { display.to_js_string() } else { pname };
        let status_index = rbx_replication::schema::schema().enums.iter().position(|e| e == "TextChatMessageStatus").unwrap_or(0);
        let dictionary = json::obj([
            ("presetId", Js::str("")),
            ("chatActionType", Js::str("")),
            ("rewrittenText", Js::str("")),
            ("isHiddenMessage", Js::Bool(false)),
            ("rewrittenTranslation", Js::str("")),
            ("originalText", Js::str("")),
            ("status", json::obj([("$enumIndex", Js::Num(status_index as f64)), ("v", Js::Num(2.0))])),
            ("textSource", source.clone()),
            ("wasRewritten", Js::Bool(false)),
            ("timestamp", json::obj([("$i64", Js::Num(self.clock))])),
            ("textChannel", channel.clone()),
            ("messageId", message_id.clone()),
            ("prefixText", Js::from(format!("{name}:"))),
            ("presetChatVersion", Js::str("")),
            ("metadata", Js::str("")),
            ("translation", Js::str("")),
            ("forModeration", Js::Bool(false)),
            ("text", Js::str(&text)),
        ]);
        for p in self.clients.clone() {
            self.outbound.push_back(Outbound::Event { player: p, node: chat_service, event: "ServerToClientMessageReplicateSignalV2".into(), values: vec![dictionary.clone()] });
        }
        self.emit(m, player, "Chatted", vec![Js::str(&text), Js::Null]);
    }

    /// A friendship between accounts a and b changed (4.6): the clients here are told.
    pub fn friend_notify(&mut self, m: &DataModel, a: f64, b: f64, status_a: &str, status_b: &str) {
        self.friend_notify_opts(m, a, b, status_a, status_b, false);
    }

    /// Same, `quiet`: only the status each client keeps (FriendStatusChanged), no request / acceptance notice (RemoteFriendRequestSignal):
    /// what a player who joins is told about the friends already here.
    pub fn friend_notify_opts(&mut self, m: &DataModel, a: f64, b: f64, status_a: &str, status_b: &str, quiet: bool) {
        let status = |s: &str| match s {
            "NotFriends" => 1.0,
            "Friends" => 2.0,
            "RequestSent" => 3.0,
            "RequestReceived" => 4.0,
            _ => 0.0,
        };
        let client_of = |r: &Runtime, id: f64| r.clients.iter().copied().find(|&p| r.get_v(m, p, "UserId").to_number() == id);
        let (ca, cb) = (client_of(self, a), client_of(self, b));
        let event = if status_b == "RequestReceived" { 0.0 } else if status_b == "Friends" { 2.0 } else { 1.0 };
        if let (Some(pb), false) = (cb, quiet) {
            self.outbound.push_back(Outbound::Event { player: pb, node: pb, event: "RemoteFriendRequestSignal".into(), values: vec![Js::Num(a), Js::Num(event)] });
        }
        if let (Some(pa), Some(pb)) = (ca, cb) {
            self.outbound.push_back(Outbound::Event { player: pa, node: pa, event: "FriendStatusChanged".into(), values: vec![ref_of(pb), Js::Num(status(status_a))] });
            self.outbound.push_back(Outbound::Event { player: pb, node: pb, event: "FriendStatusChanged".into(), values: vec![ref_of(pa), Js::Num(status(status_b))] });
            // The client's FriendService keeps its own cache of who is a friend of whom (what Player:RevokeFriendship / RequestFriendship check
            // before they send anything); the server tells it with FriendService.RemoteFriendStatusSignal(int64, int64, FriendStatus) (the two user ids).
            if let Some(fs) = m.service("FriendService") {
                self.outbound.push_back(Outbound::Event { player: pa, node: fs, event: "RemoteFriendStatusSignal".into(), values: vec![Js::Num(a), Js::Num(b), Js::Num(status(status_a))] });
                self.outbound.push_back(Outbound::Event { player: pb, node: fs, event: "RemoteFriendStatusSignal".into(), values: vec![Js::Num(b), Js::Num(a), Js::Num(status(status_b))] });
            }
        }
        if (ca.is_some() || cb.is_some()) && !(quiet && status_a == "NotFriends" && status_b == "NotFriends") {
            let who: Vec<String> = [ca.map(|_| a), cb.map(|_| b)].into_iter().flatten().map(crate::json::number_to_string).collect();
            self.log(&format!("[friends] told {}: {status_a}/{status_b}", who.join(" and ")));
        }
    }

    /// A timer fires (the server's clock reached it, or a replay says it fired).
    pub fn fire_timer(&mut self, m: &mut DataModel, t: Timer) {
        match t {
            Timer::Respawn { player, character } => {
                if m.get(player, sym("Character")) == Some(Value::Ref(character)) && m.parent(player).is_some() {
                    let _ = self.load_character(m, player);
                }
            }
            Timer::CharacterAdded { player, character } => {
                // Players.CharacterAutoLoads off (OHIO): on Roblox there is no character until a script calls LoadCharacter. The
                // character the join made stays where it is (held anchored) and the game is not told about it: OHIO's movement
                // anti-cheat watched it fall through the empty origin before Play and reset (and logged) the player.
                let auto = m.service("Players").map_or(true, |ps| m.get(ps, sym("CharacterAutoLoads")) != Some(Value::Bool(false)));
                if !auto {
                    if let Some(root) = m.children(character).find(|&c| m.name(c).is("HumanoidRootPart")) {
                        self.spawn_held.remove(&root);
                        if !m.is_destroyed(root) && !m.get(root, sym("Anchored")).is_some_and(|v| v.truthy()) {
                            self.set(m, root, "Anchored", Value::Bool(true));
                        }
                    }
                    return;
                }
                if !m.is_destroyed(player) && self.st(player).and_then(|s| s.removed_at).is_none() {
                    self.emit(m, player, "CharacterAdded", vec![Js::Node(character)]);
                    self.release_spawn_later(m, character);
                }
            }
            Timer::SpawnRelease { root } => {
                if self.spawn_held.remove(&root) && m.exists(root) && !m.is_destroyed(root) && m.get(root, sym("Anchored")).is_some_and(|v| v.truthy()) {
                    self.set(m, root, "Anchored", Value::Bool(false));
                }
            }
            Timer::DestroyPlayer { player } => self.destroy_chunked(m, vec![(player, false)]),
            Timer::DestroyChunks { stack } => self.destroy_chunked(m, stack),
            // The Occupant of a seat a player sat in when it was new (Seat:Sit, NEW_SEAT_MS).
            Timer::Sit { seat, humanoid } => {
                let still = self.st(humanoid).and_then(|s| s.seat_part) == Some(seat);
                if still && !m.is_destroyed(seat) && !m.is_destroyed(humanoid) && m.parent(seat).is_some() && !m.get(seat, sym("Occupant")).is_some_and(|v| v.as_ref().is_some()) {
                    self.set(m, seat, "Occupant", Value::Ref(humanoid));
                }
            }
            Timer::MoveToFinish { humanoid, token, reached } => self.move_to_finish(m, humanoid, token, reached),
            Timer::MoveToTick { humanoid, token, target, character, root, begin, speed } => self.move_to_tick(m, humanoid, token, target, character, root, begin, speed),
            Timer::Carrier { node } => {
                let _ = self.set_parent(m, node, None);
            }
            Timer::ShutdownTimeout { token } => {
                if self.take_barrier(token) {
                    self.outbound.push_back(Outbound::Barrier { token });
                }
            }
        }
    }

    /// Timers due at the clock, in the order they were set (removed from the list).
    pub fn due_timers(&mut self) -> Vec<Timer> {
        let now = self.clock;
        let mut due = Vec::new();
        let mut i = 0;
        while i < self.timers.len() {
            if self.timers[i].0 <= now {
                due.push(self.timers.remove(i).1);
            } else {
                i += 1;
            }
        }
        due
    }

    /// Saves the DataStores (on exit, and after changes).
    pub fn save_datastores(&mut self) {
        if let Some(d) = self.datastores.as_mut() {
            if let Err(e) = d.save() {
                let line = format!("[luau] DataStores not saved: {e}");
                self.log(&line);
            }
        }
    }

    /// The DataStores' save is due (DATASTORE_SAVE_MS after a change).
    pub fn datastores_due(&self) -> bool {
        self.datastores.as_ref().is_some_and(|d| d.save_due(self.clock))
    }

    /// DataStore requests (`#dataStore`).
    pub(crate) fn data_store(&mut self, req: &Js) -> R<Js> {
        if self.datastores.is_none() {
            let file = self.data_file.clone();
            let mut log_lines = Vec::new();
            let d = crate::datastore::DataStoreFile::new(file, self.clock, &mut log_lines);
            for l in log_lines {
                self.log(&l);
            }
            self.datastores = Some(d);
        }
        let clock = self.clock;
        let stores = self.datastores.as_mut().unwrap();
        let s = |k: &str| req.get(k).to_js_string();
        let id = format!("{}/{}/{}", s("kind"), s("name"), s("scope"));
        let key = s("key");
        let action = s("action");
        if action == "get" {
            return Ok(stores.get(&id, &key).unwrap_or(Js::Null));
        }
        if action == "sorted" {
            let ascending = req.get("ascending").truthy();
            let mut entries: Vec<(String, f64)> = stores.entries(&id).into_iter().filter_map(|(k, v)| v.as_num().map(|n| (k, n))).collect();
            entries.sort_by(|a, b| {
                let d = if ascending { a.1 - b.1 } else { b.1 - a.1 };
                d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
            });
            let page = req.get("pageSize");
            let size = if page.truthy() { page.to_number() } else { 50.0 };
            let count = rbx_net::js::max(1.0, rbx_net::js::min(100.0, size));
            let count = if count.is_nan() { 0 } else { count.trunc() as usize };
            return Ok(Js::arr(entries.into_iter().take(count).map(|(k, v)| json::obj([("key", Js::from(k)), ("value", Js::Num(v))])).collect()));
        }
        stores.set(&id, &key, req.get("value").clone(), clock);
        Ok(Js::Null)
    }
}

/// A GUI that stays in the PlayerGui when the character respawns (LayerCollector.ResetOnSpawn off).
fn kept_on_spawn(m: &DataModel, n: NodeId) -> bool {
    let class = m.class_name(n);
    ["ScreenGui", "BillboardGui", "SurfaceGui", "GuiMain"].iter().any(|c| class == *c) && m.get(n, sym("ResetOnSpawn")) == Some(Value::Bool(false))
}

/// SPAWN_HOLD_MS: how long after CharacterAdded a new character is let go (`Runtime::hold_spawn`); 0: not held at all.
fn spawn_hold_ms() -> f64 {
    static MS: std::sync::OnceLock<f64> = std::sync::OnceLock::new();
    *MS.get_or_init(|| std::env::var("SPAWN_HOLD_MS").ok().and_then(|v| v.trim().parse::<f64>().ok()).unwrap_or(500.0))
}
