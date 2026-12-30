// Join script construction.
//
// The field names here are the ones the engine actually reads out of the join
// reply. They were recovered from the string table of the mirrored
// WebClient.wasm (the cluster containing UdmuxEndpoints / NetStackConfig /
// ServerConnections / MachineAddress), and the RbxTransport ones from the
// PlayerConfigurer log lines:
//
//   "Received RbxTransport port without token (local test, no RUPP)."
//
// Anything not listed there is included because older join scripts carry it and
// the client ignores unknown keys.

import crypto from "node:crypto";

export function buildJoinScript({
  placeId = 1818,
  universeId = 0,
  jobId = crypto.randomUUID(),
  userId = 1,
  userName = "local",
  displayName = "local",
  host = "127.0.0.1",
  gamePort = 53640,
  httpBase = "http://localhost:8080",
  ticket = "local-ticket",
  sessionId = crypto.randomUUID(),
  netStackToken = "",
  transport = "rna" // "rna" (web client) or "raknet" (native client)
} = {}) {
  const rbxTransportPort = transport === "rna" ? gamePort : 0;
  // JOIN_PATCH: JSON merged over the join script (experiments). Values that
  // are objects merge one level deep.
  const patch = JSON.parse(process.env.JOIN_PATCH || "{}");
  const script = buildBase();
  for (const [key, value] of Object.entries(patch)) {
    script[key] = value && typeof value === "object" && !Array.isArray(value) && typeof script[key] === "object"
      ? { ...script[key], ...value } : value;
  }
  return script;

  function buildBase() {
  return {
    // identity
    Ticket: ticket,
    ClientTicket: ticket,
    SessionId: sessionId,
    UserId: userId,
    UserName: userName,
    DisplayName: displayName,
    MembershipType: 0,
    AccountAge: 0,
    RobloxLocale: "en_us",
    GameLocale: "en_us",
    ChatStyle: "Classic",
    // Chat permissions, as a stock join for an adult account: without
    // GameChatType "Enabled" CanUserChatAsync is false on the client and
    // Roblox's chat window never opens.
    GameChatType: "Enabled",
    SuperSafeChat: false,
    FlexibleChatEnabled: false,
    IsUnknownOrUnder13: false,
    AgeChecked: 1,
    WhoCanWhisperChatWithMeInExperiences: "AllUsers",

    // place
    PlaceId: placeId,
    UniverseId: universeId,
    GameId: jobId,
    CreatorId: 1,
    CreatorType: "User",
    CreatorTypeEnum: "User",
    IsTeleport: false,
    BaseUrl: `${httpBase}/`,

    // server address (RakNet / native path)
    MachineAddress: host,
    ServerPort: gamePort,
    ClientPort: 0,
    GameFqdn: host,
    ServerConnections: [{ Address: host, Port: gamePort }],
    UdmuxEndpoints: [],
    IsLocalDebugRcc: true,

    // The browser reads both transport-selection fields from the top level.
    NetStackPort: rbxTransportPort,
    NetStackTokenValue: netStackToken,
    // Stock shape (from a stock join reply): URL-encoded JSON with the
    // server's transport capabilities. With `caps` the client uses the stock
    // transport mode (0x0A time-sync datagrams, no class-06 fallback streams);
    // without it, it falls back (task 1.11). pubKey and certHashes stay empty.
    // STOCK_NETSTACK=0 restores the old plain-JSON form (fallback mode).
    NetStackConfig: process.env.STOCK_NETSTACK !== "0"
      ? encodeURIComponent(JSON.stringify({ port: gamePort, caps: process.env.NETSTACK_CAPS || "1a0ddbc750f3189e", certHashes: [] }))
      : JSON.stringify({ NetStackPort: gamePort, NetStackTokenValue: "", ClientPublicKeyData: "", EphemeralEarlyPubKey: "", TokenValue: "" }),

    // Legacy web client transport fields.
    rbxTransportPort: rbxTransportPort,
    RbxTransportConfig: {
      rbxTransportPort: rbxTransportPort,
      rbxTransportServerPort: rbxTransportPort,
      rbxTransportToken: "",
      ephemeralEarlyPublicKey: "",
      serverCapabilities: {}
    },

    JoinData: {
      UserId: userId,
      UserName: userName,
      DisplayName: displayName,
      PlaceId: placeId,
      GameId: jobId,
      AccountAge: 0,
      MembershipType: "None",
      LocaleId: "en_us",
      IsTeleportedIn: false
    }
  };
  }
}

/**
 * Body of POST /v1/join-game.
 *
 * Shape captured from the live endpoint (gamejoin.roblox.com, unauthenticated):
 *
 *   {"jobId":null,"status":12,"statusData":null,"joinScriptUrl":null,
 *    "authenticationUrl":null,"authenticationTicket":null,
 *    "message":"Unable to join Game 212","joinScript":null,
 *    "joinTicket":null,"queuePosition":0}
 *
 * status is an enum: 0 is the "waiting for a server, poll again" state, which is
 * why a 0 here leaves the client on "Waiting for an available server".
 */
export function buildJoinResponse(script, { mode = "inline", status = 2, message = "", jobId } = {}) {
  const base = {
    jobId: jobId ?? script.GameId,
    status,
    statusData: null,
    joinScriptUrl: null,
    authenticationUrl: null,
    authenticationTicket: null,
    message,
    joinScript: null,
    joinTicket: null,
    queuePosition: 0
  };
  if (mode === "url") {
    return { ...base, joinScriptUrl: `${script.BaseUrl}joinscript.json?placeId=${script.PlaceId}` };
  }
  if (mode === "string") {
    return { ...base, joinScript: JSON.stringify(script) };
  }
  return { ...base, joinScript: script };
}
