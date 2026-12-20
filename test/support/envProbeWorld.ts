import { content } from '../../source/shared/Defs.ts';
import Vector from '../../source/shared/Vector.ts';
import type { EnvProbeFace, EnvProbeWorld } from '../../source/engine/client/renderer/lighting/EnvProbePlacement.ts';

/** A room of the test world: a box of open space, drawn with the given styles. */
export interface Room {
  readonly mins: readonly [number, number, number];
  readonly maxs: readonly [number, number, number];
  readonly styles?: readonly number[];
}

/**
 * A face of the test world, a square of `size` units around its center in the plane of its normal (one of the axes).
 * @returns The face.
 */
export function createFace(center: Vector, normal: Vector, size = 64, styles: readonly number[] = [0, 255, 255, 255]): EnvProbeFace {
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
export function createWorld(rooms: readonly Room[], sees: readonly (readonly [number, number])[] = []): EnvProbeWorld {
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
    iterateLeafFaces: faceOf,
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
