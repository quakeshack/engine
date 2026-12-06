import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { content } from '../../source/shared/Defs.ts';
import Vector from '../../source/shared/Vector.ts';
import type { WorldSurfaceBatch } from '../../source/engine/common/model/BSP.ts';
import { EnvProbePlacement, type EnvProbeFace, type EnvProbeWorld } from '../../source/engine/client/renderer/lighting/EnvProbePlacement.ts';

/** A room of the test world: a box of open space, drawn with the given styles. */
interface Room {
  readonly mins: readonly [number, number, number];
  readonly maxs: readonly [number, number, number];
  readonly styles?: readonly number[];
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
  const faceOf = (leaf: number): EnvProbeFace[] => {
    const room = rooms[leaf - 1];

    return room === undefined ? [] : [{
      center: new Vector((room.mins[0] + room.maxs[0]) / 2, (room.mins[1] + room.maxs[1]) / 2, room.mins[2]),
      normal: new Vector(0, 0, 1),
      styles: room.styles ?? [0, 255, 255, 255],
    }];
  };

  return {
    mins: new Vector(Math.min(...rooms.map((room) => room.mins[0])), Math.min(...rooms.map((room) => room.mins[1])), Math.min(...rooms.map((room) => room.mins[2]))),
    maxs: new Vector(Math.max(...rooms.map((room) => room.maxs[0])), Math.max(...rooms.map((room) => room.maxs[1])), Math.max(...rooms.map((room) => room.maxs[2]))),
    leafCount: rooms.length + 1,
    pointContents: (point) => (roomAt(point) >= 0 ? content.CONTENT_EMPTY : content.CONTENT_SOLID),
    leafOfPoint,
    leafContents: (leaf) => (leaf === 0 ? content.CONTENT_SOLID : content.CONTENT_EMPTY),
    leafBounds: (leaf) => [...rooms[leaf - 1].mins, ...rooms[leaf - 1].maxs],
    leafFaces: faceOf,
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
    const assignment = EnvProbePlacement.AssignLeafs(world, probes).primary;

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

    assert.equal(EnvProbePlacement.AssignLeafs(world, probes).primary[2], 1);
  });

  void test('falls back to the nearest probe when none sees the leaf', () => {
    const closed: Room = { mins: [2000, 0, 0], maxs: [2512, 512, 256] };
    const world = createWorld([west, east, closed]);
    const probes = [
      { origin: new Vector(800, 1024, 128), leaf: 2 },
      { origin: new Vector(100, 1024, 128), leaf: 1 },
    ];

    assert.equal(EnvProbePlacement.AssignLeafs(world, probes).primary[3], 0);
  });

  void test('still gives a leaf without faces a probe, but not the rock or the sky, and survives bounds that are not finite', () => {
    const world = createWorld([west, east]);
    const bare: EnvProbeWorld = {
      ...world,
      leafBounds: (leaf) => (leaf === 1 ? [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity] : world.leafBounds(leaf)),
      leafFaces: (leaf) => (leaf === 2 || leaf === 1 ? [] : world.leafFaces(leaf)),
      leafContents: (leaf) => (leaf === 0 ? content.CONTENT_SKY : content.CONTENT_SLIME),
    };
    const assignment = EnvProbePlacement.AssignLeafs(bare, [{ origin: new Vector(100, 1024, 128), leaf: 1 }]).primary;

    assert.equal(assignment[0], -1, 'the sky took a probe');
    assert.equal(assignment[2], 0);
    assert.equal(assignment[1], -1, 'a leaf with nothing to place a point in took a probe');
  });

  void test('leaves every leaf without a probe when there are none', () => {
    const pairs = EnvProbePlacement.AssignLeafs(createWorld([west]), []);

    assert.ok(pairs.primary.every((probe) => probe === -1));
    assert.ok(pairs.secondary.every((probe) => probe === -1));
  });

  // One long room with a probe at each end; the middle of the room is where the blend happens.
  const hall: Room = { mins: [0, 0, 0], maxs: [2048, 512, 256] };

  void test('gives a leaf in one room the nearer probe as primary and the other as secondary', () => {
    const world = createWorld([hall]);
    const probes = [
      { origin: new Vector(256, 256, 128), leaf: 1 },
      { origin: new Vector(1792, 256, 128), leaf: 1 },
    ];
    const pairs = EnvProbePlacement.AssignLeafs(world, probes);

    assert.equal(pairs.primary[1], 0);
    assert.equal(pairs.secondary[1], 1);
  });

  void test('gives the secondary the other probe, never the primary, and none with only one probe', () => {
    const world = createWorld([hall]);
    const pairs = EnvProbePlacement.AssignLeafs(world, [{ origin: new Vector(256, 256, 128), leaf: 1 }]);

    assert.equal(pairs.primary[1], 0);
    assert.equal(pairs.secondary[1], -1);
  });

  void test('takes no secondary from a room the leaf cannot see, even when it is the only other probe', () => {
    const world = createWorld([west, east], [[0, 1]]);
    const probes = [
      { origin: new Vector(100, 1024, 128), leaf: 1 },
      { origin: new Vector(800, 1024, 128), leaf: 2 },
    ];
    const pairs = EnvProbePlacement.AssignLeafs(world, probes);

    // the west room is in the PVS of the east one, but a wall is between the probe and the leaf's points
    assert.equal(pairs.primary[1], 0);
    assert.equal(pairs.secondary[1], -1);
    assert.equal(pairs.primary[2], 1);
    assert.equal(pairs.secondary[2], -1);
  });

  void test('requires two clear points for a secondary: one clear point is not enough', () => {
    const base = createWorld([hall]);
    const world: EnvProbeWorld = {
      ...base,
      // three faces, so the leaf has three sample points: its center and one in front of two of the faces
      leafFaces: () => [500, 1000, 1500].map((x) => ({ center: new Vector(x, 256, 0), normal: new Vector(0, 0, 1), styles: [0, 255, 255, 255] })),
    };
    const probes = [
      { origin: new Vector(256, 256, 128), leaf: 1 },
      { origin: new Vector(1792, 256, 128), leaf: 1 },
    ];
    const blockedPoints = (clearHeights: readonly number[]): EnvProbeWorld => ({
      ...world,
      traceFraction: (start, end) => (end[0] === 1792 && !clearHeights.includes(start[2]) ? 0.5 : world.traceFraction(start, end)),
    });

    // the center (z 128) is clear, the points in front of the faces (z 16) are not
    assert.equal(EnvProbePlacement.AssignLeafs(blockedPoints([128]), probes).secondary[1], -1);
    assert.equal(EnvProbePlacement.AssignLeafs(blockedPoints([128, 16]), probes).secondary[1], 1);
  });

  void test('keeps looking for a secondary after a primary that sees every point', () => {
    const world = createWorld([hall]);
    const probes = [
      { origin: new Vector(1000, 256, 128), leaf: 1 },
      { origin: new Vector(1500, 256, 128), leaf: 1 },
      { origin: new Vector(100, 256, 128), leaf: 1 },
    ];
    const pairs = EnvProbePlacement.AssignLeafs(world, probes);

    assert.equal(pairs.primary[1], 0);
    assert.equal(pairs.secondary[1], 1);
  });

  void test('hands the same pair, swapped, to the two sides of the plane between two probes', () => {
    // The hall cut in two leafs at x = 1024 that see each other and the whole hall.
    const base = createWorld([hall]);
    const split: EnvProbeWorld = {
      ...base,
      leafCount: 3,
      leafOfPoint: (point) => (base.pointContents(point) === content.CONTENT_SOLID ? 0 : point[0] < 1024 ? 1 : 2),
      leafBounds: (leaf) => (leaf === 1 ? [0, 0, 0, 1024, 512, 256] : [1024, 0, 0, 2048, 512, 256]),
      leafFaces: (leaf) => [{ center: new Vector(leaf === 1 ? 512 : 1536, 256, 0), normal: new Vector(0, 0, 1), styles: [0, 255, 255, 255] }],
      isRevealed: () => true,
    };
    const probes = [
      { origin: new Vector(256, 256, 128), leaf: 1 },
      { origin: new Vector(1792, 256, 128), leaf: 2 },
    ];
    const pairs = EnvProbePlacement.AssignLeafs(split, probes);

    assert.deepEqual([pairs.primary[1], pairs.secondary[1]], [0, 1]);
    assert.deepEqual([pairs.primary[2], pairs.secondary[2]], [1, 0]);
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
