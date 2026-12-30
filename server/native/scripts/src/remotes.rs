//! Remote events and functions, tool events and chat from a client
//! (`gameserver/remotes.mjs`): what the server does with them. Decoding
//! them from the client's packets and encoding the server's (item 0x19,
//! Variants) is in [`crate::wire`].

use crate::json::Js;
use crate::runtime::{ref_of, Outbound, Runtime};
use rbx_model::{sym, DataModel, NodeId, Value};
use std::collections::HashMap;

/// A client's remotes (`attachRemotes`): its Player, and the calls it waits on.
pub struct Remotes {
    pub player: NodeId,
    /// InvokeClient: call id -> the runtime's token.
    pending: HashMap<u64, u64>,
    next_call: f64,
    /// OnServerInvoke: the runtime's token -> (the RemoteFunction, the client's call id).
    invoking: HashMap<u64, (NodeId, Js)>,
    /// InvokeServer calls to a RemoteFunction whose OnServerInvoke isn't set yet: as on Roblox they wait for it
    /// (OHIO's menu asks for its data and to spawn before the server's PlayerManager sets its handler).
    waiting: Vec<(NodeId, Js, Vec<Js>)>,
    /// The game's CumEvent (every shot is sent on to every player, who makes the drops): a bucket of shots, refilled over time.
    cum_tokens: f64,
    cum_at: std::time::Instant,
}

/// CumEvent: a player may fire CUM_BURST shots at once and CUM_PER_SECOND on average (someone spamming it filled everyone's screen with
/// streaks and dropped the frame rate of the whole server; more shots are dropped).
const CUM_BURST: f64 = 8.0;
const CUM_PER_SECOND: f64 = 4.0;

/// How many InvokeServer calls a client may have waiting for an OnServerInvoke (more fail at once).
const MAX_WAITING_INVOKES: usize = 64;

/// What a client is sent (`sendEvent(node, eventName, values)`).
#[derive(Clone, Debug)]
pub struct ClientEvent {
    pub node: NodeId,
    pub event: String,
    pub values: Vec<Js>,
}

impl Remotes {
    /// A client attaches (its Player is in the game).
    pub fn attach(r: &mut Runtime, player: NodeId) -> Remotes {
        r.clients.push(player);
        Remotes { player, pending: HashMap::new(), next_call: 1.0, invoking: HashMap::new(), waiting: Vec::new(), cum_tokens: CUM_BURST, cum_at: std::time::Instant::now() }
    }

    /// The client left: its waiting InvokeClient calls fail.
    pub fn close(&mut self, r: &mut Runtime) {
        if let Some(i) = r.clients.iter().position(|&p| p == self.player) {
            r.clients.remove(i);
        }
        for (_, token) in self.pending.drain() {
            r.invoke_client_done(token, Err("Player has left".into()));
        }
    }

    fn player_ref(&self) -> Js {
        ref_of(self.player)
    }

