import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import Vector from '../../source/shared/Vector.ts';
import { content, flags, moveType, moveTypes, solid } from '../../source/shared/Defs.ts';
import { AliasModel } from '../../source/engine/common/model/AliasModel.ts';
import { BrushModel } from '../../source/engine/common/model/BSP.ts';
import { MeshModel } from '../../source/engine/common/model/MeshModel.ts';
import { DIST_EPSILON, Pmove } from '../../source/engine/common/Pmove.ts';
import { BSP29Loader } from '../../source/engine/common/model/loaders/BSP29Loader.ts';
import { ServerCollision } from '../../source/engine/server/physics/ServerCollision.ts';
import { MeshCollisionState, TriangleTraceContext } from '../../source/engine/common/collision/CollisionStates.ts';
import { EntityHulls } from '../../source/engine/common/collision/EntityHulls.ts';
import { CollisionPlane, CollisionTrace } from '../../source/engine/common/collision/CollisionTrace.ts';
import { IQMLoader } from '../../source/engine/common/model/loaders/IQMLoader.ts';
import type { IQMModel } from '../../source/engine/common/model/IQMModel.ts';
import { ServerArea } from '../../source/engine/server/physics/ServerArea.ts';

import { createClipTree, createLegacyHull } from '../support/hulls.ts';
import { createAxisPlane, createBoxBrushModel, createBrushWorldModel, createDistantWorld, createMockEdict, createMockEntity, defaultMockEngine, withMockEngine, mockedSV, mockedCollisionModelSource, createPmoveTrace, type MockEdict, type MockEntity } from '../support/fixtures.ts';
import { assertNear } from '../support/assertions.ts';
import { ScriptedServerCollision } from '../support/ScriptedServerCollision.ts';
import { createDirectoryFiles, createModelLoadContext } from '../support/modelContext.ts';
import { IDENTITY_POSE, buildIqm, createTwoJointSpec, type IqmPose } from '../support/iqmBuilder.ts';
import type { Octree } from '../../source/shared/Octree.ts';
import type { ServerEdict } from '../../source/engine/server/Edict.ts';
import type { AliasSingleFrame } from '../../source/engine/common/model/AliasModel.ts';
import type { BaseModel } from '../../source/engine/common/model/BaseModel.ts';

/**
 * Build a mesh model that is a single wall of two triangles at the given x.
 * @param x Where the wall stands.
 * @returns The mesh model.
 */
function createWallMeshModel(x = 0): MeshModel {
  const model = new MeshModel(`wall-${x}.obj`);
  model.vertices = new Float32Array([
    x, 0, 0,
    x, 32, 32,
    x, 32, 0,
    x, 0, 32,
  ]);
  model.indices = new Uint16Array([0, 1, 2, 0, 3, 1]);
  model.numVertices = 4;
  model.numTriangles = 2;
  model.mins = new Vector(x, 0, 0);
  model.maxs = new Vector(x, 32, 32);
  return model;
}

/**
 * Build a mesh model of two parallel walls.
 * @param nearX Where the first wall stands.
 * @param farX Where the second wall stands.
 * @returns The mesh model.
 */
function createDoubleWallMeshModel(nearX = 0, farX = 256): MeshModel {
  const model = new MeshModel(`double-wall-${nearX}-${farX}.obj`);
  model.vertices = new Float32Array([
    nearX, 0, 0,
    nearX, 32, 32,
    nearX, 32, 0,
    nearX, 0, 32,
    farX, 0, 0,
    farX, 32, 32,
    farX, 32, 0,
    farX, 0, 32,
  ]);
  model.indices = new Uint16Array([0, 1, 2, 0, 3, 1, 4, 5, 6, 4, 7, 5]);
  model.numVertices = 8;
  model.numTriangles = 4;
  model.mins = new Vector(Math.min(nearX, farX), 0, 0);
  model.maxs = new Vector(Math.max(nearX, farX), 32, 32);
  return model;
}

/**
 * Build one vertex of an alias pose.
 * @param x X of the vertex.
 * @param y Y of the vertex.
 * @param z Z of the vertex.
 * @returns The pose vertex.
 */
function createAliasPoseVertex(x: number, y: number, z: number): AliasSingleFrame['v'][number] {
  return {
    v: new Vector(x, y, z),
    lightnormalindex: 0,
  };
}

/**
 * Build an alias animation frame that is a wall at the given x.
 * @param name Name of the frame.
 * @param x Where the wall stands.
 * @returns The frame.
 */
function createAliasWallFrame(name: string, x: number): AliasSingleFrame {
  return {
    group: false,
    bboxmin: new Vector(x, 0, 0),
    bboxmax: new Vector(x, 32, 32),
    name,
    v: [
      createAliasPoseVertex(x, 0, 0),
      createAliasPoseVertex(x, 32, 32),
      createAliasPoseVertex(x, 32, 0),
      createAliasPoseVertex(x, 0, 32),
    ],
  };
}

/**
 * Build an alias model out of wall frames.
 * @param frames The animation frames.
 * @returns The alias model.
 */
function createAliasWallModel(frames: AliasModel['frames']): AliasModel {
  const model = new AliasModel('progs/wall-test.mdl');
  model._scale = new Vector(1, 1, 1);
  model._scale_origin = new Vector();
  model._triangles = [
    { facesfront: true, vertindex: [0, 1, 2] },
    { facesfront: true, vertindex: [0, 3, 1] },
  ];
  model._num_tris = 2;
  model._num_verts = 4;
  model.frames = frames;

  const bounds = model.getCollisionBounds();
  assert.notEqual(bounds, null);
  model.mins = bounds!.mins;
  model.maxs = bounds!.maxs;
  return model;
}

/** Options of {@link assertMonsterTouchUsesMeshHullFallback}. */
interface MonsterTouchOptions {
  /** The model of the blocking entity: a wall at x = 256 facing -X, 32 wide and high. */
  model: BaseModel;
  /** Changes the blocking entity before it is linked. */
  configureEntity?: (entity: MockEntity) => void;
}

/**
 * Asserts that `move` clips a monster against a `SOLID_MESH` entity's bounding box, which is far bigger than its model
 * here, while anything else is clipped against the model's triangles.
 * @param options What to test.
 */
function assertMonsterTouchUsesMeshHullFallback({
  model,
  configureEntity = () => {},
}: MonsterTouchOptions): void {
  const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
  const { worldEdict, worldModel } = createDistantWorld();
  const createMover = (flagsValue: number): ServerEdict => createMockEdict(createMockEntity({
    origin: new Vector(-200, 16, 16),
    mins: Pmove.PLAYER_MINS.copy(),
    maxs: Pmove.PLAYER_MAXS.copy(),
    movetype: moveType.MOVETYPE_WALK,
    solidType: solid.SOLID_SLIDEBOX,
    flagsValue,
  }));
  const blockerEntity = createMockEntity({
    origin: new Vector(),
    mins: new Vector(-160, -128, -24),
    maxs: new Vector(160, 128, 256),
    movetype: moveType.MOVETYPE_NONE,
    solidType: solid.SOLID_MESH,
  });

  blockerEntity.modelindex = 1;
  configureEntity(blockerEntity);

  const blockerEdict = createMockEdict(blockerEntity);

  withMockEngine(defaultMockEngine({
    area: {
      tree: { getItemsInAABB: () => [blockerEdict] },
      hulls: new EntityHulls(mockedCollisionModelSource()),
    },
    server: {
      edicts: [worldEdict, blockerEdict],
      worldmodel: worldModel,
      models: [worldModel, model],
      time: 0.0,
    },
  }), () => {
    const start = new Vector(-200, 16, 16);
    const end = new Vector(300, 16, 16);

    // The wall at x = 256, less the player's half width.
    const playerTrace = collision.move(start, Pmove.PLAYER_MINS, Pmove.PLAYER_MAXS, end, moveTypes.MOVE_NORMAL, createMover(0));
    assert.equal(playerTrace.ent, blockerEdict);
    assertNear(playerTrace.endpos[0], 240 - DIST_EPSILON, 0.001);

    // The face of the bounding box at x = -160, less the monster's half width.
    const monsterTrace = collision.move(start, Pmove.PLAYER_MINS, Pmove.PLAYER_MAXS, end, moveTypes.MOVE_NORMAL, createMover(flags.FL_MONSTER));
    assert.equal(monsterTrace.ent, blockerEdict);
    assertNear(monsterTrace.endpos[0], -176 - DIST_EPSILON, 0.001);
  });
}

