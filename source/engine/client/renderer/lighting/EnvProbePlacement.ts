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

/** How far from a coverage probe's point the walls are searched for when centering it, in units, and how often. */
const CENTERING_REACH = 512;
const CENTERING_ROUNDS = 2;

/** How many points of a leaf are traced from to decide which probe it takes, how far in front of a face they are, and how many probes are tried. */
/** The narrowest free space, in units, a coverage probe is placed in. */
const MIN_ROOM_EXTENT = 48;
const LEAF_SAMPLES = 3;
const SAMPLE_OFFSET = 16;
const MAX_CANDIDATES = 8;

/** How many of a leaf's sample points a secondary probe must have a clear line to. */
const SECONDARY_MIN_CLEAR = 2;

/** Lightstyles that fit the style mask. */
const MASK_STYLES = 64;

/** The six axis directions the traces of placement go along. */
const AXES: readonly (readonly [number, number, number])[] = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
];

/** How far a side of a probe's box is pushed out of the surface found, in units: the traces stop `DIST_EPSILON` short. */
const BOX_MARGIN = 1;

/** The 26 directions (6 axes, 12 edges, 8 corners, unit length) the box of a probe is traced along. */
const BOX_DIRECTIONS: readonly (readonly [number, number, number])[] = buildBoxDirections();

/**
 * @returns Every direction with components of -1, 0 or 1 but not all zero, normalized.
 */
function buildBoxDirections(): (readonly [number, number, number])[] {
  const directions: (readonly [number, number, number])[] = [];

  for (let x = -1; x <= 1; x++) {
    for (let y = -1; y <= 1; y++) {
      for (let z = -1; z <= 1; z++) {
        if (x !== 0 || y !== 0 || z !== 0) {
          const length = Math.hypot(x, y, z);

          directions.push([x / length, y / length, z / length]);
        }
      }
    }
  }

  return directions;
}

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

/** The two probes every leaf blends between. */
export interface EnvProbeLeafPairs {
  /** The probe each leaf takes its reflection from, -1 for none. */
  readonly primary: Int16Array;

  /** The second probe of each leaf, -1 for none. */
  readonly secondary: Int16Array;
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
   * Finds the walls around a probe, which the reflection is projected onto to make it match the room. Traces 26
   * directions ({@link BOX_DIRECTIONS}); each side of the box lies as far out as the farthest of the nine directions that
   * point that way got along that axis. A ray that hits the floor first stops short of the wall, so a median or average
   * of the hits would pull the box in: the farthest one is the wall (a convex room cannot have a hit beyond it), and
   * one pillar on the axis ray does not matter because the diagonals pass it. An opening can make the box too big, which
   * the shader's distance refinement corrects. Every client trace stops `DIST_EPSILON` short of what it hits, so each side
   * is pushed out by {@link BOX_MARGIN}: the surfaces the traces hit are inside the box and get the correction, which
   * they would not on the box's outside.
   * @param world The map.
   * @param origin Position of the probe.
   * @param reach How far to look for a wall in each direction, in units.
   * @returns The box.
   */
  static ProjectionBox(world: EnvProbeWorld, origin: Vector, reach: number): EnvProbeBox {
    const mins = origin.copy();
    const maxs = origin.copy();
    const end = new Vector();

    for (const [x, y, z] of BOX_DIRECTIONS) {
      setPoint(end, origin[0] + x * reach, origin[1] + y * reach, origin[2] + z * reach);

      const distance = world.traceFraction(origin, end) * reach;
      const direction = [x, y, z];

      for (let axis = 0; axis < 3; axis++) {
        const extent = direction[axis] * distance;

        if (extent > 0) {
          maxs[axis] = Math.max(maxs[axis], origin[axis] + extent + BOX_MARGIN);
        } else if (extent < 0) {
          mins[axis] = Math.min(mins[axis], origin[axis] + extent - BOX_MARGIN);
        }
      }
    }

    return { mins, maxs };
  }