    /// A decoded client event (`handle(node, event, values)`); key is "Class.Event".
    pub fn handle(&mut self, r: &mut Runtime, m: &mut DataModel, node: NodeId, key: &str, values: &[Js]) -> Vec<ClientEvent> {
        let v = |i: usize| values.get(i).cloned().unwrap_or(Js::Undef);
        let mut out = Vec::new();
        match key {
            "RemoteEvent.OnRemoteServerEvent" | "UnreliableRemoteEvent.OnRemoteServerEvent" => {
                if key.starts_with("RemoteEvent") && m.name(node).is("TargetPointRelay") && m.parent(node).is_some_and(|p| m.class_name(p) == "Tool") {
                    let point = v(0).at(0).get("$v3").clone();
                    let character = m.get(self.player, sym("Character")).and_then(|c| c.as_ref());
                    let humanoid = character.and_then(|c| m.children(c).find(|&x| m.class_name(x) == "Humanoid"));
                    if let (Some(p), Some(h)) = (point.numbers().filter(|_| point.truthy()), humanoid) {
                        m.put(h, sym("TargetPoint"), crate::values::value_of(&Js::nums(&p)));
                    }
                    return out;
                }
                // A click on a GUI button (tools/client-scripts/gui-click-relay; remotes.mjs guiClick).
                if key.starts_with("RemoteEvent") && m.name(node).is("GuiClick") && m.parent(node).is_some_and(|p| m.name(p).is("GuiClickRelay") && m.parent(p).is_some_and(|pp| m.class_name(pp) == "StarterPlayerScripts")) {
                    self.gui_click(r, m, &v(0));
                    return out;
                }
                if key.starts_with("RemoteEvent") && m.name(node).is("CumEvent") {
                    let now = std::time::Instant::now();
                    self.cum_tokens = (self.cum_tokens + now.duration_since(self.cum_at).as_secs_f64() * CUM_PER_SECOND).min(CUM_BURST);
                    self.cum_at = now;
                    if self.cum_tokens < 1.0 {
                        return out;
                    }
                    self.cum_tokens -= 1.0;
                }
                let mut args = vec![self.player_ref()];
                args.extend(v(0).as_arr().map(|a| a.iter().map(|x| resolve_enums(&r.api, x)).collect::<Vec<_>>()).unwrap_or_default());
                r.fire_event(node, "OnServerEvent", &args);
            }
            "RemoteFunction.RemoteOnInvokeServer" => {
                let call_id = v(0);
                let mut args = vec![self.player_ref()];
                args.extend(v(2).as_arr().map(|a| a.iter().map(|x| resolve_enums(&r.api, x)).collect::<Vec<_>>()).unwrap_or_default());
                if !r.has_callback(node, "OnServerInvoke") && self.waiting.len() < MAX_WAITING_INVOKES {
                    self.waiting.push((node, call_id, args));
                    return out;
                }
                match r.invoke_callback(node, "OnServerInvoke", args) {
                    Ok(token) => {
                        self.invoking.insert(token, (node, call_id));
                    }
                    Err(e) => out.push(ClientEvent { node, event: "RemoteOnInvokeError".into(), values: vec![call_id, Js::from(e)] }),
                }
            }
            "RemoteFunction.RemoteOnInvokeSuccess" => {
                if let Some(token) = self.pending.remove(&v(0).to_number().to_bits()) {
                    r.invoke_client_done(token, Ok(v(1)));
                }
            }
            "RemoteFunction.RemoteOnInvokeError" => {
                if let Some(token) = self.pending.remove(&v(0).to_number().to_bits()) {
                    r.invoke_client_done(token, Err(v(1).to_js_string()));
                }
            }
            // The web client reports what the mouse does on a part with a ClickDetector as one event, MouseActionReplicated(player, action): 0 a click,
            // 1 the mouse came onto the part, 2 it went off it (3 a right click). The detector's own event fires on the server with this player, as on
            // Roblox (tic-tac-toe's squares, the chess table's start button and pieces); the player is the session's, never the client's word.
            // A click is only taken from within the detector's MaxActivationDistance (32 unless set; with room for lag) of what it is in, as
            // Roblox's server checks: a changed client could otherwise click every detector in the map from anywhere.
            "ClickDetector.MouseActionReplicated" => {
                if m.class_name(node) != "ClickDetector" || !self.within_reach(m, node, 32.0) {
                    return out;
                }
                let event = match v(1).to_number() as i64 {
                    0 => "MouseClick",
                    1 => "MouseHoverEnter",
                    2 => "MouseHoverLeave",
                    3 => "RightMouseClick",
                    _ => return out,
                };
                let player = self.player_ref();
                r.emit(m, node, event, vec![player]);
            }
            // A ProximityPrompt the player used (the web client decides when, from the key and the prompt's distance and line of sight, as on
            // Roblox): the prompt's own event fires on the server with this player, and ProximityPromptService's with the prompt and the player
            // (OHIO's loot crates, doors and shops listen to those). The player is the session's; a prompt that is off, or far from the
            // player's character, is ignored.
            "ProximityPrompt.TriggeredActionReplicated"
            | "ProximityPrompt.TriggerEndedActionReplicated"
            | "ProximityPrompt.ButtonHoldBeganActionReplicated"
            | "ProximityPrompt.ButtonHoldEndedActionReplicated" => {
                let (event, service_event) = match key {
                    "ProximityPrompt.TriggeredActionReplicated" => ("Triggered", "PromptTriggered"),
                    "ProximityPrompt.TriggerEndedActionReplicated" => ("TriggerEnded", "PromptTriggerEnded"),
                    "ProximityPrompt.ButtonHoldBeganActionReplicated" => ("PromptButtonHoldBegan", "PromptButtonHoldBegan"),
                    _ => ("PromptButtonHoldEnded", "PromptButtonHoldEnded"),
                };
                if m.class_name(node) != "ProximityPrompt" || !self.prompt_usable(m, node) {
                    return out;
                }
                let player = self.player_ref();
                r.emit(m, node, event, vec![player.clone()]);
                if let Some(service) = m.service("ProximityPromptService") {
                    r.emit(m, service, service_event, vec![ref_of(node), player]);
                }
            }
            // Only a tool this player holds (in its character): a changed client could name anyone's tool.
            "Tool.Activated" | "Tool.Deactivated" => {
                let character = m.get(self.player, sym("Character")).and_then(|c| c.as_ref());
                if m.class_name(node) != "Tool" || character.is_none() || m.parent(node) != character {
                    return out;
                }
                let event = key.split('.').nth(1).unwrap();
                r.emit(m, node, event, vec![]);
            }
            "TextChatService.ClientToServerMessageReplicateSignalV2" | "TextChatService.ClientToServerMessageReplicateSignalV3" | "TextChatService.ClientToServerMessageReplicateSignalV4" => {
                r.chat_message(m, self.player, node, &v(0), &v(2), &v(4), &v(3));
            }
            _ => {}
        }
        out
    }

