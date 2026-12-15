import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { content } from '../../source/shared/Defs.ts';
import Vector from '../../source/shared/Vector.ts';
import type { WorldSurfaceBatch } from '../../source/engine/common/model/BSP.ts';
import { EnvProbePlacement, PROBE_LIST_SIZE, type EnvProbeFace, type EnvProbeWorld } from '../../source/engine/client/renderer/lighting/EnvProbePlacement.ts';
import { assertNear } from '../support/assertions.ts';

/** A room of the test world: a box of open space, drawn with the given styles. */
interface Room {
  readonly mins: readonly [number, number, number];
  readonly maxs: readonly [number, number, number];
  readonly styles?: readonly number[];
}

/**
 * A face of the test world, a square of `size` units around its center in the plane of its normal (one of the axes).
 * @returns The face.
 */
function createFace(center: Vector, normal: Vector, size = 64, styles: readonly number[] = [0, 255, 255, 255]): EnvProbeFace {
  const half = new Vector(size / 2, size / 2, size / 2);

  for (let axis = 0; axis < 3; axis++) {
    if (normal[axis] !== 0) {
      half[axis] = 0;
    }
  }

  return { center, normal, styles, mins: center.copy().subtract(half), maxs: center.copy().add(half) };
}

/**
 * A world of boxes of open space in solid rock. Leaf 0 is the rock, leaf `n + 1` the room `n`. A leaf sees itself and the
 * pairs of `sees`, both ways.
 * @param rooms The rooms.
 * @param sees Pairs of rooms that see each other.
 * @returns The world.
 */
function createWorld(rooms: readonly Room[], sees: readonly (readonly [number, number])[] = []): EnvProbeWorld {
  const roomAt = (point: Vector): number => rooms.findIndex((room) => [0, 1, 2].every((axis) => point[axis] > room.mins[axis] && point[axis] < room.maxs[axis]));
  const leafOfPoint = (point: Vector): number => roomAt(point) + 1;
  // the floor of each room, one object per face, as the real world hands out
  const floors = rooms.map((room): EnvProbeFace => ({
    center: new Vector((room.mins[0] + room.maxs[0]) / 2, (room.mins[1] + room.maxs[1]) / 2, room.mins[2]),
    normal: new Vector(0, 0, 1),
    styles: room.styles ?? [0, 255, 255, 255],
    mins: new Vector(room.mins[0], room.mins[1], room.mins[2]),
    maxs: new Vector(room.maxs[0], room.maxs[1], room.mins[2]),
  }));
  const faceOf = (leaf: number): EnvProbeFace[] => (leaf === 0 ? [] : [floors[leaf - 1]]);

  return {
    mins: new Vector(Math.min(...rooms.map((room) => room.mins[0])), Math.min(...rooms.map((room) => room.mins[1])), Math.min(...rooms.map((room) => room.mins[2]))),
    maxs: new Vector(Math.max(...rooms.map((room) => room.maxs[0])), Math.max(...rooms.map((room) => room.maxs[1])), Math.max(...rooms.map((room) => room.maxs[2]))),
    leafCount: rooms.length + 1,
    pointContents: (point) => (roomAt(point) >= 0 ? content.CONTENT_EMPTY : content.CONTENT_SOLID),
    leafOfPoint,
    leafContents: (leaf) => (leaf === 0 ? content.CONTENT_SOLID : content.CONTENT_EMPTY),
    leafBounds: (leaf) => [...rooms[leaf - 1].mins, ...rooms[leaf - 1].maxs],
    leafFaces: faceOf,
    // the rock and every room the box overlaps; the real world walks its tree
    leafsInBox: (mins, maxs) => [0, ...rooms.flatMap((room, index) => ([0, 1, 2].every((axis) => mins[axis] < room.maxs[axis] && maxs[axis] > room.mins[axis]) ? [index + 1] : []))],
    traceFraction: (start, end) => {
      const point = new Vector();
      const at = (fraction: number): boolean => {
        for (let axis = 0; axis < 3; axis++) {
          point[axis] = start[axis] + (end[axis] - start[axis]) * fraction;
        }

        return roomAt(point) >= 0;
      };
      const length = start.distanceTo(end);
      const steps = Math.max(1, Math.ceil(length));

      for (let step = 1; step <= steps; step++) {
        if (!at(step / steps)) {
          // like the real trace: the wall to a tenth of a unit, then stopping DIST_EPSILON short of it
          let free = (step - 1) / steps;
          let blocked = step / steps;

          for (let round = 0; round < 24; round++) {
            const middle = (free + blocked) / 2;

            if (at(middle)) {
              free = middle;
            } else {
              blocked = middle;
            }
          }

          return Math.max(0, free - 0.03125 / length);
        }
      }

      return 1;
    },
    isRevealed: (fromLeaf, leaf) => fromLeaf === leaf || sees.some(([a, b]) => (a + 1 === fromLeaf && b + 1 === leaf) || (b + 1 === fromLeaf && a + 1 === leaf)),
  };
}

