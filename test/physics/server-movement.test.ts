import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import Vector from '../../source/shared/Vector.ts';
import { content, flags, moveType, solid } from '../../source/shared/Defs.ts';
import type { ServerEdict } from '../../source/engine/server/Edict.ts';
import type { ServerEntity } from '../../source/shared/ServerEntity.ts';
import { ServerMovement } from '../../source/engine/server/physics/ServerMovement.ts';

import { ServerCollision } from '../../source/engine/server/physics/ServerCollision.ts';
import { ChaseAttempt } from '../../source/engine/server/physics/ChaseAttempt.ts';
import { EntityHulls } from '../../source/engine/common/collision/EntityHulls.ts';

import { createDistantWorld, createMockEdict, createMockEntity, defaultMockEngine, withMockEngine, mockedSV, mockedCollisionModelSource, type MockEdict, type RecordedMove } from '../support/fixtures.ts';
import { assertNear } from '../support/assertions.ts';
import { CollisionTrace } from '../../source/engine/common/collision/CollisionTrace.ts';

/**
 * Creates a monster the size of a soldier.
 * @param x Where it stands.
 * @param y Where it stands.
 * @param z Where it stands.
 * @returns The monster. Partly on the ground, so it walks where the test has no floor.
 */
function createMonster(x: number, y: number, z = 0): MockEdict {
  const monster = createMockEdict(createMockEntity({
    origin: new Vector(x, y, z),
    mins: new Vector(-16, -16, -24),
    maxs: new Vector(16, 16, 40),
    movetype: moveType.MOVETYPE_STEP,
    solidType: solid.SOLID_SLIDEBOX,
    flagsValue: flags.FL_MONSTER | flags.FL_ONGROUND | flags.FL_PARTIALGROUND,
  }));

  monster.entity.yaw_speed = 360;
  monster.entity.ideal_yaw = 0;

  return monster;
}

/** What `withCrowd` hands its callback. */
interface Crowd {
  readonly movement: ServerMovement;
  readonly server: { time: number };
  /** How often each edict was linked. */
  readonly links: ServerEdict[];
  /** How many steps were traced. */
  readonly steps: () => number;
}

/**
 * Runs a callback with a movement whose traces are the server's real ones, against the given entities in an empty world.
 */
function withCrowd(edicts: MockEdict[], callback: (crowd: Crowd) => void): void {
  const { worldEdict, worldModel } = createDistantWorld();
  const server = { edicts: [worldEdict, ...edicts], worldmodel: worldModel, models: [worldModel], time: 1.0 };
  const links: ServerEdict[] = [];
  let steps = 0;

  withMockEngine(defaultMockEngine({
    area: {
      // everything, always: a finer answer is the octree's job and tested there
      tree: { getItemsInAABB: (_mins, _maxs, items = []) => { items.push(...edicts); return items; } },
      hulls: new EntityHulls(mockedCollisionModelSource()),
      linkEdict(edict) {
        links.push(edict);
        edict.entity!.absmin = edict.entity!.origin.copy().add(edict.entity!.mins);
        edict.entity!.absmax = edict.entity!.origin.copy().add(edict.entity!.maxs);
      },
    },
    collision: new ServerCollision(mockedSV(), mockedCollisionModelSource()),
    server,
  }), () => {
    const movement = new ServerMovement(mockedSV());
    const movestep = movement.movestep.bind(movement);
    movement.movestep = (...args) => {
      steps++;
      return movestep(...args);
    };

    callback({ movement, server, links, steps: () => steps });
  });
}

/**
 * Runs a callback with `Math.random` answering one number.
 */
function withRoll(roll: number, callback: () => void): void {
  const originalRandom = Math.random;
  Math.random = () => roll;

  try {
    callback();
  } finally {
    Math.random = originalRandom;
  }
}