    /// Whether this player may use the prompt now: it is on (Enabled, true unless set), it is in the game, and the player's character is
    /// within its activation distance (with room for lag) of what the prompt is in (a part, an attachment's part, a model's primary part).
    fn prompt_usable(&self, m: &DataModel, prompt: NodeId) -> bool {
        if m.get(prompt, sym("Enabled")).and_then(|v| v.as_bool()) == Some(false) || m.top_service(prompt).is_none() {
            return false;
        }
        self.within_reach(m, prompt, 10.0)
    }

    /// Whether this player's character is within `node`'s MaxActivationDistance (`default` when unset), with room for lag, of what
    /// `node` is in (a part, an attachment's part, a model's primary part). Nothing with a position: allowed.
    fn within_reach(&self, m: &DataModel, node: NodeId, default: f64) -> bool {
        let prompt = node;
        let character = m.get(self.player, sym("Character")).and_then(|c| c.as_ref());
        let root = character.and_then(|c| m.children(c).find(|&x| m.name(x).is("HumanoidRootPart")));
        let Some(root_cf) = root.and_then(|x| crate::values::cframe_of(m, x)) else { return false };
        let mut at = m.parent(prompt);
        let mut part_cf = None;
        for _ in 0..4 {
            let Some(p) = at else { break };
            if let Some(cf) = crate::values::cframe_of(m, p) {
                part_cf = Some(cf);
                break;
            }
            if m.class_name(p) == "Model" {
                if let Some(cf) = m.get(p, sym("PrimaryPart")).and_then(|v| v.as_ref()).and_then(|pp| crate::values::cframe_of(m, pp)) {
                    part_cf = Some(cf);
                    break;
                }
            }
            at = m.parent(p);
        }
        // Nothing with a position (a prompt in a folder): allowed, as there is nothing to measure.
        let Some(cf) = part_cf else { return true };
        let range = m.get(prompt, sym("MaxActivationDistance")).and_then(|v| v.as_number()).unwrap_or(default).clamp(0.0, 1000.0);
        let d = ((cf[0] - root_cf[0]).powi(2) + (cf[1] - root_cf[1]).powi(2) + (cf[2] - root_cf[2]).powi(2)).sqrt();
        d <= range * 1.5 + 15.0
    }

    /// `guiClick([button, name, x, y])`: the button's own event fires on the
    /// server, if it is a TextButton or ImageButton in this player's PlayerGui.
    fn gui_click(&mut self, r: &mut Runtime, m: &mut DataModel, args: &Js) {
        // Instances arrive as {"$i": node} (wire.rs, as remotes.mjs's values).
        let Some(button) = args.at(0).get("$i").as_num().map(|i| NodeId(i as u32)) else { return };
        let name = args.at(1).to_js_string();
        if m.is_destroyed(button) || !["MouseButton1Click", "MouseButton2Click", "MouseButton1Down", "MouseButton1Up", "Activated"].contains(&name.as_str()) {
            return;
        }
        let class = m.class_name(button);
        if !(class == "TextButton" || class == "ImageButton") {
            return;
        }
        let mut p = m.parent(button);
        while let Some(n) = p {
            if m.class_name(n) == "PlayerGui" && m.parent(n) == Some(self.player) {
                break;
            }
            p = m.parent(n);
        }
        if p.is_none() {
            return;
        }
        let num = |i: usize| {
            let x = args.at(i).clone();
            if matches!(x, Js::Num(_)) && x.to_number().is_finite() { x } else { Js::Num(0.0) }
        };
        let xy = if name == "MouseButton1Down" || name == "MouseButton1Up" { vec![num(2), num(3)] } else { vec![] };
        r.emit(m, button, &name, xy);
    }

