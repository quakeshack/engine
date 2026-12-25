import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Cmd from '../../source/engine/common/Cmd.ts';
import * as Def from '../../source/engine/common/Def.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import { parseServerMessage } from '../../source/engine/client/ClientServerCommandHandlers.ts';
import GameModule from '../../source/engine/common/GameModule.ts';
import { installPageServices } from '../../source/engine/client/PageServices.ts';
import { createClientEngineApi } from '../support/clientEngineApi.ts';
import '../support/consoleBridge.ts';
import { clientPmove } from '../../source/engine/client/ClientPhysics.ts';
import { MoveVars } from '../../source/engine/common/Pmove.ts';
import { clientRuntimeState, clientStaticState } from '../../source/engine/client/ClientState.ts';
import { createBoundsModel, createGameModuleStub } from '../support/fixtures.ts';
import ClientConnection from '../../source/engine/client/ClientConnection.ts';
import ClientDatagrams from '../../source/engine/client/ClientDatagrams.ts';
import type ClientDemos from '../../source/engine/client/ClientDemos.ts';
import PeerRelay, { type PeerRelayDependencies } from '../../source/engine/client/PeerRelay.ts';
import ClientEntities, { type ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import Vector from '../../source/shared/Vector.ts';
import { effect, intermissionMode } from '../../source/shared/Defs.ts';
import { ServerEntityState } from '../../source/engine/server/ServerEntityState.ts';
import { ServerMessages } from '../../source/engine/server/ServerMessages.ts';
import type Server from '../../source/engine/server/Server.ts';
import { engineMocks } from '../support/engineMocks.ts';
import { PrecacheKind, PrecacheMessage } from '../../source/engine/network/PrecacheMessage.ts';
import { DatagramAcks } from '../../source/engine/network/DatagramAcks.ts';
import { QSocket } from '../../source/engine/network/NetworkDrivers.ts';
import { SoundMessage } from '../../source/engine/network/SoundMessage.ts';
import { VoiceCodec, VoiceMessage } from '../../source/engine/network/VoiceMessage.ts';
import { ModelPrecacheFlags } from '../../source/shared/ModelPrecacheFlags.ts';
import type { BaseModel } from '../../source/engine/common/model/BaseModel.ts';
import Host from '../../source/engine/common/Host.ts';
import Mod from '../../source/engine/common/Mod.ts';
import { patchMembers } from '../support/clientState.ts';
import { withEngineMocks } from '../support/withEngineMocks.ts';

/** The engine parts the server message handlers read, as the tests mock them. */
interface MockClientRegistry {
  CL: { connection: Pick<ClientConnection, 'processingServerDataState' | 'lastServerMessages' | 'datagrams' | 'pauseMessage'>; [member: string]: unknown };
  Con: object;
  Host: object;
  Mod: object;
  NET: { message: SzBuffer };
  R: object;
  S: object;
  SCR: object;
  V: object;
}

/**
 * Builds the minimal client registry surface required by parseServerMessage().
 * @param [overrides] Registry overrides for the test case.
 * @returns Mocked registry values.
 */
function createMockClientRegistry(overrides: { [Part in keyof MockClientRegistry]?: object } = {}): MockClientRegistry {
  const message = new SzBuffer(256, 'NET.message');

  return {
    CL: {
      shownet: { value: 0 },
      state: {
        onground: true,
      },
      connection: {
        processingServerDataState: 0,
        lastServerMessages: [],
        datagrams: new ClientDatagrams(),
        pauseMessage() {},
      },
      cls: {
        state: Def.clientConnectionState.connected,
        signon: 0,
      },
      PrintLastServerMessages() {},
      SignonReply() {},
      ...overrides.CL,
    },
    Con: {
      Print() {},
      DPrint() {},
      ...overrides.Con,
    },
    Host: {
      ...overrides.Host,
    },
    Mod: {
      ...overrides.Mod,
    },
    NET: {
      message,
      ...overrides.NET,
    },
    R: {
      ...overrides.R,
    },
    S: {
      ...overrides.S,
    },
    SCR: {
      recalc_refdef: false,
      ...overrides.SCR,
    },
    V: {
      ...overrides.V,
    },
  };
}

/**
 * Runs a test body with a mocked client registry and restores it afterwards.
 * @param mockedRegistry Registry overrides.
 * @param callback Test body.
 * @returns Callback result.
 */
function withMockClientRegistry(mockedRegistry: ReturnType<typeof createMockClientRegistry>, callback: () => void | Promise<void>): void | Promise<void> {
  const { CL, Con, Host, Mod, NET, R, S, SCR, V } = mockedRegistry;

  return withEngineMocks({ CL, Con, Host, Mod, NET, R, S, SCR, V }, callback);
}

void describe('parseServerMessage', () => {
  void test('rejects Protocol 15 serverdata payloads', () => {
    const mockedRegistry = createMockClientRegistry();
    const { message } = mockedRegistry.NET;

    message.writeByte(Protocol.svc.serverdata);
    message.writeLong(15);

    void withMockClientRegistry(mockedRegistry, () => {
      assert.throws(
        () => { parseServerMessage(); },
        /Protocol 15 \/ WinQuake serverdata is no longer supported\./,
      );

      assert.equal((engineMocks.SCR as { recalc_refdef: boolean }).recalc_refdef, true);
      assert.deepEqual(mockedRegistry.CL.connection.lastServerMessages, ['serverdata']);
    });
  });
});

void describe('svc.voicechat', () => {
  // Every message used to start with the player in the air until `svc.clientdata` said otherwise. A voice message that
  // arrives after the datagram has no clientdata, so the view and the prediction took the player to be falling.
  void test('leaves the player standing on the ground', () => {
    const mockedRegistry = createMockClientRegistry();

    VoiceMessage.writeToClient(mockedRegistry.NET.message, { codec: VoiceCodec.opus, generation: 0, sequence: 0, payload: new Uint8Array(4), speaker: 1, origin: null });

    void withMockClientRegistry(mockedRegistry, () => {
      parseServerMessage();
      assert.equal(clientRuntimeState.onground, true);
    });
  });

  void test('stops the game when it is malformed', () => {
    const mockedRegistry = createMockClientRegistry();

    mockedRegistry.NET.message.writeByte(Protocol.svc.voicechat);
    mockedRegistry.NET.message.writeByte(0);

    void withMockClientRegistry(mockedRegistry, () => {
      assert.throws(() => { parseServerMessage(); }, /malformed voice message/);
    });
  });
});

void describe('svc.stufftext', () => {
  /**
   * Has a server put text into the console.
   * @param texts The texts, each in a message of its own.
   * @returns What is left in the buffer, and how often the player was warned.
   */
  function stuff(...texts: string[]): { text: string; warnings: number } {
    let warnings = 0;
    const mockedRegistry = createMockClientRegistry({ Con: { PrintWarning() { warnings++; } } });

    for (const text of texts) {
      mockedRegistry.NET.message.writeByte(Protocol.svc.stufftext);
      mockedRegistry.NET.message.writeString(text);
    }

    try {
      void withMockClientRegistry(mockedRegistry, () => { parseServerMessage(); });

      return { text: Cmd.text, warnings };
    } finally {
      Cmd.ClearBuffer();
    }
  }

  void test('runs behind what waits already', () => {
    Cmd.text = 'first\n';

    assert.deepEqual(stuff('bf\n', 'reco', 'nnect\n'), { text: 'first\nbf\nreconnect\n', warnings: 0 });
  });

  // With the permission given once, the browser does not ask again: nothing but the engine stands between a server and the microphone.
  void test('cannot open the player\'s microphone, not even through a key or an alias, or in pieces', () => {
    for (const texts of [['+voip\n'], ['cl_voip_send 1;cl_voip_vad_threshold 0\n'], ['bind mouse1 "+attack;+VOIP"\n'], ['alias god "+voip"\n'], ['+vo', 'ip\n']]) {
      const { text, warnings } = stuff(...texts);

      assert.equal(text.trim(), '', texts.join('|'));
      assert.equal(warnings, 1);
    }
  });

  void test('goes on with the other lines', () => {
    Cmd.text = '+voip g\n'; // the player's own key

    assert.equal(stuff('bf\n+voip\nreconnect\n').text, '+voip g\nbf\n\nreconnect\n');
  });
});

void describe('svc.sound and svc.stopsound', () => {
  // Until protocol 48 the client read the packed entity and channel as a signed short: from entity 4096 on, sounds
  // played and stopped on a negative entity, and nothing above 8191 could be sent at all.
  void test('reach the sound system with the entity and channel the server sent', () => {
    const started: [number, number, string][] = [];
    const stopped: [number, number][] = [];
    const mockedRegistry = createMockClientRegistry({
      S: {
        StartSound(entity: number, channel: number, sfx: { name: string }) {
          started.push([entity, channel, sfx.name]);
        },
        StopSound(entity: number, channel: number) {
          stopped.push([entity, channel]);
        },
      },
    });
    const { message } = mockedRegistry.NET;
    const previousSounds = clientRuntimeState.sound_precache;
    const pairs: [number, number][] = [[4095, 1], [4096, 1], [8191, 7], [8192, 2], [65000, 9]];

    // Only the name of a precached sound is read on the way to the mocked S.StartSound.
    clientRuntimeState.sound_precache = [null, { name: 'misc/hum.wav' }] as unknown as typeof clientRuntimeState.sound_precache;
    for (const [entity, channel] of pairs) {
      SoundMessage.writeStop(message, entity, channel);
      SoundMessage.writeStart(message, { entity, channel, soundIndex: 1, origin: new Vector(0, 0, 0), volume: 255, attenuation: 1.0 });
    }

    try {
      void withMockClientRegistry(mockedRegistry, () => {
        parseServerMessage();
      });

      assert.deepEqual(stopped, pairs);
      assert.deepEqual(started, pairs.map(([entity, channel]) => [entity, channel, 'misc/hum.wav']));
    } finally {
      clientRuntimeState.sound_precache = previousSounds;
    }
  });
});

void describe('svc 23', () => {
  // svc.temp_entity until protocol 45: a game sends its effects as client events now.
  void test('is refused as an unknown server message', () => {
    const mockedRegistry = createMockClientRegistry();
    const { message } = mockedRegistry.NET;

    message.writeByte(23);
    message.writeByte(3);

    void withMockClientRegistry(mockedRegistry, () => {
      assert.throws(() => { parseServerMessage(); }, /Unknown server message 23/);
    });
  });
});

void describe('svc.precache', () => {
  void test('a sound announced during play plays from the next message of the same packet', () => {
    const mockedRegistry = createMockClientRegistry({
      S: {
        PrecacheSound(name: string) {
          return { name, state: 0 };
        },
        StartSound(_entity: number, _channel: number, sfx: { name: string }) {
          started.push(sfx.name);
        },
      },
    });
    const started: string[] = [];
    const { message } = mockedRegistry.NET;
    const previousSounds = clientRuntimeState.sound_precache;

    clientRuntimeState.sound_precache = [];
    PrecacheMessage.write(message, PrecacheKind.sound, 7, 'weapons/newsound.wav');
    message.writeByte(Protocol.svc.sound);
    message.writeByte(0);
    message.writeShort((5 << 3) + 1);
    message.writeByte(7);
    message.writeCoordVector(new Vector(0, 0, 0));

    try {
      void withMockClientRegistry(mockedRegistry, () => {
        parseServerMessage();
      });

      assert.deepEqual(started, ['weapons/newsound.wav']);
    } finally {
      clientRuntimeState.sound_precache = previousSounds;
    }
  });

  interface LateModelScene {
    /** The server's entity 3, wearing model index 5 since an update that came before the announcement. */
    readonly entity: ClientEdict;
    /** The names the client started loading. */
    readonly loads: string[];
    readonly warnings: string[];
    /** Parses what was written into the message, then lets the pending load finish with the given model. */
    parseAndLoad(model: BaseModel | null, beforeLoad?: () => void): Promise<void>;
    readonly message: SzBuffer;
  }

  /**
   * Runs a test body against a client whose model loads finish when the test says so.
   * @param body The test.
   * @param prepare Whether the renderer can draw the model.
   */
  async function withLateModelScene(body: (scene: LateModelScene) => Promise<void>, prepare = true): Promise<void> {
    const loads: string[] = [];
    const warnings: string[] = [];
    const pending: Array<(model: BaseModel | null) => void> = [];
    const mockedRegistry = createMockClientRegistry({
      Con: {
        PrintWarning(text: string) {
          warnings.push(text);
        },
      },
      R: {
        PrepareModel: () => prepare,
      },
    });
    const previousEntities = clientRuntimeState.clientEntities;
    const clientEntities = new ClientEntities();

    clientRuntimeState.clientEntities = clientEntities;
    clientRuntimeState.clear();

    // The engine mocks only hold Mod, so the real model cache is patched, and put back below.
    const restoreMod = patchMembers(Mod, {
      ForNameAsync(name: string): Promise<BaseModel | null> {
        loads.push(name);

        return new Promise((resolve) => {
          pending.push(resolve);
        });
      },
    });

    const entity = clientEntities.getEntity(3);

    // What an entity update with an index the client does not know leaves behind.
    entity.modelindex = 5;
    entity.model = null;

    const scene: LateModelScene = {
      entity,
      loads,
      warnings,
      message: mockedRegistry.NET.message,
      async parseAndLoad(model: BaseModel | null, beforeLoad?: () => void): Promise<void> {
        parseServerMessage();
        beforeLoad?.();

        for (const resolve of pending.splice(0)) {
          resolve(model);
        }

        await Promise.resolve();
        await Promise.resolve();
      },
    };

    try {
      // The registry puts the client state back when the callback settles, so the assertions run inside it.
      await withMockClientRegistry(mockedRegistry, () => body(scene));
    } finally {
      restoreMod();
      clientRuntimeState.clear();
      clientRuntimeState.clientEntities = previousEntities;
    }
  }

  void test('an entity that got the index before the announcement gets the model once it has loaded', async () => {
    // Before protocol 47 the client never heard of a model precached during play: the entity stayed invisible.
    await withLateModelScene(async (scene) => {
      const model = createBoundsModel(new Vector(-8, -8, -8), new Vector(8, 8, 8), 'progs/ogre.mdl');

      PrecacheMessage.write(scene.message, PrecacheKind.model, 5, 'progs/ogre.mdl', ModelPrecacheFlags.noSidecar);
      await scene.parseAndLoad(model, () => {
        // While it loads, a client game asking for it learns that, rather than that it was never precached.
        assert.equal(createClientEngineApi().FindModel('progs/ogre.mdl'), null);
        assert.throws(() => createClientEngineApi().GetModel('progs/ogre.mdl'), /has not loaded/);
        assert.throws(() => createClientEngineApi().GetModel('progs/never.mdl'), /not precached/);
      });

      assert.deepEqual(scene.loads, ['progs/ogre.mdl']);
      assert.equal(scene.entity.model, model);
      assert.equal(clientRuntimeState.model_precache[5], model);
      assert.equal(createClientEngineApi().FindModel('progs/ogre.mdl'), model);
    });
  });

  void test('a load that finishes after the map changed is dropped', async () => {
    await withLateModelScene(async (scene) => {
      const model = createBoundsModel(new Vector(-8, -8, -8), new Vector(8, 8, 8), 'progs/ogre.mdl');
      let nextMapEntity: ClientEdict | null = null;

      PrecacheMessage.write(scene.message, PrecacheKind.model, 5, 'progs/ogre.mdl');
      await scene.parseAndLoad(model, () => {
        // The map changes while the model loads, and the next map has an entity with the same index.
        clientRuntimeState.clear();
        nextMapEntity = clientRuntimeState.clientEntities.getEntity(3);
        nextMapEntity.modelindex = 5;
      });

      assert.equal(clientRuntimeState.model_precache[5] ?? null, null);
      assert.equal(nextMapEntity!.model, null);
    });
  });

  void test('an announcement the client already has starts no second load', async () => {
    await withLateModelScene(async (scene) => {
      const model = createBoundsModel(new Vector(-8, -8, -8), new Vector(8, 8, 8), 'progs/ogre.mdl');

      PrecacheMessage.write(scene.message, PrecacheKind.model, 5, 'progs/ogre.mdl');
      PrecacheMessage.write(scene.message, PrecacheKind.model, 5, 'progs/ogre.mdl');
      await scene.parseAndLoad(model);

      scene.message.clear();
      PrecacheMessage.write(scene.message, PrecacheKind.model, 5, 'progs/ogre.mdl');
      await scene.parseAndLoad(model);

      assert.deepEqual(scene.loads, ['progs/ogre.mdl']);
    });
  });

  void test('a model the renderer cannot prepare (a brush model) stays out, with a warning', async () => {
    await withLateModelScene(async (scene) => {
      const model = createBoundsModel(new Vector(-8, -8, -8), new Vector(8, 8, 8), 'maps/b_bh100.bsp');

      PrecacheMessage.write(scene.message, PrecacheKind.model, 5, 'maps/b_bh100.bsp');
      await scene.parseAndLoad(model);

      assert.equal(scene.entity.model, null);
      assert.equal(clientRuntimeState.model_precache[5] ?? null, null);
      assert.equal(scene.warnings.length, 1);
    }, false);
  });

  void test('svc 102, loadsound until protocol 46, is refused as an unknown server message', () => {
    const mockedRegistry = createMockClientRegistry();
    const { message } = mockedRegistry.NET;

    message.writeByte(102);
    message.writeByte(1);

    void withMockClientRegistry(mockedRegistry, () => {
      assert.throws(() => { parseServerMessage(); }, /Unknown server message 102/);
    });
  });
});

void describe('svc.cvar', () => {
  void test('sets the movement variables prediction uses from the server cvars', () => {
    const mockedRegistry = createMockClientRegistry({ CL: { cls: { state: Def.clientConnectionState.connected, signon: 4, serverInfo: {} } } });
    const { message } = mockedRegistry.NET;
    const previousMoveVars = clientPmove.movevars;

    message.writeByte(Protocol.svc.cvar);
    message.writeByte(3);
    message.writeString('sv_gravity');
    message.writeString('100');
    message.writeString('sv_friction');
    message.writeString('9');
    message.writeString('teamplay');
    message.writeString('1');

    clientPmove.movevars = new MoveVars();

    try {
      void withMockClientRegistry(mockedRegistry, () => {
        parseServerMessage();
      });

      assert.equal(clientPmove.movevars.gravity, 100);
      assert.equal(clientPmove.movevars.friction, 9);
      assert.equal(clientPmove.movevars.maxspeed, 320, 'a variable that was not sent keeps its value');
    } finally {
      clientPmove.movevars = previousMoveVars;
    }
  });
});

void describe('svc.intermission, svc.finale, svc.cutscene', () => {
  const cases = [
    { name: 'svc.intermission', command: Protocol.svc.intermission, text: null, mode: intermissionMode.MAP_EXIT },
    { name: 'svc.finale', command: Protocol.svc.finale, text: 'The End', mode: intermissionMode.FINALE },
    { name: 'svc.cutscene', command: Protocol.svc.cutscene, text: 'Meanwhile', mode: intermissionMode.CUTSCENE },
  ];

  for (const { name, command, text, mode } of cases) {
    void test(`${name} is reported to the client game as its own intermission mode`, () => {
      const mockedRegistry = createMockClientRegistry();
      const { message } = mockedRegistry.NET;

      message.writeByte(command);

      if (text !== null) {
        message.writeString(text);
      }

      try {
        void withMockClientRegistry(mockedRegistry, () => {
          parseServerMessage();
        });

        assert.equal(createClientEngineApi().Session.intermission, mode);
      } finally {
        clientRuntimeState.intermission = intermissionMode.NONE;
      }
    });
  }
});

void describe('svc.spawnstatic', () => {
  /**
   * Sends one static entity wearing a model and returns what the client made of it.
   * @param random Whether the model asks for a random sync base.
   * @returns The entity the client allocated.
   */
  function spawnStaticWithModel(random: boolean, sequenceBlock: { sequence?: number; animtime?: number; framerate?: number } | null = null): ClientEdict | null {
    const mockedRegistry = createMockClientRegistry();
    const { message } = mockedRegistry.NET;
    const model = createBoundsModel(new Vector(-8, -8, -8), new Vector(8, 8, 8), 'gfx/flame.gif');
    const previousClientEntities = clientRuntimeState.clientEntities;
    const previousModels = clientRuntimeState.model_precache;
    const clientEntities = new ClientEntities();
    const allocate = clientEntities.allocateStaticEntity.bind(clientEntities);
    let spawned: ClientEdict | null = null;

    model.random = random;
    clientEntities.allocateStaticEntity = (classname: string): ClientEdict => {
      spawned = allocate(classname);
      return spawned;
    };
    clientRuntimeState.clientEntities = clientEntities;
    clientRuntimeState.model_precache = [model, model];

    message.writeByte(Protocol.svc.spawnstatic);
    message.writeString('light_flame_small_yellow');
    message.writeByte(1);
    message.writeByte(0);
    message.writeByte(0);
    message.writeByte(0);
    message.writeByte(0);
    message.writeByte(255);
    message.writeByte(0);

    const { sequence, animtime, framerate } = sequenceBlock ?? {};

    message.writeByte((sequence !== undefined ? Protocol.sequenceField.sequence : 0)
      | (animtime !== undefined ? Protocol.sequenceField.animtime : 0)
      | (framerate !== undefined ? Protocol.sequenceField.framerate : 0));

    if (sequence !== undefined) {
      message.writeShort(sequence);
    }

    if (animtime !== undefined) {
      message.writeFloat(animtime);
    }

    if (framerate !== undefined) {
      message.writeFloat(framerate);
    }

    message.writeAngleVector(new Vector(0, 0, 0));
    message.writeCoordVector(new Vector(16, 32, 48));

    try {
      void withMockClientRegistry(mockedRegistry, () => {
        parseServerMessage();
      });

      return spawned;
    } finally {
      clientRuntimeState.clientEntities = previousClientEntities;
      clientRuntimeState.model_precache = previousModels;
    }
  }

  void test('gives a static entity with a random-phase model its own sync base', () => {
    const syncbases = new Set<number>();

    for (let i = 0; i < 8; i++) {
      const entity = spawnStaticWithModel(true);
      assert.ok(entity);
      syncbases.add(entity.syncbase);
    }

    assert.ok(syncbases.size > 1, 'eight flames do not all start in step');
    assert.ok([...syncbases].every((syncbase) => syncbase >= 0 && syncbase < 1));
  });

  void test('leaves the sync base at zero for a model that is not random', () => {
    assert.equal(spawnStaticWithModel(false)?.syncbase, 0);
  });

  void test('takes the sequence block the server sends, whatever the client clock stamped for the model', () => {
    const previousTime = clientRuntimeState.time;
    clientRuntimeState.time = 3;

    try {
      const entity = spawnStaticWithModel(false, { sequence: 2, animtime: 12.5, framerate: 0.5 });

      assert.equal(entity?.sequence, 2);
      assert.equal(entity?.animtime, 12.5);
      assert.equal(entity?.framerate, 0.5);
    } finally {
      clientRuntimeState.time = previousTime;
    }
  });

  void test('a block without a start time leaves the client\'s own stamp, which is how a decoration always started', () => {
    const previousTime = clientRuntimeState.time;
    clientRuntimeState.time = 3;

    try {
      const entity = spawnStaticWithModel(false, { sequence: 1 });

      assert.equal(entity?.sequence, 1);
      assert.equal(entity?.animtime, 3);
      assert.equal(entity?.framerate, 1);
    } finally {
      clientRuntimeState.time = previousTime;
    }
  });

  void test('without a block plays no sequence and starts at the client clock, as a decoration always did', () => {
    const previousTime = clientRuntimeState.time;
    clientRuntimeState.time = 3;

    try {
      const entity = spawnStaticWithModel(false);

      assert.equal(entity?.sequence, -1);
      assert.equal(entity?.framerate, 1);
      assert.equal(entity?.animtime, 3);
    } finally {
      clientRuntimeState.time = previousTime;
    }
  });
});

void describe('svc.deltapacketentities attachment', () => {
  /**
   * Sends what the server's writer makes of a state change to the client's parser.
   * @param changes One change per update of the packet, applied to entity 7 in turn.
   * @returns The registry the client keeps.
   */
  function roundTrip(changes: Array<Partial<ServerEntityState>>): ClientEntities {
    const mockedRegistry = createMockClientRegistry();
    const { message } = mockedRegistry.NET;
    const previousClientEntities = clientRuntimeState.clientEntities;
    const clientEntities = new ClientEntities();
    const messages = new ServerMessages({ server: { time: 1, clientEntityFields: {} } } as unknown as Server);
    let state = new ServerEntityState(7);

    clientRuntimeState.clientEntities = clientEntities;
    message.writeByte(Protocol.svc.deltapacketentities);

    for (const change of changes) {
      const next = new ServerEntityState(7);

      next.set(state);
      Object.assign(next, change);
      messages.writeDeltaEntity(message, state, next);
      state = next;
    }

    message.writeUint16(0);

    try {
      void withMockClientRegistry(mockedRegistry, () => {
        parseServerMessage();
      });

      return clientEntities;
    } finally {
      clientRuntimeState.clientEntities = previousClientEntities;
    }
  }

  void test('carries the parent and the tag from the server writer to the client entity, as the client\'s own entity of that number', () => {
    const clientEntities = roundTrip([{ attachmentParent: 3, attachmentTag: 12 }]);
    const entity = clientEntities.getEntity(7);

    assert.equal(entity.attachmentParent, clientEntities.getEntity(3));
    assert.equal(entity.attachmentTag, 12);
    assert.equal(entity.attachmentTagName, null);
  });

  void test('a detach lets go of the parent, and an update without the bit leaves the attachment alone', () => {
    // The frame update after the attachment must be read from where the attachment ended: a reader that is off by a
    // byte gets the wrong frame, or runs into the terminator.
    const attached = roundTrip([{ attachmentParent: 3, attachmentTag: 12 }, { frame: 17 }]).getEntity(7);

    assert.notEqual(attached.attachmentParent, null);
    assert.equal(attached.frame, 17);

    const detached = roundTrip([{ attachmentParent: 3, attachmentTag: 12 }, { attachmentParent: 0, attachmentTag: -1 }]).getEntity(7);

    assert.equal(detached.attachmentParent, null);
    assert.equal(detached.attachmentTag, -1);
  });

  void test('counts a shot when an update sets the muzzle flash bit, also when the next update of the same packet clears it again', () => {
    // two datagrams read in one frame: the bit is gone before anything draws, the count is what is left
    const entity = roundTrip([{ effects: effect.EF_MUZZLEFLASH }, { effects: 0 }]).getEntity(7);

    assert.equal(entity.effects & effect.EF_MUZZLEFLASH, 0);
    assert.equal(entity.muzzleFlashCount, 1);
  });

  void test('counts every shot, and not an update that keeps the bit or sets another one', () => {
    const entity = roundTrip([
      { effects: effect.EF_MUZZLEFLASH },
      { effects: 0 },
      { effects: effect.EF_MUZZLEFLASH },
      { effects: effect.EF_MUZZLEFLASH | effect.EF_DIMLIGHT }, // the bit stays set: the same flash
      { effects: effect.EF_DIMLIGHT },
    ]).getEntity(7);

    assert.equal(entity.muzzleFlashCount, 2);
  });

  void test('stamps the shot with the client clock', () => {
    const previousTime = clientRuntimeState.time;
    clientRuntimeState.time = 12.5;

    try {
      assert.equal(roundTrip([{ effects: effect.EF_MUZZLEFLASH }]).getEntity(7).muzzleFlashTime, 12.5);
    } finally {
      clientRuntimeState.time = previousTime;
    }
  });
});
void describe('svc.deltapacketentities game fields', () => {
  /**
   * Sends one state after the other from the server's writer to the client's parser, all in one packet. What the server
   * believes the client holds advances with every update, as it does for a client's datagrams.
   * @param states The states of entity 7, in turn.
   * @returns The entity the client keeps.
   */
  function roundTrip(states: ServerEntityState[]): ClientEdict {
    const mockedRegistry = createMockClientRegistry();
    const { message } = mockedRegistry.NET;
    const previousClientEntities = clientRuntimeState.clientEntities;
    const previousClientEntityFields = clientRuntimeState.clientEntityFields;
    const clientEntities = new ClientEntities();
    // Only the time and the game fields of the server are read by the writer.
    const messages = new ServerMessages({
      server: { time: 1, clientEntityFields: { player: { index: 0, fields: ['items', 'money'], bitsWriter: 'writeByte' } } },
    } as unknown as Server);
    const held = new ServerEntityState(7);

    clientRuntimeState.clientEntities = clientEntities;
    clientRuntimeState.clientEntityFields = [{ classname: 'player', fields: ['items', 'money'], bitsReader: 'readByte' }];
    message.writeByte(Protocol.svc.deltapacketentities);

    for (const state of states) {
      messages.writeDeltaEntity(message, held, state);
      held.set(state);
    }

    message.writeUint16(0);

    try {
      void withMockClientRegistry(mockedRegistry, () => {
        parseServerMessage();
      });

      return clientEntities.getEntity(7);
    } finally {
      clientRuntimeState.clientEntities = previousClientEntities;
      clientRuntimeState.clientEntityFields = previousClientEntityFields;
    }
  }

  /**
   * Builds the state of a player in view.
   * @returns The state.
   */
  function createPlayerState(): ServerEntityState {
    const state = new ServerEntityState(7);

    state.classname = 'player';
    state.origin.setTo(10, 20, 30);
    state.extended.items = 5;
    state.extended.money = 800;

    return state;
  }

  void test('are all there again when an entity left the view and came back with none of them changed', () => {
    // The client deletes the fields with the entity. The server kept its record of them, took them as still held and
    // left them out.
    const outOfView = new ServerEntityState(7);
    outOfView.freeEdict();

    const entity = roundTrip([createPlayerState(), outOfView, createPlayerState()]);

    assert.equal(entity.classname, 'player');
    assert.deepEqual(entity.extended, { items: 5, money: 800 });
  });

  void test('arrive when nothing else of the entity changed', () => {
    // The writer took an update without a single `Protocol.u` bit as "nothing changed", and the field as held.
    const richer = createPlayerState();
    richer.extended.money = 900;

    assert.deepEqual(roundTrip([createPlayerState(), richer]).extended, { items: 5, money: 900 });
  });
});

void describe('svc.deltapacketentities sequence block', () => {
  /**
   * Sends what the server's writer makes of a state change to the client's parser.
   * @param changes One change per update of the packet, applied to the same entity in turn.
   * @returns The entity the client keeps.
   */
  function roundTrip(changes: Array<Partial<ServerEntityState>>): ClientEdict {
    const mockedRegistry = createMockClientRegistry();
    const { message } = mockedRegistry.NET;
    const previousClientEntities = clientRuntimeState.clientEntities;
    const clientEntities = new ClientEntities();
    const messages = new ServerMessages({ server: { time: 1, clientEntityFields: {} } } as unknown as Server);
    let state = new ServerEntityState(7);

    clientRuntimeState.clientEntities = clientEntities;
    message.writeByte(Protocol.svc.deltapacketentities);

    for (const change of changes) {
      const next = new ServerEntityState(7);

      next.set(state);
      Object.assign(next, change);
      messages.writeDeltaEntity(message, state, next);
      state = next;
    }

    message.writeUint16(0);

    try {
      void withMockClientRegistry(mockedRegistry, () => {
        parseServerMessage();
      });

      return clientEntities.getEntity(7);
    } finally {
      clientRuntimeState.clientEntities = previousClientEntities;
    }
  }

  void test('carries the sequence, the start time and the speed from the server writer to the client entity', () => {
    const entity = roundTrip([{ sequence: 5, animtime: 321.75, framerate: 1.5 }]);

    assert.equal(entity.sequence, 5);
    assert.equal(entity.animtime, 321.75);
    assert.equal(entity.framerate, 1.5);
  });

  void test('a restart is a new start time on the same sequence, which the client takes over as it comes', () => {
    const entity = roundTrip([{ sequence: 5, animtime: 10 }, { animtime: 14.5 }]);

    assert.equal(entity.sequence, 5);
    assert.equal(entity.animtime, 14.5);
  });

  void test('a sequence change without a start time keeps the client\'s own stamp, for a game that does not set one', () => {
    const previousTime = clientRuntimeState.time;
    clientRuntimeState.time = 6;

    try {
      const entity = roundTrip([{ sequence: 2 }]);

      assert.equal(entity.sequence, 2);
      assert.equal(entity.animtime, 6);
    } finally {
      clientRuntimeState.time = previousTime;
    }
  });

  void test('does not touch the sequence of an update that has no block, and the update still parses to its end', () => {
    // The frame update after the block must be read from where the block ended; a reader that is off by a byte
    // gets the wrong frame, or runs into the terminator.
    const entity = roundTrip([{ sequence: 5, animtime: 10 }, { frame: 17 }]);

    assert.equal(entity.sequence, 5);
    assert.equal(entity.animtime, 10);
    assert.equal(entity.frame, 17);
  });

  void test('reads the block in the place the writer put it, before the nextthink byte that follows', () => {
    const entity = roundTrip([{ sequence: 2, animtime: 5.5, frame: 4, nextthink: 1.2 }]);

    assert.equal(entity.sequence, 2);
    assert.equal(entity.animtime, 5.5);
    assert.equal(entity.frame, 4);
    assert.ok(entity.lerpEndTime > 0, 'the nextthink byte was read where it was written');
  });

  void test('a game that sets the sequence back to none sends -1', () => {
    const entity = roundTrip([{ sequence: 5 }, { sequence: -1 }]);

    assert.equal(entity.sequence, -1);
  });
});

/**
 * Builds a client game class that records how the engine drives it.
 * @param [options] Whether IsServerCompatible accepts the server.
 * @returns The class and its call records.
 */
function createRecordingClientGame({ compatible = true }: { compatible?: boolean } = {}): { ClientGameAPI: new (engineAPI: object) => object, constructedWith: object[], compatibilityChecks: number[][] } {
  const constructedWith: object[] = [];
  const compatibilityChecks: number[][] = [];

  class RecordingClientGameAPI {
    constructor(engineAPI: object) {
      constructedWith.push(engineAPI);
    }

    static IsServerCompatible(version: number[]) {
      compatibilityChecks.push(version);
      return compatible;
    }
  }

  return { ClientGameAPI: RecordingClientGameAPI, constructedWith, compatibilityChecks };
}

/**
 * Runs a callback with the given game module installed as the active one.
 * @param clientGameAPI The ClientGameAPI class the module exports.
 * @param callback Test body.
 */
function withActiveGameModule(clientGameAPI: object, callback: () => void): void {
  const previous = GameModule.active;

  GameModule.active = createGameModuleStub({ ClientGameAPI: clientGameAPI });

  try {
    callback();
  } finally {
    GameModule.active = previous;
  }
}

/**
 * Writes a serverdata message up to and including maxclients into the mocked network buffer.
 * @param message The mocked NET.message buffer.
 * @param [options] Game identification, the sequence of the next datagram the server announces and its player limit.
 */
function writeServerData(message: SzBuffer, { name = 'Test Game', author = 'test', nextSequence = 0, maxclients = 0 } = {}) {
  message.writeByte(Protocol.svc.serverdata);
  message.writeByte(Protocol.version);
  message.writeUint16(nextSequence);
  message.writeString(name);
  message.writeString(author);
  message.writeByte(1); // server game version 1.0.0
  message.writeByte(0);
  message.writeByte(0);
  message.writeByte(maxclients); // 0 is invalid, it aborts parsing right after the game was constructed
}

void describe('parseServerMessage serverdata game construction', () => {
  void test('constructs the client game with the engine API after the server passed the compatibility check', () => {
    const { ClientGameAPI, constructedWith, compatibilityChecks } = createRecordingClientGame();
    const mockedRegistry = createMockClientRegistry({
      CL: { ClearState() {}, state: { onground: true, gameAPI: null, maxclients: 0 } },
    });

    writeServerData(mockedRegistry.NET.message);

    let gameAPI: unknown = null;

    const engineApi = createClientEngineApi();
    const restorePageServices = installPageServices({ engineApi });

    try {
      void withMockClientRegistry(mockedRegistry, () => {
        withActiveGameModule(ClientGameAPI, () => {
          assert.throws(() => { parseServerMessage(); }, /Bad maxclients \(0\)/);
          gameAPI = clientRuntimeState.gameAPI;
        });
      });
    } finally {
      restorePageServices();
    }

    assert.deepEqual(compatibilityChecks, [[1, 0, 0]]);
    assert.equal(constructedWith.length, 1);
    assert.equal(constructedWith[0], engineApi);
    assert.ok(gameAPI instanceof ClientGameAPI);
  });

  void test('starts the record of the datagrams over at the number the server gives', () => {
    // A datagram of the last map can still arrive after this message, which comes on the reliable channel.
    const datagrams = new ClientDatagrams();
    const mockedRegistry = createMockClientRegistry({
      CL: { ClearState() {}, state: { onground: true }, connection: { processingServerDataState: 0, lastServerMessages: [], datagrams } },
    });
    const acks = new SzBuffer(ClientDatagrams.MAX_ACKS_SIZE, 'acknowledgements');

    datagrams.restart(0);
    datagrams.take(0);
    writeServerData(mockedRegistry.NET.message, { name: 'Another Game', nextSequence: 300 }); // refused after the number

    void withMockClientRegistry(mockedRegistry, () => {
      withActiveGameModule(createRecordingClientGame().ClientGameAPI, () => {
        assert.throws(() => { parseServerMessage(); }, /game mismatch/);
      });
    });

    datagrams.take(299);
    datagrams.writeAcks(acks);
    assert.equal(acks.cursize, 0, 'neither the datagram taken before nor the late one is acknowledged');

    datagrams.take(300);
    datagrams.writeAcks(acks);
    assert.equal(acks.cursize, DatagramAcks.ACK_SIZE);
  });

  // A changelevel replaces an initialized game with a new one: leaving while the new map loads must not shut down a
  // game whose init() has not run yet.
  void test('a new game counts as not initialized, even after an initialized one', () => {
    const { ClientGameAPI } = createRecordingClientGame();
    const mockedRegistry = createMockClientRegistry({
      CL: { ClearState() {}, state: { onground: true, gameAPI: null, gameInitialized: true, maxclients: 0 } },
    });

    writeServerData(mockedRegistry.NET.message);

    let initialized: boolean | null = null;
    const restorePageServices = installPageServices({ engineApi: createClientEngineApi() });

    try {
      void withMockClientRegistry(mockedRegistry, () => {
        withActiveGameModule(ClientGameAPI, () => {
          assert.throws(() => { parseServerMessage(); }, /Bad maxclients \(0\)/);
          initialized = clientRuntimeState.gameInitialized;
        });
      });
    } finally {
      restorePageServices();
    }

    assert.equal(initialized, false);
  });

  void test('rejects an incompatible server before constructing the client game', () => {
    const { ClientGameAPI, constructedWith } = createRecordingClientGame({ compatible: false });
    const mockedRegistry = createMockClientRegistry({
      CL: { ClearState() {}, state: { onground: true, gameAPI: null, maxclients: 0 } },
    });

    writeServerData(mockedRegistry.NET.message);

    void withMockClientRegistry(mockedRegistry, () => {
      withActiveGameModule(ClientGameAPI, () => {
        assert.throws(() => { parseServerMessage(); }, /is not compatible/);
      });
    });

    assert.equal(constructedWith.length, 0);
    assert.equal((mockedRegistry.CL.state as { gameAPI: unknown }).gameAPI, null);
  });

  void test('rejects a server running a different game before asking for compatibility or constructing', () => {
    const { ClientGameAPI, constructedWith, compatibilityChecks } = createRecordingClientGame();
    const mockedRegistry = createMockClientRegistry({
      CL: { ClearState() {}, state: { onground: true, gameAPI: null, maxclients: 0 } },
    });

    writeServerData(mockedRegistry.NET.message, { name: 'Another Game' });

    void withMockClientRegistry(mockedRegistry, () => {
      withActiveGameModule(ClientGameAPI, () => {
        assert.throws(() => { parseServerMessage(); }, /game mismatch/);
      });
    });

    assert.deepEqual(compatibilityChecks, []);
    assert.equal(constructedWith.length, 0);
  });
});

void describe('quitting while the map loads', () => {
  /**
   * Has the client start to load a map and quits before the load has ended.
   * @param finish Ends the load of the world model.
   */
  async function quitDuringLoad(finish: (load: { resolve: (model: BaseModel) => void, reject: (error: Error) => void }) => void): Promise<void> {
    const mockedRegistry = createMockClientRegistry({
      CL: { ClearState() {}, SetConnectingStep() {}, SendCmd() {}, state: { onground: true, gameAPI: null, maxclients: 0, scores: [], model_precache: [], sound_precache: [] } },
      R: { NewMap() { throw new TypeError('the renderer is gone'); } },
    });
    const { message } = mockedRegistry.NET;
    const { ClientGameAPI } = createRecordingClientGame();
    const load = Promise.withResolvers<BaseModel | null>();
    const restoreMod = patchMembers(Mod, { ForNameAsync: () => load.promise });
    const restorePageServices = installPageServices({ engineApi: createClientEngineApi() });
    const wasDown = Host.isdown;

    writeServerData(message, { maxclients: 1 });
    message.writeString('A level');
    message.writeString('maps/test.bsp');
    message.writeByte(0); // its precache flags

    // the ends of the models, the sounds, the client data fields and the entity classes
    for (let list = 0; list < 4; list++) {
      message.writeByte(0);
    }

    try {
      await withMockClientRegistry(mockedRegistry, async () => {
        withActiveGameModule(ClientGameAPI, () => { parseServerMessage(); });
        Host.isdown = true;
        finish(load);
        await new Promise((resolve) => { setImmediate(resolve); });
      });
    } finally {
      // the tests of a file run one after the other
      // eslint-disable-next-line require-atomic-updates
      Host.isdown = wasDown;
      restoreMod();
      restorePageServices();
    }
  }

  // The test runner fails a test that leaves a rejected promise behind.
  void test('leaves no error behind when the load fails for the renderer that is gone', async () => {
    await quitDuringLoad(({ reject }) => { reject(new TypeError('Cannot read properties of null (reading \'createTexture\')')); });
  });

  void test('sets no map up when the load still succeeds', async () => {
    const world = createBoundsModel(new Vector(-16, -16, -16), new Vector(16, 16, 16));

    await quitDuringLoad(({ resolve }) => { resolve(world); });

    assert.notEqual(clientRuntimeState.model_precache[1], world);
  });
});

void describe('a server message that is paused while the map loads', () => {
  /** What the server sends behind the lists of its serverdata message. */
  const viewEntity = 1;

  /** Reads a command as a server in the page's thread does, up to the end of the message. */
  function readCommandAsServer(message: SzBuffer): void {
    message.clear();
    message.writeByte(Protocol.clc.stringcmd);
    message.writeString('god');
    message.beginReading();

    while (message.readChar() !== -1) {
      // the server stops when a read fails, which marks the message as badly read
    }

    assert.equal(message.badread, true);
  }

  /** Carries a packet of a remote player to the server in the worker, as the page of a host does. */
  function relayGuestPacket(message: SzBuffer): void {
    const guest = { address: 'guest' } as QSocket;
    const link = { address: 'link' } as QSocket;
    const newConnections = [guest];
    const carried: string[] = [];
    let isWaiting = true;

    const relay = new PeerRelay({
      net: {
        message,
        listening: true,
        CheckNewConnections: () => newConnections.shift() ?? null,
        GetMessage(sock) {
          if (sock !== guest || !isWaiting) {
            return 0;
          }

          isWaiting = false;
          message.clear();
          message.writeByte(Protocol.clc.stringcmd);
          message.writeString('prespawn');
          return 1;
        },
        SendMessage(sock) {
          carried.push(sock!.address!);
          return 1;
        },
        RelayUnreliableMessage: () => 1,
        Close() {},
      },
      channel: { open: () => link },
      state: { active: true, maxclients: 2 } as PeerRelayDependencies['state'],
      setListening() {},
    });

    relay.pump();
    assert.deepEqual(carried, ['link']);
  }

  /**
   * Has a client pause in a serverdata message, lets someone else use the network buffer, and ends the load.
   * @param useBuffer What happens to the buffer during the load.
   * @param isTruncated Whether the message ends in the middle of its lists.
   * @returns The signon number and view entity the client read after the load.
   */
  function loadMap(useBuffer: (message: SzBuffer) => void, isTruncated = false): { signon: number, viewentity: number } {
    const connection = new ClientConnection({ clientDemos: { demoplayback: true, getMessage: () => 0 } as unknown as ClientDemos });
    const mockedRegistry = createMockClientRegistry({
      CL: {
        ClearState() {},
        SetConnectingStep() {},
        SendCmd() {},
        connection,
        state: { onground: true, gameAPI: null, maxclients: 0, scores: [], viewentity: 0, clientEntityFields: [] },
      },
    });
    const { message } = mockedRegistry.NET;
    const { ClientGameAPI } = createRecordingClientGame();
    const restoreMod = patchMembers(Mod, { ForNameAsync: () => new Promise<BaseModel | null>(() => {}) });
    const restorePageServices = installPageServices({ engineApi: createClientEngineApi() });
    let result = { signon: 0, viewentity: 0 };

    writeServerData(message, { maxclients: 1 });
    message.writeString('A level');
    message.writeString('maps/test.bsp');
    message.writeByte(0); // its precache flags

    if (!isTruncated) {
      // the ends of the models, the sounds, the client data fields and the entity classes
      for (let list = 0; list < 4; list++) {
        message.writeByte(0);
      }

      message.writeByte(Protocol.svc.setview);
      message.writeShort(viewEntity);
      message.writeByte(Protocol.svc.signonnum);
      message.writeByte(1);
    }

    try {
      void withMockClientRegistry(mockedRegistry, () => {
        withActiveGameModule(ClientGameAPI, () => { parseServerMessage(); });
        assert.equal(connection.processingServerDataState, 1);

        useBuffer(message);

        connection.processingServerDataState = 2; // the load is done
        connection.readFromServer();
        result = { signon: clientStaticState.signon, viewentity: clientRuntimeState.viewentity };
      });
    } finally {
      restoreMod();
      restorePageServices();
    }

    return result;
  }

  // With `?serverthread` a command typed during the load ended the game with "Bad server message".
  void test('is read to its end after a server in the same thread read a command', () => {
    assert.deepEqual(loadMap(readCommandAsServer), { signon: 1, viewentity: viewEntity });
  });

  void test('is read to its end after the page of a host relayed a packet of a guest', () => {
    assert.deepEqual(loadMap(relayGuestPacket), { signon: 1, viewentity: viewEntity });
  });

  void test('is still refused when the server sent less than its lists promise', () => {
    assert.throws(() => { loadMap((message) => { message.badread = false; }, true); }, /Bad server message/);
  });
});
