/**
 * Measures the influence lists of the reflection probes of a map: how many probes each leaf weighs, which leafs have
 * more candidates than fit, whether the leafs that list one face agree on the probes that reach it, and how much face
 * area falls to the fallback probe.
 *
 * Dev tool for `plans/reflections-rework.md` (Phase R3), not wired into any npm script:
 *
 *   node --import tsx scripts/measure-probe-influence.mts data/hellwave/maps/hw_doom.bsp [--margin 64] [--spacing 512] [--max 128]
 *
 * It places the probes as `EnvProbes.NewMap` does with the cvars at the given values (the `env_cubemap` entities, else
 * the automatic placement with the worldspawn's `_qs_envprobe_spacing` over `--spacing`) and runs the same
 * `EnvProbePlacement.Assign`. The face area is sampled: per face its center, its corners moved a tenth toward the
 * center and the centroid of each triangle of its fan, all weighed by the face's area.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

// Mod.ts has to be evaluated before BSP2Loader, see test/common/bsp29-loader.test.ts.
import '../source/engine/common/Mod.ts';
import { BSP29Loader } from '../source/engine/common/model/loaders/BSP29Loader.ts';
import { BSP2Loader } from '../source/engine/common/model/loaders/BSP2Loader.ts';
import type { BrushModel } from '../source/engine/common/model/BSP.ts';
import COM from '../source/engine/common/Com.ts';
import Vector from '../source/shared/Vector.ts';
import { content } from '../source/shared/Defs.ts';
import ClientCollision from '../source/engine/client/ClientCollision.ts';
import { ClientCollisionModelSource } from '../source/engine/client/ClientCollisionModelSource.ts';
import { BrushEnvProbeWorld, PROJECTION_REACH } from '../source/engine/client/renderer/lighting/EnvProbes.ts';
import { MAX_PROBE_LAYERS } from '../source/engine/client/renderer/lighting/EnvProbeAtlas.ts';
import { EnvProbePlacement, PROBE_LIST_SIZE, type EnvProbeBox, type EnvProbeSite } from '../source/engine/client/renderer/lighting/EnvProbePlacement.ts';
import { createModelLoadContext } from '../test/support/modelContext.ts';

/** Below this a probe's weight is not read by the shader (`PROBE_MIN_WEIGHT` in `envprobe.glsl`). */
const MIN_WEIGHT = 0.004;

/** The options of the command line. */
interface Options {
  readonly files: string[];
  readonly margin: number;
  readonly spacing: number;
  readonly max: number;
}

/** A face of the world, as this script measures it. */
interface MeasuredFace {
  readonly corners: Vector[];
  readonly area: number;
  readonly box: EnvProbeBox;
  readonly leafs: number[];
}

/**
 * @returns The options, with the cvars' defaults.
 */
function parseOptions(argv: readonly string[]): Options {
  const files: string[] = [];
  const numbers: Record<string, number> = { margin: 64, spacing: 512, max: 128 };

  for (let index = 0; index < argv.length; index++) {
    const name = argv[index].startsWith('--') ? argv[index].slice(2) : null;

    if (name !== null && name in numbers) {
      numbers[name] = Number(argv[++index]);
    } else {
      files.push(argv[index]);
    }
  }

  return { files, margin: numbers.margin, spacing: numbers.spacing, max: numbers.max };
}

/**
 * @returns The map, loaded the way a server loads it.
 */
async function loadModel(file: string): Promise<BrushModel> {
  const data = await fs.readFile(file);
  const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  const magic = data.toString('latin1', 0, 4);
  const context = createModelLoadContext();
  const loader = magic === 'BSP2' || magic === '2PSB' ? new BSP2Loader(context) : new BSP29Loader(context);

  return await loader.load(buffer, `maps/${path.basename(file)}`) as BrushModel;
}

/**
 * @returns The sites `EnvProbes.#placeSites` would choose with the cvars at the given values.
 */
function placeSites(model: BrushModel, world: BrushEnvProbeWorld, options: Options): EnvProbeSite[] {
  const requested = EnvProbePlacement.FromEntities(COM.ParseEntityLump(model.entities));

  if (requested.length > 0) {
    return requested.slice(0, MAX_PROBE_LAYERS);
  }

  const override = parseFloat(model.worldspawnInfo._qs_envprobe_spacing ?? '');

  return EnvProbePlacement.Automatic(world, override > 0 ? override : options.spacing, Math.min(options.max, MAX_PROBE_LAYERS));
}

