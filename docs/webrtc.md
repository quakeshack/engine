# WebRTC Implementation

This document details the WebRTC implementation for peer-to-peer networking in the QuakeShack engine.

## Overview

The WebRTC implementation allows clients to connect directly to each other for multiplayer games, minimizing latency by avoiding a central game server relay. A dedicated "Signaling Server" (Cloudflare Worker) is used only for the initial connection handshake (SDP offer/answer exchange).

## Architecture

```
                                  +---------------------+
                                  |   Signaling Server  |
                                  | (Cloudflare Worker) |
                                  +----------+----------+
                                             ^
                                             | WebSocket (WSS)
                                             |
                  +--------------------------+-------------------------+
                  |                                                    |
         +--------v--------+                                  +--------v--------+
         |     Host        |                                  |     Client      |
         | (WebRTCDriver)  |<----- P2P Data Channels -------->| (WebRTCDriver)  |
         +-----------------+       (UDP/SCTP)                 +-----------------+
```

### Components

1.  **WebRTCDriver (`source/engine/network/NetworkDrivers.ts`)**:
    *   Implements the `BaseDriver` interface.
    *   Handles signaling handshake via WebSocket.
    *   Manages `RTCPeerConnection` and `RTCDataChannel`s.
    *   Supports Mesh topology (every peer connects to every other peer).

2.  **Signaling Server (`master-server/src/index.js`)**:
    *   Cloudflare Worker using Durable Objects and WebSocket Hibernation.
    *   Facilitates the exchange of connection information (Session IDs, SDP Offers/Answers, ICE Candidates).
    *   Maintains a list of active sessions for the server browser.
    *   **Note**: This replaces previous local Node.js/Express `signaling.mjs` implementations.

## WebRTCDriver Implementation

The driver acts as both a client (connecting to signaling) and a peer manager.

*   **Initialization**: Defaults to connecting to `ws://{hostname}:8787/signaling` (local dev) or production URL.
*   **Connection URI**:
    *   `webrtc://host` or `host`: Creates a new session.
    *   `webrtc://<sessionId>` or `<sessionId>`: Joins an existing session.