const BIG_ROOM: Room = { mins: [0, 0, 0], maxs: [512, 512, 256] };

void describe('EnvProbePlacement.FromEntities', () => {
  void test('takes the origins of env_cubemap entities only, in lump order', () => {
    const sites = EnvProbePlacement.FromEntities([
      { classname: 'worldspawn' },
      { classname: 'env_cubemap', origin: '10 20 30' },
      { classname: 'light', origin: '1 2 3' },
      { classname: 'env_cubemap', origin: '-5 0 7.5', size: '128' },
    ]);

    assert.deepEqual(sites.map((site) => [...site.origin]), [[10, 20, 30], [-5, 0, 7.5]]);
    assert.ok(sites.every((site) => site.fromEntity));
  });

  void test('skips an env_cubemap without a usable origin', () => {
    const sites = EnvProbePlacement.FromEntities([
      { classname: 'env_cubemap' },
      { classname: 'env_cubemap', origin: '1 2' },
      { classname: 'env_cubemap', origin: 'a b c' },
    ]);

    assert.equal(sites.length, 0);
  });
});

void describe('EnvProbePlacement.Automatic', () => {
  void test('keeps grid points in the open and 24 units from the walls', () => {
    // Grid step 100 offset by 50: x and y land on 50..450. The room is 256 high: z = 50 is 50 above the floor, z = 150 is 106 below the ceiling.
    const world = createWorld([{ mins: [0, 0, 0], maxs: [512, 512, 100] }]);
    const sites = EnvProbePlacement.Automatic(world, 100, 100);

    assert.ok(sites.length > 0);

    for (const site of sites) {
      assert.ok(site.origin[2] === 50, `z ${site.origin[2]}`);
      assert.ok(!site.fromEntity);
    }
  });

  void test('drops grid points too close to a wall', () => {
    // 40 units wide: the only point of the grid is 20 from each wall.
    const world = createWorld([{ mins: [0, 0, 0], maxs: [40, 400, 400] }, { mins: [100, 0, 0], maxs: [600, 400, 400] }], [[0, 1]]);
    const sites = EnvProbePlacement.Automatic(world, 40, 100);

    assert.ok(sites.length > 0);
    assert.ok(sites.every((site) => site.origin[0] > 100), 'a point 20 units from the wall was kept');
  });

  void test('widens the grid and stays under the cap, the same way every time', () => {
    const world = createWorld([{ mins: [0, 0, 0], maxs: [2048, 2048, 512] }]);
    const first = EnvProbePlacement.Automatic(world, 128, 10);
    const second = EnvProbePlacement.Automatic(world, 128, 10);

    assert.ok(first.length > 0 && first.length <= 10, `${first.length} probes`);
    assert.deepEqual(first.map((site) => [...site.origin]), second.map((site) => [...site.origin]));
  });

  void test('gives a room no grid point reached a probe of its own, unless a probe sees into it along a clear line', () => {
    const world = createWorld(
      [
        BIG_ROOM,
        { mins: [1000, 0, 0], maxs: [1100, 100, 100] }, // too small for any grid point and walled off: needs a coverage probe
        { mins: [500, 0, 0], maxs: [700, 100, 100] }, // opens into the big room, which sees it along a clear line
      ],
      [[0, 1], [0, 2]],
    );
    const sites = EnvProbePlacement.Automatic(world, 256, 20);
    const leafs = sites.map((site) => world.leafOfPoint(site.origin));

    assert.ok(leafs.includes(2), 'the walled-off room has no probe');
    assert.ok(!leafs.includes(3), 'the room the big room sees into got its own probe');
  });

  // The PVS is generous: a room next to another one is in its PVS through a door or a window, and a probe of that room
  // would put its walls, or the outside, into the reflections of this one (found on hw_doom).
  void test('does not take a probe for a room that is in the PVS but walled off from it', () => {
    const world = createWorld([BIG_ROOM, { mins: [1000, 0, 0], maxs: [1100, 100, 100] }], [[0, 1]]);
    const leafs = EnvProbePlacement.Automatic(world, 256, 20).map((site) => world.leafOfPoint(site.origin));

    assert.ok(leafs.includes(2));
  });

  void test('puts no probe in a gap that is too narrow to be a room, and moves a coverage probe to the middle of its room', () => {
    const slot = { mins: [1000, 0, 0], maxs: [1030, 400, 400] } as const;
    const hall = { mins: [2000, 0, 0], maxs: [2200, 200, 100] } as const;
    const world = createWorld([BIG_ROOM, slot, hall]);
    const sites = EnvProbePlacement.Automatic(world, 256, 20);
    const leafs = sites.map((site) => world.leafOfPoint(site.origin));

    assert.ok(!leafs.includes(2), 'a 30 unit slot got a probe');

    const hallSite = sites.find((site) => world.leafOfPoint(site.origin) === 3)!;

    assert.ok(hallSite !== undefined);
    assert.ok(Math.abs(hallSite.origin[0] - 2100) < 2 && Math.abs(hallSite.origin[1] - 100) < 2 && Math.abs(hallSite.origin[2] - 50) < 2, `the probe is at ${hallSite.origin}`);
  });

  void test('makes no probe when none is allowed', () => {
    assert.equal(EnvProbePlacement.Automatic(createWorld([BIG_ROOM]), 128, 0).length, 0);
  });
});