    /// The client reparents one of its tools (equip / unequip).
    pub fn tool_parent(&mut self, r: &mut Runtime, m: &mut DataModel, tool: NodeId, parent: NodeId) {
        if m.parent(tool) != Some(parent) {
            let _ = r.set_parent(m, tool, Some(parent));
        }
    }

    /// InvokeServer calls that waited for an OnServerInvoke: the ones whose callback is set now go to the scripts
    /// (a RemoteFunction that left the game fails them).
    pub fn retry_waiting(&mut self, r: &mut Runtime, m: &DataModel) -> Vec<ClientEvent> {
        let mut out = Vec::new();
        if self.waiting.is_empty() {
            return out;
        }
        let mut keep = Vec::new();
        for (node, call_id, args) in std::mem::take(&mut self.waiting) {
            if !m.exists(node) || m.is_destroyed(node) {
                out.push(ClientEvent { node, event: "RemoteOnInvokeError".into(), values: vec![call_id, Js::from("OnServerInvoke is not set")] });
            } else if r.has_callback(node, "OnServerInvoke") {
                match r.invoke_callback(node, "OnServerInvoke", args) {
                    Ok(token) => {
                        self.invoking.insert(token, (node, call_id));
                    }
                    Err(e) => out.push(ClientEvent { node, event: "RemoteOnInvokeError".into(), values: vec![call_id, Js::from(e)] }),
                }
            } else {
                keep.push((node, call_id, args));
            }
        }
        self.waiting = keep;
        out
    }

    /// The runtime's outbound messages for this client: what to send it.
    /// `can_send(node)`: whether the client has the instance (else an
    /// InvokeClient fails at once, as in Node.js).
    pub fn outbound(&mut self, r: &mut Runtime, o: &Outbound, can_send: &dyn Fn(NodeId) -> bool) -> Option<ClientEvent> {
        match o {
            Outbound::Fire { player, node, values } if *player == self.player => Some(ClientEvent { node: *node, event: "OnClientEvent".into(), values: vec![Js::arr(values.clone())] }),
            Outbound::Event { player, node, event, values } if *player == self.player => Some(ClientEvent { node: *node, event: event.clone(), values: values.clone() }),
            Outbound::Invoke { player, node, values, token } if *player == self.player => {
                let call = self.next_call;
                self.next_call += 1.0;
                if !can_send(*node) {
                    r.invoke_client_done(*token, Err("InvokeClient could not be sent".into()));
                    return None;
                }
                self.pending.insert(call.to_bits(), *token);
                Some(ClientEvent { node: *node, event: "RemoteOnInvokeClient".into(), values: vec![Js::Num(call), Js::arr(values.clone())] })
            }
            Outbound::Invoked { token, result } => {
                let (node, call_id) = self.invoking.remove(token)?;
                Some(match result {
                    Ok(values) => ClientEvent { node, event: "RemoteOnInvokeSuccess".into(), values: vec![call_id, Js::arr(values.clone())] },
                    Err(e) => ClientEvent { node, event: "RemoteOnInvokeError".into(), values: vec![call_id, Js::from(e.clone())] },
                })
            }
            _ => None,
        }
    }
}

#[allow(dead_code)]
fn unused(_: Value) {}

/// A client's EnumItems arrive as `{ $enumIndex, v }` (wire.rs): the enum's name comes from the schema's list, the item's from the API.
fn resolve_enums(api: &crate::api::Api, v: &Js) -> Js {
    match v {
        Js::Arr(a) => Js::arr(a.iter().map(|x| resolve_enums(api, x)).collect()),
        Js::Obj(o) => {
            if o.has("$enumIndex") {
                let index = v.get("$enumIndex").to_number() as usize;
                let value = v.get("v").to_number();
                return match rbx_replication::schema::schema().enums.get(index) {
                    Some(name) => crate::runtime::enum_out(api, name, value),
                    None => Js::Num(value),
                };
            }
            if o.iter().any(|(k, _)| k.starts_with('$')) {
                return v.clone();
            }
            let mut out = crate::json::Obj::new();
            for (k, x) in o.iter() {
                out.set(k, resolve_enums(api, x));
            }
            Js::object(out)
        }
        _ => v.clone(),
    }
}