/**
 * Loads an IQM the way a dedicated server does: no render data, the mesh kept only for `{ meshCollision: true }`.
 * @param buffer The file.
 * @param collisionGeometry Whether the game precached it with `{ meshCollision: true }`.
 * @returns The model.
 */
async function loadServerIqm(buffer: ArrayBuffer, collisionGeometry: boolean): Promise<IQMModel> {
  return await new IQMLoader(createModelLoadContext({ loadRenderData: false }))
    .load(buffer, 'progs/skeletal-wall.iqm', { collisionGeometry, sidecar: true, playerColors: false });
}

/**
 * A wall at x = 0 facing -X, 32 wide and 64 high, in two parts: the lower half on the joint `legs` (0), the upper half on
 * `torso` (1). In frame 1 `torso` is 16 units further along +X, so the upper half stands at x = 16.
 * @returns The file.
 */
function buildSkeletalWall(): ArrayBuffer {
  const pushedBack: IqmPose = [16, 0, 0, 1, 0, 0, 0, 1, 1, 1];
  // Two quads, each two triangles wound counter-clockwise seen from -X (the face normal is -X).
  const quad = (bottom: number, top: number): number[] => [0, 0, bottom, 0, 0, top, 0, 32, bottom, 0, 32, top];

  return buildIqm(createTwoJointSpec({
    joints: [{ name: 'legs', parent: -1, pose: IDENTITY_POSE }, { name: 'torso', parent: -1, pose: IDENTITY_POSE }],
    frames: [[IDENTITY_POSE, IDENTITY_POSE], [IDENTITY_POSE, pushedBack]],
    positions: [...quad(0, 32), ...quad(32, 64)],
    normals: new Array<number>(8).fill(0).flatMap(() => [-1, 0, 0]),
    texcoords: new Array<number>(16).fill(0),
    blendIndexes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
    blendWeights: new Array<number>(8).fill(0).flatMap(() => [1, 0, 0, 0]),
    triangles: [0, 1, 2, 2, 1, 3, 4, 5, 6, 6, 5, 7],
    meshes: [{ name: 'wall', material: 'progs/wall', firstVertex: 0, vertexCount: 8, firstTriangle: 0, triangleCount: 4 }],
    anims: [{ name: 'push', firstFrame: 0, frameCount: 2, framerate: 10, loop: false }],
    bounds: null,
  }));
}

/**
 * Runs a callback with a `SOLID_MESH` entity at the origin that has the model, at the given frame, on a server whose
 * warnings go into `warnings`. Its bounding box reaches from x = -8 to 8 around the wall of {@link buildSkeletalWall}.
 */
function withSkeletalEntity(
  model: IQMModel,
  frame: number,
  warnings: string[],
  callback: (collision: ServerCollision, edict: ServerEdict) => void,
): void {
  const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
  const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));
  const entity = createMockEntity({
    origin: new Vector(),
    angles: new Vector(),
    mins: new Vector(-8, 0, 0),
    maxs: new Vector(8, 32, 64),
    movetype: moveType.MOVETYPE_NONE,
    solidType: solid.SOLID_MESH,
  });
  entity.classname = 'monster_test';
  entity.modelindex = 1;
  entity.frame = frame;
  const edict = createMockEdict(entity);

  withMockEngine({
    ...defaultMockEngine({
      area: { tree: { getItemsInAABB() { return []; } }, hulls: new EntityHulls(mockedCollisionModelSource()) },
      server: { edicts: [worldEdict, edict], worldmodel: null, models: [null, model], time: 0.0 },
    }),
    Con: { Print() {}, DPrint() {}, PrintWarning(message: string) { warnings.push(message); } },
  }, () => {
    callback(collision, edict);
  });
}

/**
 * Traces a line through a `SOLID_MESH` entity that has the model, at the entity's frame.
 * @returns The trace.
 */
function traceSkeletalEntity(model: IQMModel, frame: number, start: Vector, end: Vector): CollisionTrace<ServerEdict> {
  let trace: CollisionTrace<ServerEdict> | null = null;

  withSkeletalEntity(model, frame, [], (collision, edict) => {
    trace = collision.clipMoveToEntity(edict, start, Vector.origin, Vector.origin, end);
  });

  return trace!;
}