void describe('EnvProbePlacement.ProjectionBox', () => {
  void test('spans the room around the probe and holds the surfaces the traces hit, which the traces stop just short of', () => {
    const world = createWorld([BIG_ROOM]);
    const box = EnvProbePlacement.ProjectionBox(world, new Vector(100, 200, 50), 4096);

    // the room's six surfaces: a point on each is inside the box (a fragment on the floor gets the correction)
    for (const point of [new Vector(100, 200, 0), new Vector(100, 200, 256), new Vector(0, 200, 50), new Vector(512, 200, 50), new Vector(100, 0, 50), new Vector(100, 512, 50)]) {
      for (let axis = 0; axis < 3; axis++) {
        assert.ok(point[axis] >= box.mins[axis] && point[axis] <= box.maxs[axis], `${[...point]} outside the box on axis ${axis}`);
      }
    }

    [...box.mins].forEach((value) => { assert.ok(value >= -2 && value < 0, `min ${value}`); });
    [512, 512, 256].forEach((expected, axis) => { assert.ok(box.maxs[axis] > expected && box.maxs[axis] <= expected + 2, `max ${box.maxs[axis]}`); });
  });

  void test('is not pulled in by rays that hit the floor before the wall', () => {
    // a wide, low room: every diagonal ray from the probe reaches the floor or the ceiling long before the walls
    const world = createWorld([{ mins: [0, 0, 0], maxs: [2000, 2000, 64] }]);
    const box = EnvProbePlacement.ProjectionBox(world, new Vector(1000, 1000, 32), 4096);

    assert.ok(box.maxs[0] >= 2000 && box.mins[0] <= 0, `x ${box.mins[0]} to ${box.maxs[0]}`);
    assert.ok(box.maxs[1] >= 2000 && box.mins[1] <= 0, `y ${box.mins[1]} to ${box.maxs[1]}`);
  });

  void test('is not shrunk to a pillar in front of the probe', () => {
    // the pillar stands on the +X axis, 40 units from the probe; the rays beside it pass
    const world = createWorld([
      { mins: [0, 0, 0], maxs: [512, 512, 256] },
    ]);
    const open = world.traceFraction.bind(world);
    const pillared: EnvProbeWorld = {
      ...world,
      traceFraction: (start, end) => (end[1] === start[1] && end[2] === start[2] && end[0] > start[0] ? Math.min(open(start, end), 40 / (end[0] - start[0])) : open(start, end)),
    };
    const box = EnvProbePlacement.ProjectionBox(pillared, new Vector(100, 256, 128), 4096);

    // the rays beside the pillar reach the side walls, 256 away: far beyond the pillar, short of the end wall
    assert.ok(box.maxs[0] > 300, `maxs[0] ${box.maxs[0]}`);
  });

  void test('stops at the reach where there is no wall', () => {
    const world = createWorld([{ mins: [0, 0, 0], maxs: [100000, 512, 256] }]);
    const box = EnvProbePlacement.ProjectionBox(world, new Vector(100, 200, 50), 1000);

    assert.ok(box.maxs[0] > 1099 && box.maxs[0] <= 1102, `maxs[0] ${box.maxs[0]}`);
  });
});