  /**
   * Stretches each box to the leafs its probe serves: an alcove or the far end of an L-shaped room lies outside the box
   * the traces found and would get no correction.
   * @param world The map.
   * @param probes The probes, in the order of `boxes`.
   * @param boxes The boxes of {@link EnvProbePlacement.ProjectionBox}, one per probe.
   * @param primary The primary probe of every leaf, from {@link EnvProbePlacement.AssignLeafs}.
   * @returns New boxes, each containing the original and the representative point of every leaf the probe is the primary
   * of and has a clear line to. A leaf that took the probe as the nearest of all (no clear line) does not stretch it into
   * another room.
   */
  static GrowBoxes(world: EnvProbeWorld, probes: readonly EnvProbeAnchor[], boxes: readonly EnvProbeBox[], primary: Int16Array): EnvProbeBox[] {
    const grown = boxes.map((box) => ({ mins: box.mins.copy(), maxs: box.maxs.copy() }));

    for (let leaf = 0; leaf < world.leafCount; leaf++) {
      const index = primary[leaf];

      if (index < 0) {
        continue;
      }

      const point = EnvProbePlacement.RepresentativePoint(world, leaf);

      if (point === null || world.traceFraction(probes[index].origin, point) < 1) {
        continue;
      }

      for (let axis = 0; axis < 3; axis++) {
        grown[index].mins[axis] = Math.min(grown[index].mins[axis], point[axis]);
        grown[index].maxs[axis] = Math.max(grown[index].maxs[axis], point[axis]);
      }
    }

    return grown;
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
   * Picks the two probes every leaf takes its reflection from. The primary is the nearest probe the leaf can see with a
   * clear line to its sample points (the PVS and a trace rule probes out, the distance only ranks the rest). The
   * secondary is the nearest other probe with a clear line to at least two of the leaf's three sample points: a probe
   * that barely sees the leaf would bring back the reflections of other rooms. The shader blends the two in space.
   * @param world The map.
   * @param probes The probes.
   * @returns For every leaf the index of its primary and secondary probe, -1 for a leaf without one (solid, no probes,
   * and for the secondary also a leaf where no second probe qualifies).
   */
  static AssignLeafs(world: EnvProbeWorld, probes: readonly EnvProbeAnchor[]): EnvProbeLeafPairs {
    const primary = new Int16Array(world.leafCount).fill(-1);
    const secondary = new Int16Array(world.leafCount).fill(-1);

    if (probes.length === 0) {
      return { primary, secondary };
    }

    for (let leaf = 0; leaf < world.leafCount; leaf++) {
      if (!EnvProbePlacement.#isReflectable(world.leafContents(leaf))) {
        continue;
      }

      const samples = EnvProbePlacement.#samplePoints(world, leaf);

      if (samples.length > 0) {
        primary[leaf] = EnvProbePlacement.#chooseProbe(world, probes, leaf, samples);
        secondary[leaf] = EnvProbePlacement.#chooseSecondary(world, probes, leaf, samples, primary[leaf]);
      }
    }

    return { primary, secondary };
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
   * Adds a probe for every leaf with faces that no probe sees from a clear line, in leaf order, while the budget lasts.
   * Seeing it (the PVS) is not enough: a room next to a probe's room is in its PVS through a door or window, and would
   * reflect that other room.
   */
  static #coverLeafs(world: EnvProbeWorld, origins: Vector[], maxProbes: number): void {
    const probeLeafs = origins.map((origin) => world.leafOfPoint(origin));

    for (let leaf = 0; leaf < world.leafCount && origins.length < maxProbes; leaf++) {
      const hasFaces = !world.leafFaces(leaf)[Symbol.iterator]().next().done;
      const point = hasFaces ? EnvProbePlacement.RepresentativePoint(world, leaf) : null;

      if (point === null) {
        continue;
      }

      const seeing = origins.filter((_, index) => world.isRevealed(probeLeafs[index], leaf));

      // the representative point decides most leafs; the other points are only looked at for the rest
      if (seeing.some((origin) => world.traceFraction(point, origin) >= 1)) {
        continue;
      }

      const samples = EnvProbePlacement.#samplePoints(world, leaf);

      if (seeing.some((origin) => samples.some((sample) => world.traceFraction(sample, origin) >= 1))) {
        continue;
      }

      const origin = EnvProbePlacement.#centered(world, point);
      const box = EnvProbePlacement.ProjectionBox(world, origin, CENTERING_REACH);

      // a gap in the architecture (a vent, a slot between panels) is no place for a probe: the leafs in it take the
      // probe of the room they open into
      if (Math.min(box.maxs[0] - box.mins[0], box.maxs[1] - box.mins[1], box.maxs[2] - box.mins[2]) < MIN_ROOM_EXTENT) {
        continue;
      }

      origins.push(origin);
      probeLeafs.push(world.leafOfPoint(origin));
    }
  }

  /**
   * Moves a point to the middle of the room around it: along each axis to the middle of the free line through it, twice.
   * A leaf is a fragment of a room, and its representative point can sit next to a wall, which makes a probe with a
   * useless box.
   * @returns The moved point, or the point itself when the middle cannot be seen from it.
   */
  static #centered(world: EnvProbeWorld, point: Vector): Vector {
    const centered = point.copy();
    const end = new Vector();

    for (let round = 0; round < CENTERING_ROUNDS; round++) {
      for (let axis = 0; axis < 3; axis++) {
        const reach = [-1, 1].map((sign) => {
          setPoint(end, centered[0], centered[1], centered[2]);
          end[axis] += sign * CENTERING_REACH;

          return world.traceFraction(centered, end) * CENTERING_REACH * sign;
        });

        centered[axis] += (reach[0] + reach[1]) / 2;
      }
    }

    return world.traceFraction(point, centered) >= 1 && EnvProbePlacement.#isOpen(world.pointContents(centered)) ? centered : point;
  }

