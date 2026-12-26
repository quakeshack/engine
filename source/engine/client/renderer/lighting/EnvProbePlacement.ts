import { content } from '../../../../shared/Defs.ts';
import Vector from '../../../../shared/Vector.ts';
import type { WorldSurfaceBatch } from '../../../common/model/BSP.ts';
import { limits } from '../../../common/Def.ts';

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

/** The narrowest free space, in units, a coverage probe is placed in. */
const MIN_ROOM_EXTENT = 48;

/** How many points of a leaf are traced from to decide which probe it takes, how far in front of a face they are, and how many probes are tried. */
const LEAF_SAMPLES = 3;
const SAMPLE_OFFSET = 16;
const MAX_CANDIDATES = 8;

/** The most probes a draw weighs per pixel: the length of a candidate list, `PROBE_LIST_SIZE` in `envprobe.glsl`. */
export const PROBE_LIST_SIZE = 8;

/** How many probes a model weighs: the length of `uEntityProbeWeights` in `entity-lighting.glsl`. */
export const ENTITY_PROBE_COUNT = 3;

/** How near a probe counts at most when a model's probes are weighed, in units: a probe at the model is not infinitely heavy. */
const ENTITY_PROBE_NEAREST = 16;

/** Lightstyles that fit the style mask: all of them. */
const MASK_STYLES = limits.lightstyles;

/** A probe as {@link EnvProbePlacement} ranks it for a leaf. */
interface RankedProbe {
  readonly index: number;
  readonly probe: EnvProbeAnchor;

  /** Its distance from the leaf's first sample point. */
  readonly distance: number;
}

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

  /** Minimum corner of the face's corners. */
  readonly mins: Vector;

  /** Maximum corner of the face's corners. */
  readonly maxs: Vector;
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

  /** Walks the faces a leaf draws, possibly lazily; a face listed by two leafs is the same object in both. */
  iterateLeafFaces(leaf: number): Iterable<EnvProbeFace>;

  /** The leafs a box touches, found by walking the tree with the box against the planes of its nodes; rock included. */
  leafsInBox(mins: Vector, maxs: Vector): Iterable<number>;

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

/** The probes every leaf weighs per pixel, see {@link EnvProbePlacement.InfluenceLists}. */
export interface EnvProbeInfluence {
  /**
   * {@link PROBE_LIST_SIZE} entries per leaf (leaf `n` at `n * PROBE_LIST_SIZE`): the probes whose influence reaches
   * into the leaf and that it sees, smallest projection box first, then by index, -1 after the last.
   */
  readonly leafLists: Int16Array;

  /** The leafs that had more candidates than fit their list: the largest boxes were dropped. */
  readonly overflows: readonly number[];
}

/** The probes a model weighs, see {@link EnvProbePlacement.NearestVisible}. */
export interface EnvProbeChoice {
  /** The probes, nearest first. */
  readonly probes: number[];

  /** The weight of each, in the order of `probes`; they add up to 1. */
  readonly weights: number[];
}

/** What {@link EnvProbePlacement.NearestVisible} asks of the map. */
export type EnvProbeSight = Pick<EnvProbeWorld, 'leafOfPoint' | 'isRevealed' | 'traceFraction'>;

/** Everything {@link EnvProbePlacement.Assign} finds for the probes of a map. */
export interface EnvProbeAssignment {
  /** Every probe's position and leaf, in the order of the sites. */
  readonly anchors: readonly EnvProbeAnchor[];

  /** The fallback probe of every leaf, from {@link EnvProbePlacement.AssignLeafs}. */
  readonly primary: Int16Array;

  /** Every probe's projection box, grown to the leafs it is the fallback of. */
  readonly boxes: readonly EnvProbeBox[];

  /** The probes every leaf weighs. */
  readonly influence: EnvProbeInfluence;

  /** Each probe's place in the order of the lists, from {@link EnvProbePlacement.RankBySize}. */
  readonly rank: Int32Array;
}

/**
 * Reflection probe placement as plain logic over a map: where probes go, which box each one projects its reflection
 * onto, which probe each leaf uses and which lightstyles each probe sees. It touches no GL state and no globals.
 */