void describe('EnvProbePlacement.GrowBoxes', () => {
  const ROOM_A: Room = { mins: [0, 0, 0], maxs: [200, 200, 100] };
  /** An alcove off the room, opening to it along x. */
  const ALCOVE: Room = { mins: [190, 50, 0], maxs: [400, 150, 100] };

  void test('stretches the box to a leaf the probe serves with a clear line', () => {
    const world = createWorld([{ mins: [0, 0, 0], maxs: [400, 200, 100] }, ROOM_A]);
    const origin = new Vector(100, 100, 50);
    const small = { mins: new Vector(0, 0, 0), maxs: new Vector(200, 200, 100) };
    const [grown] = EnvProbePlacement.GrowBoxes(world, [{ origin, leaf: 1 }], [small], Int16Array.from([-1, 0, 0]));

    assert.ok(grown.maxs[0] >= 200 && grown.maxs[0] <= 400, `maxs[0] ${grown.maxs[0]}`);
    assert.ok(grown.mins[0] <= 0 && grown.mins[2] <= 0, 'it never shrinks');
    assert.equal(small.maxs[0], 200, 'the box that was handed in is left alone');
  });

  void test('does not stretch to a leaf behind a wall, nor to one that another probe serves', () => {
    const world = createWorld([ROOM_A, { mins: [300, 0, 0], maxs: [500, 200, 100] }]);
    const origin = new Vector(100, 100, 50);
    const small = { mins: new Vector(0, 0, 0), maxs: new Vector(200, 200, 100) };
    const behindWall = EnvProbePlacement.GrowBoxes(world, [{ origin, leaf: 1 }], [small], Int16Array.from([-1, 0, 0]));

    assert.equal(behindWall[0].maxs[0], 200, 'the second room is behind rock');

    const other = EnvProbePlacement.GrowBoxes(createWorld([{ mins: [0, 0, 0], maxs: [400, 200, 100] }, ROOM_A]), [{ origin, leaf: 1 }, { origin: new Vector(300, 100, 50), leaf: 1 }], [small, small], Int16Array.from([-1, 1, 1]));

    assert.equal(other[0].maxs[0], 200, 'the leaf takes the second probe');
    assert.ok(other[1].maxs[0] >= 200);
  });

  void test('reaches an alcove the six-axis box missed', () => {
    const world = createWorld([ROOM_A, ALCOVE], [[0, 1]]);
    const origin = new Vector(100, 100, 50);
    const [grown] = EnvProbePlacement.GrowBoxes(world, [{ origin, leaf: 1 }], [{ mins: new Vector(0, 0, 0), maxs: new Vector(200, 200, 100) }], Int16Array.from([-1, 0, 0]));

    assert.ok(grown.maxs[0] >= 295, `maxs[0] ${grown.maxs[0]}`);
  });
});

void describe('EnvProbePlacement.RepresentativePoint', () => {
  void test('is null for the rock', () => {
    assert.equal(EnvProbePlacement.RepresentativePoint(createWorld([BIG_ROOM]), 0), null);
  });

  void test('is the center of the bounds when that is inside the leaf', () => {
    const point = EnvProbePlacement.RepresentativePoint(createWorld([BIG_ROOM]), 1)!;

    assert.deepEqual([...point], [256, 256, 128]);
  });

  void test('moves into the leaf along its faces when the center of the bounds is not in it', () => {
    const world = createWorld([BIG_ROOM]);
    const bent: EnvProbeWorld = {
      ...world,
      // The bounds claim a leaf that is only partly the room: their center lies in rock.
      leafBounds: () => [-1000, 0, 0, 512, 512, 256],
    };
    const point = EnvProbePlacement.RepresentativePoint(bent, 1)!;

    assert.equal(world.leafOfPoint(point), 1);
    assert.equal(point[2], 4);
  });
});

