import { content } from '../../../../shared/Defs.ts';
import Vector from '../../../../shared/Vector.ts';
import type { WorldSurfaceBatch } from '../../../common/model/BSP.ts';

/** How close to a wall an automatically placed probe may be, in units. */
const MIN_WALL_DISTANCE = 24;

/** Most times automatic placement widens the grid when it made more probes than allowed. */
const MAX_SPACING_ROUNDS = 10;

/** How much automatic placement widens the grid per round. */
const SPACING_GROWTH = 1.25;

/** How far a face center is moved along its normal to find a point inside a leaf, in units. */
const FACE_POINT_OFFSET = 4;

/** Lightstyles that fit the style mask. */
const MASK_STYLES = 64;

/** The six axis directions the traces of placement go along. */
const AXES: readonly (readonly [number, number, number])[] = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
];

/**
 * Sets the components of a scratch vector.
 */
function setPoint(vector: Vector, x: number, y: number, z: number): void {
  vector[0] = x;
  vector[1] = y;
  vector[2] = z;
}

/** A face of a leaf as probe placement sees it. */
export interface EnvProbeFace {
  /** Center of the face. */
  readonly center: Vector;

  /** Normal of the face, pointing into the leaf that draws it. */
  readonly normal: Vector;

  /** Lightstyles of the face, 255 for none. */
  readonly styles: readonly number[];
}

/**
 * The map as probe placement needs it. Everything here is a query, so a test can hand in a tiny world.
 */
export interface EnvProbeWorld {
  /** Minimum corner of the world. */
  readonly mins: Vector;

  /** Maximum corner of the world. */
  readonly maxs: Vector;

  /** Number of leafs. */
  readonly leafCount: number;

  /** Contents at a point. */
  pointContents(point: Vector): content;

  /** Index of the leaf that holds a point. */
  leafOfPoint(point: Vector): number;

  /** Contents of a leaf. */
  leafContents(leaf: number): content;

  /** Bounds of a leaf: minimum corner, then maximum corner. */
  leafBounds(leaf: number): ArrayLike<number>;

  /** The faces a leaf draws. */
  leafFaces(leaf: number): Iterable<EnvProbeFace>;

  /** Fraction of the segment that is free of the world, 1 for a clear one. */
  traceFraction(start: Vector, end: Vector): number;

  /** Whether `leaf` is in the PVS of `fromLeaf`. */
  isRevealed(fromLeaf: number, leaf: number): boolean;
}

/** Where a probe is placed. */
export interface EnvProbeSite {
  /** Position the probe is baked from. */
  readonly origin: Vector;

  /** Whether the map asked for it with an `env_cubemap` entity, not the automatic placement. */
  readonly fromEntity: boolean;
}

/** What assigning leafs needs to know of a probe. */
export interface EnvProbeAnchor {
  /** Position of the probe. */
  readonly origin: Vector;

  /** Leaf the probe is in. */
  readonly leaf: number;
}

/** The box a probe's reflection is projected onto. */
export interface EnvProbeBox {
  /** Minimum corner. */
  readonly mins: Vector;

  /** Maximum corner. */
  readonly maxs: Vector;
}

/**
 * Reflection probe placement as plain logic over a map: where probes go, which box each one projects its reflection
 * onto, which probe each leaf uses and which lightstyles each probe sees. It touches no GL state and no globals.
 */
export class EnvProbePlacement {
  /**
   * Reads the probes a map asks for.
   * @param entities The entities of the map's entity lump.
   * @returns One site per `env_cubemap` entity that has an origin, in lump order.
   */
  static FromEntities(entities: Iterable<Record<string, string>>): EnvProbeSite[] {
    const sites: EnvProbeSite[] = [];

    for (const entity of entities) {
      if (entity.classname !== 'env_cubemap') {
        continue;
      }

      const origin = EnvProbePlacement.#parseOrigin(entity.origin);

      if (origin !== null) {
        sites.push({ origin, fromEntity: true });
      }
    }

    return sites;
  }

  /**
   * Places probes without help from the map: a grid over the world keeps the points that are in the open and away from
   * walls, then every leaf with surfaces that no probe sees gets one. The same map always gets the same probes.
   * @param world The map.
   * @param spacing Distance between the grid points, in units.
   * @param maxProbes Most probes to make.
   * @returns The sites, grid points first.
   */
  static Automatic(world: EnvProbeWorld, spacing: number, maxProbes: number): EnvProbeSite[] {
    if (maxProbes <= 0 || !(spacing > 0)) {
      return [];
    }

    let origins = EnvProbePlacement.#gridPoints(world, spacing);

    for (let round = 1; origins.length > maxProbes && round < MAX_SPACING_ROUNDS; round++) {
      spacing *= SPACING_GROWTH;
      origins = EnvProbePlacement.#gridPoints(world, spacing);
    }

    origins.length = Math.min(origins.length, maxProbes);

    EnvProbePlacement.#coverLeafs(world, origins, maxProbes);

    return origins.map((origin) => ({ origin, fromEntity: false }));
  }