export class EnvProbePlacement {
  /**
   * The sites of a map's probes: its `env_cubemap` entities when it has any, else the automatic placement, at the
   * spacing the worldspawn's `_qs_envprobe_spacing` asks for when it is above 0.
   * @param world The map.
   * @param entities The entities of the map's entity lump.
   * @param spacing Spacing of the automatic placement unless the map sets one (`r_envprobe_spacing`).
   * @param maxProbes Most probes the automatic placement makes (`r_envprobe_max`).
   * @param layers Most probes there can be (a probe is a layer of the atlas): the entities are cut there too.
   * @returns The sites.
   */
  static Sites(world: EnvProbeWorld, entities: readonly Record<string, string>[], spacing: number, maxProbes: number, layers: number): EnvProbeSite[] {
    const requested = EnvProbePlacement.FromEntities(entities);

    if (requested.length > 0) {
      return requested.slice(0, layers);
    }

    const override = parseFloat(entities.find((entity) => entity.classname === 'worldspawn')?._qs_envprobe_spacing ?? '');

    return EnvProbePlacement.Automatic(world, override > 0 ? override : spacing, Math.min(maxProbes, layers));
  }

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

    let gridSpacing = spacing;
    let origins = EnvProbePlacement.#gridPoints(world, gridSpacing);

    for (let round = 1; origins.length > maxProbes && round < MAX_SPACING_ROUNDS; round++) {
      gridSpacing *= SPACING_GROWTH;
      origins = EnvProbePlacement.#gridPoints(world, gridSpacing);
    }

    origins.length = Math.min(origins.length, maxProbes);

    EnvProbePlacement.#coverLeafs(world, origins, maxProbes);