void describe('EnvProbePlacement.AssignLeafs', () => {
  // Two tall rooms side by side behind a wall that nothing sees through.
  const west: Room = { mins: [0, 0, 0], maxs: [512, 2048, 256] };
  const east: Room = { mins: [544, 0, 0], maxs: [1056, 2048, 256] };

  void test('prefers a probe the leaf sees over a nearer one behind a wall', () => {
    const world = createWorld([west, east]);
    const probes = [
      { origin: new Vector(500, 1024, 128), leaf: 1 }, // 300 units from the east room's center, through the wall
      { origin: new Vector(800, 20, 128), leaf: 2 }, // 1000 units, in the room
    ];
    const assignment = EnvProbePlacement.AssignLeafs(world, probes);

    assert.equal(assignment[2], 1);
    assert.equal(assignment[1], 0);
    assert.equal(assignment[0], -1, 'the rock took a probe');
  });

  // The PVS of two rooms that look into each other through a window holds both: the nearer probe is behind the wall.
  void test('takes a probe with a clear line over a nearer one that is only in the PVS', () => {
    const world = createWorld([west, east], [[0, 1]]);
    const probes = [
      { origin: new Vector(500, 1024, 128), leaf: 1 }, // 300 units from the east room's center, in the PVS, behind the wall
      { origin: new Vector(800, 20, 128), leaf: 2 }, // 1000 units, in the room
    ];

    assert.equal(EnvProbePlacement.AssignLeafs(world, probes)[2], 1);
  });

  void test('falls back to the nearest probe when none sees the leaf', () => {
    const closed: Room = { mins: [2000, 0, 0], maxs: [2512, 512, 256] };
    const world = createWorld([west, east, closed]);
    const probes = [
      { origin: new Vector(800, 1024, 128), leaf: 2 },
      { origin: new Vector(100, 1024, 128), leaf: 1 },
    ];

    assert.equal(EnvProbePlacement.AssignLeafs(world, probes)[3], 0);
  });

  void test('still gives a leaf without faces a probe, but not the rock or the sky, and survives bounds that are not finite', () => {
    const world = createWorld([west, east]);
    const bare: EnvProbeWorld = {
      ...world,
      leafBounds: (leaf) => (leaf === 1 ? [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity] : world.leafBounds(leaf)),
      leafFaces: (leaf) => (leaf === 2 || leaf === 1 ? [] : world.leafFaces(leaf)),
      leafContents: (leaf) => (leaf === 0 ? content.CONTENT_SKY : content.CONTENT_SLIME),
    };
    const assignment = EnvProbePlacement.AssignLeafs(bare, [{ origin: new Vector(100, 1024, 128), leaf: 1 }]);

    assert.equal(assignment[0], -1, 'the sky took a probe');
    assert.equal(assignment[2], 0);
    assert.equal(assignment[1], -1, 'a leaf with nothing to place a point in took a probe');
  });

  void test('leaves every leaf without a probe when there are none', () => {
    assert.ok(EnvProbePlacement.AssignLeafs(createWorld([west]), []).every((probe) => probe === -1));
  });
});

void describe('EnvProbePlacement.InfluenceWeight', () => {
  const box = { mins: new Vector(0, 0, 0), maxs: new Vector(512, 512, 256) };

  // the box's sides are the room's walls: a margin inside them would leave walls and floors without the probe
  void test('weighs the probe fully inside its box and on its sides', () => {
    assert.equal(EnvProbePlacement.InfluenceWeight(box, 64, new Vector(256, 256, 128)), 1);
    assert.equal(EnvProbePlacement.InfluenceWeight(box, 64, new Vector(256, 256, 0)), 1);
    assert.equal(EnvProbePlacement.InfluenceWeight(box, 64, new Vector(512, 0, 256)), 1);
  });

  void test('falls smoothly to 0 over the margin outside the box, the product over the axes', () => {
    assertNear(EnvProbePlacement.InfluenceWeight(box, 64, new Vector(544, 256, 128)), 0.5);
    assertNear(EnvProbePlacement.InfluenceWeight(box, 64, new Vector(544, 256, -32)), 0.25);
    assertNear(EnvProbePlacement.InfluenceWeight(box, 64, new Vector(256, -16, 128)), 1 - 0.15625, 1e-9);
    assert.equal(EnvProbePlacement.InfluenceWeight(box, 64, new Vector(576, 256, 128)), 0);
  });

  void test('ends at the box without a margin', () => {
    assert.equal(EnvProbePlacement.InfluenceWeight(box, 0, new Vector(512, 256, 128)), 1);
    assert.equal(EnvProbePlacement.InfluenceWeight(box, 0, new Vector(513, 256, 128)), 0);
  });
});

