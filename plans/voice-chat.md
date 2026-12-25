# Voice chat: global or by proximity, with the game deciding who hears whom

## Status

**All four phases are done.** They were built in one session, at the developer's request, and are committed phase by phase. The
developer reviews them together.

- **PRs** (opened 2026-12-25), to be merged in this order: id1 https://github.com/quakeshack/game/pull/7 (with a merge commit, the engine's pointer names its
  commit), engine https://github.com/quakeshack/engine/pull/34, Hellwave https://github.com/quakeshack/hellwave-game/pull/8, its data https://github.com/quakeshack/hellwave-data/pull/2.
- **Branch:** `voice-chat`, from `origin/dev/2.0` (`a11137e2`), in the engine, `source/game/id1` and `source/game/hellwave`; in
  `data/hellwave` from `main`. It goes back into `dev/2.0` (decision 4), the four together: Hellwave and id1 need this engine.
- **Open:** how Firefox and Safari take the Opus options. The developer runs the test page on their devices
  ([Phase 1](#what-actually-shipped-in-phase-1-2026-12-25)). And whether the browser's question for the microphone may come up in
  the middle of a game: asked, built as "yes" for now ([Phase 2](#what-actually-shipped-in-phase-2-2026-12-25)).
  And whether Firefox lets a microphone into a 48 kHz `AudioContext` when the sound hardware runs at 44.1 kHz. It used to refuse that; if it
  still does, `VoiceCapture` needs a context at the hardware's rate and has to convert ([Review](#review-of-the-whole-branch-2026-12-25)).
- **Protocol:** this takes 50. Whichever branch raises the number second has to renumber
  ([parallel-sessions.md](parallel-sessions.md)).

## Context

The wish: players talk to each other in the game. A game can force proximity or global voice (global as in Half-Life 1), and
can mute players, for example the dead and spectating ones in Hellwave. Voice chat was parked as an idea in
[plan-file-sync.md](plan-file-sync.md); there is no code for it.

### What is there (read from the code on 2026-12-25)

- **Players are connected to the server only**, never to each other. A guest of a listen server has one
  `RTCPeerConnection`, to the host (`WebRTCDriver.#OnPeerJoined` answers on the host only). A dedicated server is reached
  over WebSocket and has no WebRTC.
- **The server decides in one place who may hear a sound**: `ServerMessages.startSound` sends it to the clients in the
  potentially hearable set (PHS) of the entity, and the client does the distance, the panning and the closed area portals
  (`Channel.spatialize`).
- **Unreliable messages exist in both directions on every driver**, and `PeerRelay` carries them between a guest and a server
  in a worker. The WebRTC driver drops them while more than 4000 bytes wait in a channel.
- **Games are asked through optional hooks** of `ServerGameInterface` (`usesTeams`, `areTeammates` for `say_team`).
- **Hellwave knows its spectators**: `HellwavePlayer.spectating` on the server, and in `clientdata` on the client.

### What gets in the way

- **The sound system's `AudioContext` does not fit.** It runs at 22050 Hz and is suspended while the game is paused, which is
  when players want to talk.
- **The client clears `clientRuntimeState.onground` for every message it parses**
  (`ClientServerCommandHandlers.parseServerMessage`), and only `svc.clientdata` sets it again. A voice message of its own
  that arrives after the datagram would leave the player "in the air" for that frame: the smoothing of steps
  (`FirstPersonView`), the pitch drift and the prediction read it. Up to 50 times a second, that shows.
- **Browsers give out the microphone on secure pages only** (HTTPS or `localhost`), and WebCodecs too. On a dedicated server
  opened over plain `http://` in a LAN there is no voice chat, neither talking nor hearing.
- **`SzBuffer` cannot read raw bytes**, only write them.

### What was tried (2026-12-25, throwaway code)

Chrome 159, headless, no GPU, with its fake microphone, on a page with the engine's isolation headers:

| Question | Result |
| :-- | :-- |
| Opus with `AudioEncoder`/`AudioDecoder`, 48 kHz mono, 24 kbit/s, 20 ms packets | Works, also with `application: 'voip'`, `usedtx`, `useinbandfec` |
| Size of a packet | Median 38 and 63 bytes (two test signals), 84 at p95 |
| Time the codec takes | 0.3 ms to encode, 0.1 ms to decode (median) |
| Microphone into 20 ms frames with an `AudioWorklet` | Works under `Cross-Origin-Embedder-Policy: require-corp` |
| Every tenth packet lost | The rest decodes without errors, but **the decoder's timestamps slip 20 ms per lost packet**: 300 ms after 15. The time to play a packet has to come from our sequence number |
| A worklet in TypeScript with the repository's Vite 8 | `import url from './X.ts?worker&url'` compiles it. `new URL('./X.ts', import.meta.url)` ships the TypeScript source, which no browser runs |

Firefox could not be tried here (the installed one is a snap and cannot read the test's profile), Safari neither. According to
[caniuse](https://caniuse.com/mdn-api_audioencoder_configure_opus), Opus encoding is in Chrome 110, Firefox 130 (desktop) and Safari
26, and not in Firefox for Android.

### What others do

- **FTE** (`../../private/fteqw`) has the closest match, and this plan takes its names and its packet layout: the server relays
  (`SV_VoiceReadPacket`), packets carry a generation and a sequence, Opus is codec 2, and the settings are `+voip`,
  `cl_voip_*` and `sv_voip*`. It has no proximity.
- **Half-Life's SDK** asks the game per pair of players, `CanPlayerHearPlayer(listener, talker)`; Source adds an answer for
  "by proximity". That is the shape of the hook here (from memory, not checked against their source).

## Decisions

Settled with the developer on 2026-12-25:

1. **Hellwave: the living hear each other globally, forced.** The host cannot change it.
2. **Hellwave: the dead and the spectators hear everybody and talk to each other**; the living do not hear them. Once the game is
   won or lost, everybody hears everybody.
3. **A game without a rule of its own is global by default**, as Half-Life 1 is. The host can switch it to proximity.
4. **It goes into 2.0.**

Taken while planning, open to objection:

5. **The server relays the voice as game messages, not as WebRTC audio.** WebRTC's own audio would bring a jitter buffer and
   concealment of losses for free, but does not exist on a dedicated server (WebSocket). In a listen game the page would have to
   mix or forward tracks by rules only the server in the worker knows. One path for every kind of server, with the server
   deciding, is worth writing a jitter buffer for.
6. **No codec of our own as a fallback.** A browser without `AudioEncoder` can listen but not talk; one without `AudioDecoder` has
   no voice chat, and says so. A WebAssembly Opus can be added later behind the same class.
7. **Push to talk is the default**, voice activation a setting. The microphone is never opened before the player asked for it.
8. **Demos leave voice out.** Recording what others say is a question of its own, and it would be most of the file.

## Goals

- Hold a key and talk; the others hear it, in every kind of multiplayer game: listen server over WebRTC, server in a worker,
  dedicated server.
- The game decides for every pair of players: not at all, by proximity, or globally. The server enforces it: a client is never
  sent a voice it must not hear.
- The host has a say where the game leaves it to them, and can switch voice chat off.
- A player can mute others for themselves, set the volume, pick a microphone and test it.
- Everybody sees who is talking, and always sees when their own microphone is being sent.

## Non-goals (this pass)

- Team voice. The hook can express it (id1 could answer with `areTeammates`), but it needs a second key and a second mode.
- Speaking to a single player, a list of blocked players that outlives the session (there is no player identity yet), icons over
  heads, moving lips, effects such as a radio filter or reverb.
- Voice in demos, a WebAssembly codec, voice outside of a game (menu or lobby).
- Recording, transcribing or moderating voice on the server.

## Design

### A. Who hears whom

`voiceReach` in `source/shared/Defs.ts`, and one optional hook in `ServerGameInterface`:

```ts
export enum voiceReach {
  /** The listener does not get it. */
  none = 0,
  /** From where the speaker is, quieter with distance, and only within hearing. */
  proximity = 1,
  /** At full volume wherever the two are. */
  global = 2,
}

/**
 * Optional. How a player's voice reaches another player, asked for every pair in each server frame in which the first
 * one talks. Without it `hostReach` applies.
 * @param hostReach What the host has set (`sv_voip_proximity`). A game that leaves the choice to the host returns
 *   it, one that forces its own ignores it.
 */
getVoiceReach?(speaker: ServerEdict, listener: ServerEdict, hostReach: voiceReach): voiceReach;
```

One hook covers all that was asked for: forcing proximity or global, muting a player for everybody or for some, and later
teams. It is asked anew each frame, so a player who dies in the middle of a sentence is cut off there.

Server variables, all sent to the clients (`Cvar.FLAG.SERVER`):

| Variable | Default | Meaning |
| :-- | :-- | :-- |
| `sv_voip` | `1` | Voice chat on this server |
| `sv_voip_proximity` | `0` | The host's choice, handed to the hook |
| `sv_voip_range` | `1000` | How far a voice carries in proximity, in units; the reach of a sound with normal attenuation. A game sets it with `SetCvar`, like the movement values |
| `sv_voip_echo` | `0` | Sends a voice back to its speaker, to test the whole way alone (FTE's) |

### B. The messages (protocol 50)

`source/engine/network/VoiceMessage.ts`, in FTE's layout and with its numbers, both free here:

- `clc.voicechat` (83): codec and generation (a byte, 4 bits each), sequence (a byte), length (`uint16`), the Opus packet.
- `svc.voicechat` (84): the speaker's slot (a byte, its top bit says that a position follows), the position (only by proximity),
  then the same as above.

The sequence counts 20 ms packets. The generation goes up each time somebody starts talking, so the listener starts afresh. A packet
holds at most 512 bytes (`VoiceMessage.MAX_PAYLOAD`); a longer one makes the message malformed. `SzBuffer` gets a `read(length)`.

**Voice travels in unreliable messages of its own, not in the datagrams.** A datagram can be large, and is lost whole when one of its
fragments is; a late one is refused whole, while a late voice packet may still be in time. Several packets share a message
up to about 1100 bytes, so that it is never split up.

`parseServerMessage` stops clearing `onground` for every message; `parseClient` is what knows it. That also ends the same glitch
for reliable messages that arrive on their own today. `Protocol.svc.datagram` says that a message without it came reliably: that
comment and `docs/webrtc.md` change.

### C. The server

`source/engine/server/ServerVoice.ts`, owned by `Server`:

- `receive(client)` reads a packet and keeps it for this frame. It drops packets while `sv_voip` is 0, from clients who have not
  spawned, and beyond what one microphone can produce (50 packets a second, with a burst of 50 to allow for a stall).
- `send()`, called by `sendClientMessages`, asks the game about every pair of a speaker and a spawned listener once per frame and
  writes each listener's messages. For `proximity` it also takes the PHS of the leaves the speaker is in, as `startSound` does. No
  distance check on the server (`architecture.instructions.md`); the client does the fading.
- What waits is forgotten on a map change. It works while the game is paused: a paused server still takes its frames.

### D. The client

`source/engine/client/voice/`, with an `AudioContext` of its own at 48 kHz, created when it is first needed:

- **`VoiceCapture`**: `getUserMedia` (mono, with the browser's echo cancellation, noise suppression and gain control), then
  `VoiceCaptureWorklet` (20 ms frames), then `AudioEncoder`. It opens the microphone the first time the player talks or tests
  it, keeps it for the game, and stops the track on leaving, so the browser's recording sign goes away.
- **`VoiceActivation`**: decides from the key, the level and the time whether a frame is sent. Plain logic without audio.
- **`VoiceJitterBuffer`**, one per speaker: takes packets by generation and sequence, puts them in order, drops late ones and says
  when each is due. Plain logic. It starts about 60 ms behind and grows when packets come too late.
- **`VoiceSpeaker`**, one per slot that has talked: decoder, gain and panner. It schedules the decoded 20 ms buffers one behind the
  other on the context's clock, and fades around a gap.
- **`VoiceChat`**: the facade that ties them together: the commands, the variables, sending once per frame in
  `ClientConnection.sendCmd`, and receiving.

Panning, fading with distance and area portals are the ones of `Channel.spatialize`, taken out into a function both use. A
voice by proximity follows the position in the packet, since the speaker may be out of view and unknown to the client.

| Setting | Default | Meaning |
| :-- | :-- | :-- |
| `+voip` / `-voip` | | Talk while held |
| `cl_voip_send` | `0` | `0` with the key, `1` by voice activation |
| `cl_voip_play` | `1` | Volume of the others, 0 to 2; at 0 nothing is decoded |
| `cl_voip_micamp` | `1` | Gain of the microphone |
| `cl_voip_vad_threshold`, `cl_voip_vad_delay` | `35`, `0.3` | Level that opens voice activation, and seconds it stays open |
| `cl_voip_ducking` | `0.5` | Volume of the game while somebody talks |
| `cl_voip_bitrate` | `24000` | 6000 to 48000 |
| `cl_voip_capturedevice` | empty | The microphone, empty for the browser's default |
| `cl_voip_test` | `0` | Hear yourself, without a server |
| `cl_voip_mute`, `cl_voip_unmute` `<player>` | | For this session, until the player leaves |

In single player nothing is sent, except with `sv_voip_echo`.

### E. What a game's client gets

`ClientEngineAPI.Voice`:

- `status`: not available (with the reason), microphone not allowed yet, ready, or talking.
- `inputLevel` for a meter, `IterateSpeakers()` for the slots that can be heard right now. A voice by proximity that has faded to
  nothing is not listed, or the list would give away who is around.
- `IsMuted(slot)`, `SetMuted(slot, muted)`, `OpenMicrophone()` and the list of microphones, for menus.

The list of speakers is the game's to draw, as the rest of the HUD. **The sign that the own microphone is being sent is the engine's**
(`ScreenIndicators`), so that no game can leave it out.

### F. The games

- **Hellwave** implements the hook. *Playing* means alive and not spectating; a player who has died but does not spectate yet
  counts as dead.

  | | Listener playing | Listener dead or spectating |
  | :-- | :-- | :-- |
  | **Speaker playing** | global | global |
  | **Speaker dead or spectating** | none | global |

  In the phases `gameover` and `victory`, everybody hears everybody. The HUD lists the speakers, and tells a talking spectator
  that only spectators hear them.
- **id1** has no hook, so the host's setting applies. Its HUD lists the speakers.
- **Both** get a "talk" row on the keys page and voice settings in the options. Hellwave binds `g` in `client.cfg` (free there; FTE's
  `v` swims up, Half-Life's `k` is bound to `kill` in Quake's configs).

### G. What it costs (calculated, not measured)

- **Bandwidth:** about 65 kbit/s per voice and listener, of which 24 are sound and the rest headers. A host with 8 players of whom two
  talk at once sends about 0.9 Mbit/s on top of the game.
- **Delay from mouth to ear:** 20 ms to fill a packet, up to a frame each on the speaker's page, the server and the listener's page, and
  60 ms of buffer: about 105 ms plus the network. Phase 2 measures it.

## Phasing

1. **The way through the server.** `VoiceMessage`, protocol 50, `ServerVoice`, the hook and the `sv_voip*` variables, the `onground`
   fix. No sound yet: tests send packets and look at who gets them. Also the open browser questions: the throwaway page of the
   spike in Firefox and Safari, on the developer's devices.
2. **Talking and hearing, globally.** `source/engine/client/voice/`, `+voip`, `cl_voip_play`, `cl_voip_bitrate`,
   `cl_voip_micamp`, `cl_voip_test`, the sign for the own microphone. After this phase voice chat works from the console.
3. **Proximity and comfort.** Position, panning and fading, voice activation, ducking, muting, choice of the microphone,
   `ClientEngineAPI.Voice`.
4. **The games.** Hellwave's rule, the speaker lists, menus and keys of both games.

## Documentation

- **Phase 1:** `docs/game-module-contract.md` (the hook), `docs/dedicated.md` (`sv_voip*`), `docs/webrtc.md` (the messages; not
  every unnumbered message is reliable).
- **Phase 2:** new `docs/voice-chat.md` (how it works, settings, browsers, secure pages, testing it with a fake microphone) and
  its line in `docs/README.md`; `README.md`'s feature list.
- **Phase 3:** `docs/voice-chat.md`, `docs/game-module-contract.md` (`ClientEngineAPI.Voice`).
- **Phase 4:** Hellwave's `README.md` and `docs/` (who hears whom), id1's `README.md`.
- JSDoc on every new public member. No new events, so `docs/events.md` stays as it is.

## Testing

**Unit tests:**

- `VoiceMessage`: both messages there and back, with and without a position; a length beyond the limit and one beyond the end of
  the message. `test/common/protocol.test.ts` pins the version and that numbers are unique.
- `ServerVoice`: each reach; that the hook's `none` leaves no bytes for that listener; proximity across the PHS; no echo without
  `sv_voip_echo`; the rate limit; `sv_voip 0`; the speaker or the listener not spawned; the paused game.
- `onground` survives a voice message that arrives after the datagram.
- `VoiceJitterBuffer`: in order, swapped, lost, late, twice, sequence wrap at 256, a new generation, a stall and what follows. With the
  loss of `test/support/lossyChannel.ts`.
- `VoiceActivation`: key, threshold, the delay before it closes.
- Hellwave's rule: every cell of the table, a dead player who does not spectate yet, and the two phases after the end.

**In a browser** (`browser-ui-verification`, one run at a time, software rendering): Chrome takes a sound file as its microphone
(`--use-fake-device-for-media-stream`, `--use-file-for-fake-audio-capture`). Two pages with a different tone each, an analyser on what
comes out: each hears the other's tone and not its own. For proximity, the level left and right while one walks around the other.
Once against a dedicated server, once over WebRTC with the server in a worker, and once with `net_fakeloss 0.1`.

**Only a person can check:** how it sounds, echo with loudspeakers and an open microphone, the permission question while the mouse is
captured (headless Chromium never captures it), Safari and iOS, and a game over a real network.

## Risks

- **The permission question while playing.** The mouse is captured the first time somebody presses the key. If the browser does not let
  go of it by itself, the client has to, or the question should only be asked from the options.
- **Firefox and Safari may take the Opus options differently.** `VoiceCapture` asks `isConfigSupported` and goes down to the plain
  configuration, but packets that are not 20 ms long would break the counting. Phase 1 finds out.
- **A page that stalls** (a map loading, a hidden tab) sends its packets in one burst. The server's limit and the listener's buffer have
  to swallow that without lagging behind for the rest of the sentence.
- **The client reads no messages while a map loads** (`ClientConnection.readFromServer`; the message that started the load is
  kept by `pauseMessage()`). Voice that arrives meanwhile is read all at once afterwards, and has to be dropped as too old, not
  played.
- **`sv_voip_range` and positions reach every client in hearing range**, so a cheat can locate a speaker. The same is true of every
  sound today.

## Open questions

Whether the permission question may come up in the middle of a game. Built in Phase 2 as "yes, and the mouse is let go of for it";
the other way is that the talk key only points to the options, and the question comes from there. It is one method,
`VoiceChat.#openMicrophone`. The developer has been asked.

## Results

### What actually shipped in Phase 1 (2026-12-25)

- **Shipped**, as designed in A, B and C:
  - `source/engine/network/VoiceMessage.ts`: both messages; `null` for a malformed one, which drops the client on the
    server and ends the game on the client. `SzBuffer.read(length)` returns a copy. Protocol 50, `clc.voicechat` 83,
    `svc.voicechat` 84.
  - `source/engine/server/ServerVoice.ts` (`Server.voice`), the four `sv_voip*` variables, `voiceReach` in `Defs.ts` and
    `ServerGameInterface.getVoiceReach`.
  - `parseServerMessage` does not touch `onground` any more.
  - The client reads `svc.voicechat` and throws it away until Phase 2.
- **Decided along the way:**
  - The lookup of where something can be heard moved out of `startSound` into `ServerMessages.getHearableSet`, which both use.
  - A voice by proximity comes from the speaker's eyes (`origin + view_ofs`).
  - `sv_voip_echo` is always global, and the game is not asked about a player and themselves.
  - `ServerVoice.send()` runs after the datagrams, so a client that could not be sent one is gone already.
  - Demos leave voice out from this phase on (decision 8 did not name one): `ClientConnection.getMessage` does not record a
    message that starts with `svc.voicechat`, which holds nothing else.
- **Tests:** `test/common/voice-message.test.ts`, `test/server/server-voice.test.ts`, and one each for `onground`, a malformed
  message and the demo. `npm test` 4540 of 4540 (4518 before), `npm run typecheck` zero errors, ESLint clean.
- **Verification:** none in a browser, there is nothing to see or hear yet.
- **Docs:** `docs/game-module-contract.md`, `docs/dedicated.md`, `docs/webrtc.md`.
- **Left open:** the results of the test page in Firefox and Safari. The page runs the codec with three configurations and the
  microphone through an `AudioWorklet`, and reads the length of each packet from its first byte (RFC 6716, 3.1), which is also
  how `VoiceCapture` recognizes packets that are not 20 ms long. It works in Chromium 151 with the fake microphone.

### What actually shipped in Phase 2 (2026-12-25)

- **Shipped**, `source/engine/client/voice/` as designed in D: `VoiceCapture` with `VoiceCaptureWorklet`, `VoiceActivation` (the
  key only, the level comes in Phase 3), `VoiceJitterBuffer`, `VoiceSpeaker` (without the panner, which comes in Phase 3),
  `VoiceChat`; and `OpusPacket` and `VoiceFormat`, which the design did not name. `+voip`, `cl_voip_play`, `cl_voip_micamp`,
  `cl_voip_bitrate`, `cl_voip_test`. `ScreenIndicators.DrawMicrophone`.
- **Decided along the way:**
  - **The permission question:** the first press of the key lets go of the mouse (without opening the menu), the browser asks, and
    nothing is sent until the key is pressed again. Open for the developer to object.
  - Packets that are not 20 ms long close the microphone with a message; none of them is sent.
  - The jitter buffer hands a packet to the decoder as soon as those before it are there, and waits for a missing one until 40 ms
    before its turn. It moves a sentence back when a packet is late, keeps at most 200 ms, and starts the next sentence with the
    delay of the last, of which half is forgotten each time.
  - The context is created when the player joins a multiplayer game, not with the first packet: it takes a moment to start, which
    would cost the first word.
  - A window that loses the keyboard releases the key. The engine otherwise only does that when the window gets it back.
  - While `cl_voip_test` is on, the microphone is heard without a key and nothing is sent.
  - The sign is drawn after everything else, so also over the menu, the console and the intermission, where
    `ScreenIndicators.Draw` is not called.
  - Discontinuous transmission of Opus (`usedtx`) stays off: an encoder that leaves packets out would break the counting. So does
    its forward error correction, which the browser's decoder has no way to use.
- **Tests:** `test/client/voice-jitter-buffer.test.ts`, `voice-speaker.test.ts`, `voice-chat.test.ts`, `opus-packet.test.ts`, one in
  `screen-indicators.test.ts`, and stand-ins for Web Audio and WebCodecs in `test/support/webAudio.ts`. The buffer's tests simulate
  their own network instead of `lossyChannel.ts`, which is about datagrams.
  All 4588 tests pass (4540 before), `npm run typecheck` zero errors, ESLint clean.
- **Verification** in Chromium 151, software GL, a tone file per player as the microphone:
  - Dedicated server, and listen server over WebRTC with the server in the worker: each player hears the other's tone without a gap
    and never their own. From microphone to loudspeaker 107 to 128 ms (median per run), against the calculated 105.
  - `net_fakeloss 0.1` on both sides: a fifth of the sound is missing, as expected of two lossy ways; the delay stays the same.
  - Through the `browser-ui-verification` skill: refusal in single player, the echo, `cl_voip_test`, the sign (also over the menu,
    gone after a `blur`), the microphone let go of on `disconnect`, no new errors.
  - The delays were measured with the draw calls switched off (60 frames a second instead of 7). At 7 frames a second half of the
    sound is missing.
- **Not verified:** the real permission question (headless Chromium grants it by itself) and the pointer lock, a real microphone,
  other browsers.
- **Docs:** new `docs/voice-chat.md`, `docs/README.md`, `README.md`.
- **Left open:** a voice by proximity is still heard everywhere at full volume (Phase 3).

### What actually shipped in Phase 3 (2026-12-25)

- **Shipped:**
  - `Sound.Place` holds the panning, fading and area portals that were in `Channel.spatialize`; sounds and voices both use it.
    `VoiceSpeaker` has a panner and a gain and follows the position of the packets.
  - Voice activation (`cl_voip_send`, `cl_voip_vad_threshold`, `cl_voip_vad_delay`) in `VoiceActivation`; `cl_voip_capturedevice`;
    `cl_voip_mute` and `cl_voip_unmute` (`VoiceMutes`); `cl_voip_ducking` (`Sound.SetDucking`, which the music in `CDAudio` follows).
  - `ClientEngineAPI.Voice` and `voiceStatus` in `Defs.ts`. The voices moved from `VoiceChat` into `VoiceOutput`.
- **Decided along the way:**
  - The level is 0 to 100 over 60 dB, as the meter shows it. **The threshold of 35 is a guess** (39 dB below full scale): Chromium's
    fake microphone says nothing about a real room. It wants a try with a real one.
  - Voice activation opens the microphone when the player joins a multiplayer game: whoever switched it on has asked for it. When the
    browser refuses, it does not ask again until the next game, the key or the setting.
  - Voice activation sends two frames from before the voice was loud enough. With the key nothing earlier is sent.
  - The game is turned down by as much as the voice is heard, so a faint voice does not give away that somebody is around.
  - A player counts as talking for 0.3 s after the last sound, so that lists and the volume of the game do not flicker.
  - A mute follows the player over a new name and a map change, and ends when they leave, or somebody else has their slot after a map
    change.
  - `ClientEngineAPI.Voice` got `unavailableReason` as a member of its own, and `GetMicrophones()` for "the list of microphones".
  - `OpenMicrophone()` outside of a game closes the microphone again after the question.
- **Found in the browser:** Chromium opens the default microphone for `deviceId: { ideal: … }`, so choosing one did nothing.
  `VoiceCapture` asks for it with `exact` and falls back when it is gone.
- **Tests:** `voice-activation.test.ts`, `voice-mutes.test.ts`, additions to `voice-speaker`, `voice-chat` and `sound`.
  All 4619 tests pass, `npm run typecheck` zero errors, ESLint clean. (`network-drivers.test.ts`, "smooths RTT", compares wall-clock times within 10 ms and
  failed once while everything ran at the same time; it is older than this branch.)
- **Verification** in Chromium 151, software GL:
  - Two players on a listen server, the host moving the guest around (range 200): at 100 units only the left or the right channel, ahead
    both alike, nothing at 250 units, everything again with `sv_voip_proximity 0`. Mute, unmute, ducking (0.5 for a global voice, 0.6 at 40
    units, 1 when nobody is heard) and voice activation work.
  - Through the `browser-ui-verification` skill: threshold, delay, ducking times, a paused game, `changelevel` with the
    microphone open. The choice of the microphone failed there and was checked again after the fix.
- **Not verified:** a real microphone and room, the music's part in ducking (the test data has none).
- **Docs:** `docs/voice-chat.md`, `docs/game-module-contract.md`.
- **Left open:** nothing for Phase 4.

### What actually shipped in Phase 4 (2026-12-25)

- **Shipped:**
  - **Hellwave:** `ServerGameAPI.getVoiceReach` with the table of design F, `HellwavePlayer.isPlaying`; "Only spectators can hear you" on
    the HUD for whoever is out and talks; the key next to the ones to move, jump and attack on the loading screen, a "talk (hold)" row on the keys page; `g` bound to
    `+voip` in `client.cfg` (`data/hellwave`).
  - **id1, and Hellwave through it:** the list of who is talking at the right edge of the screen (`Q1HUD._drawSpeakers`), also
    during an intermission; the row on the keys page, bound to nothing by default; the page "Voice chat" in the options
    (`client/VoiceMenu.ts`).
- **Decided along the way:**
  - The voice settings got a page of their own, since the options would have doubled. Below the threshold it shows the level of the
    microphone on the same scale, so that it can be set by looking. "Next microphone" goes through them one by one, as the menu
    has no list to pick from.
  - Leaving that page ends `cl_voip_test`, or the player would go on being heard by nobody without noticing.
  - The line on the HUD also shows for a dead player who does not spectate yet, as the rule is the same.
- **Deviations:** the talk key has no card on the loading screen but is in the line above the cards (the developer's choice: a seventh card
  needed a third row and lower cards). Hellwave's rule is described in its `README.md` only; a page in its `docs/` would have said the same again.
- **Tests:** Hellwave's rule in every phase, the HUD's line, the list, `voice-menu.test.ts`. All 4629 tests pass, `npm run typecheck`
  zero errors, ESLint clean.
- **Verification** in Chromium 151, software GL:
  - Hellwave with two players on a listen server, with the state of both recorded during each sentence: both playing, one dead, one
    spectating. The living never heard the other one, the other one always heard them.
  - Through the `browser-ui-verification` skill: loading screen (1280x720 and 800x600), options, keys and voice page, the test of the
    microphone, going through the microphones. In id1 the list and the keys page.
- **Not verified:** the end phases (with two players, "game over" means that both are dead, who hear each other anyway; the unit test
  has them), the voice page during a game, and what needs a person (see [Testing](#testing)).
- **Docs:** the `README.md` of both games, `docs/menu-system.md`.
- **Left open:** nothing.

### Review of the whole branch (2026-12-25)

The `code-review` skill went over all three repositories. Fixed, each with a test that fails without the fix:

- **A server could open the microphone** of a player who had allowed it once, by putting `+voip` or `cl_voip_send 1` into their console
  (`svc.stufftext`). FTE's guard on the command alone (`Cmd_IsInsecure`) leaves `bind` and `alias` open, so every line that mentions
  `voip` is left out, with a warning.
- **A modified client could be many times as loud as anybody else** with packets longer than 20 ms, which overlap. The listener drops them.
- **A muted player was heard again after a map change** when they loaded it more slowly than the one who muted them, because the server calls
  them "client #1" until then.
- **After a long stall** the server passed on the beginning of what had piled up instead of the end, and the listener could drop what came
  next for two seconds, as the numbers had gone once around.
- **`cl_voip_mute # n` took the player before** the one `status` shows as `n`. `status` counts from 1 now, as in Quake, which puts `kick #` right too.

Not fixed because it cannot be tried here: Firefox with sound hardware at 44.1 kHz, see [Status](#status).

After it: all 4637 tests pass, `npm run typecheck` zero errors, ESLint clean, and two players over WebRTC hear each other as before
(107 to 128 ms).