*   **Data Channels**:
    *   Uses two channels per peer:
        1.  `reliable`: Ordered, reliable transmission (e.g., game state, events).
        2.  `unreliable`: Unordered, unreliable transmission (e.g., player positions). The browser repeats nothing on it
            (`maxRetransmits: 0`): a repeated datagram arrives after newer ones and is refused, and after an outage of
            three seconds the repeats held a player at 60 frames per second up for three more.
    *   The browser sends more slowly when the network loses packets, and queues the rest. While more than 4000 bytes wait
        in the queue of `unreliable` (`WebRTCDriver.MAX_UNRELIABLE_BACKLOG`), the driver drops unreliable messages instead of
        adding to it: without that the world a client sees is seconds old in a big scene on a bad connection. For the engine a
        dropped message is a lost one. What counts is the queue before the current task sent anything: several datagrams the
        host carries at once, after a slow frame, are sent together or not at all.
    *   What the engine sends on them, on this driver as on every other:
        *   Each datagram of the server to a client opens with `svc.datagram`, its sequence (`uint16`, counted per
            connection, never reset while it lasts). The reliable messages have none, and neither do those with voice
            (below), so a message without a number is not always a reliable one. `svc.serverdata` tells the client the
            sequence the next datagram will have.
        *   The client acknowledges them with `clc.ack`, in front of its next `clc.move` and in the same unreliable
            message: the newest sequence it took and a bit for each of the 32 before it. A datagram is named in many
            acknowledgements, so a lost one costs nothing. One that arrives after a newer one, or from the last map, is
            refused whole and not named: it counts as lost.
        *   The server (`DatagramLog`) remembers the last 64 datagrams of each client. `status` shows the share of the
            last 64 settled ones that were lost, and the ping, the time from sending a datagram to its acknowledgement.
        *   The client's `clc.move` carries its last three commands, the newest with an 8-bit sequence of its own that starts
            over on every map. The server runs those newer than the last one it took (`Server.ReadClientMove`): a late
            message runs nothing twice and sets nothing back, and up to two lost in a row are made up for by the next,
            impulses included. After 129 to 255 lost in a row the next ones look old, and up to 127 are refused before one
            runs again; that takes an outage of seconds and a display of 144 Hz or more, and was measured at up to a third
            of a second more standing still. The server takes no moves from a client that has not spawned: they are left
            over from the last map. The format is in `source/engine/network/MoveMessage.ts`.
        *   Voice chat travels in unreliable messages of its own in both directions, `clc.voicechat` and
            `svc.voicechat`, up to 1100 bytes with several packets of 20 ms in one, so that no network splits them up. They
            are not in the datagrams because a late datagram is refused whole, while a late voice packet may still be in
            time. The format is in `source/engine/network/VoiceMessage.ts`; the server decides who gets them
            (`source/engine/server/ServerVoice.ts`). A demo leaves them out.
        *   The two channels are not ordered with each other.
        *   What a lost datagram carried of the entities, the game's `clientdata` fields and the view angles goes out
            again, with the values of that moment (`PendingResends`): right again after a round trip and the next
            datagram. Sounds, particles, damage and unreliable client events in it are gone. A game sends the events
            that must arrive as `EventDelivery.reliable`, on the reliable channel
            ([game module contract](game-module-contract.md#current-behavior-worth-knowing)).
        *   A client that acknowledges nothing for 64 datagrams (a page in the background) is not sent anything again
            until it is heard; then it gets everything it may have missed.
        *   The format is in `source/engine/network/DatagramAcks.ts`.
*   **Protocol**:
    *   Encapsulates the standard Quake network protocol (3-byte header) over the DataChannel.
*   **Closing**:
    *   A side that closes a connection closes the reliable channel first, which delivers what was sent on it, and the
        `RTCPeerConnection` after that (at the latest after `CLOSE_TIMEOUT_MS`): closing the connection right away
        throws away the reason of a disconnect.
    *   When the host ends the game, `PeerRelay` tells the guests ("Server shutting down"), because the page closes their
        connections before the worker's own goodbye arrives (`docs/server-worker.md`, "Hosting for other players").
    *   The master server's `session-closed` can be faster than that goodbye, so a guest whose reliable channel is still
        open waits `SESSION_CLOSED_GRACE_MS` for it.
    *   Messages that arrived before the connection ended are still read (`NET.GetMessage`).
*   **Signaling socket lifetime**: the driver's own signaling WebSocket is open only while something
    needs it: a hosted session (or one being created), or a joined client's socket that is not
    disconnected yet (a joined client learns through it that its host left, by `peer-left`). When the
    last of them ends, by `Listen(false)`, by the client closing its socket or by the game ending under
    it (the host's `peer-left`, `session-closed`, a closed data channel), the driver sends
    `leave-session`, closes the socket and cancels its reconnect. While it is needed, a dropped socket is
    reopened every 5 seconds. `Shutdown` also stops the out-of-band ping probes, the host's out-of-band
    connections and its keep-alive. Each ping probe has a signaling socket of its own
    (`plans/session-ping-latency.md`), which `stopSessionPing` closes.

## Signaling Protocol

The signaling server communicates via JSON messages over WebSocket.

**Endpoint**: `/signaling`

### Client -> Server Messages

| Type | Payload Attributes | Description |
| :--- | :--- | :--- |
| `create-session` | `sessionId` (opt), `isPublic` (bool), `serverInfo` (obj), `hostToken` (opt) | Create a new game session. `hostToken` allows reconnection. |
| `join-session` | `sessionId` | Join an existing session by ID. |
| `offer` | `targetPeerId`, `offer` (SDP) | Forward WebRTC Offer to a specific peer. |
| `answer` | `targetPeerId`, `answer` (SDP) | Forward WebRTC Answer to a specific peer. |
| `ice-candidate` | `targetPeerId`, `candidate` (ICE) | Forward ICE Candidate to a specific peer. |
| `update-server-info` | `serverInfo` | Update server metadata (map, player count, etc.) for the browser. |
| `ping` | - | Keep-alive to prevent session timeout. |
| `leave-session` | - | Gracefully leave the current session. |

### Server -> Client Messages

| Type | Payload Attributes | Description |
| :--- | :--- | :--- |
| `session-created` | `sessionId`, `peerId`, `isHost`, `hostToken`, `existingPeers` | Confirmation of session creation. |
| `session-joined` | `sessionId`, `peerId`, `isHost`, `peerCount`, `serverInfo` | Confirmation of joining a session. |
| `peer-joined` | `peerId`, `peerCount`, `isHost` | Notification that a new peer has joined the session. |
| `peer-left` | `peerId`, `peerCount` | Notification that a peer has disconnected. |
| `offer` | `fromPeerId`, `offer` | Incoming WebRTC Offer from another peer. |
| `answer` | `fromPeerId`, `answer` | Incoming WebRTC Answer from another peer. |
| `ice-candidate` | `fromPeerId`, `candidate` | Incoming ICE Candidate. |
| `session-closed` | `reason` | The session has ended (e.g., host left). |
| `error` | `error` | Error message description. |

## Session Management

*   **Host Authority**: The peer that creates the session is the "Host".
*   **Host Token**: A secure token returned to the host upon creation. Allows the host to reconnect and reclaim the session if their WebSocket drops.
*   **Stale Sessions**: Sessions with no activity (pings) for 60 seconds are automatically cleaned up by the Durable Object.
*   **Browser Integration**: Public sessions are automatically listed in the public server list (accessed via `/browser` WebSocket or `/list-servers` HTTP endpoint).

## Comparison with Old Implementation

*   **Signaling Server**: Moved from a standalone Node.js script (`signaling.mjs`) to the `master-server` Cloudflare Worker.
*   **Protocol**: Enhanced to support `hostToken` for reconnections and `serverInfo` for the server browser.
*   **Storage**: Uses Cloudflare Durable Objects storage instead of in-memory only.

## Usage

To host a game, start the client and use the following commands:

```
maxplayers 2
listen 1
coop 1
map e1m1
```

Once the game has started, you can use `invite` to generate an invite link.

To join a game:

```
connect <SessionID>
```

## Trying Out a Bad Connection

Console variables that make a connection worse than it is, for debugging:

| Variable | What it does | Where |
| :--- | :--- | :--- |
| `net_fakeloss` | Loses this share (0 to 1) of the unreliable messages this side sends. A cheat (`sv_cheats 1` while a server runs), so it is back at 0 after `map`, `connect` and `disconnect`: set it in the game | Every driver, single player included |
| `net_delay_send`, `net_delay_receive` | Holds messages back for this many milliseconds, without reordering them | WebSocket |
| `net_delay_send_jitter`, `net_delay_receive_jitter` | Random spread around the two, in milliseconds | WebSocket |

`net_fakeloss` counts where a message is sent (`NET.SendUnreliableMessage`). On a page that runs the server in a worker, the
two share one value: `0.2` loses a fifth of the server's datagrams to every player and a fifth of the local player's moves.
What the page only passes on for a remote player (`PeerRelay`) is not counted a second time; that player's own moves are lost
by the value set on their side. `status` shows the loss. Reliable messages are never lost, and nothing is late or
delayed: for that, the network itself has to be bad.

On Linux it can be made so without root, in a network namespace of its own. Everything a WebRTC game needs (the dedicated
server that serves the files, `wrangler dev` of the master server, Chromium) is started inside it:

```bash
unshare -Urn bash -c '
  ip link set lo up
  ip link add dummy0 type dummy && ip addr add 10.9.0.1/24 dev dummy0 && ip link set dummy0 up
  ip route add default dev dummy0   # Chromium offers the address of the default route
  # 5 % loss and 30 ms each way, for UDP only: files and signaling go over TCP
  tc qdisc add dev lo root handle 1: prio bands 3 priomap 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
  tc qdisc add dev lo parent 1:3 handle 30: netem limit 10000 delay 30ms loss 5%
  tc filter add dev lo parent 1: protocol ip u32 match ip protocol 17 0xff flowid 1:3
  exec bash'
```

Two pages on one machine only find each other there with `--disable-features=WebRtcHideLocalIpsWithMdns`.
