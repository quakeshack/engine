import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import ClientEntities, { ClientEdict, type SerializedClientEntity } from '../../source/engine/client/ClientEntities.ts';
import { BaseClientEdictHandler } from '../../source/shared/ClientEdict.ts';
import ClientSerialization, { type ClientSerializableValue } from '../../source/shared/ClientSerialization.ts';
import type { SerializedData } from '../../source/shared/GameInterfaces.ts';
import type { BaseModel } from '../../source/engine/common/model/BaseModel.ts';
import GameModule from '../../source/engine/common/GameModule.ts';
import Vector from '../../source/shared/Vector.ts';
import { moveType } from '../../source/shared/Defs.ts';

import { createBoundsModel, createGameModuleStub } from '../support/fixtures.ts';
import { assertNear } from '../support/assertions.ts';
import { createSingleLeafWorld } from '../support/bspTree.ts';
import { installPageServices } from '../../source/engine/client/PageServices.ts';
import { createClientEngineApi } from '../support/clientEngineApi.ts';
import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import { withEngineMocks } from '../support/withEngineMocks.ts';

// Handlers are constructed with the page's engine API.
installPageServices({ engineApi: createClientEngineApi() });

/**
 * A synthetic client-only handler standing in for a real debris/shell-casing handler: saves a
 * die time relative to `engine.Time.local`, the same convention `Particles.SerializeParticles()` uses for
 * `die`, and a trivial model so `setOrigin()`'s `linkEdict()` succeeds without assertion noise.
 */
class TestDebrisHandler extends BaseClientEdictHandler {
  dieTime = 0;

  spawn() {
    this.clientEdict.model = createBoundsModel(new Vector(-8, -8, -8), new Vector(8, 8, 8));
    if (this.dieTime === 0) {
      this.dieTime = this.engine.Time.local + 5.0;
    }
  }

  serialize() {
    return ClientSerialization.serialize({ dieTime: this.dieTime - this.engine.Time.local });
  }

  deserialize(data: ClientSerializableValue) {
    const restored = ClientSerialization.deserialize(data as SerializedData) as { dieTime: number };
    this.dieTime = this.engine.Time.local + restored.dieTime;
  }
}

/**
 * Runs a callback with a test game module (resolving `test_debris` to `TestDebrisHandler`)
 * installed as the active one, restoring the previous module afterwards.
 * @param callback
 */
function withTestGameModule(callback: () => void) {
  const previous = GameModule.active;

  GameModule.active = createGameModuleStub({ ClientGameAPI: {
      GetClientEdictHandler: (classname: string) => (classname === 'test_debris' ? TestDebrisHandler : null),
    } });

  try {
    callback();
  } finally {
    GameModule.active = previous;
  }
}

/**
 * Runs a callback with a minimal `CL.state` (time + a trivial single-leaf worldmodel) installed,
 * so `ClientEdict.setOrigin()`/`linkEdict()` succeeds for real without assertion noise.
 * @param time value for `CL.state.time` (and thus `engine.Time.local`)
 * @param callback
 */
function withMockClRegistry(time: number, callback: () => void) {
  withEngineMocks({ CL: { state: { time, worldmodel: createSingleLeafWorld() } } }, callback);
}