void describe('ServerCollision', () => {
  void test('stationary brush tests preserve exact resting contact', () => {
    // A player standing on a brush entity, traced with start equal to end: a position test. Touching the brush is free; a
    // box sunk into it is blocked at fraction 0, where a zero-length sweep would leave the fraction at 1.
    const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
    const model = createBoxBrushModel({ halfExtents: [16, 16, 16] });
    const brushEdict = createMockEdict(createMockEntity({
      origin: new Vector(100, 0, 0),
      modelindex: 1,
      movetype: moveType.MOVETYPE_PUSH,
      solidType: solid.SOLID_BSP,
    }));
    const position = new Vector(100, 0, 40);

    withMockEngine(defaultMockEngine({
      server: { edicts: [createDistantWorld().worldEdict, brushEdict], worldmodel: null, models: [null, model] },
    }), () => {
      const trace = collision.clipMoveToEntity(brushEdict, position, Pmove.PLAYER_MINS, Pmove.PLAYER_MAXS, position);

      assert.equal(trace.startsolid, false);
      assert.equal(trace.allsolid, false);
      assert.equal(trace.fraction, 1.0);
      assert.deepEqual([...trace.endpos], [...position]);

      const sunk = new Vector(100, 0, 39.9);
      const sunkTrace = collision.clipMoveToEntity(brushEdict, sunk, Pmove.PLAYER_MINS, Pmove.PLAYER_MAXS, sunk);

      assert.equal(sunkTrace.startsolid, true);
      assert.equal(sunkTrace.allsolid, true);
      assert.equal(sunkTrace.fraction, 0.0);
    });
  });

  void describe('move', () => {
    void test('traces world brush sweeps through shared brush state', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const worldModel = createBrushWorldModel({ halfExtents: [16, 16, 16] });
      const worldEntity = createMockEntity({
        origin: new Vector(),
        angles: new Vector(),
        movetype: moveType.MOVETYPE_NONE,
        solidType: solid.SOLID_BSP,
      });
      const worldEdict = createMockEdict(worldEntity);

      withMockEngine(defaultMockEngine({
        area: {
          hulls: {
            forEntity(_ent, _mins, _maxs, offset) {
              offset.clear();
              return worldModel.hulls[0];
            },
          },
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [worldEdict],
          worldmodel: worldModel,
        },
      }), () => {
        const trace = collision.move(
          new Vector(0, 0, 0),
          new Vector(),
          new Vector(),
          new Vector(100, 0, 0),
          0,
          null,
        );

        assert.equal(trace.startsolid, false);
        assert.ok(trace.fraction < 1.0);
        assert.equal(trace.ent, worldEdict);
        assertNear(trace.endpos[0], 47.96875, 0.001);
        assertNear(trace.endpos[1], 0);
        assertNear(trace.endpos[2], 0);
      });
    });

    void test('point trace against a hull-less brush world (e.g. BSP38) never asks for a hull', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const worldModel = createBrushWorldModel({ halfExtents: [16, 16, 16] });
      worldModel.hulls = []; // BSP38 has no clipnodes/hulls at all, unlike BSP29/BSP2
      const worldEntity = createMockEntity({
        origin: new Vector(),
        angles: new Vector(),
        movetype: moveType.MOVETYPE_NONE,
        solidType: solid.SOLID_BSP,
      });
      const worldEdict = createMockEdict(worldEntity);

      withMockEngine(defaultMockEngine({
        area: {
          hulls: {
            forEntity() {
              throw new Error('no hull is wanted for a model with no legacy hulls');
            },
          },
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [worldEdict],
          worldmodel: worldModel,
        },
      }), () => {
        const trace = collision.move(
          new Vector(0, 0, 0),
          new Vector(),
          new Vector(),
          new Vector(100, 0, 0),
          0,
          null,
        );

        assert.equal(trace.startsolid, false);
        assert.ok(trace.fraction < 1.0);
        assert.equal(trace.ent, worldEdict);
      });
    });

    void test('prefers a later legacy hull hit over an earlier world brush point hit', () => {
      const worldModel = createBoxBrushModel({ halfExtents: [16, 16, 16], name: 'world-brush' });
      // The script answers every hull trace and never touches this, but a non-empty
      // array is required to represent a world that has legacy hulls at all (BSP29/BSP2),
      // which is what this test's hull-preference scenario is about.
      worldModel.hulls = [{}] as unknown as BrushModel['hulls'];
      const worldEntity = createMockEntity({
        origin: new Vector(),
        angles: new Vector(),
        movetype: moveType.MOVETYPE_NONE,
        solidType: solid.SOLID_BSP,
      });
      const worldEdict = createMockEdict(worldEntity);

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [worldEdict],
          worldmodel: worldModel,
        },
      }), () => {
        const collision = new ScriptedServerCollision(mockedSV(), mockedCollisionModelSource(), {
          traceBrushModel: () => (createPmoveTrace({ endpos: new Vector(25, 0, 0), fraction: 0.25, allsolid: false, startsolid: false, normal: new Vector(-1, 0, 0), dist: -25, inopen: true, inwater: false })),
          clipMoveToHullState: (state, start, mins, maxs, end) => {
            if (state.ent !== worldEdict) {
              return new CollisionTrace<ServerEdict>(end.copy(), { fraction: 1.0, allsolid: false, startsolid: false, plane: new CollisionPlane(new Vector(), 0.0), ent: null, inopen: false, inwater: false });
            }

            return new CollisionTrace<ServerEdict>(new Vector(50, 0, 0), { fraction: 0.5, allsolid: false, startsolid: false, plane: new CollisionPlane(new Vector(-1, 0, 0), -50), ent: worldEdict, inopen: true, inwater: false });
          },
        });

        const trace = collision.move(
          new Vector(0, 0, 0),
          Vector.origin,
          Vector.origin,
          new Vector(100, 0, 0),
          0,
          null,
        );

        assert.equal(trace.fraction, 0.5);
        assert.equal(trace.ent, worldEdict);
        assert.deepEqual([...trace.endpos], [50, 0, 0]);
      });
    });

    void test('keeps legacy world hull traces out of foreign clipnode subtrees', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const worldHull = createLegacyHull({
        clip_mins: new Vector(),
        clip_maxs: new Vector(),
        firstclipnode: 0,
        lastclipnode: 1,
        allowedClipNodes: Uint8Array.from([1, 0]),
        planes: [
          createAxisPlane([1, 0, 0], 50, 0),
          createAxisPlane([1, 0, 0], 0, 0),
        ],
        clipnodes: [
          { planenum: 0, children: [1, content.CONTENT_EMPTY] },
          { planenum: 1, children: [content.CONTENT_SOLID, content.CONTENT_SOLID] },
        ],
      });
      const worldModel = new BrushModel('legacy-world');
      worldModel.hulls = [worldHull, worldHull, worldHull];

      const worldEntity = createMockEntity({
        origin: new Vector(),
        angles: new Vector(),
        movetype: moveType.MOVETYPE_NONE,
        solidType: solid.SOLID_BSP,
      });
      const worldEdict = createMockEdict(worldEntity);

      withMockEngine(defaultMockEngine({
        area: {
          hulls: {
            forEntity() {
              return worldHull;
            },
          },
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [worldEdict],
          worldmodel: worldModel,
        },
      }), () => {
        const trace = collision.move(
          new Vector(0, 0, 0),
          Vector.origin,
          Vector.origin,
          new Vector(100, 0, 0),
          0,
          null,
        );

        assert.equal(trace.fraction, 1.0);
        assert.equal(trace.startsolid, false);
        assert.equal(trace.ent, null);
        assert.deepEqual([...trace.endpos], [100, 0, 0]);
      });
    });

    void test('keeps outer legacy hull split points stable across deeper recursion', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const worldHull = createLegacyHull({
        clip_mins: new Vector(),
        clip_maxs: new Vector(),
        firstclipnode: 0,
        lastclipnode: 2,
        planes: [
          createAxisPlane([1, 0, 0], 10, 0),
          createAxisPlane([1, 0, 0], 5, 0),
          createAxisPlane([1, 0, 0], 8, 0),
        ],
        clipnodes: [
          { planenum: 0, children: [2, 1] },
          { planenum: 1, children: [content.CONTENT_EMPTY, content.CONTENT_EMPTY] },
          { planenum: 2, children: [content.CONTENT_SOLID, content.CONTENT_EMPTY] },
        ],
      });
      const worldModel = new BrushModel('legacy-midpoint-world');
      worldModel.hulls = [worldHull, worldHull, worldHull];

      const worldEntity = createMockEntity({
        origin: new Vector(),
        angles: new Vector(),
        movetype: moveType.MOVETYPE_NONE,
        solidType: solid.SOLID_BSP,
      });
      const worldEdict = createMockEdict(worldEntity);

      withMockEngine(defaultMockEngine({
        area: {
          hulls: {
            forEntity() {
              return worldHull;
            },
          },
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [worldEdict],
          worldmodel: worldModel,
        },
      }), () => {
        const trace = collision.move(
          new Vector(0, 0, 0),
          Vector.origin,
          Vector.origin,
          new Vector(100, 0, 0),
          0,
          null,
        );

        assert.equal(trace.startsolid, false);
        assert.equal(trace.ent, worldEdict);
        assertNear(trace.fraction, 0.0996875, 0.000001);
        assertNear(trace.endpos[0], 9.96875, 0.000001);
        assertNear(trace.endpos[1], 0);
        assertNear(trace.endpos[2], 0);
      });
    });

    void test('prefers a later legacy hull hit over an earlier unrotated BSP entity brush point hit', () => {
      const worldModel = createBoxBrushModel({ halfExtents: [16, 16, 16], name: 'world-brush', submodel: false });
      const entityModel = createBoxBrushModel({ halfExtents: [8, 8, 8], name: '*clip-brush' });
      // The script answers every hull trace and never touches this, but a non-empty
      // array is required to represent an entity model with legacy hulls (BSP29/BSP2),
      // which is what this test's hull-preference scenario is about.
      entityModel.hulls = [{}] as unknown as BrushModel['hulls'];
      const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));
      const bspEntity = createMockEntity({
        origin: new Vector(64, 0, 0),
        angles: new Vector(),
        movetype: moveType.MOVETYPE_PUSH,
        solidType: solid.SOLID_BSP,
      });
      bspEntity.modelindex = 1;
      const bspEdict = createMockEdict(bspEntity);

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [bspEdict];
            },
          },
        },
        server: {
          edicts: [worldEdict, bspEdict],
          worldmodel: worldModel,
          models: [null, entityModel],
        },
      }), () => {
        const collision = new ScriptedServerCollision(mockedSV(), mockedCollisionModelSource(), {
          traceBrushModel: (model, _start, _mins, _maxs, end) => {
            if (model === entityModel) {
              return createPmoveTrace({ endpos: new Vector(25, 0, 0), fraction: 0.25, allsolid: false, startsolid: false, normal: new Vector(-1, 0, 0), dist: -25, inopen: true, inwater: false });
            }

            return createPmoveTrace({ endpos: end.copy(), fraction: 1.0, allsolid: false, startsolid: false, normal: new Vector(), dist: 0.0, inopen: true, inwater: false });
          },
          clipMoveToHullState: (state, _start, _mins, _maxs, end) => {
            if (state.ent !== bspEdict) {
              return new CollisionTrace<ServerEdict>(end.copy(), { fraction: 1.0, allsolid: false, startsolid: false, plane: new CollisionPlane(new Vector(), 0.0), ent: null, inopen: false, inwater: false });
            }

            return new CollisionTrace<ServerEdict>(new Vector(50, 0, 0), { fraction: 0.5, allsolid: false, startsolid: false, plane: new CollisionPlane(new Vector(-1, 0, 0), -50), ent: bspEdict, inopen: true, inwater: false });
          },
        });

        const trace = collision.move(
          new Vector(0, 0, 0),
          Vector.origin,
          Vector.origin,
          new Vector(100, 0, 0),
          0,
          null,
        );

        assert.equal(trace.fraction, 0.5);
        assert.equal(trace.ent, bspEdict);
        assert.deepEqual([...trace.endpos], [50, 0, 0]);
      });
    });

    void test('expands missile traces for monster broadphase and narrowphase', () => {
      const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));
      const monsterEntity = createMockEntity({
        origin: new Vector(50, 12, 0),
        mins: new Vector(-8, -8, -8),
        maxs: new Vector(8, 8, 8),
        movetype: moveType.MOVETYPE_WALK,
        solidType: solid.SOLID_BBOX,
        flagsValue: flags.FL_MONSTER,
      });
      monsterEntity.absmin = monsterEntity.origin.copy().add(monsterEntity.mins);
      monsterEntity.absmax = monsterEntity.origin.copy().add(monsterEntity.maxs);
      const monsterEdict = createMockEdict(monsterEntity, 1);

      const queryCalls: { boxmins: Vector, boxmaxs: Vector }[] = [];
      const traceCalls: Array<{ ent: ServerEdict; mins: Vector; maxs: Vector; end: Vector }> = [];

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB(boxmins, boxmaxs) {
              queryCalls.push({ boxmins: boxmins.copy(), boxmaxs: boxmaxs.copy() });

              const overlapsMonster = !(
                boxmins[0] > monsterEntity.absmax[0]
                || boxmins[1] > monsterEntity.absmax[1]
                || boxmins[2] > monsterEntity.absmax[2]
                || boxmaxs[0] < monsterEntity.absmin[0]
                || boxmaxs[1] < monsterEntity.absmin[1]
                || boxmaxs[2] < monsterEntity.absmin[2]
              );

              return overlapsMonster ? [monsterEdict] : [];
            },
          },
        },
        server: {
          edicts: [worldEdict, monsterEdict],
          worldmodel: null,
        },
      }), () => {
        const collision = new ScriptedServerCollision(mockedSV(), mockedCollisionModelSource(), {
          clipMoveToEntityWithState: (state, start, mins, maxs, end) => {
            traceCalls.push({ ent: state.ent, mins: mins.copy(), maxs: maxs.copy(), end: end.copy() });

            if (state.ent === worldEdict) {
              return new CollisionTrace<ServerEdict>(end.copy(), { fraction: 1.0, allsolid: false, startsolid: false, plane: new CollisionPlane(new Vector(), 0.0), ent: null });
            }

            return new CollisionTrace<ServerEdict>(new Vector(25, 0, 0), { fraction: 0.25, allsolid: false, startsolid: false, plane: new CollisionPlane(new Vector(-1, 0, 0), 0.0), ent: monsterEdict });
          },
        });

        const start = new Vector(0, 0, 0);
        const end = new Vector(100, 0, 0);

        const normalTrace = collision.move(start, Vector.origin, Vector.origin, end, moveTypes.MOVE_NORMAL, null);
        const normalQuery = queryCalls[0];
        const normalMonsterTrace = traceCalls.find((call) => call.ent === monsterEdict);

        assert.equal(normalTrace.fraction, 1.0);
        assert.equal(normalTrace.ent, null);
        assert.equal(normalMonsterTrace, undefined);
        assert.ok(normalQuery.boxmaxs[1] < monsterEntity.absmin[1]);

        queryCalls.length = 0;
        traceCalls.length = 0;

        const missileTrace = collision.move(start, Vector.origin, Vector.origin, end, moveTypes.MOVE_MISSILE, null);
        const missileQuery = queryCalls[0];
        const missileMonsterTrace = traceCalls.find((call) => call.ent === monsterEdict);

        assert.ok(missileQuery.boxmaxs[1] >= monsterEntity.absmin[1]);
        assert.notEqual(missileMonsterTrace, undefined);
        assert.deepEqual([...missileMonsterTrace!.mins], [...ServerCollision.MISSILE_MINS]);
        assert.deepEqual([...missileMonsterTrace!.maxs], [...ServerCollision.MISSILE_MAXS]);
        assert.equal(missileTrace.ent, monsterEdict);
        assert.equal(missileTrace.fraction, 0.25);
      });
    });

    void test('clips monster touches against MeshModel SOLID_MESH entities through the hull fallback', () => {
      assertMonsterTouchUsesMeshHullFallback({
        model: createWallMeshModel(256),
      });
    });

    void test('clips monster touches against AliasModel SOLID_MESH entities through the hull fallback', () => {
      assertMonsterTouchUsesMeshHullFallback({
        model: createAliasWallModel([
          createAliasWallFrame('idle', 256),
        ]),
        configureEntity(entity) {
          entity.frame = 0;
        },
      });
    });

    void test('queries area-linked entities and filters skipped or out-of-bounds touches', () => {
      const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));
      const passedict = createMockEdict(createMockEntity({
        mins: new Vector(-16, -16, -24),
        maxs: new Vector(16, 16, 32),
        solidType: solid.SOLID_BBOX,
      }));
      const triggerEdict = createMockEdict(createMockEntity({
        origin: new Vector(18, 40, 38),
        mins: new Vector(-8, -8, -8),
        maxs: new Vector(8, 8, 8),
        solidType: solid.SOLID_TRIGGER,
      }));
      const offBoundsEdict = createMockEdict(createMockEntity({
        origin: new Vector(120, 120, 120),
        mins: new Vector(-8, -8, -8),
        maxs: new Vector(8, 8, 8),
        solidType: solid.SOLID_BBOX,
      }));
      const blockingEdict = createMockEdict(createMockEntity({
        origin: new Vector(24, 44, 42),
        mins: new Vector(-8, -8, -8),
        maxs: new Vector(8, 8, 8),
        solidType: solid.SOLID_BBOX,
      }));

      const queryCalls: { boxmins: Vector, boxmaxs: Vector }[] = [];
      const traceCalls: Array<{ ent: ServerEdict; start: Vector; mins: Vector; maxs: Vector; end: Vector }> = [];

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB(boxmins, boxmaxs) {
              queryCalls.push({ boxmins: boxmins.copy(), boxmaxs: boxmaxs.copy() });
              return [passedict, triggerEdict, offBoundsEdict, blockingEdict];
            },
          },
        },
        server: {
          edicts: [worldEdict, passedict, triggerEdict, offBoundsEdict, blockingEdict],
          worldmodel: null,
        },
      }), () => {
        const collision = new ScriptedServerCollision(mockedSV(), mockedCollisionModelSource(), {
          clipMoveToEntityWithState: (state, start, mins, maxs, end) => {
            traceCalls.push({ ent: state.ent, start: start.copy(), mins: mins.copy(), maxs: maxs.copy(), end: end.copy() });

            if (state.ent === worldEdict) {
              return new CollisionTrace<ServerEdict>(end.copy(), { fraction: 1.0, allsolid: false, startsolid: false, plane: new CollisionPlane(new Vector(), 0.0), ent: null, inopen: false, inwater: false });
            }

            return new CollisionTrace<ServerEdict>(new Vector(20, 40, 40), { fraction: 0.5, allsolid: false, startsolid: false, plane: new CollisionPlane(new Vector(-1, 0, 0), -20), ent: state.ent, inopen: true, inwater: false });
          },
        });

        const start = new Vector(10, 20, 30);
        const mins = new Vector(-4, -5, -6);
        const maxs = new Vector(7, 8, 9);
        const end = new Vector(30, 60, 50);
        const trace = collision.move(
          start,
          mins,
          maxs,
          end,
          moveTypes.MOVE_NORMAL,
          /** @type {ServerEdict} */ (passedict),
        );

        assert.equal(queryCalls.length, 1);
        assert.deepEqual([...queryCalls[0].boxmins], [5, 14, 23]);
        assert.deepEqual([...queryCalls[0].boxmaxs], [38, 69, 60]);

        assert.deepEqual(traceCalls.map((call) => call.ent), [worldEdict, blockingEdict]);
        assert.deepEqual([...traceCalls[1].start], [...start]);
        assert.deepEqual([...traceCalls[1].mins], [...mins]);
        assert.deepEqual([...traceCalls[1].maxs], [...maxs]);
        assert.deepEqual([...traceCalls[1].end], [...end]);

        assert.equal(trace.ent, blockingEdict);
        assert.equal(trace.fraction, 0.5);
        assert.deepEqual([...trace.endpos], [20, 40, 40]);
      });
    });

    void test('keeps the nearest hit across multi-entity clip chains', () => {
      const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));
      const farEdict = createMockEdict(createMockEntity({
        origin: new Vector(72, 0, 0),
        mins: new Vector(-8, -8, -8),
        maxs: new Vector(8, 8, 8),
        solidType: solid.SOLID_BBOX,
      }));
      const nearEdict = createMockEdict(createMockEntity({
        origin: new Vector(36, 0, 0),
        mins: new Vector(-8, -8, -8),
        maxs: new Vector(8, 8, 8),
        solidType: solid.SOLID_BBOX,
      }));

      const traceCalls: Array<{ ent: ServerEdict; start: Vector; mins: Vector; maxs: Vector; end: Vector }> = [];

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [farEdict, nearEdict];
            },
          },
        },
        server: {
          edicts: [worldEdict, farEdict, nearEdict],
          worldmodel: null,
        },
      }), () => {
        const collision = new ScriptedServerCollision(mockedSV(), mockedCollisionModelSource(), {
          clipMoveToEntityWithState: (state, start, mins, maxs, end) => {
            traceCalls.push({ ent: state.ent, start: start.copy(), mins: mins.copy(), maxs: maxs.copy(), end: end.copy() });

            if (state.ent === worldEdict) {
              return new CollisionTrace<ServerEdict>(end.copy(), { fraction: 1.0, allsolid: false, startsolid: false, plane: new CollisionPlane(new Vector(), 0.0), ent: null, inopen: false, inwater: false });
            }

            if (state.ent === farEdict) {
              return new CollisionTrace<ServerEdict>(new Vector(60, 0, 0), { fraction: 0.6, allsolid: false, startsolid: false, plane: new CollisionPlane(new Vector(-1, 0, 0), -60), ent: farEdict });
            }

            return new CollisionTrace<ServerEdict>(new Vector(20, 0, 0), { fraction: 0.2, allsolid: false, startsolid: false, plane: new CollisionPlane(new Vector(-1, 0, 0), -20), ent: nearEdict, inopen: true, inwater: false });
          },
        });

        const trace = collision.move(
          new Vector(0, 0, 0),
          Vector.origin,
          Vector.origin,
          new Vector(100, 0, 0),
          moveTypes.MOVE_NORMAL,
          null,
        );

        assert.deepEqual(traceCalls.map((call) => call.ent), [worldEdict, farEdict, nearEdict]);
        assert.equal(trace.ent, nearEdict);
        assert.equal(trace.fraction, 0.2);
        assert.deepEqual([...trace.endpos], [20, 0, 0]);
      });
    });

    void test('a move that starts in one entity still started solid when it hits a nearer one after', () => {
      // a dog of a pack steps up into the dog above (it leaves that one on the way down) and lands on the one below: with
      // `startsolid` forgotten `movestep` took the step, and the dog stood inside the other
      const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));
      const createBox = (): ServerEdict => createMockEdict(createMockEntity({ mins: new Vector(-32, -32, -24), maxs: new Vector(32, 32, 40), solidType: solid.SOLID_BBOX }));
      const above = createBox();
      const below = createBox();

      withMockEngine(defaultMockEngine({
        area: { tree: { getItemsInAABB: () => [above, below] } },
        server: { edicts: [worldEdict, above, below], worldmodel: null },
      }), () => {
        const collision = new ScriptedServerCollision(mockedSV(), mockedCollisionModelSource(), {
          clipMoveToEntityWithState: (state, _start, _mins, _maxs, end) => new CollisionTrace<ServerEdict>(end.copy(), {
            fraction: state.ent === below ? 0.5 : 1.0,
            startsolid: state.ent === above,
          }),
        });
        const trace = collision.move(new Vector(0, 0, 18), Vector.origin, Vector.origin, new Vector(0, 0, -18), moveTypes.MOVE_NORMAL, null);

        assert.equal(trace.startsolid, true);
        assert.equal(trace.ent, below);
        assert.equal(trace.fraction, 0.5);
      });
    });
  });

  void describe('clipMoveToEntity', () => {
    void test('traces MeshModel SOLID_MESH entities through the shared triangle path', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const meshModel = createWallMeshModel(0);
      const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));
      const meshEntity = createMockEntity({
        origin: new Vector(),
        angles: new Vector(),
        movetype: moveType.MOVETYPE_NONE,
        solidType: solid.SOLID_MESH,
      });
      meshEntity.modelindex = 1;
      const meshEdict = createMockEdict(meshEntity);

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [worldEdict, meshEdict],
          worldmodel: null,
          models: [null, meshModel],
        },
      }), () => {
        const trace = collision.clipMoveToEntity(
          meshEdict,
          new Vector(-10, 16, 16),
          Vector.origin,
          Vector.origin,
          new Vector(10, 16, 16),
        );

        assert.equal(trace.ent, meshEdict);
        assertNear(trace.fraction, (10.0 - DIST_EPSILON) / 20.0, 0.000001);
        assertNear(trace.endpos[0], -DIST_EPSILON, 0.000001);
        assert.deepEqual([...trace.plane.normal], [-1, 0, 0]);
      });
    });

    void test('marks triangle-backed traces as startsolid when they begin on the face plane', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const meshModel = createWallMeshModel(0);
      const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));
      const meshEntity = createMockEntity({
        origin: new Vector(),
        angles: new Vector(),
        movetype: moveType.MOVETYPE_NONE,
        solidType: solid.SOLID_MESH,
      });
      meshEntity.modelindex = 1;
      const meshEdict = createMockEdict(meshEntity);

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [worldEdict, meshEdict],
          worldmodel: null,
          models: [null, meshModel],
        },
      }), () => {
        const trace = collision.clipMoveToEntity(
          meshEdict,
          new Vector(0, 16, 16),
          Vector.origin,
          Vector.origin,
          new Vector(10, 16, 16),
        );

        assert.equal(trace.startsolid, true);
        assert.equal(trace.allsolid, true);
      });
    });

    void test('queries only overlapping mesh triangles from the cached local broadphase', () => {
      const meshModel = createDoubleWallMeshModel(0, 256);
      const meshEdict = createMockEdict(createMockEntity({ origin: new Vector(), angles: new Vector(), solidType: solid.SOLID_MESH }));
      const adapter = new MeshCollisionState(meshEdict, meshModel).createTriangleAdapter(0.0);
      assert.notEqual(adapter, null);

      const triangleTrace = new TriangleTraceContext(meshEdict, adapter!, new Vector(-10, 16, 16), Vector.origin, Vector.origin, new Vector(10, 16, 16));

      // The near wall's two triangles, not the far wall's at x = 256.
      assert.deepEqual([...triangleTrace.iterateCandidateTriangleIndices()].sort((a, b) => a - b), [0, 1]);
    });

    void test('traces AliasModel SOLID_MESH entities through the shared triangle path', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const aliasModel = createAliasWallModel([
        createAliasWallFrame('idle', 0),
      ]);
      const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));
      const aliasEntity = createMockEntity({
        origin: new Vector(),
        angles: new Vector(),
        movetype: moveType.MOVETYPE_NONE,
        solidType: solid.SOLID_MESH,
      });
      aliasEntity.modelindex = 1;
      aliasEntity.frame = 0;
      const aliasEdict = createMockEdict(aliasEntity);

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [worldEdict, aliasEdict],
          worldmodel: null,
          models: [null, aliasModel],
          time: 0.0,
        },
      }), () => {
        const trace = collision.clipMoveToEntity(
          aliasEdict,
          new Vector(-10, 16, 16),
          Vector.origin,
          Vector.origin,
          new Vector(10, 16, 16),
        );

        assert.equal(trace.ent, aliasEdict);
        assertNear(trace.fraction, (10.0 - DIST_EPSILON) / 20.0, 0.000001);
        assertNear(trace.endpos[0], -DIST_EPSILON, 0.000001);
        assert.deepEqual([...trace.plane.normal], [-1, 0, 0]);
      });
    });

    void test('falls back to the bounding box and warns once for a SOLID_MESH AliasModel without collision geometry', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const aliasModel = createAliasWallModel([
        createAliasWallFrame('idle', 0),
      ]);
      // What a server realm keeps of a model that was precached without { meshCollision: true }.
      aliasModel._triangles = [];
      assert.equal(aliasModel.hasCollisionGeometry, false);

      const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));
      const aliasEntity = createMockEntity({
        origin: new Vector(),
        mins: new Vector(-8, 0, 0),
        maxs: new Vector(8, 32, 32),
        movetype: moveType.MOVETYPE_NONE,
        solidType: solid.SOLID_MESH,
      });
      aliasEntity.classname = 'monster_test';
      aliasEntity.modelindex = 1;
      const aliasEdict = createMockEdict(aliasEntity);
      const warnings: string[] = [];

      withMockEngine({
        ...defaultMockEngine({
          area: { hulls: new EntityHulls(mockedCollisionModelSource()) },
          server: {
            edicts: [worldEdict, aliasEdict],
            worldmodel: null,
            models: [null, aliasModel],
          },
        }),
        Con: { Print() {}, DPrint() {}, PrintWarning(message: string) { warnings.push(message); } },
      }, () => {
        for (let attempt = 0; attempt < 2; attempt++) {
          // The face of the bounding box at x = -8, not the wall at x = 0.
          const trace = collision.clipMoveToEntity(aliasEdict, new Vector(-32, 16, 16), Vector.origin, Vector.origin, new Vector(32, 16, 16));
          assert.equal(trace.ent, aliasEdict);
          assertNear(trace.endpos[0], -8 - DIST_EPSILON, 0.001);
        }
      });

      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /monster_test is SOLID_MESH, but progs\/wall-test\.mdl was precached without \{ meshCollision: true \}/);
    });

    void test('uses server time to resolve grouped AliasModel collision frames', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const aliasModel = createAliasWallModel([
        {
          group: true,
          bboxmin: new Vector(0, 0, 0),
          bboxmax: new Vector(32, 32, 32),
          frames: [
            {
              interval: 0.5,
              ...createAliasWallFrame('far', 32),
            },
            {
              interval: 1.0,
              ...createAliasWallFrame('near', 0),
            },
          ],
        },
      ]);
      const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));
      const aliasEntity = createMockEntity({
        origin: new Vector(),
        angles: new Vector(),
        movetype: moveType.MOVETYPE_NONE,
        solidType: solid.SOLID_MESH,
      });
      aliasEntity.modelindex = 1;
      aliasEntity.frame = 0;
      const aliasEdict = createMockEdict(aliasEntity);

      const serverState = {
        edicts: [worldEdict, aliasEdict],
        worldmodel: null,
        models: [null, aliasModel],
        time: 0.25,
      };

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: serverState,
      }), () => {
        const missTrace = collision.clipMoveToEntity(
          aliasEdict,
          new Vector(-10, 16, 16),
          Vector.origin,
          Vector.origin,
          new Vector(10, 16, 16),
        );

        assert.equal(missTrace.fraction, 1.0);
        assert.equal(missTrace.ent, null);

        serverState.time = 0.75;

        const hitTrace = collision.clipMoveToEntity(
          aliasEdict,
          new Vector(-10, 16, 16),
          Vector.origin,
          Vector.origin,
          new Vector(10, 16, 16),
        );

        assert.equal(hitTrace.ent, aliasEdict);
        assertNear(hitTrace.fraction, (10.0 - DIST_EPSILON) / 20.0, 0.000001);
      });
    });

    void describe('skeletal SOLID_MESH entities', () => {
      void test('a hit reports the joint of the triangle it hit, in the pose of the entity\'s frame', async () => {
        const model = await loadServerIqm(buildSkeletalWall(), true);
        const upper = [new Vector(-32, 16, 48), new Vector(32, 16, 48)] as const;
        const lower = [new Vector(-32, 16, 16), new Vector(32, 16, 16)] as const;

        // Only a triangle reports a joint: the bounding box (from x = -8) would report none.
        const restUpper = traceSkeletalEntity(model, 0, ...upper);
        assertNear(restUpper.endpos[0], -DIST_EPSILON, 1e-4);
        assert.equal(restUpper.joint, model.getTagIndex('torso'));
        assert.deepEqual([...restUpper.plane.normal], [-1, 0, 0]);

        // Frame 1 moves only the upper half: the posed triangles are traced, not the rest pose.
        const pushedUpper = traceSkeletalEntity(model, 1, ...upper);
        assertNear(pushedUpper.endpos[0], 16 - DIST_EPSILON, 1e-4);
        assert.equal(pushedUpper.joint, model.getTagIndex('torso'));

        const pushedLower = traceSkeletalEntity(model, 1, ...lower);
        assertNear(pushedLower.endpos[0], -DIST_EPSILON, 1e-4);
        assert.equal(pushedLower.joint, model.getTagIndex('legs'));
      });

      void test('a frame number past the model holds the last frame, and a miss reports no joint', async () => {
        const model = await loadServerIqm(buildSkeletalWall(), true);
        const trace = traceSkeletalEntity(model, 7, new Vector(-32, 16, 48), new Vector(32, 16, 48));
        assertNear(trace.endpos[0], 16 - DIST_EPSILON, 1e-4);

        const miss = traceSkeletalEntity(model, 0, new Vector(-32, 48, 48), new Vector(32, 48, 48));
        assert.equal(miss.fraction, 1.0);
        assert.equal(miss.joint, -1);
      });

      void test('without { meshCollision: true } a server keeps no mesh, and the entity is its bounding box, said once', async () => {
        const model = await loadServerIqm(buildSkeletalWall(), false);
        assert.equal(model.hasCollisionGeometry, false);
        const warnings: string[] = [];

        withSkeletalEntity(model, 0, warnings, (collision, edict) => {
          for (let attempt = 0; attempt < 2; attempt++) {
            // The face of the bounding box at x = -8, not the wall at x = 0, and no joint.
            const trace = collision.clipMoveToEntity(edict, new Vector(-32, 16, 16), Vector.origin, Vector.origin, new Vector(32, 16, 16));
            assert.equal(trace.ent, edict);
            assertNear(trace.endpos[0], -8 - DIST_EPSILON, 0.001);
            assert.equal(trace.joint, -1);
          }
        });

        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /monster_test is SOLID_MESH, but progs\/skeletal-wall\.iqm was precached without \{ meshCollision: true \}/);
      });

      void test('a real model is hit on the side the trace comes from (IQM winding, counter-clockwise from the front)', async () => {
        // With the winding turned round, the near faces would face away from the trace and the far side would be hit.
        const file = await createDirectoryFiles(new URL('../fixtures/skeletal/', import.meta.url)).LoadFile('player.iqm');
        const model = await loadServerIqm(file!, true);
        const trace = traceSkeletalEntity(model, 0, new Vector(-100, 0, 20), new Vector(100, 0, 20));

        assert.ok(trace.fraction < 1.0);
        assert.ok(trace.endpos[0] < 0, `hit at x = ${trace.endpos[0]}`);
        assert.ok(trace.plane.normal[0] < 0);
        assert.ok(trace.joint >= 0 && trace.joint < model.jointCount);
      });
    });

    void test('keeps rotated BSP point traces on the brush path', () => {
      const entityModel = createBoxBrushModel({ halfExtents: [8, 8, 8], name: '*rotating-brush' });
      const bspEntity = createMockEntity({
        origin: new Vector(32, 0, 0),
        angles: new Vector(0, 90, 0),
        movetype: moveType.MOVETYPE_PUSH,
        solidType: solid.SOLID_BSP,
      });
      bspEntity.modelindex = 1;
      const bspEdict = createMockEdict(bspEntity);

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }))],
          worldmodel: createBoxBrushModel({ halfExtents: [16, 16, 16], name: 'world-brush', submodel: false }),
          models: [null, entityModel],
        },
      }), () => {
        const collision = new ScriptedServerCollision(mockedSV(), mockedCollisionModelSource(), {
          traceBrushModel: () => (createPmoveTrace({ endpos: new Vector(25, 0, 0), fraction: 0.25, allsolid: false, startsolid: false, normal: new Vector(-1, 0, 0), dist: -25, inopen: true, inwater: false })),
          clipMoveToHullState: () => {
            throw new Error('rotated BSP point traces should not use legacy hull fallback');
          },
        });

        const trace = collision.clipMoveToEntity(
          bspEdict,
          new Vector(0, 0, 0),
          Vector.origin,
          Vector.origin,
          new Vector(100, 0, 0),
        );

        assert.equal(trace.fraction, 0.25);
        assert.equal(trace.ent, bspEdict);
        assert.deepEqual([...trace.endpos], [25, 0, 0]);
      });
    });
  });

  void describe('hull point contents', () => {
    void test('treats masked foreign clipnodes as empty space', () => {
      const hull = createLegacyHull({
        clip_mins: new Vector(),
        clip_maxs: new Vector(),
        firstclipnode: 0,
        lastclipnode: 1,
        allowedClipNodes: Uint8Array.from([1, 0]),
        planes: [
          createAxisPlane([1, 0, 0], 50, 0),
          createAxisPlane([1, 0, 0], 0, 0),
        ],
        clipnodes: [
          { planenum: 0, children: [1, content.CONTENT_EMPTY] },
          { planenum: 1, children: [content.CONTENT_SOLID, content.CONTENT_SOLID] },
        ],
      });

      assert.equal(
        hull.pointContents(new Vector(100, 0, 0), hull.firstClipNode),
        content.CONTENT_EMPTY,
      );
    });
  });

  void describe('pointContents', () => {
    void test('respects world hull ownership masks', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const worldHull = createLegacyHull({
        clip_mins: new Vector(),
        clip_maxs: new Vector(),
        firstclipnode: 0,
        lastclipnode: 1,
        allowedClipNodes: Uint8Array.from([1, 0]),
        planes: [
          createAxisPlane([1, 0, 0], 50, 0),
          createAxisPlane([1, 0, 0], 0, 0),
        ],
        clipnodes: [
          { planenum: 0, children: [1, content.CONTENT_WATER] },
          { planenum: 1, children: [content.CONTENT_SOLID, content.CONTENT_SOLID] },
        ],
      });

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }))],
          worldmodel: { hulls: [worldHull] },
        },
      }), () => {
        assert.equal(collision.pointContents(new Vector(100, 0, 0)), content.CONTENT_EMPTY);
        assert.equal(collision.pointContents(new Vector(-100, 0, 0)), content.CONTENT_WATER);
      });
    });
  });

  void describe('pointContents', () => {
    void test('uses brush-backed world solids before leaf contents', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const worldModel = createBrushWorldModel({ halfExtents: [16, 16, 16] });
      const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [worldEdict],
          worldmodel: worldModel,
        },
      }), () => {
        assert.equal(collision.pointContents(new Vector(64, 0, 0)), content.CONTENT_SOLID);
        assert.equal(collision.pointContents(new Vector(-100, 0, 0)), content.CONTENT_EMPTY);
      });
    });

    void test('normalizes brush-backed current leaves to water', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const worldModel = createBrushWorldModel({ halfExtents: [16, 16, 16] });
      worldModel.leafTable.contents[1] = content.CONTENT_CURRENT_DOWN;
      const worldEdict = createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }));

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [worldEdict],
          worldmodel: worldModel,
        },
      }), () => {
        assert.equal(collision.pointContents(new Vector(-100, 0, 0)), content.CONTENT_WATER);
      });
    });
  });

  void describe('traceStaticWorldLine', () => {
    void test('uses brush tracing for brush-backed world hull 0', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const worldModel = createBrushWorldModel({ halfExtents: [16, 16, 16] });
      const worldEdict = createMockEdict(createMockEntity({
        origin: new Vector(),
        angles: new Vector(),
        solidType: solid.SOLID_BSP,
      }));

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [worldEdict],
          worldmodel: worldModel,
        },
      }), () => {
        const trace = collision.traceStaticWorldLine(new Vector(0, 0, 0), new Vector(100, 0, 0));

        assert.equal(trace.startsolid, false);
        assert.equal(trace.ent, worldEdict);
        assert.ok(trace.fraction < 1.0);
        assertNear(trace.endpos[0], 47.96875, 0.001);
      });
    });

    void test('does not use a client worldmodel when the server has no world, the realms do not look into each other', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const worldModel = createBrushWorldModel({ halfExtents: [16, 16, 16] });

      withMockEngine(defaultMockEngine({
        area: {
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [],
          worldmodel: null,
        },
      }, {
        state: {
          worldmodel: worldModel,
        },
      }), () => {
        const trace = collision.traceStaticWorldLine(new Vector(0, 0, 0), new Vector(100, 0, 0));

        assert.equal(trace.startsolid, false);
        assert.equal(trace.ent, null);
        assert.equal(trace.fraction, 1.0);
        assertNear(trace.endpos[0], 100, 0.001);
      });
    });

    void test('keeps legacy world hull traces out of foreign clipnode subtrees', () => {
      const collision = new ServerCollision(mockedSV(), mockedCollisionModelSource());
      const worldHull = createLegacyHull({
        clip_mins: new Vector(),
        clip_maxs: new Vector(),
        firstclipnode: 0,
        lastclipnode: 1,
        allowedClipNodes: Uint8Array.from([1, 0]),
        planes: [
          createAxisPlane([1, 0, 0], 50, 0),
          createAxisPlane([1, 0, 0], 0, 0),
        ],
        clipnodes: [
          { planenum: 0, children: [1, content.CONTENT_EMPTY] },
          { planenum: 1, children: [content.CONTENT_SOLID, content.CONTENT_SOLID] },
        ],
      });
      const worldModel = new BrushModel('legacy-world-line');
      worldModel.hulls = [worldHull, worldHull, worldHull];

      const worldEntity = createMockEntity({
        origin: new Vector(),
        angles: new Vector(),
        movetype: moveType.MOVETYPE_NONE,
        solidType: solid.SOLID_BSP,
      });
      const worldEdict = createMockEdict(worldEntity);

      withMockEngine(defaultMockEngine({
        area: {
          hulls: {
            forEntity() {
              return worldHull;
            },
          },
          tree: {
            getItemsInAABB() {
              return [];
            },
          },
        },
        server: {
          edicts: [worldEdict],
          worldmodel: worldModel,
        },
      }), () => {
        const trace = collision.traceStaticWorldLine(new Vector(0, 0, 0), new Vector(100, 0, 0));

        assert.equal(trace.fraction, 1.0);
        assert.equal(trace.startsolid, false);
        assert.equal(trace.ent, null);
        assert.deepEqual([...trace.endpos], [100, 0, 0]);
      });
    });
  });
});