/**
 * @returns Every face the leafs list, with its corners, area, bounds and listing leafs.
 */
function measuredFaces(model: BrushModel): MeasuredFace[] {
  const byIndex = new Map<number, MeasuredFace>();
  const leafs = model.leafTable;

  for (let leaf = 0; leaf < leafs.count; leaf++) {
    for (let mark = 0; mark < leafs.numMarkSurfaces[leaf]; mark++) {
      const faceIndex = model.marksurfaces[leafs.firstMarkSurfaces[leaf] + mark];
      let face = byIndex.get(faceIndex);

      if (face === undefined) {
        face = describeFace(model, faceIndex);
        byIndex.set(faceIndex, face);
      }

      face.leafs.push(leaf);
    }
  }

  return [...byIndex.values()];
}

/**
 * @returns A face with its corners, area and bounds, listed by no leaf yet.
 */
function describeFace(model: BrushModel, faceIndex: number): MeasuredFace {
  const face = model.faces[faceIndex];
  const corners: Vector[] = [];

  for (let index = 0; index < face.numedges; index++) {
    const edge = model.surfedges[face.firstedge + index];

    corners.push(model.vertexes[edge >= 0 ? model.edges[edge][0] : model.edges[-edge][1]].copy());
  }

  const mins = new Vector(Infinity, Infinity, Infinity);
  const maxs = new Vector(-Infinity, -Infinity, -Infinity);

  for (const corner of corners) {
    for (let axis = 0; axis < 3; axis++) {
      mins[axis] = Math.min(mins[axis], corner[axis]);
      maxs[axis] = Math.max(maxs[axis], corner[axis]);
    }
  }

  let area = 0;

  for (let index = 1; index + 1 < corners.length; index++) {
    const a = corners[index].copy().subtract(corners[0]);
    const b = corners[index + 1].copy().subtract(corners[0]);

    area += a.cross(b).len() / 2;
  }

  return { corners, area, box: { mins, maxs }, leafs: [] };
}

/**
 * @returns The points a face is sampled at.
 */
function samplePoints(face: MeasuredFace): Vector[] {
  const center = new Vector();

  for (const corner of face.corners) {
    center.add(corner);
  }

  center.multiply(1 / Math.max(face.corners.length, 1));

  const points = [center];

  for (const corner of face.corners) {
    points.push(corner.copy().multiply(0.9).add(center.copy().multiply(0.1)));
  }

  for (let index = 1; index + 1 < face.corners.length; index++) {
    points.push(face.corners[0].copy().add(face.corners[index]).add(face.corners[index + 1]).multiply(1 / 3));
  }

  return points;
}

/**
 * @returns The weight of every probe of a list at a point, as `envProbeBlend` computes them, those of at least the
 * shader's threshold.
 */
function probeWeights(list: ArrayLike<number>, boxes: readonly EnvProbeBox[], margin: number, point: Vector): Map<number, number> {
  const weights = new Map<number, number>();
  let remaining = 1;

  for (let slot = 0; slot < PROBE_LIST_SIZE; slot++) {
    const probe = list[slot];

    if (probe < 0) {
      continue;
    }

    const weight = EnvProbePlacement.InfluenceWeight(boxes[probe], margin, point) * remaining;

    remaining -= weight;

    if (weight >= MIN_WEIGHT) {
      weights.set(probe, weight);
    }
  }

  return weights;
}

/**
 * @returns Whether two sets of weights name the same probes with weights within the shader's threshold.
 */
function sameWeights(a: Map<number, number>, b: Map<number, number>): boolean {
  return a.size === b.size && [...a].every(([probe, weight]) => Math.abs(weight - (b.get(probe) ?? 0)) < MIN_WEIGHT);
}

/**
 * @returns What the fallback weighs at a point, as `envProbeBlend` computes it: what the list leaves.
 */
function fallbackWeight(list: ArrayLike<number>, boxes: readonly EnvProbeBox[], margin: number, point: Vector): number {
  let remaining = 1;

  for (let slot = 0; slot < PROBE_LIST_SIZE; slot++) {
    const probe = list[slot];

    if (probe >= 0) {
      remaining -= EnvProbePlacement.InfluenceWeight(boxes[probe], margin, point) * remaining;
    }
  }

  return remaining;
}

/**
 * @returns `part` as a percentage of `whole`.
 */
function percent(part: number, whole: number): string {
  return `${(100 * part / Math.max(whole, 1e-9)).toFixed(1)}%`;
}

/**
 * Prints the report for one map.
 */