  /**
   * Finds the walls around a probe, which the reflection is projected onto to make it match the room.
   * @param world The map.
   * @param origin Position of the probe.
   * @param reach How far to look for a wall in each direction, in units.
   * @returns The box between the six hit points.
   */
  static ProjectionBox(world: EnvProbeWorld, origin: Vector, reach: number): EnvProbeBox {
    const mins = origin.copy();
    const maxs = origin.copy();
    const end = new Vector();

    for (const [x, y, z] of AXES) {
      setPoint(end, origin[0] + x * reach, origin[1] + y * reach, origin[2] + z * reach);

      const distance = world.traceFraction(origin, end) * reach;
      const axis = x !== 0 ? 0 : y !== 0 ? 1 : 2;
      const sign = x + y + z;

      if (sign > 0) {
        maxs[axis] = origin[axis] + distance;
      } else {
        mins[axis] = origin[axis] - distance;
      }
    }

    return { mins, maxs };
  }

  /**
   * A point inside a leaf, to trace from and to measure distances to.
   * @param world The map.
   * @param leaf Index of the leaf.
   * @returns The center of its bounds when that is inside the leaf, else the average of its faces moved into it; `null`
   * for a solid leaf and for one where no such point was found.
   */
  static RepresentativePoint(world: EnvProbeWorld, leaf: number): Vector | null {
    if (!EnvProbePlacement.#isReflectable(world.leafContents(leaf))) {
      return null;
    }

    const center = EnvProbePlacement.#boundsCenter(world, leaf);

    if (center !== null && world.leafOfPoint(center) === leaf) {
      return center;
    }

    const points: Vector[] = [];

    for (const face of world.leafFaces(leaf)) {
      points.push(face.center.copy().add(face.normal.copy().multiply(FACE_POINT_OFFSET)));
    }

    if (points.length === 0) {
      return null;
    }

    const average = new Vector();

    for (const point of points) {
      average.add(point);
    }

    average.multiply(1 / points.length);

    if (world.leafOfPoint(average) === leaf) {
      return average;
    }

    return points.find((point) => world.leafOfPoint(point) === leaf) ?? null;
  }

  /**
   * Picks the probe every leaf takes its reflection from. The probes the leaf can see come first, nearest first, and the
   * first of them with a clear line to the leaf wins; the distance only ranks what the PVS and a trace did not rule out.
   * @param world The map.
   * @param probes The probes.
   * @returns For every leaf the index of its probe, -1 for a leaf without one (solid, or no probes).
   */
  static AssignLeafs(world: EnvProbeWorld, probes: readonly EnvProbeAnchor[]): Int16Array {
    const assignment = new Int16Array(world.leafCount).fill(-1);

    if (probes.length === 0) {
      return assignment;
    }

    for (let leaf = 0; leaf < world.leafCount; leaf++) {
      if (!EnvProbePlacement.#isReflectable(world.leafContents(leaf))) {
        continue;
      }

      // A leaf without a point inside it (no faces, a bent shape) still gets a probe, ranked by the center of its bounds.
      const point = EnvProbePlacement.RepresentativePoint(world, leaf) ?? EnvProbePlacement.#boundsCenter(world, leaf);

      if (point !== null) {
        assignment[leaf] = EnvProbePlacement.#chooseProbe(world, probes, leaf, point);
      }
    }

    return assignment;
  }

  /**
   * Finds the lightstyles a probe's reflection depends on.
   * @param world The map.
   * @param probeLeaf Leaf of the probe.
   * @returns 64 bits in two words, a set bit for every style on a face of a leaf the probe sees.
   */
  static StyleMask(world: EnvProbeWorld, probeLeaf: number): Uint32Array {
    const mask = new Uint32Array(MASK_STYLES / 32);

    for (let leaf = 0; leaf < world.leafCount; leaf++) {
      if (!world.isRevealed(probeLeaf, leaf)) {
        continue;
      }

      for (const face of world.leafFaces(leaf)) {
        for (const style of face.styles) {
          if (style < MASK_STYLES) {
            mask[style >> 5] |= 1 << (style & 31);
          }
        }
      }
    }

    return mask;
  }