void describe('EnvProbePlacement.InfluenceLists', () => {
  /** @returns The list of a leaf, without the unused entries. */
  const listOf = (lists: Int16Array, leaf: number): number[] => [...lists.subarray(leaf * PROBE_LIST_SIZE, (leaf + 1) * PROBE_LIST_SIZE)].filter((probe) => probe >= 0);

  // Two rooms 32 units apart that see each other through a window: the margin reaches through the wall.
  const west: Room = { mins: [0, 0, 0], maxs: [512, 512, 256] };
  const east: Room = { mins: [544, 0, 0], maxs: [1056, 512, 256] };
  const westBox = { mins: new Vector(-1, -1, -1), maxs: new Vector(513, 513, 257) };
  const eastBox = { mins: new Vector(543, -1, -1), maxs: new Vector(1057, 513, 257) };

  void test('keeps a probe whose influence reaches through a wall out of the room behind it', () => {
    const world = createWorld([west, east], [[0, 1]]);
    const probes = [{ origin: new Vector(256, 256, 128), leaf: 1 }, { origin: new Vector(800, 256, 128), leaf: 2 }];
    const { leafLists, overflows } = EnvProbePlacement.InfluenceLists(world, probes, [westBox, eastBox], 64);

    assert.deepEqual(listOf(leafLists, 1), [0]);
    assert.deepEqual(listOf(leafLists, 2), [1]);
    assert.deepEqual(listOf(leafLists, 0), [], 'the rock took a probe');
    assert.deepEqual(overflows, []);
  });

  void test('lists a probe whose influence reaches into an open room next to it', () => {
    // the same rooms with nothing between them: the west probe's margin reaches 31 units into the east room
    const world = createWorld([west, east], [[0, 1]]);
    const open: EnvProbeWorld = { ...world, traceFraction: () => 1 };
    const probes = [{ origin: new Vector(256, 256, 128), leaf: 1 }, { origin: new Vector(800, 256, 128), leaf: 2 }];
    const { leafLists } = EnvProbePlacement.InfluenceLists(open, probes, [westBox, eastBox], 64);

    assert.deepEqual(listOf(leafLists, 2), [0, 1]);
    // without the margin the west box ends at 513, short of the east room
    assert.deepEqual(listOf(EnvProbePlacement.InfluenceLists(open, probes, [westBox, eastBox], 0).leafLists, 2), [1]);
  });

  void test('sorts a list smallest box first, then by index', () => {
    const world = createWorld([west]);
    const probes = [0, 1, 2, 3].map(() => ({ origin: new Vector(256, 256, 128), leaf: 1 }));
    // none of them holds the whole room, so all count somewhere in it
    const boxes = [300, 100, 200, 100].map((size) => ({ mins: new Vector(256 - size, 0, 0), maxs: new Vector(256 + size, 400, 256) }));
    const { leafLists } = EnvProbePlacement.InfluenceLists(world, probes, boxes, 64);

    assert.deepEqual(listOf(leafLists, 1), [1, 3, 2, 0]);
  });

  // In a hall the grid's probes share one box: the first takes all the weight, the others would only fill the list.
  void test('ends a list at the first probe whose box holds the whole leaf', () => {
    const world = createWorld([west]);
    const probes = [0, 1, 2].map(() => ({ origin: new Vector(256, 256, 128), leaf: 1 }));
    const small = { mins: new Vector(200, 200, 0), maxs: new Vector(300, 300, 256) };
    const { leafLists } = EnvProbePlacement.InfluenceLists(world, probes, [westBox, small, westBox], 64);

    assert.deepEqual(listOf(leafLists, 1), [1, 0]);
  });

  // a leaf lists a face whole, and the part of it beyond the leaf weighs the probes outside the box
  void test('does not end a list at a box that holds the leaf but not a face of it that reaches past the leaf', () => {
    const base = createWorld([west]);
    const wide = createFace(new Vector(500, 256, 0), new Vector(0, 0, 1), 128);
    const world: EnvProbeWorld = { ...base, leafFaces: (leaf) => (leaf === 1 ? [wide] : []) };
    const probes = [0, 1].map(() => ({ origin: new Vector(256, 256, 128), leaf: 1 }));
    const hall = { mins: new Vector(-1, -1, -1), maxs: new Vector(700, 513, 257) };
    const { leafLists } = EnvProbePlacement.InfluenceLists(world, probes, [westBox, hall], 64);

    assert.deepEqual(listOf(leafLists, 1), [0, 1]);
  });

  void test('keeps the smallest boxes of a leaf with too many candidates and counts it', () => {
    const world = createWorld([west]);
    const count = PROBE_LIST_SIZE + 2;
    const probes = Array.from({ length: count }, () => ({ origin: new Vector(256, 256, 128), leaf: 1 }));
    // probe n's box grows with n, but the last two are the smallest
    const boxes = probes.map((_, index) => {
      const size = index >= PROBE_LIST_SIZE ? index - PROBE_LIST_SIZE + 1 : index + 10;

      return { mins: new Vector(256 - size, 256 - size, 0), maxs: new Vector(256 + size, 256 + size, 256) };
    });
    const { leafLists, overflows } = EnvProbePlacement.InfluenceLists(world, probes, boxes, 64);

    assert.deepEqual(listOf(leafLists, 1), [8, 9, 0, 1, 2, 3, 4, 5]);
    assert.deepEqual(overflows, [1]);
  });

  // The bug the lists replace: a face listed by two leafs is drawn from whichever the walk reaches first. When one of
  // them does not list a probe that reaches the face, the face changes its reflection with the camera.
  void describe('a face listed by two leafs', () => {
    const hall: Room = { mins: [0, 0, 0], maxs: [2048, 512, 256] };
    const shared = createFace(new Vector(1024, 256, 0), new Vector(0, 0, 1));
    const own = [createFace(new Vector(512, 256, 0), new Vector(0, 0, 1)), createFace(new Vector(1536, 256, 0), new Vector(0, 0, 1))];
    /** @returns The hall cut in two leafs at x = 1024 that see each other; both list the face on the cut. */
    const split = (traceFraction: EnvProbeWorld['traceFraction']): EnvProbeWorld => {
      const base = createWorld([hall]);

      return {
        ...base,
        leafCount: 3,
        leafOfPoint: (point) => (base.pointContents(point) === content.CONTENT_SOLID ? 0 : point[0] < 1024 ? 1 : 2),
        leafBounds: (leaf) => (leaf === 1 ? [0, 0, 0, 1024, 512, 256] : [1024, 0, 0, 2048, 512, 256]),
        leafFaces: (leaf) => (leaf === 0 ? [] : [own[leaf - 1], shared]),
        leafsInBox: (mins, maxs) => [0, ...[1, 2].filter((leaf) => (leaf === 1 ? mins[0] < 1024 : maxs[0] > 1024))],
        isRevealed: () => true,
        traceFraction,
      };
    };
    const probes = [{ origin: new Vector(256, 256, 128), leaf: 1 }, { origin: new Vector(1792, 256, 128), leaf: 2 }];

    void test('gives both leafs every probe that reaches the face, though one of them cannot see it', () => {
      // Each box reaches over the cut onto the shared face (x 992 to 1056). The east leaf's points have no line to the
      // west probe; the east box does not reach the west leaf's bounds at all.
      const world = split((start, end) => (end[0] === 256 && start[0] > 1024 ? 0.5 : 1));
      const boxes = [{ mins: new Vector(0, 0, 0), maxs: new Vector(1100, 512, 256) }, { mins: new Vector(1050, 0, 0), maxs: new Vector(2048, 512, 256) }];
      const { leafLists } = EnvProbePlacement.InfluenceLists(world, probes, boxes, 0);

      assert.deepEqual(listOf(leafLists, 1), [1, 0]);
      assert.deepEqual(listOf(leafLists, 2), [1, 0]);
    });

    void test('does not hand over a probe that does not reach the shared face', () => {
      // the west box reaches over the cut beside the shared face (y 224 to 288), not onto it; the east leaf's points
      // have no line to the west probe
      const world = split((start, end) => (end[0] === 256 && start[0] > 1024 ? 0.5 : 1));
      const boxes = [{ mins: new Vector(0, 0, 0), maxs: new Vector(1100, 200, 256) }, { mins: new Vector(1100, 0, 0), maxs: new Vector(2048, 512, 256) }];
      const { leafLists } = EnvProbePlacement.InfluenceLists(world, probes, boxes, 0);

      assert.deepEqual(listOf(leafLists, 1), [0]);
      assert.deepEqual(listOf(leafLists, 2), [1]);
    });
  });
});

