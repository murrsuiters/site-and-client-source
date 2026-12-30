//! Where the network hands off to the game (the DataModel, replication and
//! scripts of stages L.2, L.3, L.5): the points where rna-game.mjs calls
//! into the place.
//!
//! The session does the transport itself: framing, control streams and
//! lanes, datagram ping and time sync, the game channel's records, protocol
//! sync and place verification, and the SUBMIT_TICKET check. It asks the
//! game whether a ticket is valid (`accept_ticket`), opens the reply stream
//! (7, headed with the game channel), and then hands the join over
//! (`joined`): from there the game sends the place (join data, character,
//! completion tags) with `Session::send_record(REPLY_STREAM, packet)`.

use crate::session::Session;
use std::any::Any;
use std::rc::Rc;

/// A join ticket the game accepted.
pub struct Join {
    pub ticket: String,
    /// The ticket's UserId and place, as the main process issued them.
    pub user_id: Option<f64>,
    pub place_id: Option<f64>,
    /// Whatever the game keeps about this join (the ticket's entry, ...).
    pub data: Rc<dyn Any>,
}

impl std::fmt::Debug for Join {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Join").field("user_id", &self.user_id).field("place_id", &self.place_id).finish_non_exhaustive()
    }
}

/// The game side of a session. Every method but `accept_ticket` runs with
/// the session free, so it may send, close, or touch other sessions.
pub trait Game {
    /// A SUBMIT_TICKET arrived after protocol sync (0x90) and place
    /// verification (0x92): the join it belongs to, or None to refuse it
    /// (the session stays open, as in Node.js; a later ticket may still be
    /// accepted). Called while the session is busy reading: it must not use
    /// the session (`origin` is the WebSocket request's Origin header).
    fn accept_ticket(&self, ticket: &str, origin: Option<&str>) -> Option<Join>;

    /// The ticket was accepted and the reply stream is open: send the join
    /// (rna-game.mjs: preparePlace, the join packets, live replication, ...).
    fn joined(&self, session: &Session, join: &Rc<Join>);

    /// A reliable game packet from the client (every record of the game
    /// channel, before and after the join: 0x90, 0x92, 0x8a, 0xF1, ...).
    fn packet(&self, _session: &Session, _packet: &[u8]) {}

    /// A whole physics packet (after the join), normalized to
    /// `lane | seq low | 00 | item` (physics.rs decodes it).
    fn physics(&self, _session: &Session, _datagram: &[u8]) {}

    /// Any datagram (after the join), for unreliable remote events
    /// (`datagrams::unreliable_packet`).
    fn datagram(&self, _session: &Session, _payload: &[u8]) {}

    /// Host-only input from the page (after the join): x, z, jump (local-motion.mjs).
    fn local_input(&self, _session: &Session, _input: [u8; 3]) {}

    /// The session ended (the player left, timed out, was kicked).
    fn closed(&self, _session: &Session, _join: Option<&Rc<Join>>) {}
}
