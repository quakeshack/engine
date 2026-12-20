import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import Vector from '../../source/shared/Vector.ts';
import { moveTypes, solid } from '../../source/shared/Defs.ts';
import type { ServerEntity } from '../../source/shared/ServerEntity.ts';
import ClientEntities, { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import Cvar from '../../source/engine/common/Cvar.ts';
import GameModule from '../../source/engine/common/GameModule.ts';
import { createClientEngineApi } from '../support/clientEngineApi.ts';
import { ED, ServerEdict } from '../../source/engine/server/Edict.ts';
import { ServerArea } from '../../source/engine/server/physics/ServerArea.ts';
import { ServerCollision } from '../../source/engine/server/physics/ServerCollision.ts';
import { CollisionTrace } from '../../source/engine/common/collision/CollisionTrace.ts';
import { defaultMockEngine, withMockEngine, mockedSV, mockedCollisionModelSource } from '../support/fixtures.ts';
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

/**
 * Broadcasts one client event and says which of the two broadcast buffers it went into.
 * @param expedited The flag the game passes.
 * @returns The buffers that hold an event afterwards, by name.
 */
function broadcastBuffers(expedited: boolean): string[] {
  const datagram = new SzBuffer(64, 'test datagram');
  const expeditedDatagram = new SzBuffer(64, 'test expedited datagram');

  withMockEngine(defaultMockEngine({ server: { datagram, expedited_datagram: expeditedDatagram } }), () => {
    serverEngineAPI.BroadcastClientEvent(expedited, 14, new Vector(1, 2, 3));
  });

  const filled: string[] = [];

  for (const [name, buffer] of [['datagram', datagram], ['expedited_datagram', expeditedDatagram]] as const) {
    if (buffer.cursize > 0) {
      assert.equal(new Uint8Array(buffer.data)[0], Protocol.svc.clientevent);
      filled.push(name);
    }
  }

  return filled;
}

void describe('ServerEngineAPI.BroadcastClientEvent', () => {
  // The flag was inverted from the start (3fb3325b): `true` went behind the entity updates.
  void test('an expedited event goes into the buffer sent before the entity updates', () => {
    assert.deepEqual(broadcastBuffers(true), ['expedited_datagram']);
  });

  void test('any other event goes into the buffer sent after them, where svc.temp_entity went', () => {
    assert.deepEqual(broadcastBuffers(false), ['datagram']);
  });
});

void describe('ServerEngineAPI.Navigate', () => {
  void test('passes through a missing synchronous path as null', () => {
    withMockEngine(defaultMockEngine({
      server: {
        navigation: {
          findPath() {
            return null;
          },
        },
      },
    }), () => {
      const path = serverEngineAPI.Navigate(new Vector(1, 2, 3), new Vector(4, 5, 6));

      assert.equal(path, null);
    });
  });

  void test('passes through a missing asynchronous path as null', async () => {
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