  /**
   * Points to trace from for a leaf: its representative point, and points in front of some of its faces, in the open
   * air of the room the leaf is part of. A leaf is a fragment of a room (a floor slab, a strip of wall), and a single
   * point of it can be behind a pillar from a probe that sees the rest of the surface.
   * @returns The points, the representative one first; none for rock, sky and a leaf nothing could be found in.
   */
  static #samplePoints(world: EnvProbeWorld, leaf: number): Vector[] {
    // A leaf without a point inside it (no faces, a bent shape) is ranked by the center of its bounds.
    const first = EnvProbePlacement.RepresentativePoint(world, leaf) ?? EnvProbePlacement.#boundsCenter(world, leaf);

    if (first === null) {
      return [];
    }

    const samples = [first];
    const faces = [...world.leafFaces(leaf)];

    for (let index = 1; index < LEAF_SAMPLES && faces.length > index; index++) {
      const face = faces[Math.floor(index * faces.length / LEAF_SAMPLES)];
      const point = face.center.copy().add(face.normal.copy().multiply(SAMPLE_OFFSET));

      if (EnvProbePlacement.#isOpen(world.pointContents(point))) {
        samples.push(point);
      }
    }

    return samples;
  }

  /**
   * Ranks the probes by distance to a leaf's first sample point.
   * @returns All probes nearest first, and the ones among them the leaf can see.
   */
  static #rankCandidates(world: EnvProbeWorld, probes: readonly EnvProbeAnchor[], leaf: number, samples: readonly Vector[]) {
    const byDistance = probes
      .map((probe, index) => ({ index, probe, distance: probe.origin.distanceTo(samples[0]) }))
      .sort((a, b) => a.distance - b.distance || a.index - b.index);
    const seen = byDistance.filter((entry) => world.isRevealed(entry.probe.leaf, leaf));

    return { byDistance, seen };
  }

  /**
   * Chooses among the nearest probes the one with a clear line to most of the sample points of the leaf, the probes the
   * leaf can see first.
   * @returns Index of the probe.
   */
  static #chooseProbe(world: EnvProbeWorld, probes: readonly EnvProbeAnchor[], leaf: number, samples: readonly Vector[]): number {
    const { byDistance, seen } = EnvProbePlacement.#rankCandidates(world, probes, leaf, samples);

    for (const candidates of [seen, byDistance]) {
      let best = -1;
      let bestClear = 0;

      for (const entry of candidates.slice(0, MAX_CANDIDATES)) {
        const clear = samples.filter((sample) => world.traceFraction(sample, entry.probe.origin) >= 1).length;

        if (clear > bestClear) {
          best = entry.index;
          bestClear = clear;
        }

        // nothing beats a probe that sees every point
        if (clear === samples.length) {
          break;
        }
      }

      if (best >= 0) {
        return best;
      }

      if (candidates.length > 0 && candidates === seen) {
        return candidates[0].index;
      }
    }

    return byDistance[0].index;
  }

  /**
   * Chooses the second probe of a leaf: the nearest one the leaf can see, other than the primary, with a clear line to
   * enough of its sample points.
   * @returns Index of the probe, -1 when none qualifies.
   */
  static #chooseSecondary(world: EnvProbeWorld, probes: readonly EnvProbeAnchor[], leaf: number, samples: readonly Vector[], primary: number): number {
    const { seen } = EnvProbePlacement.#rankCandidates(world, probes, leaf, samples);
    const needed = Math.min(SECONDARY_MIN_CLEAR, samples.length);

    for (const entry of seen.slice(0, MAX_CANDIDATES)) {
      if (entry.index === primary) {
        continue;
      }

      const clear = samples.filter((sample) => world.traceFraction(sample, entry.probe.origin) >= 1).length;

      if (clear >= needed) {
        return entry.index;
      }
    }

    return -1;
  }
}