void describe('ClientEntities.serialize/deserialize (save/load)', () => {
  void test('a persistent entity survives with matching classname/origin/angles/velocity/handler blob', () => {
    withTestGameModule(() => {
      withMockClRegistry(10.0, () => {
        const clientEntities = new ClientEntities();
        const ent = clientEntities.allocateSimulatedEntity('test_debris');
        ent.spawn(); // sets dieTime = 10.0 + 5.0 = 15.0
        ent.setOrigin(new Vector(1, 2, 3));
        ent.angles.setTo(4, 5, 6);
        ent.velocity.setTo(7, 8, 9);

        const saved = clientEntities.serialize();

        assert.equal(saved.length, 1);
        const [entry] = saved;
        assert.equal(entry.classname, 'test_debris');
        assert.deepEqual(entry.origin, [1, 2, 3]);
        assert.deepEqual(entry.angles, [4, 5, 6]);
        assert.deepEqual(entry.velocity, [7, 8, 9]);
        // dieTime (15.0) saved relative to Time.local (10.0) -- matches SerializedParticle's die convention.
        assertNear((entry.handlerData as { dieTime: [string, number] }).dieTime[1], 5.0, 1e-9);
      });
    });
  });

  void test('excludes a non-persistent (static) entity', () => {
    withTestGameModule(() => {
      withMockClRegistry(10.0, () => {
        const clientEntities = new ClientEntities();
        const ent = clientEntities.allocateStaticEntity('test_debris');
        ent.spawn();
        ent.setOrigin(new Vector(1, 2, 3));

        assert.equal(ent.persistent, false);
        assert.deepEqual(clientEntities.serialize(), []);
      });
    });
  });

  void test('excludes a free (already-removed) persistent entity', () => {
    withTestGameModule(() => {
      withMockClRegistry(10.0, () => {
        const clientEntities = new ClientEntities();
        const ent = clientEntities.allocateSimulatedEntity('test_debris');
        ent.spawn();
        ent.setOrigin(new Vector(1, 2, 3));
        ent.markFree();

        assert.deepEqual(clientEntities.serialize(), []);
      });
    });
  });

  void test('round-trips through deserialize() into a fresh ClientEntities, re-anchored to a new session time', () => {
    withTestGameModule(() => {
      let saved: SerializedClientEntity[] | undefined;

      withMockClRegistry(10.0, () => {
        const original = new ClientEntities();
        const ent = original.allocateSimulatedEntity('test_debris');
        ent.spawn(); // dieTime = 10.0 + 5.0 = 15.0
        ent.setOrigin(new Vector(1, 2, 3));
        ent.angles.setTo(4, 5, 6);
        ent.velocity.setTo(7, 8, 9);

        // Simulate 2s passing in the same session before the save happens, so the saved relative
        // die time (3.0) is distinguishable from spawn()'s own fresh-entity default (5.0) below --
        // otherwise a deserialize() that did nothing at all would coincidentally match too.
        clientRuntimeState.time = 12.0;
        saved = original.serialize();
      });

      // A brand new session: CL.state.time restarts near zero, unrelated to the old session's 12.0.
      withMockClRegistry(2.0, () => {
        const restored = new ClientEntities();
        restored.deserialize(saved!);

        const entities = [...restored.iterateEntities()];
        assert.equal(entities.length, 1);

        const [ent] = entities;
        assert.equal(ent.classname, 'test_debris');
        assert.deepEqual([...ent.origin], [1, 2, 3]);
        assert.deepEqual([...ent.angles], [4, 5, 6]);
        assert.deepEqual([...ent.velocity], [7, 8, 9]);
        assert.equal(ent.persistent, true);

        // dieTime re-anchored to the new session's time (2.0 + 3.0), not the old absolute 15.0,
        // and not spawn()'s own fresh-entity default of 5.0.
        assertNear((ent.serialize() as { dieTime: [string, number] }).dieTime[1], 3.0, 1e-9);
      });
    });
  });

  void test('restores the entity model by name from the precache list, linking it into the world', () => {
    const modelFixture = createBoundsModel(new Vector(-8, -8, -8), new Vector(8, 8, 8), 'progs/gib1.mdl');
    const otherModel = createBoundsModel(new Vector(-8, -8, -8), new Vector(8, 8, 8), 'progs/gib2.mdl');

    class ModelessHandler extends BaseClientEdictHandler {}

    const previous = GameModule.active;
    GameModule.active = createGameModuleStub({ ClientGameAPI: { GetClientEdictHandler: () => ModelessHandler } });

    try {
      let saved: SerializedClientEntity[] | undefined;

      withMockClRegistry(10.0, () => {
        const original = new ClientEntities();
        const ent = original.allocateSimulatedEntity('test_modeled');
        ent.model = modelFixture;
        ent.setOrigin(new Vector(1, 2, 3));

        saved = original.serialize();
      });

      assert.equal(saved![0].model, 'progs/gib1.mdl');

      withMockClRegistry(2.0, () => {
        // model index 0 is never a real model, mirroring a real precache list
        clientRuntimeState.model_precache = [undefined, otherModel, modelFixture] as unknown as BaseModel[];

        const restored = new ClientEntities();
        restored.deserialize(saved!);

        const [ent] = [...restored.iterateEntities()];
        assert.equal(ent.model, modelFixture);
        // setOrigin() ran with the model already in place, so the entity was linked into a leaf
        assert.deepEqual(ent.leafs, [0]);
      });
    } finally {
      GameModule.active = previous;
    }
  });

  void test('leaves the model null when it is no longer in the precache list', () => {
    const modelFixture = createBoundsModel(new Vector(-8, -8, -8), new Vector(8, 8, 8), 'progs/gone.mdl');

    class ModelessHandler extends BaseClientEdictHandler {}

    const previous = GameModule.active;
    GameModule.active = createGameModuleStub({ ClientGameAPI: { GetClientEdictHandler: () => ModelessHandler } });

    try {
      withMockClRegistry(2.0, () => {
        clientRuntimeState.model_precache = [];

        const restored = new ClientEntities();
        restored.deserialize([{
          classname: 'test_modeled',
          model: modelFixture.name,
          origin: [0, 0, 0],
          angles: [0, 0, 0],
          velocity: [0, 0, 0],
          movetype: moveType.MOVETYPE_NONE,
          avelocity: [0, 0, 0],
          gravity: 1.0,
          onGround: false,
          handlerData: null,
        }]);

        assert.equal([...restored.iterateEntities()][0].model, null);
      });
    } finally {
      GameModule.active = previous;
    }
  });

  void test('round-trips the engine-driven physics state, restored after spawn() so a handler cannot overwrite it', () => {
    class TossingHandler extends BaseClientEdictHandler {
      spawn() {
        this.clientEdict.movetype = moveType.MOVETYPE_BOUNCE;
        this.clientEdict.avelocity.setTo(1, 2, 3);
        this.clientEdict.gravity = 1.0;
        this.clientEdict.onGround = false;
      }
    }

    const previous = GameModule.active;
    GameModule.active = createGameModuleStub({ ClientGameAPI: { GetClientEdictHandler: () => TossingHandler } });

    try {
      let saved: SerializedClientEntity[] | undefined;

      withMockClRegistry(10.0, () => {
        const original = new ClientEntities();
        const ent = original.allocateSimulatedEntity('test_tossing');
        ent.model = createBoundsModel(new Vector(-8, -8, -8), new Vector(8, 8, 8), 'progs/gib1.mdl');
        ent.spawn();
        ent.setOrigin(new Vector(1, 2, 3));
        ent.movetype = moveType.MOVETYPE_TOSS;
        ent.avelocity.setTo(40, 50, 60);
        ent.gravity = 0.25;
        ent.onGround = true;

        saved = original.serialize();
      });

      assert.equal(saved![0].movetype, moveType.MOVETYPE_TOSS);
      assert.deepEqual(saved![0].avelocity, [40, 50, 60]);
      assert.equal(saved![0].gravity, 0.25);
      assert.equal(saved![0].onGround, true);

      withMockClRegistry(2.0, () => {
        // Index 0 is never a real model, mirroring a real precache list.
        clientRuntimeState.model_precache = [undefined, createBoundsModel(new Vector(-8, -8, -8), new Vector(8, 8, 8), 'progs/gib1.mdl')] as unknown as BaseModel[];

        const restored = new ClientEntities();
        restored.deserialize(saved!);

        const [ent] = [...restored.iterateEntities()];
        assert.equal(ent.movetype, moveType.MOVETYPE_TOSS, 'not the BOUNCE spawn() set');
        assert.deepEqual([...ent.avelocity], [40, 50, 60]);
        assert.equal(ent.gravity, 0.25);
        assert.equal(ent.onGround, true);
      });
    } finally {
      GameModule.active = previous;
    }
  });

  void test('resumes a saved animation where it was: the sequence, its start time and its speed come back', () => {
    // A sequence that the save left half played must not restart, and a sequence started before the save must not
    // jump when the model is restored (a model set on a client-only entity stamps the clock, the save overrides it).
    withTestGameModule(() => {
      let saved: SerializedClientEntity[] | undefined;

      withMockClRegistry(10.0, () => {
        const original = new ClientEntities();
        const ent = original.allocateSimulatedEntity('test_debris');
        ent.spawn();
        ent.setOrigin(new Vector(1, 2, 3));
        ent.sequence = 3;
        ent.animtime = 8.25;
        ent.framerate = 1.5;

        saved = original.serialize();
      });

      assert.equal(saved![0].sequence, 3);
      assert.equal(saved![0].animtime, 8.25);
      assert.equal(saved![0].framerate, 1.5);

      const previousTime = clientRuntimeState.time;

      try {
        withMockClRegistry(2.0, () => {
          clientRuntimeState.time = 50;

          const restored = new ClientEntities();
          restored.deserialize(saved!);

          const [ent] = [...restored.iterateEntities()];
          assert.equal(ent.sequence, 3);
          assert.equal(ent.animtime, 8.25, 'not the 50 the client clock stamped for the restored model');
          assert.equal(ent.framerate, 1.5);
        });
      } finally {
        clientRuntimeState.time = previousTime;
      }
    });
  });

  void test('restores the defaults for a save made before the sequence state existed', () => {
    withTestGameModule(() => {
      let saved: SerializedClientEntity[] | undefined;

      withMockClRegistry(10.0, () => {
        const original = new ClientEntities();
        const ent = original.allocateSimulatedEntity('test_debris');
        ent.spawn();
        saved = original.serialize();
      });

      const { sequence: _sequence, animtime: _animtime, framerate: _framerate, ...oldSave } = saved![0];

      withMockClRegistry(2.0, () => {
        const restored = new ClientEntities();
        restored.deserialize([oldSave]);

        const [ent] = [...restored.iterateEntities()];
        assert.equal(ent.sequence, -1);
        assert.equal(ent.animtime, 0);
        assert.equal(ent.framerate, 1);
      });
    });
  });

  void test('a freed edict loses its physics state', () => {
    const ent = new ClientEdict(-1);
    ent.movetype = moveType.MOVETYPE_BOUNCE;
    ent.avelocity.setTo(1, 2, 3);
    ent.gravity = 0.5;
    ent.onGround = true;

    ent.freeEdict();

    assert.equal(ent.movetype, moveType.MOVETYPE_NONE);
    assert.deepEqual([...ent.avelocity], [0, 0, 0]);
    assert.equal(ent.gravity, 1.0);
    assert.equal(ent.onGround, false);
  });
});

