# Voice Chat

Players hold a key and talk, and the others hear them, in every kind of multiplayer game: on a listen server over WebRTC, with
the server in a worker or not, and on a dedicated server. The server passes every voice on and decides who gets it. A game can
decide that for every pair of players (`getVoiceReach`, [game-module-contract.md](game-module-contract.md)).

## Talking

Bind a key and hold it:

```
bind g +voip
```

The first time in a game, the browser asks for the microphone. The mouse is let go of for the question, and nothing is sent until the
key is pressed again after the answer. The microphone then stays open until the player leaves the game, so the browser shows its
recording sign all that time, but **only what is said while the key is held leaves the page**. While it does, a red microphone shows
at the left edge of the screen. The engine draws it over everything else, and a game cannot take it away.

When a window loses the keyboard, the key counts as released.

A server cannot open the microphone: lines about `voip` that it puts into the player's console (`svc.stufftext`) are left out, with a
warning, also when they only bind a key or make an alias.

With voice activation the microphone opens as soon as the player joins a multiplayer game, and the 40 ms before a voice was loud enough
are sent with it, since many words begin quietly. With the key, nothing from before it was pressed is ever sent.

| Setting | Default | Meaning |
| :-- | :-- | :-- |
| `+voip`, `-voip` | | Talk while held |
| `cl_voip_play` | `1` | Volume of the others, 0 to 2. At 0 nothing is decoded |
| `cl_voip_micamp` | `1` | Amplification of the microphone, 0 to 10 |
| `cl_voip_bitrate` | `24000` | Bits a second of your own voice, 6000 to 48000. Taken over with the next sentence |
| `cl_voip_test` | `0` | Hear your own microphone, also in the menu. Nobody else hears you meanwhile |
| `cl_voip_send` | `0` | `0` talk with the key, `1` also when your voice is loud enough (voice activation) |
| `cl_voip_vad_threshold` | `35` | How loud that is, 0 to 100: 0 is 60 dB below the loudest there is |
| `cl_voip_vad_delay` | `0.3` | Seconds voice activation goes on sending after you went quiet |
| `cl_voip_ducking` | `0.5` | Volume of the game and its music while somebody talks. 1 leaves it alone |
| `cl_voip_capturedevice` | empty | The `deviceId` of the microphone, empty for the browser's choice, which also stands in for one that is gone |
| `cl_voip_mute <player>`, `cl_voip_unmute <player>` | | Do not hear a player, by name or as `#` and the number `status` shows, until they leave. Without a player: who is muted |

The host's settings are the `sv_voip*` variables in [dedicated.md](dedicated.md). In single player nothing is sent, unless
`sv_voip_echo` is on, which sends your voice through the server and back to you.

## By proximity

The server says for each packet whether it is heard everywhere or comes from somewhere (`sv_voip_proximity`, or the game). A voice from
somewhere gets quieter with the distance and is gone at `sv_voip_range`, comes from its side, and does not get through a closed
area portal (`cl_areaportals`): `Sound.Place`, which the game's sounds use as well. It follows the position in the packet, as the
speaker may be out of view and unknown to the client. The game is turned down for it by as much as it is heard.

## For a game

`ClientEngineAPI.Voice` has what a HUD and a menu need: `IterateSpeakers()` for a list of who can be heard, `status` (a
`voiceStatus` of `source/shared/Defs.ts`), `unavailableReason`, `inputLevel`, `IsMuted`/`SetMuted`, `OpenMicrophone()` and
`GetMicrophones()`. See [game-module-contract.md](game-module-contract.md).

## What it needs

- **A secure page.** Browsers give out the microphone and the codecs on `https://` and on `localhost` only. On a dedicated server that is
  opened over plain `http://` from another computer there is no voice chat, neither talking nor hearing. Put it behind a proxy
  that speaks TLS.
- **WebCodecs with Opus.** A browser without `AudioEncoder` can listen but not talk, one without `AudioDecoder` has no voice
  chat. The console says so. There is no codec of our own to fall back to.
- **An encoder that makes packets of 20 ms**, because a sequence number stands for 20 ms. `VoiceCapture` asks for them, reads the
  length off each packet and gives up when it is another one.

## How it works

```
microphone → VoiceCaptureWorklet → VoiceChat → AudioEncoder → clc.voicechat → ServerVoice
             frames of 20 ms       sent?       Opus                             who hears it?
                                                                                    ↓
loudspeakers ← VoiceSpeaker ← AudioDecoder ← VoiceJitterBuffer ← svc.voicechat ←────┘
               one per player                in order, and when
```

| File | What it does |
| :-- | :-- |
| `network/VoiceMessage.ts` | The two messages. They travel unreliably and on their own, never in a datagram |
| `server/ServerVoice.ts` | Takes the packets, asks the game who hears whom, passes them on. Limits a client to what one microphone produces |
| `client/voice/VoiceChat.ts` | Commands, variables, sending once per frame, receiving |
| `client/voice/VoiceActivation.ts` | Whether what the microphone hears is meant for the others |
| `client/voice/VoiceCapture.ts` | The microphone and the encoder |
| `client/voice/VoiceCaptureWorklet.ts` | Runs in the audio thread and cuts the sound into frames |
| `client/voice/VoiceJitterBuffer.ts` | Puts one player's packets in order and says when each is heard |
| `client/voice/VoiceSpeaker.ts` | Decodes and plays one player, places them, and fades around gaps |
| `client/voice/VoiceOutput.ts` | All voices the player hears |
| `client/voice/VoiceMutes.ts` | Who is muted, over renaming and map changes |

- **It has an `AudioContext` of its own.** The one of the game's sounds runs at 22050 Hz and stands still while the game is paused. It
  is created when the player joins a multiplayer game, because it takes a moment to start, and closed when they leave.
- **A sentence starts 60 ms after its first packet came.** Each packet is heard as much later as its sequence number says, never
  one after the other as they come: the decoder does not know of lost packets, and its timestamps fall behind with every one. When a
  packet comes too late, the rest of the sentence moves back, up to 200 ms. The next sentence starts with what the last one ended
  with, and forgets half of it.
- **After a stall only the end is heard.** Packets that come in a pile (a map loaded, a page hung) are dropped for all but the last
  200 ms. The microphone's side does the same with what waits to be sent, and the server with what is more than a microphone makes.
- **A page sends and plays once per frame.** Below about 20 frames a second voices start to break up, and a page in a hidden tab, which
  gets a frame a second at most, neither talks nor plays properly.
- **The generation of a packet** goes up each time the player starts to talk, so that the listener starts afresh and drops what
  comes late of the sentence before.

From the microphone to the loudspeaker of another page it takes 105 to 130 ms on one computer (Chromium 151 at 60 frames a second,
measured on 2026-12-25, without the network and the delay of the sound hardware).

## Trying it out without a microphone

Chromium takes a sound file as its microphone, which lets a script check who hears whom ([browser-verification.md](browser-verification.md)
has the rest of the recipe):

```
--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --use-file-for-fake-audio-capture=<file>.wav
```

- Start one browser per player: the file belongs to the whole process. Give each a tone of its own, and record what
  goes to the destination of the 48 kHz context.
- Use bursts (300 ms every 500 ms), not a steady tone, which the browser's noise suppression takes for noise. It takes the bursts for
  noise too after about 25 seconds, so measure before that.
- Software GL runs at about 7 frames a second, too slow for voice. Replace the draw calls of `WebGL2RenderingContext.prototype`
  by functions that do nothing, and the same page runs at 60.
- `net_fakeloss` loses packets in both directions ([webrtc.md](webrtc.md#trying-out-a-bad-connection)).