void describe('EnvProbePlacement.BatchLists', () => {
  void test('gives a batch the probes of every leaf that lists it once, smallest box first', () => {
    const batch = { texture: 1 } as unknown as WorldSurfaceBatch;
    const leafLists = new Int16Array(3 * PROBE_LIST_SIZE).fill(-1);
    const boxes = [10, 30, 20].map((size) => ({ mins: new Vector(0, 0, 0), maxs: new Vector(size, size, size) }));

    leafLists.set([1, 0], PROBE_LIST_SIZE);
    leafLists.set([2, 1], 2 * PROBE_LIST_SIZE);

    const lists = EnvProbePlacement.BatchLists([[], [batch], [batch]], leafLists, boxes);

    assert.deepEqual([...lists.get(batch)!], [0, 2, 1, -1, -1, -1, -1, -1]);
  });
});

void describe('EnvProbePlacement.MergeLists', () => {
  /** Probe i's box grows with i, but for the order given: the rank of each probe. */
  const rank = Int32Array.from([5, 9, 0, 3, 7, 1, 8, 2, 6, 4]);

  void test('keeps the eight smallest boxes of more, whichever leaf lists them and in which order', () => {
    // the four smallest come last; a list that kept the first eight, or dropped the smallest when full, fails here
    const leafLists = new Int16Array(2 * PROBE_LIST_SIZE).fill(-1);
    const out = new Int16Array(PROBE_LIST_SIZE);

    leafLists.set([1, 6, 4, 8, 0, 9], 0);
    leafLists.set([3, 7, 2, 5], PROBE_LIST_SIZE);

    EnvProbePlacement.MergeLists([0, 1], leafLists, rank, out);

    assert.deepEqual([...out], [2, 5, 7, 3, 9, 0, 8, 4]);
  });

  void test('lists a probe two leafs share once, and skips leafs the lists do not have', () => {
    const leafLists = new Int16Array(2 * PROBE_LIST_SIZE).fill(-1);
    const out = new Int16Array(PROBE_LIST_SIZE).fill(4);

    leafLists.set([3, 0], 0);
    leafLists.set([0, 3], PROBE_LIST_SIZE);

    EnvProbePlacement.MergeLists([1, 7, -1, 0], leafLists, rank, out);

    assert.deepEqual([...out], [3, 0, -1, -1, -1, -1, -1, -1]);
  });
});

