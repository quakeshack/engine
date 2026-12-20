import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Vector from '../../source/shared/Vector.ts';
import { solid } from '../../source/shared/Defs.ts';
import { EntityCollision } from '../../source/engine/common/collision/EntityCollision.ts';
import { EntityHulls } from '../../source/engine/common/collision/EntityHulls.ts';
import type { CollisionModelSource } from '../../source/engine/common/CollisionModelSource.ts';
import type { ServerEdict } from '../../source/engine/server/Edict.ts';

import { assertNear } from '../support/assertions.ts';
import { createBrushWorldModel, createMockEdict, createMockEntity } from '../support/fixtures.ts';

// A wall of 16 units thickness, centered 64 units along +x of the origin: it occupies x in [56, 72].
const WALL_FRONT = 56;

/**
 * Builds the narrow phase over a model source that knows only what the test hands it.
 * @param source the world and the models
 * @returns the collision under test
 */
function createCollision(source: CollisionModelSource<ServerEdict>): EntityCollision<ServerEdict> {
  return new EntityCollision<ServerEdict>({ con: { PrintWarning() {} }, hulls: new EntityHulls(source), time: 0 }, source);
}

/**
 * @returns the edict of a world: a brush entity at the origin, in model slot 0
 */
function createWorldEdict(): ServerEdict {
  return createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));
}

void describe('EntityCollision', () => {
  void describe('world entity', () => {
    // The world was once recognized by comparing with the first edict of a server, which a client does not have. The
    // model source says which entity is the world: a trace that hits the world hands back that one, or none.
    void test('is handed back by a static-world trace that hits the world', () => {
      const worldEdict = createWorldEdict();
      const collision = createCollision({
        getWorldEntity: () => worldEdict,
        getWorldModel: () => createBrushWorldModel({ halfExtents: [8, 8, 8] }),
        getModelByIndex: () => null,
      });

      const trace = collision.traceStaticWorldLine(new Vector(0, 0, 0), new Vector(200, 0, 0));

      assertNear(trace.endpos[0], WALL_FRONT, 0.1);
      assert.equal(trace.ent, worldEdict);
    });

    void test('is no one when the model source has none, as on a client', () => {
      const collision = createCollision({
        getWorldEntity: () => null,
        getWorldModel: () => createBrushWorldModel({ halfExtents: [8, 8, 8] }),
        getModelByIndex: () => null,
      });

      const trace = collision.traceStaticWorldLine(new Vector(0, 0, 0), new Vector(200, 0, 0));

      assert.ok(trace.fraction < 1.0);
      assert.equal(trace.ent, null);
    });
  });
});