async function measure(file: string, options: Options): Promise<void> {
  const model = await loadModel(file);
  const world = new BrushEnvProbeWorld(model, new ClientCollision(new ClientCollisionModelSource(() => ({ worldmodel: model, model_precache: [] }))));
  const started = performance.now();
  const sites = placeSites(model, world, options);
  const { primary, boxes, influence } = EnvProbePlacement.Assign(world, sites, PROJECTION_REACH, options.margin);
  const elapsed = performance.now() - started;
  const lists = influence.leafLists;
  const listOf = (leaf: number): Int16Array => lists.subarray(leaf * PROBE_LIST_SIZE, (leaf + 1) * PROBE_LIST_SIZE);

  console.log(`\n${file}`);
  console.log(`  ${sites.length} probes (${sites.filter((site) => site.fromEntity).length} from entities), margin ${options.margin}, placed and assigned in ${elapsed.toFixed(0)} ms`);

  // list sizes over the leafs that draw something
  const sizes = new Array<number>(PROBE_LIST_SIZE + 1).fill(0);
  let drawing = 0;

  for (let leaf = 0; leaf < model.leafTable.count; leaf++) {
    if (model.leafTable.numMarkSurfaces[leaf] === 0 || model.leafTable.contents[leaf] === content.CONTENT_SOLID) {
      continue;
    }

    drawing++;
    sizes[[...listOf(leaf)].filter((probe) => probe >= 0).length]++;
  }

  console.log(`  list sizes over ${drawing} leafs with faces: ${sizes.map((count, size) => `${size}: ${count}`).join(', ')}`);
  console.log(`  leafs with more than ${PROBE_LIST_SIZE} candidates (cut): ${influence.overflows.length}`);

  // agreement of the leafs that list one face: the weights each of their lists gives at the face's points
  const faces = measuredFaces(model);
  const shared = faces.filter((face) => face.leafs.length > 1);
  const cut = new Set(influence.overflows);
  let disagree = 0;
  let disagreeUncut = 0;
  let fallbacksDiffer = 0;

  for (const face of shared) {
    const points = samplePoints(face);
    const weightsOf = (leaf: number): Map<number, number>[] => points.map((point) => probeWeights(listOf(leaf), boxes, options.margin, point));
    const [first, ...others] = face.leafs.map(weightsOf);

    if (others.some((weights) => weights.some((map, index) => !sameWeights(map, first[index])))) {
      disagree++;

      if (!face.leafs.some((leaf) => cut.has(leaf))) {
        disagreeUncut++;
      }
    }

    if (new Set(face.leafs.map((leaf) => primary[leaf])).size > 1) {
      fallbacksDiffer++;
    }
  }

  console.log(`  faces listed by two or more leafs: ${shared.length} of ${faces.length}; whose leafs weigh a probe differently somewhere on the face: ${disagree}, of them with no cut list among the leafs: ${disagreeUncut} (must be 0); whose leafs have different fallbacks: ${fallbacksDiffer}`);

  // the area the fallback weighs on, and where that can switch with the camera (the listing leafs' fallbacks differ)
  let totalArea = 0;
  let fallbackArea = 0;
  let fallbackWeighed = 0;
  let switchingArea = 0;
  let emptyArea = 0;

  for (const face of faces) {
    const points = samplePoints(face);
    const share = face.area / points.length;
    const leaf = face.leafs[0];
    const differ = new Set(face.leafs.map((other) => primary[other])).size > 1;

    for (const point of points) {
      const weight = fallbackWeight(listOf(leaf), boxes, options.margin, point);

      totalArea += share;

      if (weight >= MIN_WEIGHT) {
        fallbackArea += share;
        fallbackWeighed += weight * share;

        if (differ) {
          switchingArea += share;
        }

        if (primary[leaf] < 0) {
          emptyArea += share;
        }
      }
    }
  }

  console.log(`  face area where the fallback weighs: ${percent(fallbackArea, totalArea)} (its mean weight there ${(fallbackWeighed / Math.max(fallbackArea, 1e-9)).toFixed(2)}); of all area, where that fallback can switch with the camera: ${percent(switchingArea, totalArea)}; with no probe at all: ${percent(emptyArea, totalArea)}`);
}

const options = parseOptions(process.argv.slice(2));

if (options.files.length === 0) {
  console.error('Usage: node --import tsx scripts/measure-probe-influence.mts <map.bsp> [more.bsp ...] [--margin 64] [--spacing 512] [--max 64]');
  process.exit(1);
}

for (const file of options.files) {
  await measure(file, options);
}
