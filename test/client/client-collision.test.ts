import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Vector from '../../source/shared/Vector.ts';
import { content, solid } from '../../source/shared/Defs.ts';
import { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import { createClientCollision, type ClientCollisionTarget } from '../../source/engine/client/ClientPhysics.ts';
import type { EntityCollision } from '../../source/engine/common/collision/EntityCollision.ts';
import type { ServerEdict } from '../../source/engine/server/Edict.ts';

import { createBoxBrushModel, createBrushWorldModel, createLegacyWorldModel, type BrushWorldModelOptions } from '../support/fixtures.ts';
import { assertNear } from '../support/assertions.ts';
import type { BrushModel } from '../../source/engine/common/model/BSP.ts';
import type { BaseModel } from '../../source/engine/common/model/BaseModel.ts';

/**
 * Creates the collision of a client whose model source only knows the given client world, as the client builds it.
 * @param worldModel the client's world model
 * @param [models] the client's precached models by index
 * @returns the collision under test
 */
function createCollision(worldModel: BrushModel | null, models: Array<BaseModel | null> = []): EntityCollision {
  return createClientCollision({ getWorldEntity: () => null, getWorldModel: () => worldModel, getModelByIndex: (modelIndex) => models[modelIndex] ?? null });
}

// A wall of 16 units thickness, centered 64 units along +x of the origin: it occupies x in [56, 72].
const WALL: BrushWorldModelOptions = { axis: 0, center: [64, 0, 0], halfExtents: [8, 8, 8] };

void describe('client collision', () => {
  void describe('without a world', () => {
    void test('reports empty space at every point', () => {
      const collision = createCollision(null);

      assert.equal(collision.pointContents(new Vector(1, 2, 3)), content.CONTENT_EMPTY);
    });

    void test('lets a trace go the whole way', () => {
      const collision = createCollision(null);
      const end = new Vector(100, 0, 0);
      const trace = collision.traceStaticWorldLine(new Vector(0, 0, 0), end);

      assert.equal(trace.fraction, 1.0);
      assert.deepEqual([...trace.endpos], [100, 0, 0]);
      assert.equal(trace.ent, null);
    });
  });

  void describe('with a world that only has legacy clipnode hulls', () => {
    // A room spanning -100 to 100 on every axis, solid everywhere outside of it.
    const room = () => createLegacyWorldModel(new Vector(-100, -100, -100), new Vector(100, 100, 100));

    void test('samples contents through the hull', () => {
      const collision = createCollision(room());

      assert.equal(collision.pointContents(new Vector(0, 0, 0)), content.CONTENT_EMPTY);
      assert.equal(collision.pointContents(new Vector(150, 0, 0)), content.CONTENT_SOLID);
    });

    void test('traces a line through the hull and stops at the room wall', () => {
      const collision = createCollision(room());
      const trace = collision.traceStaticWorldLine(new Vector(0, 0, 0), new Vector(200, 0, 0));

      assert.ok(trace.fraction < 1.0);
      assertNear(trace.endpos[0], 100, 0.5);
    });
  });

  void describe('pointContents', () => {
    void test('is solid inside brush geometry and empty outside of it', () => {
      const collision = createCollision(createBrushWorldModel(WALL));

      assert.equal(collision.pointContents(new Vector(64, 0, 0)), content.CONTENT_SOLID);
      assert.equal(collision.pointContents(new Vector(0, 0, 0)), content.CONTENT_EMPTY);
    });
  });

  void describe('traceStaticWorldLine', () => {
    void test('stops in front of a wall and reports its plane', () => {
      const collision = createCollision(createBrushWorldModel(WALL));
      const trace = collision.traceStaticWorldLine(new Vector(0, 0, 0), new Vector(200, 0, 0));

      assert.equal(trace.allsolid, false);
      assertNear(trace.fraction, 56 / 200, 0.01);
      assertNear(trace.endpos[0], 56, 0.1);
      assert.deepEqual([...trace.plane.normal], [-1, 0, 0]);
      assert.equal(trace.ent, null, 'the client only knows the static world, there is no entity to hit');
    });

    void test('goes through open space without hitting anything', () => {
      const collision = createCollision(createBrushWorldModel(WALL));
      const trace = collision.traceStaticWorldLine(new Vector(0, 0, 0), new Vector(0, 100, 0));

      assert.equal(trace.fraction, 1.0);
      assert.equal(trace.startsolid, false);
    });

    void test('reports a start inside solid as blocked', () => {
      const collision = createCollision(createBrushWorldModel(WALL));
      const trace = collision.traceStaticWorldLine(new Vector(64, 0, 0), new Vector(64, 50, 0));

      assert.equal(trace.startsolid, true);
    });

    void test('treats a zero-length trace as a position test', () => {
      const collision = createCollision(createBrushWorldModel(WALL));
      const inside = collision.traceStaticWorldLine(new Vector(64, 0, 0), new Vector(64, 0, 0));
      const outside = collision.traceStaticWorldLine(new Vector(0, 0, 0), new Vector(0, 0, 0));

      assert.equal(inside.allsolid, true);
      assert.equal(outside.allsolid, false);
      assert.equal(outside.fraction, 1.0);
    });
  });

  void describe('clipMoveToEntity', () => {
    /**
     * @param origin where the entity is
     * @returns a box entity in the form the narrow phase takes
     */
    function createTarget(origin: Vector): ClientCollisionTarget {
      const entity = new ClientEdict(2);

      entity.origin.set(origin);
      entity.mins.setTo(-16, -16, -24);
      entity.maxs.setTo(16, 16, 32);
      entity.solid = solid.SOLID_BBOX;

      return { entity, num: 2, equals(other) { return this === other; } };
    }

    /**
     * TODO: the narrow phase is still typed on ServerEdict; Phase 3 of plans/collision-to-common.md makes it generic on
     * the edict and this cast goes, as the one in ClientEngineAPI does.
     * @param target a client entity in the form the narrow phase takes
     * @returns the same target
     */
    function asEdict(target: ClientCollisionTarget): ServerEdict {
      return target as unknown as ServerEdict;
    }

    void test('stops a trace at a box entity without needing a server', () => {
      const collision = createCollision(null);
      const trace = collision.clipMoveToEntity(asEdict(createTarget(new Vector(64, 0, 0))), new Vector(0, 0, 0), Vector.origin, Vector.origin, new Vector(128, 0, 0));

      // The box starts 16 units before its origin, so 48 of 128 units; a trace stops a hair before the surface.
      assertNear(trace.fraction, (64 - 16) / 128, 0.005);
      assert.ok(trace.fraction < (64 - 16) / 128);
    });

    void test('stops a trace at a BSP entity, with the model from the client\'s own models', () => {
      const door = createBoxBrushModel({ halfExtents: [8, 8, 8], name: '*1' });
      const collision = createCollision(null, [null, door]);
      const target = createTarget(new Vector(64, 0, 0));

      target.entity.solid = solid.SOLID_BSP;
      target.entity.modelindex = 1;
      target.entity.angles.clear();

      const trace = collision.clipMoveToEntity(asEdict(target), new Vector(0, 0, 0), Vector.origin, Vector.origin, new Vector(128, 0, 0));

      assert.ok(trace.fraction < 1.0);
      assertNear(trace.endpos[0], 56, 0.1);
    });

    void test('lets a trace pass an entity that is out of the way', () => {
      const collision = createCollision(null);
      const trace = collision.clipMoveToEntity(asEdict(createTarget(new Vector(64, 200, 0))), new Vector(0, 0, 0), Vector.origin, Vector.origin, new Vector(128, 0, 0));

      assert.equal(trace.fraction, 1.0);
    });
  });
});