void describe('ServerArea', () => {
  void test('resolves BSP hulls from the model table of the server', () => {
    const area = new ServerArea(mockedSV(), mockedCollisionModelSource());
    const worldModel = createBrushWorldModel({ halfExtents: [16, 16, 16] });
    const movingEntity = createMockEntity({
      origin: new Vector(),
      angles: new Vector(),
      modelindex: 1,
      movetype: moveType.MOVETYPE_PUSH,
      solidType: solid.SOLID_BSP,
    });
    const movingEdict = createMockEdict(movingEntity);
    const offset = new Vector(1, 1, 1);

    withMockEngine(defaultMockEngine({
      server: {
        edicts: [],
        models: [null, worldModel],
        worldmodel: worldModel,
      },
    }), () => {
      const hull = area.hulls.forEntity(movingEdict, Vector.origin, Vector.origin, offset);

      assert.equal(hull, worldModel.hulls[0]);
      assert.deepEqual([...offset], [...worldModel.hulls[0].clipMins]);
    });
  });

  void test('invokes trigger touch with the trigger entity bound as this', () => {
    const area = new ServerArea(mockedSV(), mockedCollisionModelSource());
    const subjectEntity = createMockEntity({
      origin: new Vector(8, 0, 0),
      mins: new Vector(-16, -16, -24),
      maxs: new Vector(16, 16, 32),
      solidType: solid.SOLID_BBOX,
    });
    const subjectEdict = createMockEdict(subjectEntity);
    const touchedEntities: Array<{ spawnflags: number | undefined; other: unknown }> = [];
    const triggerEntity = createMockEntity({
      origin: new Vector(),
      mins: new Vector(-32, -32, -32),
      maxs: new Vector(32, 32, 32),
      solidType: solid.SOLID_TRIGGER,
    });
    const triggerEdict = createMockEdict(triggerEntity);

    triggerEntity.spawnflags = 1234;
    triggerEntity.touch = function(other) {
      touchedEntities.push({ spawnflags: this.spawnflags, other });
    };

    // Only the box query is called while touching links.
    area.tree = {
      getItemsInAABB() {
        return [subjectEdict, triggerEdict];
      },
    } as unknown as Octree<ServerEdict>;

    withMockEngine(defaultMockEngine({
      server: {
        time: 4.2,
        gameAPI: { time: 0 },
      },
    }), () => {
      area.touchLinks(subjectEdict);
    });

    assert.equal(touchedEntities.length, 1);
    assert.equal(touchedEntities[0].spawnflags, 1234);
    assert.equal(touchedEntities[0].other, subjectEntity);
  });

  void test('a touch that moves the entity or removes a trigger spares the triggers after it', () => {
    const area = new ServerArea(mockedSV(), mockedCollisionModelSource());
    area.initOctree(new Vector(-1024, -1024, -1024), new Vector(1024, 1024, 1024));

    const createTouchEdict = (num: number, solidType: solid): MockEdict => createMockEdict(createMockEntity({
      origin: new Vector(100, 100, 100),
      mins: new Vector(-16, -16, -16),
      maxs: new Vector(16, 16, 16),
      solidType,
    }), num);

    const worldEdict = createMockEdict(createMockEntity(), 0);
    const playerEdict = createTouchEdict(1, solid.SOLID_SLIDEBOX);
    const triggerEdicts = [2, 3, 4].map((num) => createTouchEdict(num, solid.SOLID_TRIGGER));
    const touched: number[] = [];

    withMockEngine(defaultMockEngine({
      area,
      server: { time: 1, gameAPI: { time: 0 }, edicts: [worldEdict, playerEdict, ...triggerEdicts] },
    }), () => {
      for (const edict of [playerEdict, ...triggerEdicts]) {
        area.linkEdict(edict);
      }

      // whichever is touched first ends it for the others: once by taking them out, once by teleporting the player
      for (const trigger of triggerEdicts) {
        trigger.entity.touch = () => {
          touched.push(trigger.num);
          for (const other of triggerEdicts) {
            other.entity.solid = solid.SOLID_NOT;
          }
        };
      }

      area.touchLinks(playerEdict);
      assert.equal(touched.length, 1);

      for (const trigger of triggerEdicts) {
        trigger.entity.solid = solid.SOLID_TRIGGER;
        trigger.entity.touch = () => {
          touched.push(trigger.num);
          playerEdict.entity.origin.setTo(-500, 0, 0);
          area.linkEdict(playerEdict);
        };
      }

      area.touchLinks(playerEdict);
      assert.equal(touched.length, 2);
    });
  });

  void describe('linkEdict padding', () => {
    /**
     * Links an entity of a 32 by 32 by 56 box at (100, 200, 300) and returns its absolute box.
     * @param configure Sets the members the scenario needs.
     * @returns The absolute box after linking, as plain arrays.
     */
    function linkedBox(configure: (entity: MockEntity) => void): { absmin: number[]; absmax: number[] } {
      const area = new ServerArea(mockedSV(), mockedCollisionModelSource());
      const entity = createMockEntity({
        origin: new Vector(100, 200, 300),
        mins: new Vector(0, 0, 0),
        maxs: new Vector(32, 32, 56),
        solidType: solid.SOLID_NOT,
      });
      configure(entity);
      const edict = createMockEdict(entity, 1);

      withMockEngine(defaultMockEngine({
        server: {
          edicts: [createMockEdict(createMockEntity({ solidType: solid.SOLID_BSP }), 0), edict],
        },
      }), () => {
        area.linkEdict(edict);
      });

      return { absmin: [...entity.absmin], absmax: [...entity.absmax] };
    }

    void test('links the bare box of an entity that asks for no padding, an item flag notwithstanding', () => {
      assert.deepEqual(linkedBox((entity) => {
        entity.flags = flags.FL_ITEM;
      }), { absmin: [100, 200, 300], absmax: [132, 232, 356] });
      assert.deepEqual(linkedBox((entity) => {
        entity.linkPadding = null;
      }), { absmin: [100, 200, 300], absmax: [132, 232, 356] });
    });

    void test('widens the box by the padding the entity asks for on each side', () => {
      assert.deepEqual(linkedBox((entity) => {
        entity.linkPadding = new Vector(15, 15, 0);
      }), { absmin: [85, 185, 300], absmax: [147, 247, 356] });
      assert.deepEqual(linkedBox((entity) => {
        entity.linkPadding = new Vector(1, 1, 1);
      }), { absmin: [99, 199, 299], absmax: [133, 233, 357] });
    });

    void test('leaves the padding as it was, so the entity can share one', () => {
      const padding = new Vector(1, 1, 1);

      linkedBox((entity) => {
        entity.linkPadding = padding;
      });

      assert.deepEqual([...padding], [1, 1, 1]);
    });
  });
});

void describe('BSP29Loader', () => {
  void test('builds legacy clipnode masks from a model headnode subtree', () => {
    const loader = new BSP29Loader(createModelLoadContext());
    const clipnodes = [
      { planenum: 0, children: [1, 2] },
      { planenum: 1, children: [content.CONTENT_EMPTY, 3] },
      { planenum: 2, children: [4, content.CONTENT_SOLID] },
      { planenum: 3, children: [content.CONTENT_SOLID, content.CONTENT_EMPTY] },
      { planenum: 4, children: [content.CONTENT_EMPTY, content.CONTENT_SOLID] },
    ];

    const worldMask = loader._buildAllowedClipnodeMask(createClipTree(clipnodes), 0);
    const submodelMask = loader._buildAllowedClipnodeMask(createClipTree(clipnodes), 2);

    assert.deepEqual(Array.from(worldMask!), [1, 1, 1, 1, 1]);
    assert.deepEqual(Array.from(submodelMask!), [0, 0, 1, 0, 1]);
    assert.equal(loader._buildAllowedClipnodeMask(createClipTree(clipnodes), -1), null);
    assert.equal(loader._buildAllowedClipnodeMask(createClipTree(clipnodes), 99), null);
  });
});