void describe('EnvProbePlacement.StyleMask', () => {
  void test('has the styles of the leafs the probe sees and not those of a sealed room', () => {
    const world = createWorld(
      [
        { ...BIG_ROOM, styles: [0, 255, 255, 255] },
        { mins: [600, 0, 0], maxs: [1000, 512, 256], styles: [5, 40, 255, 255] },
        { mins: [2000, 0, 0], maxs: [2512, 512, 256], styles: [7, 255, 255, 255] },
      ],
      [[0, 1]],
    );
    const mask = EnvProbePlacement.StyleMask(world, 1);
    const has = (style: number): boolean => (mask[style >> 5] & (1 << (style & 31))) !== 0;

    assert.ok(has(0) && has(5) && has(40));
    assert.ok(!has(7), 'a style of a sealed room');
    assert.ok(!has(1), 'a style nobody uses');
    assert.equal(mask.length, 2);
  });

  void test('ignores the "no style" marker 255 and styles beyond the 64 the client has', () => {
    const world = createWorld([{ ...BIG_ROOM, styles: [255, 64, 200, 255] }]);

    assert.ok(EnvProbePlacement.StyleMask(world, 1).every((word) => word === 0));
  });

  void test('puts style 33 in the second word', () => {
    const world = createWorld([{ ...BIG_ROOM, styles: [33, 255, 255, 255] }]);
    const mask = EnvProbePlacement.StyleMask(world, 1);

    assert.deepEqual([...mask], [0, 2]);
  });
});

void describe('EnvProbePlacement.AssignBatches', () => {
  void test('gives a batch listed by two leafs the probe of the lower one', () => {
    const shared = { texture: 1 } as unknown as WorldSurfaceBatch;
    const only = { texture: 2 } as unknown as WorldSurfaceBatch;
    const batches = EnvProbePlacement.AssignBatches([[], [shared], [shared, only]], Int16Array.from([-1, 4, 9]));

    assert.equal(batches.get(shared), 4);
    assert.equal(batches.get(only), 9);
  });
});
