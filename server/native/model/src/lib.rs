//! The server's DataModel: the Rust side of
//! `gameserver/server-runtime.mjs`'s `ServerDataModel` and `Node`, over a
//! place read by `rbx-place`. See also `native/model/README.md`.
//!
//! # Nodes over the place, copy on write
//!
//! A [`DataModel`] is made from an `Arc<Place>`. Every instance of the place
//! is a node from the start ([`NodeId::of_place`]), but has no state of its
//! own until something changes it: its class, parent, children and
//! property values are read from the place. GOATED(ECH)'s 1.38 million
//! instances (mostly animation Poses nobody touches) cost the DataModel
//! nothing until a script writes to one. A written node keeps only what
//! changed; the rest is still read from the place. Several servers of one
//! place (K.9) share the `Place` and each keeps only its own changes
//! (`DataModel` is `Clone`: a server's DataModel is a copy of the prepared
//! one).
//!
//! Nodes made later ([`DataModel::new_instance`], [`DataModel::clone_node`],
//! [`DataModel::import`] of a file's instances) have their state here; a
//! clone of a place instance keeps reading its unchanged values from the
//! place too.
//!
//! # What L.5 (scripts) uses
//!
//! - Properties by name: [`DataModel::get`], [`DataModel::set`] (records the
//!   change, fires Changed; Humanoid Died), [`DataModel::props`] (all, in
//!   order), names interned as [`Sym`] ([`sym`]). Values are [`Value`]s in
//!   the place file's shapes (Node.js keeps the same; replication encodes them).
//! - The tree: [`DataModel::parent`], [`DataModel::children`],
//!   [`DataModel::set_parent`] (Roblox's checks: locked, descendant),
//!   [`DataModel::new_instance`], [`DataModel::clone_node`],
//!   [`DataModel::destroy`], [`DataModel::service`],
//!   [`DataModel::find_first_child`], [`DataModel::full_name`].
//! - Attributes ([`DataModel::attributes`], [`DataModel::set_attribute`])
//!   and tags ([`DataModel::tags`], [`DataModel::tagged`]).
//! - Events nodes fire (ChildAdded, ChildRemoved, DescendantAdded,
//!   PlayerAdded, Changed, AttributeChanged, Destroying, Died, Equipped,
//!   Unequipped): [`DataModel::keep_events`], [`DataModel::take_events`].
//!
//! # What the replicator uses
//!
//! Every change is recorded ([`Change`]: new, parent, property, attribute,
//! terrain) for each [`Subscriber`] ([`DataModel::subscribe`],
//! [`DataModel::take_changes`]) once recording starts
//! ([`DataModel::start_recording`], after the place is prepared: what is
//! there before is every player's initial data). Nodes that came with the
//! place remember which properties and attributes were set since
//! ([`DataModel::changed_keys`]), so a joining player gets them on top of
//! the initial data; [`DataModel::rev`] says when a node's record must be
//! encoded again.

mod model;
mod names;
mod value;

pub use model::{Change, Children, DataModel, Entry, Event, NodeId, NodeSet, Subscriber};
pub use names::{sym, Sym};
pub use rbx_place::attributes::Attribute;
pub use value::{Blob, FontFace, Physical, Stored, Text, Value};

#[cfg(test)]
mod tests;