void describe('ServerMovement', () => {
  void describe('checkBottom', () => {
    void test('returns early when all four corners are solid', () => {
      const movement = new ServerMovement(mockedSV());
      const moveCalls: unknown[][] = [];
      const cornerChecks: Vector[] = [];
      const entity = createMockEntity({
        origin: new Vector(64, 64, 32),
        mins: new Vector(-16, -16, -24),
        maxs: new Vector(16, 16, 32),
      });
      const edict = createMockEdict(entity);

      withMockEngine(defaultMockEngine({
        collision: {
          pointContents(point) {
            cornerChecks.push(point.copy());
            return content.CONTENT_SOLID;
          },
          move(...args: unknown[]) {
            moveCalls.push(args);
            return new CollisionTrace<ServerEdict>(new Vector(), { fraction: 1.0 });
          },
        },
      }), () => {
        assert.equal(movement.checkBottom(edict), true);
      });

      assert.equal(cornerChecks.length, 4);
      assert.equal(moveCalls.length, 0);
    });

    void test('rejects support when a corner drops more than step size', () => {
      const movement = new ServerMovement(mockedSV());
      const moveCalls: RecordedMove[] = [];
      let pointContentCalls = 0;
      const entity = createMockEntity({
        origin: new Vector(64, 64, 32),
        mins: new Vector(-16, -16, -24),
        maxs: new Vector(16, 16, 32),
      });
      const edict = createMockEdict(entity);

      withMockEngine(defaultMockEngine({
        collision: {
          pointContents() {
            pointContentCalls += 1;
            return content.CONTENT_EMPTY;
          },
          move(start, mins, maxs, end, type, passedict) {
            moveCalls.push({ start: start.copy(), end: end.copy(), type, passedict });

            if (moveCalls.length === 1) {
              return new CollisionTrace<ServerEdict>(new Vector(start[0], start[1], 0), { fraction: 0.5 });
            }

            return new CollisionTrace<ServerEdict>(new Vector(start[0], start[1], -19), { fraction: 0.5 });
          },
        },
      }), () => {
        assert.equal(movement.checkBottom(edict), false);
      });

      assert.equal(pointContentCalls, 1);
      assert.equal(moveCalls.length, 2);
    });
  });

  void describe('movestep', () => {
    void test('preserves horizontal progress on partial ground fallback', () => {
      const movement = new ServerMovement(mockedSV());
      const linkCalls: Array<{ linkedEdict: ServerEdict; touchTriggers: boolean | undefined }> = [];
      const moveCalls: RecordedMove[] = [];
      const entity = createMockEntity({
        origin: new Vector(10, 20, 30),
        mins: new Vector(-16, -16, -24),
        maxs: new Vector(16, 16, 32),
        flagsValue: flags.FL_PARTIALGROUND | flags.FL_ONGROUND,
      });
      const edict = createMockEdict(entity);

      withMockEngine(defaultMockEngine({
        area: {
          linkEdict(linkedEdict, touchTriggers) {
            linkCalls.push({ linkedEdict, touchTriggers });
          },
        },
        collision: {
          move(start, mins, maxs, end, type, passedict) {
            moveCalls.push({ start: start.copy(), end: end.copy(), type, passedict });
            return new CollisionTrace<ServerEdict>(end.copy(), { allsolid: false, startsolid: false, fraction: 1.0, ent: null });
          },
        },
      }), () => {
        const moved = movement.movestep(edict, new Vector(4, -6, 0), true);
        assert.equal(moved, true);
      });

      assert.equal(moveCalls.length, 1);
      assert.deepEqual([...edict.entity.origin], [14, 14, 30]);
      assert.equal((edict.entity.flags & flags.FL_ONGROUND) !== 0, false);
      assert.equal((edict.entity.flags & flags.FL_PARTIALGROUND) !== 0, true);
      assert.equal(linkCalls.length, 1);
      assert.equal(linkCalls[0].linkedEdict, edict);
      assert.equal(linkCalls[0].touchTriggers, true);
    });

    void test('returns false when both the raised trace and retry stay startsolid', () => {
      const movement = new ServerMovement(mockedSV());
      const linkCalls = [];
      const moveCalls: RecordedMove[] = [];
      const entity = createMockEntity({
        origin: new Vector(10, 20, 30),
        mins: new Vector(-16, -16, -24),
        maxs: new Vector(16, 16, 32),
        flagsValue: flags.FL_ONGROUND,
      });
      const edict = createMockEdict(entity);

      withMockEngine(defaultMockEngine({
        area: {
          linkEdict(linkedEdict, touchTriggers) {
            linkCalls.push({ linkedEdict, touchTriggers });
          },
        },
        collision: {
          move(start, mins, maxs, end, type, passedict) {
            moveCalls.push({ start: start.copy(), end: end.copy(), type, passedict });

            return new CollisionTrace<ServerEdict>(end.copy(), { allsolid: false, startsolid: true, fraction: 0.0, ent: null });
          },
        },
      }), () => {
        assert.equal(movement.movestep(edict, new Vector(4, -6, 0), true), false);
      });

      assert.equal(moveCalls.length, 2);
      assert.deepEqual([...edict.entity.origin], [10, 20, 30]);
      assert.equal(linkCalls.length, 0);
    });
  });

  void describe('stepDirection', () => {
    void test('restores origin when yaw delta stays too large', () => {
      const movement = new ServerMovement(mockedSV());
      const linkCalls: Array<{ linkedEdict: ServerEdict; touchTriggers: boolean | undefined }> = [];
      const entity = createMockEntity({
        origin: new Vector(10, 20, 30),
        angles: new Vector(0, 200, 0),
      });
      entity.yaw_speed = 0;
      const edict = createMockEdict(entity);

      withMockEngine(defaultMockEngine({
        area: {
          tree: null,
          linkEdict(linkedEdict, touchTriggers) {
            linkCalls.push({ linkedEdict, touchTriggers });
          },
        },
      }), () => {
        movement.movestep = (ent, move) => {
          ent.entity!.origin = ent.entity!.origin.copy().add(move);
          return true;
        };

        const stepped = movement.stepDirection(edict, 0, 8);
        assert.equal(stepped, true);
      });

      assert.deepEqual([...edict.entity.origin], [10, 20, 30]);
      assert.equal(edict.entity.ideal_yaw, 0);
      assert.equal(edict.entity.angles[1], 200);
      assert.equal(linkCalls.length, 1);
      assert.equal(linkCalls[0].linkedEdict, edict);
      assert.equal(linkCalls[0].touchTriggers, true);
    });
  });

  void describe('moveToGoal', () => {
    void test('returns false when already close enough to a non-world enemy goal', () => {
      const movement = new ServerMovement(mockedSV());
      const actor = createMockEdict(createMockEntity({ flagsValue: flags.FL_ONGROUND }));
      const goal = createMockEdict(createMockEntity());
      const enemy = createMockEdict(createMockEntity());
      enemy.isWorld = () => false;

      actor.entity.goalentity = { edict: goal } as unknown as ServerEntity;
      actor.entity.enemy = { edict: enemy } as unknown as ServerEntity;

      movement.closeEnough = () => true;
      movement.stepDirection = () => {
        throw new Error('stepDirection should not run when already close enough');
      };
      movement.newChaseDir = () => {
        throw new Error('newChaseDir should not run when already close enough');
      };

      assert.equal(movement.moveToGoal(actor, 16), false);
    });

    void test('uses the direct stepDirection to movestep chain when the ideal yaw step succeeds', () => {
      const movement = new ServerMovement(mockedSV());
      const linkCalls: Array<{ linkedEdict: ServerEdict; touchTriggers: boolean | undefined }> = [];
      const moveCalls: RecordedMove[] = [];
      const callOrder: string[] = [];
      const actor = createMockEdict(createMockEntity({
        origin: new Vector(10, 20, 30),
        mins: new Vector(-16, -16, -24),
        maxs: new Vector(16, 16, 32),
        angles: new Vector(0, 90, 0),
        flagsValue: flags.FL_ONGROUND,
      }));
      actor.entity.yaw_speed = 360;
      actor.entity.ideal_yaw = 90;
      actor.entity.goalentity = { edict: createMockEdict(createMockEntity({ origin: new Vector(10, 120, 30) })) } as unknown as ServerEntity;
      actor.entity.enemy = null;

      const groundEntity = createMockEntity({ solidType: solid.SOLID_BSP });
      const groundEdict = createMockEdict(groundEntity);

      const originalStepDirection = movement.stepDirection.bind(movement);
      movement.stepDirection = (...args) => {
        callOrder.push('stepDirection');
        return originalStepDirection(...args);
      };

      const originalMovestep = movement.movestep.bind(movement);
      movement.movestep = (...args) => {
        callOrder.push('movestep');
        return originalMovestep(...args);
      };

      const originalNewChaseDir = movement.newChaseDir.bind(movement);
      movement.newChaseDir = (...args) => {
        callOrder.push('newChaseDir');
        return originalNewChaseDir(...args);
      };

      const originalRandom = Math.random;
      Math.random = () => 0.0;
      try {
        withMockEngine(defaultMockEngine({
          area: {
            tree: null,
            linkEdict(linkedEdict, touchTriggers) {
              linkCalls.push({ linkedEdict, touchTriggers });
            },
          },
          collision: {
            pointContents() {
              return content.CONTENT_SOLID;
            },
            move(start, mins, maxs, end, type, passedict) {
              moveCalls.push({ start: start.copy(), mins: mins.copy(), maxs: maxs.copy(), end: end.copy(), type, passedict });
              return new CollisionTrace<ServerEdict>(new Vector(10, 32, 30), { allsolid: false, startsolid: false, fraction: 0.5, ent: groundEdict });
            },
          },
        }), () => {
          assert.equal(movement.moveToGoal(actor, 12), true);
        });
      } finally {
        Math.random = originalRandom;
      }

      assert.deepEqual(callOrder, ['stepDirection', 'movestep']);
      assert.equal(moveCalls.length, 1);
      assert.deepEqual([...actor.entity.origin], [10, 32, 30]);
      assert.equal(actor.entity.ideal_yaw, 90);
      assert.equal(actor.entity.angles[1], 90);
      assert.equal(actor.entity.groundentity, groundEntity);
      assert.equal((actor.entity.flags & flags.FL_PARTIALGROUND) !== 0, false);
      assert.equal(linkCalls.length, 1);
      assert.equal(linkCalls[0].linkedEdict, actor);
      assert.equal(linkCalls[0].touchTriggers, true);
    });

    void test('heads straight for a target point instead of keeping its old heading', () => {
      // a waypoint behind a corner: the old heading (90) points past it, the waypoint is at 45; keeping the old heading
      // three times out of four made monsters overshoot waypoints and turn back and forth at corners
      const movement = new ServerMovement(mockedSV());
      const actor = createMockEdict(createMockEntity({ flagsValue: flags.FL_ONGROUND }));
      const steps: number[] = [];

      actor.entity.goalentity = { edict: createMockEdict(createMockEntity({ origin: new Vector(0, 500, 0) })) } as unknown as ServerEntity;
      actor.entity.enemy = null;
      actor.entity.ideal_yaw = 90;

      movement.stepDirection = (_ent, yaw) => {
        steps.push(yaw);
        return true;
      };
      movement.newChaseDir = () => {
        throw new Error('newChaseDir should not run when the step toward the target works');
      };

      const originalRandom = Math.random;
      Math.random = () => 0.99; // the roll that sends a targetless chase to newChaseDir
      try {
        assert.equal(movement.moveToGoal(actor, 16, new Vector(100, 100, 0)), true);
      } finally {
        Math.random = originalRandom;
      }

      assert.deepEqual(steps, [45]);
    });

    void test('picks a chase direction toward the target point when the straight step is blocked', () => {
      const movement = new ServerMovement(mockedSV());
      const actor = createMockEdict(createMockEntity({ flagsValue: flags.FL_ONGROUND }));
      const target = new Vector(0, -64, 0);
      const chased: Vector[] = [];

      actor.entity.goalentity = { edict: createMockEdict(createMockEntity({ origin: new Vector(500, 0, 0) })) } as unknown as ServerEntity;
      actor.entity.enemy = null;

      movement.stepDirection = () => false;
      movement.newChaseDir = (_ent, endpos) => {
        chased.push(endpos.copy());
        return false;
      };

      assert.equal(movement.moveToGoal(actor, 24, target), false);
      assert.deepEqual(chased.map((point) => [...point]), [[0, -64, 0]]);
    });

    void test('without a target keeps QuakeC\'s roll: one time in four it picks a chase direction toward the goal entity', () => {
      const movement = new ServerMovement(mockedSV());
      const actor = createMockEdict(createMockEntity({ flagsValue: flags.FL_ONGROUND }));
      const chased: Vector[] = [];

      actor.entity.goalentity = { edict: createMockEdict(createMockEntity({ origin: new Vector(100, 50, 0) })) } as unknown as ServerEntity;
      actor.entity.enemy = null;
      actor.entity.ideal_yaw = 90;

      movement.stepDirection = () => {
        throw new Error('a roll of 0.75 or more skips the step along the current heading');
      };
      movement.newChaseDir = (_ent, endpos) => {
        chased.push(endpos.copy());
        return true;
      };

      const originalRandom = Math.random;
      Math.random = () => 0.75;
      try {
        assert.equal(movement.moveToGoal(actor, 24), true);
      } finally {
        Math.random = originalRandom;
      }

      assert.deepEqual(chased.map((point) => [...point]), [[100, 50, 0]]);
    });

    void test('falls through to newChaseDir and then succeeds via stepDirection plus movestep', () => {
      const movement = new ServerMovement(mockedSV());
      const linkCalls: Array<{ linkedEdict: ServerEdict; touchTriggers: boolean | undefined }> = [];
      const moveCalls: RecordedMove[] = [];
      const stepAngles: number[] = [];
      const actor = createMockEdict(createMockEntity({
        origin: new Vector(0, 0, 0),
        mins: new Vector(-16, -16, -24),
        maxs: new Vector(16, 16, 32),
        angles: new Vector(0, 180, 0),
        flagsValue: flags.FL_ONGROUND,
      }));
      actor.entity.yaw_speed = 360;
      actor.entity.ideal_yaw = 180;
      actor.entity.goalentity = { edict: createMockEdict(createMockEntity({ origin: new Vector(100, 100, 0) })) } as unknown as ServerEntity;
      actor.entity.enemy = null;

      const groundEntity = createMockEntity({ solidType: solid.SOLID_BSP });
      const groundEdict = createMockEdict(groundEntity);

      const originalStepDirection = movement.stepDirection.bind(movement);
      movement.stepDirection = (ent, yaw, dist) => {
        stepAngles.push(yaw);
        return originalStepDirection(ent, yaw, dist);
      };

      const originalRandom = Math.random;
      Math.random = () => 0.0;
      try {
        withMockEngine(defaultMockEngine({
          area: {
            tree: null,
            linkEdict(linkedEdict, touchTriggers) {
              linkCalls.push({ linkedEdict, touchTriggers });
            },
          },
          collision: {
            pointContents() {
              return content.CONTENT_SOLID;
            },
            move(start, mins, maxs, end, type, passedict) {
              moveCalls.push({ start: start.copy(), end: end.copy(), type, passedict });

              if (end[0] < 0) {
                return new CollisionTrace<ServerEdict>(end.copy(), { allsolid: true, startsolid: false, fraction: 0.0, ent: null });
              }

              return new CollisionTrace<ServerEdict>(new Vector(Math.SQRT1_2 * 12, Math.SQRT1_2 * 12, 0), { allsolid: false, startsolid: false, fraction: 0.5, ent: groundEdict });
            },
          },
        }), () => {
          assert.equal(movement.moveToGoal(actor, 12), true);
        });
      } finally {
        Math.random = originalRandom;
      }

      assert.deepEqual(stepAngles, [180, 45]);
      assert.equal(moveCalls.length, 2);
      assertNear(actor.entity.origin[0], Math.SQRT1_2 * 12, 1e-6);
      assertNear(actor.entity.origin[1], Math.SQRT1_2 * 12, 1e-6);
      assert.equal(actor.entity.origin[2], 0);
      assert.equal(actor.entity.ideal_yaw, 45);
      assert.equal(actor.entity.angles[1], 45);
      assert.equal(actor.entity.groundentity, groundEntity);
      assert.deepEqual(linkCalls, [{ linkedEdict: actor, touchTriggers: true }]);
    });
  });

  void describe('moveToGoal between other monsters', () => {
    /** Makes a monster chase a point straight ahead of it (yaw 0). */
    const GOAL = new Vector(1000, 0, 0);
    const giveGoal = (monster: MockEdict): void => {
      monster.entity.goalentity = { edict: createMockEdict(createMockEntity({ origin: GOAL.copy() })) } as unknown as ServerEntity;
      monster.entity.enemy = null;
    };
    /**
     * Lets the monster take its next step.
     * @returns Whether it moved.
     */
    const think = (movement: ServerMovement, monster: MockEdict): boolean => {
      // without a floor a step takes it off the ground, the physics of a map would put it back
      monster.entity.flags |= flags.FL_ONGROUND;
      return movement.moveToGoal(monster, 12, GOAL);
    };
    /**
     * Places four neighbors that leave a monster at the origin no direction.
     * @returns The neighbors: ahead, behind, left and right.
     */
    const surround = (): MockEdict[] => [createMonster(34, 0), createMonster(-34, 0), createMonster(0, 34), createMonster(0, -34)];

    void test('keeps a step around another monster for a few steps, then heads for its goal again', () => {
      const monster = createMonster(0, 0);
      giveGoal(monster);

      // the roll decides: two more steps, and the axis toward the goal before the other one
      withCrowd([monster, createMonster(34, 0)], ({ movement }) => {
        withRoll(0, () => {
          const headings: number[] = [];

          for (let step = 0; step < 4; step++) {
            assert.equal(think(movement, monster), true);
            headings.push(monster.entity.ideal_yaw!);
          }

          // each think of QuakeC's chase would begin with the goal's direction again, 0 or close to it
          assert.equal(headings[1], headings[0]);
          assert.equal(headings[2], headings[0]);
          assert.notEqual(headings[0], 0);
          assert.notEqual(headings[3], headings[0]);
        });
      });
    });

    void test('drops a kept direction as soon as it is blocked', () => {
      const monster = createMonster(0, 0);
      const others = [createMonster(34, 0)];
      giveGoal(monster);

      withCrowd([monster, ...others], ({ movement }) => {
        withRoll(0, () => {
          think(movement, monster);

          const kept = monster.entity.ideal_yaw! * (Math.PI / 180);
          others[0].entity.origin = monster.entity.origin.copy().add(new Vector(Math.cos(kept) * 34, Math.sin(kept) * 34, 0));

          assert.equal(think(movement, monster), true);
          // to the goal again, which is a fraction of a degree off after the step aside
          assertNear(monster.entity.ideal_yaw!, 0, 1);
        });
      });
    });

    void test('boxed in, it only tries its heading for a moment, and walks on at once when that is free', () => {
      const monster = createMonster(0, 0);
      const others = surround();
      giveGoal(monster);

      withCrowd([monster, ...others], ({ movement, server }) => {
        withRoll(0, () => {
          let searches = 0;
          const newChaseDir = movement.newChaseDir.bind(movement);
          movement.newChaseDir = (...args) => {
            searches++;
            return newChaseDir(...args);
          };

          assert.equal(think(movement, monster), false);
          server.time += ServerMovement.PAUSE_MIN / 2;
          assert.equal(think(movement, monster), false);
          assert.equal(searches, 1);
          assert.equal(monster.entity.ideal_yaw, 0, 'it keeps facing its goal');

          server.time += ServerMovement.PAUSE_MIN;
          assert.equal(think(movement, monster), false);
          assert.equal(searches, 2, 'after the pause it looks for a way around again');

          others[0].entity.origin = new Vector(500, 0, 0);
          assert.equal(think(movement, monster), true);
          assert.deepEqual([...monster.entity.origin], [12, 0, 0]);
        });
      });
    });

    void test('what is not a monster blocks as in QuakeC: no pause, no kept direction', () => {
      const monster = createMonster(0, 0);
      const crates = surround();
      giveGoal(monster);

      for (const crate of crates) {
        crate.entity.flags = 0;
      }

      withCrowd([monster, ...crates], ({ movement }) => {
        withRoll(0, () => {
          let searches = 0;
          const newChaseDir = movement.newChaseDir.bind(movement);
          movement.newChaseDir = (...args) => {
            searches++;
            return newChaseDir(...args);
          };

          think(movement, monster);
          think(movement, monster);
          assert.equal(searches, 2);

          crates[2].entity.origin = new Vector(500, 0, 0);
          assert.equal(think(movement, monster), true);
          crates[0].entity.origin = new Vector(500, 0, 0);
          assert.equal(think(movement, monster), true);
          assert.notEqual(monster.entity.ideal_yaw, 90, 'the way to the goal is free again, so it takes that one');
        });
      });
    });

    void test('boxed in, it is linked once per think, so the triggers it stands in are touched', () => {
      const monster = createMonster(0, 0);
      giveGoal(monster);

      withCrowd([monster, ...surround()], ({ movement, links, steps }) => {
        think(movement, monster);

        assert.deepEqual(links, [monster]);
        assert.equal(steps(), 0, 'a direction that ends in another monster needs no trace');
      });
    });
  });

  void describe('ChaseAttempt', () => {
    void test('refuses only steps the traces refuse too', () => {
      // a small generator with a fixed seed: the same 400 crowds every run
      let seed = 1;
      const next = (range: number): number => {
        seed = (seed * 16807) % 2147483647;
        return (seed / 2147483647) * range;
      };
      let refused = 0;
      let missed = 0;

      for (let round = 0; round < 400; round++) {
        const monster = createMonster(0, 0);
        // around it, some a step or more higher or lower, where only one of the two traces starts in them
        const others = Array.from({ length: 4 }, () => createMonster(next(120) - 60, next(120) - 60, next(160) - 80));

        withCrowd([monster, ...others], ({ movement }) => {
          const attempt = new ChaseAttempt(mockedSV());
          attempt.begin(monster, 12);

          for (let yaw = 0; yaw < 360; yaw += 45) {
            const move = new Vector(Math.cos(yaw * (Math.PI / 180)) * 12, Math.sin(yaw * (Math.PI / 180)) * 12, 0);
            const occupied = attempt.isOccupied(move[0], move[1]);
            const free = movement.movestep(monster, move, false);
            monster.entity.origin = new Vector(0, 0, 0);
            monster.entity.flags |= flags.FL_ONGROUND | flags.FL_PARTIALGROUND;

            assert.ok(!(occupied && free), `round ${round}, yaw ${yaw}: refused, but the traces let it through`);
            refused += occupied ? 1 : 0;
            missed += !occupied && !free ? 1 : 0;
          }
        });
      }

      assert.ok(refused > missed, `it spares the traces of most blocked steps (${refused} refused, ${missed} left to the traces)`);
    });

    void test('lets a monster through what the traces let it through: its owner, what it owns, points, triggers', () => {
      const monster = createMonster(0, 0);
      const owner = createMonster(20, 0);
      const missile = createMonster(20, 0);
      const point = createMonster(20, 0);
      const trigger = createMonster(20, 0);
      const is = (edict: MockEdict): NonNullable<MockEdict['entity']['owner']> => ({ equals: (other: unknown) => other === edict }) as unknown as NonNullable<MockEdict['entity']['owner']>;

      monster.entity.owner = is(owner);
      missile.entity.owner = is(monster);
      point.entity.size = new Vector();
      trigger.entity.solid = solid.SOLID_TRIGGER;

      withCrowd([monster, owner, missile, point, trigger], () => {
        const attempt = new ChaseAttempt(mockedSV());
        attempt.begin(monster, 12);
        assert.equal(attempt.isOccupied(12, 0), false);
      });
    });
  });

  void describe('newChaseDir', () => {
    void test('restores old yaw and marks partial ground when every direction fails', () => {
      const movement = new ServerMovement(mockedSV());
      const actor = createMockEdict(createMockEntity({
        origin: new Vector(0, 0, 0),
        flagsValue: flags.FL_ONGROUND,
      }));
      const attemptedDirs: number[] = [];
      const originalRandom = Math.random;

      actor.entity.ideal_yaw = 90;

      movement.stepDirection = (_actor, dir) => {
        attemptedDirs.push(dir);
        return false;
      };
      movement.checkBottom = () => false;

      let randomCall = 0;
      Math.random = () => {
        randomCall += 1;
        return 0.0;
      };
      let moved = true;
      try {
        moved = movement.newChaseDir(actor, new Vector(100, 100, 0), 12);
      } finally {
        Math.random = originalRandom;
      }

      assert.equal(moved, false);
      assert.equal(randomCall, 2);
      assert.equal(actor.entity.ideal_yaw, 90);
      assert.equal((actor.entity.flags & flags.FL_PARTIALGROUND) !== 0, true);
      assert.deepEqual(attemptedDirs, [45, 0, 90, 90, 315, 225, 180, 135, 90, 45, 0, 270]);
    });
  });

  void describe('walkMove', () => {
    void test('returns false when entity is not grounded, flying, or swimming', () => {
      const movement = new ServerMovement(mockedSV());
      const actor = createMockEdict(createMockEntity({ flagsValue: 0 }));

      movement.movestep = () => {
        throw new Error('movestep should not run when walkMove gating fails');
      };

      assert.equal(movement.walkMove(actor, 90, 16), false);
    });
  });

  void describe('changeYaw', () => {
    void test('wraps and clamps using the shortest turn direction', () => {
      const movement = new ServerMovement(mockedSV());
      const actor = createMockEdict(createMockEntity({ angles: new Vector(0, 350, 0) }));
      actor.entity.yaw_speed = 5;
      actor.entity.ideal_yaw = 10;

      assert.equal(movement.changeYaw(actor), 355);

      actor.entity.angles[1] = 10;
      actor.entity.ideal_yaw = 350;

      assert.equal(movement.changeYaw(actor), 5);
    });
  });
});
