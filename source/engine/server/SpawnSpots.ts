import Vector from '../../shared/Vector.ts';

/**
 * Where the `ent_create` cheat places a crowd: the cells of a square grid laid out along the player's view, ring by ring
 * around a point in front of the player, the nearest ring first.
 */
export default class SpawnSpots {
  /** Distance between two cells: the box of the largest standard monster (hull 2, 64 units wide) and a margin. */
  static readonly SPACING = 72.0;

  /** How far in front of the player the grid is centered. */
  static readonly CENTER_DISTANCE = 128.0;

  /** Rings around the center cell: 24 rings make a grid of 49 by 49 cells, some 3500 units across. */
  static readonly MAX_RINGS = 24;

  /**
   * Yields the grid offsets of the rings, in cells: first `[0, 0]`, then the 8 cells around it, the 16 around those,
   * and so on, each ring as the cells whose larger coordinate is the ring's number.
   * @param rings The last ring to yield.
   * @yields `[forward, right]`, in cells.
   */
  static *iterateRingOffsets(rings: number): Generator<[number, number]> {
    yield [0, 0];

    for (let ring = 1; ring <= rings; ring++) {
      for (let right = -ring; right <= ring; right++) {
        yield [ring, right];
        yield [-ring, right];
      }

      for (let forward = -ring + 1; forward <= ring - 1; forward++) {
        yield [forward, ring];
        yield [forward, -ring];
      }
    }
  }

  /**
   * Yields the world positions of the cells around a point in front of a player, at the player's height.
   * @param origin Where the player stands.
   * @param yaw Where the player looks, in degrees; only the yaw counts, so the grid stays level.
   * @yields A new vector per cell.
   */
  static *iterateSpots(origin: Vector, yaw: number): Generator<Vector> {
    const { forward, right } = new Vector(0.0, yaw, 0.0).angleVectors();
    const center = forward.copy().multiply(SpawnSpots.CENTER_DISTANCE).add(origin);

    for (const [forwardCells, rightCells] of SpawnSpots.iterateRingOffsets(SpawnSpots.MAX_RINGS)) {
      yield center.copy()
        .add(forward.copy().multiply(forwardCells * SpawnSpots.SPACING))
        .add(right.copy().multiply(rightCells * SpawnSpots.SPACING));
    }
  }
}
