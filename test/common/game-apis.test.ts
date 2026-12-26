import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import Vector from '../../source/shared/Vector.ts';
import { moveTypes, solid } from '../../source/shared/Defs.ts';
import { EventDelivery } from '../../source/shared/EventDelivery.ts';
import type { ServerEntity } from '../../source/shared/ServerEntity.ts';
import ClientEntities, { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import Cvar from '../../source/engine/common/Cvar.ts';
import GameModule from '../../source/engine/common/GameModule.ts';
import { createClientEngineApi } from '../support/clientEngineApi.ts';
import { ServerClient } from '../../source/engine/server/Client.ts';
import { ED, ServerEdict } from '../../source/engine/server/Edict.ts';
import type Server from '../../source/engine/server/Server.ts';
import { ServerArea } from '../../source/engine/server/physics/ServerArea.ts';
import { ServerCollision } from '../../source/engine/server/physics/ServerCollision.ts';
import { CollisionTrace } from '../../source/engine/common/collision/CollisionTrace.ts';
import { createTestServer, defaultMockEngine, withMockEngine, mockedSV, mockedCollisionModelSource } from '../support/fixtures.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import { withEngineMocks } from '../support/withEngineMocks.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';

const engineApi = createClientEngineApi();

/**
 * @param num entity number
 * @param origin entity origin
 * @param mins entity minimum bounds
 * @param maxs entity maximum bounds
 * @returns configured client entity fixture
 */
function createClientTraceEntity(num: number, origin: Vector, mins: Vector, maxs: Vector): ClientEdict {
  const entity = new ClientEdict(num);
  entity.origin.set(origin);
  entity.mins.set(mins);
  entity.maxs.set(maxs);
  entity.solid = solid.SOLID_BBOX;
  entity.modelindex = 0;
  // Tracing only reads the bounds of the model.
  entity.model = {
    mins: mins.copy(),
    maxs: maxs.copy(),
  } as unknown as ClientEdict['model'];
  return entity;
}

const serverEngineAPI = mockedSV().engineAPI;

void describe('ClientEngineAPI.Traceline', () => {
  void test('keeps the default client trace static-world only', () => {
    let clipMoveCalls = 0;

    withMockEngine(defaultMockEngine({
      collision: {
        clipMoveToEntity() {
          clipMoveCalls += 1;
          return CollisionTrace.empty<ServerEdict>(Vector.origin);
        },
      },
    }, {
      collision: {
        traceStaticWorldLine(_start: Vector, end: Vector) {
          return CollisionTrace.empty<ServerEdict>(end);
        },
      },
      state: {
        clientEntities: {
          *iterateEntities() {
          },
        },
      },
    }), () => {
      const trace = engineApi.Traceline(new Vector(), new Vector(128, 0, 0));

      assert.equal(trace.fraction, 1.0);
      assert.equal(trace.entity, null);
      assert.equal(clipMoveCalls, 0);
    });
  });

  void test('can trace current client entities on demand', () => {
    const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
    const area = new ServerArea(mockedSV(), mockedCollisionModelSource());

    const target = createClientTraceEntity(
      2,
      new Vector(64, 0, 0),
      new Vector(-16, -16, -24),
      new Vector(16, 16, 32),
    );

    withMockEngine(defaultMockEngine({
      area,
    }, {
      collision: {
        traceStaticWorldLine(_start: Vector, end: Vector) {
          return CollisionTrace.empty<ServerEdict>(end);
        },
        clipMoveToEntity: collision.clipMoveToEntity.bind(collision),
      },
      state: {
        clientEntities: {
          *iterateEntities() {
            yield target;
          },
        },
      },
    }), () => {
      const trace = engineApi.Traceline(
        new Vector(0, 0, 0),
        new Vector(128, 0, 0),
        { includeEntities: true },
      );

      assert.ok(trace.fraction < 1.0);
      assert.equal(trace.entity, target);
    });
  });

  void test('supports skipping and filtering client trace candidates', () => {
    const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
    const area = new ServerArea(mockedSV(), mockedCollisionModelSource());

    const skipped = createClientTraceEntity(
      1,
      new Vector(48, 0, 0),
      new Vector(-16, -16, -24),
      new Vector(16, 16, 32),
    );
    const filtered = createClientTraceEntity(
      2,
      new Vector(80, 0, 0),
      new Vector(-16, -16, -24),
      new Vector(16, 16, 32),
    );

    withMockEngine(defaultMockEngine({
      area,
    }, {
      collision: {
        traceStaticWorldLine(_start: Vector, end: Vector) {
          return CollisionTrace.empty<ServerEdict>(end);
        },
        clipMoveToEntity: collision.clipMoveToEntity.bind(collision),
      },
      state: {
        clientEntities: {
          *iterateEntities() {
            yield skipped;
            yield filtered;
          },
        },
      },
    }), () => {
      const trace = engineApi.Traceline(
        new Vector(0, 0, 0),
        new Vector(128, 0, 0),
        {
          includeEntities: true,
          passEntityId: 1,
          filter: (entity) => entity.num === 2,
        },
      );

      assert.ok(trace.fraction < 1.0);
      assert.equal(trace.entity, filtered);
    });
  });
});

void describe('ServerEngineAPI.Traceline', () => {
  void test('calls collision.move with the collision instance bound as this', () => {
    const collision = {
      calls: [] as Array<{ start: Vector; mins: Vector; maxs: Vector; end: Vector; type: number; passedict: ServerEdict | null }>,
      move(start: Vector, mins: Vector, maxs: Vector, end: Vector, type: number, passedict: ServerEdict | null) {
        this.calls.push({ start, mins, maxs, end, type, passedict });
        return CollisionTrace.empty<ServerEdict>(end);
      },
    };

    withMockEngine(defaultMockEngine({
      collision,
    }), () => {
      const trace = serverEngineAPI.Traceline(
        new Vector(1, 2, 3),
        new Vector(4, 5, 6),
        true,
        null,
      );

      assert.equal(trace.fraction, 1.0);
    });

    assert.equal(collision.calls.length, 1);
    assert.equal(collision.calls[0].type, moveTypes.MOVE_NOMONSTERS);
    assert.deepEqual([...collision.calls[0].start], [1, 2, 3]);
    assert.deepEqual([...collision.calls[0].end], [4, 5, 6]);
  });
});

void describe('ServerEngineAPI.TraceStaticWorldLine', () => {
  void test('asks the map alone, as the trace of a client does, and never what stands on it', () => {
    const point = new Vector(3, 0, 0);
    const answer = CollisionTrace.empty<ServerEdict>(point);
    answer.fraction = 0.5;

    withMockEngine(defaultMockEngine({
      collision: {
        move() {
          assert.fail('this one hits doors and lifts');
        },
        traceStaticWorldLine: () => answer,
      },
    }), () => {
      const trace = serverEngineAPI.TraceStaticWorldLine(new Vector(), new Vector(6, 0, 0));

      assert.equal(trace.fraction, 0.5);
      assert.deepEqual([...trace.point], [3, 0, 0]);
    });
  });
});

void describe('ServerEngineAPI.SpawnEntity', () => {
  void test('unwraps edict-backed initial entity references before prepareEntity', () => {
    const worldEdict = new ServerEdict(0, mockedSV());
    const ownerEdict = new ServerEdict(1, mockedSV());
    const spawnedEdict = new ServerEdict(2, mockedSV());
    // Only the class name of the owner is read.
    const ownerEntity = { classname: 'player' } as unknown as ServerEdict['entity'];
    let capturedInitialData = null;
    // Only what SpawnEntity hands on is checked: the engine attaches whatever the game returns.
    const preparedEntity = { classname: 'test_entity' } as unknown as ServerEntity;

    ownerEdict.entity = ownerEntity;

    withMockEngine(defaultMockEngine({
      ed: new ED(mockedSV()),
      area: {
        unlinkEdict() {},
      },
      svs: {
        maxclients: 1,
      },
      server: {
        time: 0,
        num_edicts: 2,
        edicts: [worldEdict, ownerEdict, spawnedEdict],
        gameAPI: {
          prepareEntity(_edict, _classname, initialData) {
            capturedInitialData = initialData;
            return preparedEntity;
          },
          spawnPreparedEntity() {
            return true;
          },
        },
      },
    }), () => {
      const result = serverEngineAPI.SpawnEntity('test_entity', { owner: ownerEdict });

      assert.equal(result, spawnedEdict);
      assert.equal(spawnedEdict.entity, preparedEntity);
    });

    assert.equal(capturedInitialData!.owner, ownerEntity);
  });
});

/** A server with a client that is in the game, one that is still joining, and one that has only connected. */
interface DeliveryServer {
  readonly sv: Server;
  readonly playing: ServerClient;
  readonly joining: ServerClient;
  readonly connected: ServerClient;
}

/**
 * Builds the server the client events are sent from.
 * @returns The server and its clients.
 */
function createDeliveryServer(): DeliveryServer {
  const sv = createTestServer();
  const clients = [0, 1, 2].map((slot) => new ServerClient(slot, sv));
  const [playing, joining, connected] = clients;

  for (const client of clients) {
    client.state = ServerClient.STATE.CONNECTED;
  }

  playing.state = ServerClient.STATE.SPAWNED;
  playing.joined = true;
  joining.joined = true;

  sv.svs.clients = clients;
  sv.svs.maxclients = clients.length;
  sv.server.edicts = [0, 1, 2, 3].map((num) => new ServerEdict(num, sv));

  return { sv, playing, joining, connected };
}

/**
 * Reads the client events in a buffer, each sent with one argument between 0 and 255.
 * @param buffer What the server wrote them into.
 * @returns The opcode and the argument of each, in order.
 */
function readEvents(buffer: SzBuffer): [eventCode: number, argument: number][] {
  const events: [number, number][] = [];

  buffer.beginReading();

  while (buffer.readcount < buffer.cursize) {
    assert.equal(buffer.readByte(), Protocol.svc.clientevent);
    const eventCode = buffer.readByte();
    assert.equal(buffer.readByte(), Protocol.serializableTypes.byte);
    events.push([eventCode, buffer.readByte()]);
    assert.equal(buffer.readByte(), Protocol.serializableTypes.none);
  }

  return events;
}

void describe('ServerEngineAPI.BroadcastClientEvent', () => {
  void test('a reliable event goes to everyone who has joined, also who has yet to say `begin`, and into no datagram', () => {
    const { sv, playing, joining, connected } = createDeliveryServer();

    sv.engineAPI.BroadcastClientEvent(EventDelivery.reliable, 14, 1);

    assert.deepEqual(readEvents(playing.message), [[14, 1]]);
    assert.deepEqual(readEvents(joining.message), [[14, 1]]);
    // Their client has no game yet to hand it to.
    assert.equal(connected.message.cursize, 0);
    assert.equal(sv.server.datagram.cursize, 0);
    assert.equal(sv.server.expedited_datagram.cursize, 0);
  });

  void test('a reliable event keeps its place among the ones sent to one player', () => {
    const { sv, playing } = createDeliveryServer();
    const player = playing.edict;

    // An older value that overtakes a newer one would stay.
    sv.engineAPI.DispatchClientEvent(player, EventDelivery.reliable, 4, 1);
    sv.engineAPI.BroadcastClientEvent(EventDelivery.reliable, 3, 2);
    sv.engineAPI.DispatchClientEvent(player, EventDelivery.reliable, 4, 3);

    assert.deepEqual(readEvents(playing.message), [[4, 1], [3, 2], [4, 3]]);
  });

  // The flag before `EventDelivery` was inverted from the start (3fb3325b): `true` went behind the entity updates.
  void test('an expedited event goes into the buffer sent before the entity updates, an effect into the one after them', () => {
    const { sv, playing } = createDeliveryServer();

    sv.engineAPI.BroadcastClientEvent(EventDelivery.expedited, 14, 1);
    sv.engineAPI.BroadcastClientEvent(EventDelivery.effect, 15, 2);

    assert.deepEqual(readEvents(sv.server.expedited_datagram), [[14, 1]]);
    assert.deepEqual(readEvents(sv.server.datagram), [[15, 2]]);
    assert.equal(playing.message.cursize, 0);
  });
});

void describe('ServerEngineAPI.DispatchClientEvent', () => {
  void test('sends to that player alone, reliably or in front of the entity updates', () => {
    const { sv, playing, joining } = createDeliveryServer();

    sv.engineAPI.DispatchClientEvent(playing.edict, EventDelivery.reliable, 14, 1);
    sv.engineAPI.DispatchClientEvent(playing.edict, EventDelivery.expedited, 15, 2);

    assert.deepEqual(readEvents(playing.message), [[14, 1]]);
    assert.deepEqual(readEvents(playing.expedited_message), [[15, 2]]);
    assert.equal(joining.message.cursize + joining.expedited_message.cursize, 0);
  });

  void test('sends nothing to a player who has not joined, whose client would have no game for it', () => {
    const { sv, connected } = createDeliveryServer();

    sv.engineAPI.DispatchClientEvent(connected.edict, EventDelivery.reliable, 14, 1);
    sv.engineAPI.DispatchClientEvent(connected.edict, EventDelivery.expedited, 14, 1);

    assert.equal(connected.message.cursize + connected.expedited_message.cursize, 0);
  });
});

void describe('ServerEngineAPI.PlayTrack', () => {
  void test('is sent reliably: a lost one left the wrong music playing', () => {
    const { sv, playing, connected } = createDeliveryServer();

    sv.engineAPI.PlayTrack(3);

    assert.deepEqual([...new Uint8Array(playing.message.data, 0, playing.message.cursize)], [Protocol.svc.cdtrack, 3, 0]);
    assert.equal(connected.message.cursize, 0);
    assert.equal(sv.server.datagram.cursize, 0);
  });
});

void describe('ServerEngineAPI.NavigateAsync', () => {
  void test('passes through a missing path as null', async () => {
    await withMockEngine(defaultMockEngine({
      server: {
        navigation: {
          findPathAsync() {
            return Promise.resolve(null);
          },
        },
      },
    }), async () => {
      const path = await serverEngineAPI.NavigateAsync(new Vector(1, 2, 3), new Vector(4, 5, 6));

      assert.equal(path, null);
    });
  });
});

void describe('ClientEngineAPI.SpawnClientEntity', () => {
  /**
   * @param callback runs with a real ClientEntities as `CL.state.clientEntities`
   */
  function withClientEntities(callback: (clientEntities: ClientEntities) => void) {
    const clientEntities = new ClientEntities();
    const previousModule = GameModule.active;

    // The spawn only asks the client game for the handler of the entity class.
    GameModule.active = {
      identification: { name: 'Test Game', author: 'test', version: [1, 0, 0], capabilities: [] },
      ClientGameAPI: { GetClientEdictHandler: () => null },
    } as unknown as typeof GameModule.active;

    try {
      withMockEngine(defaultMockEngine({}, { state: { clientEntities } }), () => {
        callback(clientEntities);
      });
    } finally {
      GameModule.active = previousModule;
    }
  }

  void test('spawns a persistent client-only entity by default', () => {
    withClientEntities((clientEntities) => {
      const entity = engineApi.SpawnClientEntity('test_debris');

      assert.equal(entity.classname, 'test_debris');
      assert.equal(entity.persistent, true);
      assert.equal(entity.isClientOwned(), true);
      assert.deepEqual([...clientEntities.iterateEntities()], [entity]);
    });
  });

  void test('spawns a non-persistent entity on request', () => {
    withClientEntities(() => {
      const entity = engineApi.SpawnClientEntity('test_decoration', { persistent: false });

      assert.equal(entity.persistent, false);
    });
  });
});

void describe('ClientEngineAPI.PlaySoundAt', () => {
  /**
   * Plays a sound at a place while the sound system says whether the place is audible.
   * @returns What reached `S.StartSound`: entity, channel, origin, volume, attenuation.
   */
  function playAt(audible: boolean): Array<[number, number, number[], number, number]> {
    const started: Array<[number, number, number[], number, number]> = [];
    // The sound is only handed on, never read.
    const sfx = { name: 'weapons/tink1.wav' } as unknown as Parameters<typeof engineApi.PlaySoundAt>[0];

    withEngineMocks({
      S: {
        IsPositionAudible: () => audible,
        StartSound(entityNum: number, channel: number, _sfx: unknown, origin: Vector, volume: number, attenuation: number): void {
          started.push([entityNum, channel, Array.from(origin), volume, attenuation]);
        },
      },
    }, () => {
      engineApi.PlaySoundAt(sfx, new Vector(1, 2, 3), 0.5, 2);
    });

    return started;
  }

  void test('plays a sound that belongs to no entity where it is heard from', () => {
    assert.deepEqual(playAt(true), [[-1, 0, [1, 2, 3], 0.5, 2]]);
  });

  void test('leaves out a sound the listener cannot hear', () => {
    assert.deepEqual(playAt(false), []);
  });
});

void describe('ClientEngineAPI.RegisterCvar', () => {
  void test('marks the variable as owned by the game and the client, not the server', () => {
    const name = 'test_client_engine_api_cvar';

    try {
      const cvar = engineApi.RegisterCvar(name, '1', Cvar.FLAG.ARCHIVE);

      assert.equal(cvar.flags, Cvar.FLAG.ARCHIVE | Cvar.FLAG.GAME | Cvar.FLAG.CLIENT);
    } finally {
      Cvar.FindVar(name)?.free();
    }
  });
});

void describe('ClientEngineAPI.DetermineStaticWorldContents', () => {
  void test('asks the static world collision of the client for the contents at the point', () => {
    const queried: number[][] = [];

    withMockEngine(defaultMockEngine({}, {
      collision: {
        pointContents(point: Vector) {
          queried.push([...point]);
          return -3;
        },
      },
    }), () => {
      assert.equal(engineApi.DetermineStaticWorldContents(new Vector(1, 2, 3)), -3);
      assert.deepEqual(queried, [[1, 2, 3]]);
    });
  });
});

void describe('ClientEngineAPI.IsInPVS', () => {
  void test('asks the client entities whether the entity is in the PVS of the current view', () => {
    const entity = new ClientEdict(-1);
    const asked: ClientEdict[] = [];

    withMockEngine(defaultMockEngine({}, {
      state: {
        clientEntities: {
          isPotentiallyVisible(candidate: ClientEdict) {
            asked.push(candidate);
            return false;
          },
        },
      },
    }), () => {
      assert.equal(engineApi.IsInPVS(entity), false);
      assert.deepEqual(asked, [entity]);
    });
  });
});
