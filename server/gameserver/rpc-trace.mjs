// RPC trace: off by default.
//
// RPC_TRACE=<prefix> records, for each server's script runtime, every line it
// exchanges with luau-host and every call into it from outside (the scripts
// starting, players joining and leaving, remote events, touches, client
// physics, timers firing), as JSON lines in <prefix>-<placeId>-<n>.jsonl.
// tools/rust/rpc-trace.mjs replays a trace into the Rust server's runtime
// (native/scripts, `trace-replay`) and compares its answers with these.
//
// Each line: { t, ms, ... } where ms is Date.now() when it happened (the
// replay runs the Rust runtime's clock on it), and t is one of
//   in       a line from luau-host (l)                 out   a line to luau-host (l)
//   call     a call into the runtime from outside (fn, a: its arguments, marshalled)
//   ret      what that call made (fn, r)
//   timer    a timer of the runtime firing (k, and what it is for)
//   start    the runtime was made (placeId, startedAt, env)
//   live     live replication (live-replication.mjs, rna-game.mjs): a
//            session's attach (s: its UserId, identity), each flush, each
//            packet queued (b: base64); warmRecords' starts and steps; a
//            wire id given outside it (alloc)
//
// RPC_DETERMINISTIC=1 (the comparison sets it on both engines): the game's
// JobId and BrickColor.random() come from a fixed seed instead of
// crypto.randomUUID() and Math.random(), so both engines give the same answers.
import { openSync, writeSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const PREFIX = process.env.RPC_TRACE || null;
let count = 0;

/** A trace writer for a new runtime, or null when tracing is off. */
export function openTrace(placeId) {
  if (!PREFIX) return null;
  const file = `${PREFIX}-${placeId ?? "none"}-${++count}.jsonl`;
  try { mkdirSync(dirname(file), { recursive: true }); } catch {}
  const fd = openSync(file, "w");
  const write = (entry) => {
    entry.ms = Date.now();
    writeSync(fd, JSON.stringify(entry) + "\n");
  };
  write.file = file;
  return write;
}

export const DETERMINISTIC = process.env.RPC_DETERMINISTIC === "1";

/**
 * The settings the game was run with that shape the place and its players
 * (CHARACTER_SCRIPTS, SERVER_SET, ...), for the trace's start: the replay
 * prepares the place with the same. Nothing that looks like a secret.
 */
export function traceEnv() {
  return Object.fromEntries(Object.entries(process.env)
    .filter(([k]) => /^[A-Z][A-Z0-9_]*$/.test(k) && !/KEY|SECRET|TOKEN|COOKIE|PASS|AUTH|CREDENTIAL/.test(k)));
}

/**
 * The deterministic random sequence (RPC_DETERMINISTIC=1): a 32-bit LCG
 * (Numerical Recipes), as a number in [0, 1). The Rust runtime has the same.
 */
export function deterministicRandom(state) {
  state.seed = (Math.imul(state.seed >>> 0, 1664525) + 1013904223) >>> 0;
  return state.seed / 4294967296;
}