    return origins.map((origin) => ({ origin, fromEntity: false }));
  }

  /**
   * Runs every step that follows placement, in order: the fallback of every leaf, the projection boxes grown to the leafs
   * they serve, and the candidate lists. `EnvProbes.NewMap` and `scripts/measure-probe-influence.mts` both run this.
   * @param world The map.
   * @param sites Where the probes are.
   * @param reach How far the projection boxes look for walls, in units.
   * @param margin The blend margin, in units.
   * @returns What was found.
   */
  static Assign(world: EnvProbeWorld, sites: readonly EnvProbeSite[], reach: number, margin: number): EnvProbeAssignment {
    const anchors = sites.map((site) => ({ origin: site.origin, leaf: world.leafOfPoint(site.origin) }));
    const primary = EnvProbePlacement.AssignLeafs(world, anchors);
    const boxes = EnvProbePlacement.GrowBoxes(world, anchors, sites.map((site) => EnvProbePlacement.ProjectionBox(world, site.origin, reach)), primary);
    const rank = EnvProbePlacement.RankBySize(boxes);

    return { anchors, primary, boxes, influence: EnvProbePlacement.InfluenceLists(world, anchors, boxes, rank, margin), rank };
  }

  /**
   * The probes a model lit at a point takes: the nearest ones that see the point, weighed by inverse squared distance.
   * A model is small, so it weighs its probes the same all over (no per-pixel influence boxes); and a leaf's list is
   * made for the surfaces it draws, where a probe whose box holds the leaf takes all the weight even where it cannot
   * see a point of it (a probe in a trench beside a walkway, whose box reaches up through the walkway). The probes are
   * tried nearest first; one in a leaf whose PVS does not hold the point's leaf costs no trace.
   * @param world The map.
   * @param probes The probes.
   * @param point Where the model is lit, in the open.
   * @param count How many probes to take at most.
   * @param maxTraces How many lines of sight to trace at most: a point in a closed room stops early, a point that sees
   *   few probes does not trace to every probe of the map.
   * @returns The probes found, nearest first, and their weights; none when no probe sees the point within `maxTraces`.
   */
  static NearestVisible(world: EnvProbeSight, probes: readonly EnvProbeAnchor[], point: Vector, count: number, maxTraces: number): EnvProbeChoice {
    const leaf = world.leafOfPoint(point);
    const order = probes.map((probe, index) => ({ index, distance: probe.origin.distanceTo(point) })).sort((a, b) => a.distance - b.distance || a.index - b.index);
    const found: { index: number; distance: number }[] = [];
    let traces = 0;

    for (const entry of order) {
      if (found.length === count || traces === maxTraces) {
        break;
      }

      const probe = probes[entry.index];

      if (!world.isRevealed(probe.leaf, leaf)) {
        continue;
      }

      traces++;

      if (world.traceFraction(point, probe.origin) >= 1) {
        found.push(entry);
      }
    }

    const inverse = found.map((entry) => 1 / Math.max(entry.distance, ENTITY_PROBE_NEAREST) ** 2);
    const total = inverse.reduce((sum, value) => sum + value, 0);

    return { probes: found.map((entry) => entry.index), weights: inverse.map((value) => value / total) };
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

    for (const face of world.iterateLeafFaces(leaf)) {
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
   * Picks the fallback probe of every leaf: what a pixel takes where the influence of its candidate probes
   * ({@link EnvProbePlacement.InfluenceLists}) does not add up to 1. It is the nearest probe the leaf can see with a
   * clear line to its sample points (the PVS and a trace rule probes out, the distance only ranks the rest).
   * @param world The map.
   * @param probes The probes.
   * @returns For every leaf the index of its probe, -1 for a leaf without one (solid, no probes).
   */
  static AssignLeafs(world: EnvProbeWorld, probes: readonly EnvProbeAnchor[]): Int16Array {
    const primary = new Int16Array(world.leafCount).fill(-1);

    if (probes.length === 0) {
      return primary;
    }

    for (let leaf = 0; leaf < world.leafCount; leaf++) {
      if (!EnvProbePlacement.#isReflectable(world.leafContents(leaf))) {
        continue;
      }

      const samples = EnvProbePlacement.#samplePoints(world, leaf);

      if (samples.length > 0) {
        primary[leaf] = EnvProbePlacement.#chooseProbe(world, probes, leaf, samples);
      }
    }

    return primary;
  }

  /**
   * The weight of a probe's influence at a point, as `envprobe.glsl` computes it: 1 inside its projection box, falling
   * smoothly to 0 over `margin` units outside it, the product over the three axes. The projection box's sides lie on the
   * room's walls, so the walls, floor and ceiling of the probe's room weigh it fully, and the margin reaches past them
   * into the next room, which the candidate lists keep out where the probe cannot be seen.
   * @param box The probe's projection box.
   * @param margin The blend margin, in units.
   * @param point The point.
   * @returns The weight, 0 to 1.
   */
  static InfluenceWeight(box: EnvProbeBox, margin: number, point: Vector): number {
    let weight = 1;

    for (let axis = 0; axis < 3; axis++) {
      const outside = Math.max(box.mins[axis] - point[axis], point[axis] - box.maxs[axis], 0);

      weight *= 1 - EnvProbePlacement.#smoothstep(margin, outside);
    }

    return weight;
  }

  /**
   * Finds the probes every leaf weighs per pixel. A probe is a candidate of a leaf when its influence (the projection
   * box grown by `margin`) reaches into the leaf, the leaf is in the PVS of the probe's leaf and one of the leaf's sample
   * points has a clear line to the probe: an influence that reaches through a wall into the next room stays out of it.
   *
   * A face listed by several leafs is drawn from whichever of them the walk reaches first, so the lists of those leafs
   * must hold the same probes that reach the face, or the face would switch probes with the camera: every such probe one
   * of them takes is added to the others, until no list changes. Then each list is sorted, smallest projection box first
   * (the small room's probe wins over the hall's), ends at the first probe whose box holds the whole leaf and its faces
   * (it takes all the weight there, nothing after it counts: the many probes of a hall share one box), and is cut at
   * {@link PROBE_LIST_SIZE}; a cut can break the agreement, which `overflows` counts.
   * @param world The map.
   * @param probes The probes.
   * @param boxes The projection boxes, one per probe.
   * @param rank Each probe's place in the order, from {@link EnvProbePlacement.RankBySize}.
   * @param margin The blend margin, in units.
   * @returns The lists.
   */
  static InfluenceLists(world: EnvProbeWorld, probes: readonly EnvProbeAnchor[], boxes: readonly EnvProbeBox[], rank: Int32Array, margin: number): EnvProbeInfluence {
    const candidates: Set<number>[] = Array.from({ length: world.leafCount }, () => new Set<number>());
    const samples = new Map<number, Vector[]>();
    const reach = boxes.map((box) => ({
      mins: box.mins.copy().subtract(new Vector(margin, margin, margin)),
      maxs: box.maxs.copy().add(new Vector(margin, margin, margin)),
    }));

    const drawn = new Map<number, EnvProbeBox>();
    // a leaf that took a probe whose box holds all it draws needs no more: the list ends there (#untilCovered), and the
    // traces of the probes after it, most of a hall's, are saved
    const covered = new Uint8Array(world.leafCount);

    for (const index of [...probes.keys()].sort((a, b) => rank[a] - rank[b])) {
      const probe = probes[index];

      for (const leaf of world.leafsInBox(reach[index].mins, reach[index].maxs)) {
        if (covered[leaf] !== 0 || !EnvProbePlacement.#isReflectable(world.leafContents(leaf)) || !world.isRevealed(probe.leaf, leaf)) {
          continue;
        }

        let points = samples.get(leaf);

        if (points === undefined) {
          points = EnvProbePlacement.#samplePoints(world, leaf);
          samples.set(leaf, points);
        }

        if (!points.some((point) => world.traceFraction(point, probe.origin) >= 1)) {
          continue;
        }

        candidates[leaf].add(index);

        let bounds = drawn.get(leaf);

        if (bounds === undefined) {
          bounds = EnvProbePlacement.#drawnBounds(world, leaf);
          drawn.set(leaf, bounds);
        }

        if (EnvProbePlacement.#holds(boxes[index], bounds)) {
          covered[leaf] = 1;
        }
      }
    }

    EnvProbePlacement.#agreeOnSharedFaces(world, candidates, reach);

    const leafLists = new Int16Array(world.leafCount * PROBE_LIST_SIZE).fill(-1);
    const overflows: number[] = [];

    for (let leaf = 0; leaf < world.leafCount; leaf++) {
      const listed = [...candidates[leaf]].sort((a, b) => rank[a] - rank[b]);
      const sorted = listed.length > 1 ? EnvProbePlacement.#untilCovered(listed, boxes, drawn.get(leaf) ?? EnvProbePlacement.#drawnBounds(world, leaf)) : listed;

      if (sorted.length > PROBE_LIST_SIZE) {
        overflows.push(leaf);
      }

      leafLists.set(sorted.slice(0, PROBE_LIST_SIZE), leaf * PROBE_LIST_SIZE);
    }

    return { leafLists, overflows };
  }

  /**
   * Finds the probes each batch of the sorted passes weighs: a batch is drawn once for all the leafs that list it, so it
   * takes the probes of all their lists, smallest projection box first, cut at {@link PROBE_LIST_SIZE}.
   * @param chains The batches of every leaf, one list per leaf.
   * @param leafLists The lists of {@link EnvProbePlacement.InfluenceLists}.
   * @param rank Each probe's place in the order, from {@link EnvProbePlacement.RankBySize}.
   * @returns The list of each batch, {@link PROBE_LIST_SIZE} entries, -1 after the last.
   */
  static BatchLists(chains: readonly (readonly WorldSurfaceBatch[])[], leafLists: Int16Array, rank: Int32Array): Map<WorldSurfaceBatch, Int16Array> {
    const leafsOf = new Map<WorldSurfaceBatch, number[]>();

    for (let leaf = 0; leaf < chains.length; leaf++) {
      for (const batch of chains[leaf]) {
        let leafs = leafsOf.get(batch);

        if (leafs === undefined) {
          leafs = [];
          leafsOf.set(batch, leafs);
        }

        leafs.push(leaf);
      }
    }

    const lists = new Map<WorldSurfaceBatch, Int16Array>();

    for (const [batch, leafs] of leafsOf) {
      const list = new Int16Array(PROBE_LIST_SIZE);

      EnvProbePlacement.MergeLists(leafs, leafLists, rank, list);
      lists.set(batch, list);
    }

    return lists;
  }

  /**
   * The probes a surface drawn once for several leafs weighs: those of all their lists, smallest projection box first,
   * cut at {@link PROBE_LIST_SIZE}. For the batches of the sorted passes ({@link EnvProbePlacement.BatchLists}) and,
   * every time a brush entity moves, its planes (`EnvProbes.probesOfLeafs`), so it allocates nothing.
   * @param leafs The leafs; one beyond the lists has none.
   * @param leafLists The lists of {@link EnvProbePlacement.InfluenceLists}, -1 after the last probe of each.
   * @param rank Each probe's place in the order, from {@link EnvProbePlacement.RankBySize}.
   * @param out Receives the list, {@link PROBE_LIST_SIZE} entries, -1 after the last.
   */
  static MergeLists(leafs: Iterable<number>, leafLists: Int16Array, rank: Int32Array, out: Int16Array): void {
    let count = 0;

    out.fill(-1);

    for (const leaf of leafs) {
      if (leaf < 0 || (leaf + 1) * PROBE_LIST_SIZE > leafLists.length) {
        continue;
      }

      for (let slot = 0; slot < PROBE_LIST_SIZE; slot++) {
        const probe = leafLists[leaf * PROBE_LIST_SIZE + slot];

        if (probe < 0) {
          break;
        }

        if (EnvProbePlacement.#listHolds(out, count, probe) || (count === PROBE_LIST_SIZE && rank[probe] > rank[out[count - 1]])) {
          continue;
        }

        // insertion by rank; a full list drops its last, the largest box
        let index = Math.min(count, PROBE_LIST_SIZE - 1);

        while (index > 0 && rank[out[index - 1]] > rank[probe]) {
          out[index] = out[index - 1];
          index--;
        }

        out[index] = probe;
        count = Math.min(count + 1, PROBE_LIST_SIZE);
      }
    }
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

      for (const face of world.iterateLeafFaces(leaf)) {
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
   * Finds the probe a batch of the sorted passes takes: the one of the lowest leaf that lists it and has one, as
   * `EnvProbes.probesOfLeafs` picks the fallback of a plane's leafs.
   * @param chains The batches of every leaf, one list per leaf.
   * @param leafProbes The probe of every leaf, from `AssignLeafs`.
   * @returns The probe of each batch, -1 where none of its leafs has one.
   */
  static AssignBatches(chains: readonly (readonly WorldSurfaceBatch[])[], leafProbes: Int16Array): Map<WorldSurfaceBatch, number> {
    const probes = new Map<WorldSurfaceBatch, number>();

    for (let leaf = 0; leaf < chains.length; leaf++) {
      for (const batch of chains[leaf]) {
        // leafs come lowest first: the first one with a probe wins
        if ((probes.get(batch) ?? -1) < 0) {
          probes.set(batch, leafProbes[leaf]);
        }
      }
    }

    return probes;
  }

  /**
   * @returns Whether the first `count` entries of a list hold a probe.
   */
  static #listHolds(list: Int16Array, count: number, probe: number): boolean {
    for (let slot = 0; slot < count; slot++) {
      if (list[slot] === probe) {
        return true;
      }
    }

    return false;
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
      const hasFaces = !world.iterateLeafFaces(leaf)[Symbol.iterator]().next().done;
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
    const faces = [...world.iterateLeafFaces(leaf)];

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
  static #rankCandidates(world: EnvProbeWorld, probes: readonly EnvProbeAnchor[], leaf: number, samples: readonly Vector[]): { byDistance: RankedProbe[]; seen: RankedProbe[] } {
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
   * Adds to every leaf the candidates of the other leafs that list one of its faces, as far as their influence reaches
   * the face (see {@link EnvProbePlacement.InfluenceLists}), until nothing changes. A candidate only ever joins a list,
   * so it ends.
   * @param reach The influence of every probe: its projection box grown by the margin.
   */
  static #agreeOnSharedFaces(world: EnvProbeWorld, candidates: Set<number>[], reach: readonly EnvProbeBox[]): void {
    const faceLeafs = new Map<EnvProbeFace, number[]>();

    for (let leaf = 0; leaf < world.leafCount; leaf++) {
      for (const face of world.iterateLeafFaces(leaf)) {
        const leafs = faceLeafs.get(face);

        if (leafs === undefined) {
          faceLeafs.set(face, [leaf]);
        } else {
          leafs.push(leaf);
        }
      }
    }

    const shared = [...faceLeafs].filter(([, leafs]) => leafs.length > 1);
    let changed = true;

    while (changed) {
      changed = false;

      for (const [face, leafs] of shared) {
        for (const leaf of leafs) {
          for (const probe of candidates[leaf]) {
            // where the weight of the probe is 0 on the whole face, the lists may differ: the shader adds nothing for it
            if (!EnvProbePlacement.#boxesOverlap(reach[probe], face)) {
              continue;
            }

            for (const other of leafs) {
              if (!candidates[other].has(probe)) {
                candidates[other].add(probe);
                changed = true;
              }
            }
          }
        }
      }
    }
  }

  /**
   * Ends a sorted list after the first probe whose projection box holds everything the leaf draws: inside its box a
   * probe weighs 1, so every probe after it weighs 0 there. A face listed by another leaf too gets the same weights from
   * both lists (the probe that covers it is in both, before the ones cut).
   * @param bounds What the leaf draws, {@link EnvProbePlacement.#drawnBounds}.
   * @returns The list, cut after the covering probe.
   */
  static #untilCovered(sorted: number[], boxes: readonly EnvProbeBox[], bounds: EnvProbeBox): number[] {
    const covering = sorted.findIndex((probe) => EnvProbePlacement.#holds(boxes[probe], bounds));

    return covering < 0 ? sorted : sorted.slice(0, covering + 1);
  }

  /**
   * @returns Whether a probe's projection box holds a box: the probe weighs 1 everywhere in it.
   */
  static #holds(box: EnvProbeBox, inner: EnvProbeBox): boolean {
    return [0, 1, 2].every((axis) => box.mins[axis] <= inner.mins[axis] && box.maxs[axis] >= inner.maxs[axis]);
  }

  /**
   * @returns The bounds of a leaf and of every face it lists: a leaf lists a face whole, also where it reaches past the
   * leaf.
   */
  static #drawnBounds(world: EnvProbeWorld, leaf: number): EnvProbeBox {
    const bounds = world.leafBounds(leaf);
    const mins = new Vector(bounds[0], bounds[1], bounds[2]);
    const maxs = new Vector(bounds[3], bounds[4], bounds[5]);

    for (const face of world.iterateLeafFaces(leaf)) {
      for (let axis = 0; axis < 3; axis++) {
        mins[axis] = Math.min(mins[axis], face.mins[axis]);
        maxs[axis] = Math.max(maxs[axis], face.maxs[axis]);
      }
    }

    return { mins, maxs };
  }

  /**
   * Not a spatial query on the map: it tests whether the influence weight ({@link EnvProbePlacement.InfluenceWeight}, a
   * box by design) can be above 0 anywhere on a face.
   * @returns Whether two boxes overlap.
   */
  static #boxesOverlap(a: EnvProbeBox, b: EnvProbeBox): boolean {
    for (let axis = 0; axis < 3; axis++) {
      if (a.mins[axis] > b.maxs[axis] || b.mins[axis] > a.maxs[axis]) {
        return false;
      }
    }

    return true;
  }

  /**
   * @param boxes The projection boxes, one per probe.
   * @returns The rank of every probe in the order the lists are sorted in: smaller projection box (by volume) first, then
   * lower index.
   */
  static RankBySize(boxes: readonly EnvProbeBox[]): Int32Array {
    const volume = (box: EnvProbeBox): number => (box.maxs[0] - box.mins[0]) * (box.maxs[1] - box.mins[1]) * (box.maxs[2] - box.mins[2]);
    const order = boxes.map((box, index) => ({ index, volume: volume(box) })).sort((a, b) => a.volume - b.volume || a.index - b.index);
    const rank = new Int32Array(boxes.length);

    for (const [position, entry] of order.entries()) {
      rank[entry.index] = position;
    }

    return rank;
  }

  /**
   * @returns 0 at 0, 1 at `edge` and beyond, smooth between: GLSL's `smoothstep(0.0, edge, value)`; a step at 0 for an
   * edge of 0.
   */
  static #smoothstep(edge: number, value: number): number {
    if (edge <= 0) {
      return value > 0 ? 1 : 0;
    }

    const t = Math.min(Math.max(value / edge, 0), 1);

    return t * t * (3 - 2 * t);
  }
}
