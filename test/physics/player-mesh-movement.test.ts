import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import CL from '../../source/engine/client/CL.ts';
import clientCvars from '../../source/engine/client/ClientCvars.ts';
import type ClientDemos from '../../source/engine/client/ClientDemos.ts';
import { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import { clientPmove, createClientCollision, type ClientCollisionTarget } from '../../source/engine/client/ClientPhysics.ts';
import { clientStaticState } from '../../source/engine/client/ClientState.ts';
import type { EntityCollision } from '../../source/engine/common/collision/EntityCollision.ts';
import type { MeshModel } from '../../source/engine/common/model/MeshModel.ts';
import { DIST_EPSILON, PMF, Pmove, type PmovePlayer, type Trace } from '../../source/engine/common/Pmove.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { ServerClientPhysics } from '../../source/engine/server/physics/ServerClientPhysics.ts';
import { ServerCollision } from '../../source/engine/server/physics/ServerCollision.ts';
import { solid } from '../../source/shared/Defs.ts';
import Vector from '../../source/shared/Vector.ts';
import { assertNear } from '../support/assertions.ts';
import { createCvarStub } from '../support/cvarStub.ts';
import { createMockEdict, createMockEntity, defaultMockEngine, mockedCollisionModelSource, mockedSV, withMockEngine } from '../support/fixtures.ts';
import { boxQuads, createQuadMeshModel } from '../support/meshModels.ts';
import { createDeterminismWorld, createMoveVars, createRandom } from '../support/pmoveDeterminism.ts';

/** Height of a player's origin above the floor they stand on. */
const STANDING = -Pmove.PLAYER_MINS[2];

/** Movement ends on eighths of a unit, so a player stops up to that short of what they walk into. */
const POSITION_GRID = 0.13;

const MESH_ENTITY_NUM = 7;

const MESH_MODEL_INDEX = 1;

const cube = createQuadMeshModel('cube.obj', boxQuads([-32, -32, -32], [32, 32, 32]));

/** Two posts and a beam: an opening 64 wide and 96 high, in a box that is solid all over. */
const gate = createQuadMeshModel('gate.obj', [
  ...boxQuads([-8, -96, 0], [8, -32, 128]),
  ...boxQuads([-8, 32, 0], [8, 96, 128]),
  ...boxQuads([-8, -32, 96], [8, 32, 128]),
]);

interface MeshPlacement {
  readonly model: MeshModel;
  readonly origin?: Vector;
  readonly angles?: Vector;
}

/**
 * Collision that knows the one model.
 * @returns The narrow phase, as a client has it.
 */
function createCollision(model: MeshModel): EntityCollision<ClientCollisionTarget> {
  return createClientCollision({
    getWorldEntity: () => null,
    getWorldModel: () => null,
    getModelByIndex: (index) => index === MESH_MODEL_INDEX ? model : null,
  });
}

/**
 * A `SOLID_MESH` entity as a client has it.
 * @returns The entity.
 */
function createMeshEntity({ model, origin = new Vector(), angles = new Vector() }: MeshPlacement): ClientEdict {
  const entity = new ClientEdict(MESH_ENTITY_NUM);

  entity.origin.set(origin);
  entity.angles.set(angles);
  entity.mins.set(model.mins);
  entity.maxs.set(model.maxs);
  entity.solid = solid.SOLID_MESH;
  entity.modelindex = MESH_MODEL_INDEX;

  return entity;
}

/**
 * Player movement in a world with a floor at z = 0 around the origin and one mesh.
 * @returns The movement.
 */
function createMovement(placement: MeshPlacement): Pmove {
  const pmove = new Pmove();
  const entity = createMeshEntity(placement);

  pmove.movevars = createMoveVars();
  pmove.setWorldmodel(createDeterminismWorld());
  pmove.addEntity(entity, null, createCollision(placement.model).createMoveBlocker({ entity }));

  return pmove;
}

/**
 * Walks a player who stands on the floor, 16 ms a command.
 * @returns The player afterwards.
 */
function walk(pmove: Pmove, origin: Vector, yaw: number, commands: number): PmovePlayer {
  const player = pmove.newPlayerMove();

  player.origin.set(origin);
  player.velocity.clear();
  player.pmFlags = PMF.ON_GROUND;
  player.onground = 0;

  for (let command = 0; command < commands; command++) {
    player.cmd = new Protocol.UserCmd();
    player.cmd.msec = 16;
    player.cmd.forwardmove = 320;
    player.cmd.angles.setTo(0, yaw, 0);
    player.move();
  }

  return player;
}

void describe('A player and a SOLID_MESH entity', () => {
  void describe('walking', () => {
    const placement = { model: cube, origin: new Vector(0, -150, 32) };

    void test('stops at its side', () => {
      const player = walk(createMovement(placement), new Vector(-150, -150, STANDING), 0, 90);

      assertNear(player.origin[0], -48, POSITION_GRID);
      assertNear(player.origin[1], -150, POSITION_GRID);
      assertNear(player.origin[2], STANDING, POSITION_GRID);
    });

    void test('slides along its side and gets around it', () => {
      const player = walk(createMovement(placement), new Vector(-100, -170, STANDING), -35, 50);

      assert.ok(player.origin[0] > 48, `expected the player past the cube, at x = ${player.origin[0]}`);
      assert.ok(player.origin[1] < -198, `expected the player beside the cube, at y = ${player.origin[1]}`);
    });

    void test('reports the entity it stands on', () => {
      const pmove = createMovement(placement);
      const player = walk(pmove, new Vector(0, -150, 64 + STANDING + 20), 0, 0);

      player.pmFlags = 0;
      player.onground = null;

      for (let command = 0; command < 40; command++) {
        player.cmd = new Protocol.UserCmd();
        player.cmd.msec = 16;
        player.move();
      }

      assertNear(player.origin[2], 64 + STANDING, POSITION_GRID);
      assert.notEqual(player.onground, null);
      assert.equal(pmove.physents[player.onground!].edictId, MESH_ENTITY_NUM);
    });

    void test('steps up onto a low one', () => {
      const plate = createQuadMeshModel('plate.obj', boxQuads([-64, -64, 0], [64, 64, 12]));
      const player = walk(createMovement({ model: plate, origin: new Vector(0, -150, 0) }), new Vector(-120, -150, STANDING), 0, 35);

      assert.ok(player.origin[0] > -40 && player.origin[0] < 64, `expected the player on the plate, at x = ${player.origin[0]}`);
      assertNear(player.origin[2], 12 + STANDING, POSITION_GRID);
    });

    void test('goes through an opening in it and not through the posts', () => {
      const origin = new Vector(0, -150, 0);
      const through = walk(createMovement({ model: gate, origin }), new Vector(-100, -150, STANDING), 0, 90);
      const against = walk(createMovement({ model: gate, origin }), new Vector(-100, -86, STANDING), 0, 90);

      assert.ok(through.origin[0] > 60, `expected the player behind the gate, at x = ${through.origin[0]}`);
      assertNear(against.origin[0], -24, POSITION_GRID);
    });
  });

  void describe('one move', () => {
    /**
     * Moves a player from start to end, off the floor.
     * @returns The trace.
     */
    function trace(placement: MeshPlacement, start: Vector, end: Vector): Trace {
      return createMovement(placement).clipPlayerMove(start, end);
    }

    // The faces' centers are far from where the boxes meet: a test that only looks there lets the player sink in.
    void test('is stopped by an edge and by a corner that the player only grazes', () => {
      const placement = { model: cube, origin: new Vector(0, 0, 400) };
      const edge = trace(placement, new Vector(-200, 47, 400), new Vector(200, 47, 400));
      const corner = trace(placement, new Vector(-200, 47, 455), new Vector(200, 47, 455));
      const past = trace(placement, new Vector(-200, 48.5, 455), new Vector(200, 48.5, 455));

      assertNear(edge.endpos[0], -48 - DIST_EPSILON, 0.001);
      assert.deepEqual([...edge.plane.normal], [-1, 0, 0]);
      assertNear(corner.endpos[0], -48 - DIST_EPSILON, 0.001);
      assert.equal(past.fraction, 1.0);
    });

    void test('meets a turned mesh where it is turned to', () => {
      const placement = { model: cube, origin: new Vector(0, 0, 400), angles: new Vector(0, 45, 0) };
      const cornerX = -32 * Math.SQRT2;
      const tip = trace(placement, new Vector(-200, 0, 400), new Vector(200, 0, 400));
      const slope = trace(placement, new Vector(-200, 40, 400), new Vector(200, 40, 400));

      assertNear(tip.endpos[0], cornerX - 16, 0.1);
      // the player's corner at y = 24 on the slope that falls back by as much as it is off the middle
      assertNear(slope.endpos[0], cornerX + 24 - 16, 0.1);
      assertNear(slope.plane.normal[0], -Math.SQRT1_2, 0.001);
      assertNear(slope.plane.normal[1], Math.SQRT1_2, 0.001);
    });

    void test('passes beside a slanted edge that only the bounds of the triangle reach across', () => {
      // a plate across the player's way that fills the lower half below the diagonal from one bottom corner to the other top corner
      const wedge = createQuadMeshModel('wedge.obj', [[[0, -64, -64], [0, 64, 64], [0, 64, 64], [0, 64, -64]]]);
      const placement = { model: wedge, origin: new Vector(0, 0, 400) };
      const above = trace(placement, new Vector(-100, -40, 440), new Vector(100, -40, 440));
      const across = trace(placement, new Vector(-100, -20, 400), new Vector(100, -20, 400));

      assert.equal(above.fraction, 1.0);
      assertNear(across.endpos[0], -16 - DIST_EPSILON, 0.001);
    });

    void test('is stopped by the end of a long mesh that is turned across its own bounds', () => {
      const wall = createQuadMeshModel('wall.obj', boxQuads([-8, -96, -32], [8, 96, 32]));
      const placement = { model: wall, origin: new Vector(0, 0, 400), angles: new Vector(0, 90, 0) };

      assertNear(trace(placement, new Vector(80, -100, 400), new Vector(80, 100, 400)).endpos[1], -24 - DIST_EPSILON, 0.001);
      assert.equal(trace(placement, new Vector(-100, 80, 400), new Vector(100, 80, 400)).fraction, 1.0);
    });

    void test('neither traps a player who is a little inside nor lets them through', () => {
      const placement = { model: cube, origin: new Vector(0, 0, 400) };
      const inside = new Vector(-47.9, 0, 400);
      const further = trace(placement, inside, new Vector(100, 0, 400));
      const out = trace(placement, inside, new Vector(-100, 0, 400));
      const along = trace(placement, inside, new Vector(-47.9, 200, 400));

      assert.equal(further.startsolid, false);
      assert.equal(further.fraction, 0.0);
      assert.deepEqual([...further.plane.normal], [-1, 0, 0]);
      assert.equal(out.fraction, 1.0);
      assert.equal(along.fraction, 1.0);
    });

    void test('starts at a valid position beside it and an invalid one in its side', () => {
      const pmove = createMovement({ model: cube, origin: new Vector(0, 0, 400) });

      assert.equal(pmove.isValidPlayerPosition(new Vector(-48.1, 0, 400)), true);
      assert.equal(pmove.isValidPlayerPosition(new Vector(-47, 0, 400)), false);
      assert.equal(pmove.isValidPlayerPosition(new Vector(-47, 47, 455)), false);
    });

    void test('ends where the same box without a mesh ends it, from any direction', () => {
      const origin = new Vector(0, 0, 400);
      const meshes = createMovement({ model: cube, origin });
      const boxes = new Pmove();
      const box = createMeshEntity({ model: cube, origin });
      const random = createRandom(19);
      const point = (): Vector => new Vector((random() - 0.5) * 300, (random() - 0.5) * 300, 400 + (random() - 0.5) * 300);
      let hits = 0;

      boxes.setWorldmodel(createDeterminismWorld());
      boxes.addEntity(box);

      for (let move = 0; move < 5000; move++) {
        const start = point();
        const end = point();

        if (!boxes.isValidPlayerPosition(start)) {
          assert.equal(boxes.clipPlayerMove(start, end).startsolid, true);
          continue;
        }

        const expected = boxes.clipPlayerMove(start, end);
        const actual = meshes.clipPlayerMove(start, end);
        const description = `move ${move} from ${start} to ${end}`;

        hits += expected.fraction < 1.0 ? 1 : 0;
        assert.ok(actual.endpos.distanceTo(expected.endpos) < 0.2, `${description}: ${actual.endpos}, not ${expected.endpos}`);
        assert.equal(meshes.isValidPlayerPosition(actual.endpos), true, `${description} ends in the mesh`);
      }

      assert.ok(hits > 500, `only ${hits} moves hit the box`);
    });
  });

  void describe('which entities block', () => {
    const size = { mins: new Vector(-32, -32, -32), maxs: new Vector(32, 32, 32) };

    void test('a mesh does once it has a size, a trigger never does', () => {
      assert.equal(Pmove.canBlock({ solid: solid.SOLID_MESH, ...size }), true);
      assert.equal(Pmove.canBlock({ solid: solid.SOLID_MESH, mins: new Vector(), maxs: new Vector() }), false);
      assert.equal(Pmove.canBlock({ solid: solid.SOLID_BBOX, ...size }), true);
      assert.equal(Pmove.canBlock({ solid: solid.SOLID_TRIGGER, ...size }), false);
      assert.equal(Pmove.canBlock({ solid: solid.SOLID_NOT, ...size }), false);
    });

    void test('a mesh whose model is not there is its box', () => {
      const collision = createClientCollision({ getWorldEntity: () => null, getWorldModel: () => null, getModelByIndex: () => null });

      assert.equal(collision.createMoveBlocker({ entity: createMeshEntity({ model: cube }) }), null);
    });
  });

  void describe('on the server and on a client', () => {
    const start = new Vector(-200, 40, 400);
    const end = new Vector(200, 45, 395);
    const placement = { model: cube, origin: new Vector(0, 0, 400), angles: new Vector(0, 30, 0) };

    /**
     * Moves a player through the entities the server collects.
     * @returns The trace.
     */
    function traceOnServer(): Trace {
      const pmove = new Pmove().setWorldmodel(createDeterminismWorld());
      const player = createMockEdict(createMockEntity({ origin: start.copy(), num: 1 }), 1);
      const mesh = createMockEdict(createMockEntity({
        origin: placement.origin,
        angles: placement.angles,
        mins: cube.mins,
        maxs: cube.maxs,
        modelindex: MESH_MODEL_INDEX,
        solidType: solid.SOLID_MESH,
        num: 2,
      }), 2);
      let trace: Trace | null = null;

      withMockEngine(defaultMockEngine({
        pmove,
        collision: new ServerCollision(mockedSV(), mockedCollisionModelSource()),
        server: { num_edicts: 3, edicts: [createMockEdict(createMockEntity()), player, mesh], models: [null, cube], time: 0.0 },
      }), () => {
        new ServerClientPhysics(mockedSV())._setupPhysents(player, 200);
        trace = pmove.clipPlayerMove(start, end);
      });

      return trace!;
    }

    /**
     * Moves a player through the entities a client collects to predict with.
     * @returns The trace.
     */
    function traceOnClient(): Trace {
      const { viewentity, moveSequence, acknowledgedMoveSequence, worldmodel, model_precache } = CL.state;
      const { movevars } = clientPmove;
      const { nopred } = clientCvars;
      const physents = [...clientPmove.physents];

      try {
        clientCvars.nopred = createCvarStub(0);
        // The static state only keeps the demo subsystem; prediction asks it for the playback flag.
        clientStaticState.bindClientDemos({ demoplayback: false } as ClientDemos);
        CL.state.clientEntities.clear();
        CL.state.model_precache = [null!, cube];
        clientPmove.movevars = createMoveVars();
        clientPmove.setWorldmodel(createDeterminismWorld());
        Object.assign(CL.state, { viewentity: 1, acknowledgedMoveSequence: 0, moveSequence: 4 });

        for (const slot of CL.state.cmdBuffer) {
          slot.cmd.msec = 50;
        }

        CL.state.playerentity!.msg_origins[0].set(start);
        CL.state.clientEntities.entities[2] = createMeshEntity(placement);
        CL.SetUpPlayerPrediction();

        return clientPmove.clipPlayerMove(start, end);
      } finally {
        Object.assign(CL.state, { viewentity, moveSequence, acknowledgedMoveSequence, worldmodel, model_precache });
        CL.state.clientEntities.clear();
        clientStaticState.bindClientDemos(null as unknown as ClientDemos);
        clientCvars.nopred = nopred;
        clientPmove.movevars = movevars;
        clientPmove.physents.length = 0;
        clientPmove.physents.push(...physents);
      }
    }

    void test('stops the player at the same place', () => {
      const server = traceOnServer();
      const client = traceOnClient();

      assert.ok(server.fraction > 0.0 && server.fraction < 1.0, `the server's move is stopped, fraction ${server.fraction}`);
      assert.deepEqual([...client.endpos], [...server.endpos]);
      assert.deepEqual([...client.plane.normal], [...server.plane.normal]);
    });
  });
});