  /**
   * Finds the probe a batch of the sorted passes takes: the one of the lowest leaf that lists it.
   * @param chains The batches of every leaf, one list per leaf.
   * @param leafProbes The probe of every leaf, from `AssignLeafs`.
   * @returns The probe of each batch, -1 where its leaf has none.
   */
  static AssignBatches(chains: readonly (readonly WorldSurfaceBatch[])[], leafProbes: Int16Array): Map<WorldSurfaceBatch, number> {
    const probes = new Map<WorldSurfaceBatch, number>();

    for (let leaf = 0; leaf < chains.length; leaf++) {
      for (const batch of chains[leaf]) {
        if (!probes.has(batch)) {
          probes.set(batch, leafProbes[leaf]);
        }
      }
    }

    return probes;
  }

  /**
   * @returns Whether something can stand in a leaf of these contents and take a reflection: not rock, not sky.
   */
  static #isReflectable(contents: content): boolean {
    return contents !== content.CONTENT_SOLID && contents !== content.CONTENT_SKY;
  }

  static #isOpen(contents: content): boolean {
    return contents === content.CONTENT_EMPTY || contents === content.CONTENT_WATER;
  }

  /**
   * @returns The center of the bounds of a leaf, `null` for a leaf whose bounds are not finite (an empty one).
   */
  static #boundsCenter(world: EnvProbeWorld, leaf: number): Vector | null {
    const bounds = world.leafBounds(leaf);
    const center = [0, 1, 2].map((axis) => (bounds[axis] + bounds[axis + 3]) / 2);

    return center.every(Number.isFinite) ? new Vector(center[0], center[1], center[2]) : null;
  }

  static #parseOrigin(text: string | undefined): Vector | null {
    const parts = (text ?? '').trim().split(/\s+/).map(Number);

    if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
      return null;
    }

    return new Vector(parts[0], parts[1], parts[2]);
  }

  /**
   * @returns The grid points in the open with a clear distance to the walls on all six sides.
   */
  static #gridPoints(world: EnvProbeWorld, spacing: number): Vector[] {
    const points: Vector[] = [];
    const point = new Vector();
    const end = new Vector();

    for (let x = world.mins[0] + spacing / 2; x < world.maxs[0]; x += spacing) {
      for (let y = world.mins[1] + spacing / 2; y < world.maxs[1]; y += spacing) {
        for (let z = world.mins[2] + spacing / 2; z < world.maxs[2]; z += spacing) {
          setPoint(point, x, y, z);

          if (!EnvProbePlacement.#isOpen(world.pointContents(point))) {
            continue;
          }

          let clear = true;

          for (const [ax, ay, az] of AXES) {
            setPoint(end, x + ax * MIN_WALL_DISTANCE, y + ay * MIN_WALL_DISTANCE, z + az * MIN_WALL_DISTANCE);
            clear = world.traceFraction(point, end) >= 1;

            if (!clear) {
              break;
            }
          }

          if (clear) {
            points.push(point.copy());
          }
        }
      }
    }

    return points;
  }

  /**
   * Adds a probe for every leaf with faces that no probe sees, in leaf order, while the budget lasts.
   */
  static #coverLeafs(world: EnvProbeWorld, origins: Vector[], maxProbes: number): void {
    const probeLeafs = origins.map((origin) => world.leafOfPoint(origin));

    for (let leaf = 0; leaf < world.leafCount && origins.length < maxProbes; leaf++) {
      if (probeLeafs.some((probeLeaf) => world.isRevealed(probeLeaf, leaf))) {
        continue;
      }

      const hasFaces = !world.leafFaces(leaf)[Symbol.iterator]().next().done;
      const point = hasFaces ? EnvProbePlacement.RepresentativePoint(world, leaf) : null;

      if (point !== null) {
        origins.push(point);
        probeLeafs.push(leaf);
      }
    }
  }

  static #chooseProbe(world: EnvProbeWorld, probes: readonly EnvProbeAnchor[], leaf: number, point: Vector): number {
    const byDistance = probes
      .map((probe, index) => ({ index, probe, distance: probe.origin.distanceTo(point) }))
      .sort((a, b) => a.distance - b.distance || a.index - b.index);
    const seen = byDistance.filter((entry) => world.isRevealed(entry.probe.leaf, leaf));

    for (const candidates of [seen, byDistance]) {
      const clear = candidates.find((entry) => world.traceFraction(point, entry.probe.origin) >= 1);

      if (clear !== undefined) {
        return clear.index;
      }

      if (candidates.length > 0 && candidates === seen) {
        return candidates[0].index;
      }
    }

    return byDistance[0].index;
  }
}
