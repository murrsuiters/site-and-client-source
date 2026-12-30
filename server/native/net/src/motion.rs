//! The host-only local motion (gameserver/local-motion.mjs): the page's
//! own input frames (0x08: x, z, jump) move a pose on a 15 Hz tick, which
//! the server sends back (0x09, `bridge::local_pose`) and to the game (a
//! diagnostic that predates the engine's own controls).

use crate::js;

const STEP: f64 = 1.0 / 15.0;
const SPEED: f64 = 9.0;
const GRAVITY: f64 = 53.0;
const JUMP_SPEED: f64 = 13.0;
/// The tick, in ms (setInterval(tick, STEP * 1000)).
pub const TICK_MS: f64 = STEP * 1000.0;

/// x, y, z and the stride phase.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pose {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub stride: f64,
}

#[derive(Debug, Default, Clone)]
pub struct LocalMotion {
    input_x: f64,
    input_z: f64,
    jump_held: bool,
    jump_requested: bool,
    last_input: f64,
    ticking: bool,
    x: f64,
    y: f64,
    z: f64,
    vertical_speed: f64,
    stride: f64,
}

impl LocalMotion {
    pub fn new() -> Self {
        Self::default()
    }

    fn pose(&self) -> Pose {
        Pose { x: self.x, y: self.y, z: self.z, stride: self.stride }
    }

    /// An input frame at `now` (ms). The first one sends the pose at once
    /// and starts the tick: Some(pose) then (the host starts its timer).
    pub fn input(&mut self, packet: [u8; 3], now: f64) -> Option<Pose> {
        self.input_x = (packet[0] as i8) as f64 / 127.0;
        self.input_z = (packet[1] as i8) as f64 / 127.0;
        let jumping = packet[2] == 1;
        self.jump_requested = self.jump_requested || (jumping && !self.jump_held);
        self.jump_held = jumping;
        self.last_input = now;
        if !self.ticking {
            self.ticking = true;
            return Some(self.pose());
        }
        None
    }

    /// One tick: the pose to send, if it moved.
    pub fn tick(&mut self, now: f64) -> Option<Pose> {
        let expired = now - self.last_input > 450.0;
        let dx = if expired { 0.0 } else { self.input_x };
        let dz = if expired { 0.0 } else { self.input_z };
        if self.jump_requested && !expired && self.y == 0.0 {
            self.vertical_speed = JUMP_SPEED;
        }
        self.jump_requested = false;
        if dx == 0.0 && dz == 0.0 && self.vertical_speed == 0.0 && self.y == 0.0 && self.stride == 0.0 {
            return None;
        }
        let scale = SPEED * STEP / js::max(1.0, js::hypot(&[dx, dz]));
        let next_x = js::max(-6.0, js::min(6.0, self.x + dx * scale));
        let next_z = js::max(-8.0, js::min(7.0, self.z + dz * scale));
        self.stride = if next_x == self.x && next_z == self.z { 0.0 } else { (self.stride + 0.88) % (std::f64::consts::PI * 2.0) };
        self.x = next_x;
        self.z = next_z;
        if self.vertical_speed != 0.0 || self.y != 0.0 {
            self.y = js::max(0.0, self.y + self.vertical_speed * STEP);
            self.vertical_speed = if self.y == 0.0 { 0.0 } else { self.vertical_speed - GRAVITY * STEP };
        }
        Some(self.pose())
    }
}
