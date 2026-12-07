import Vector from '../../../../shared/Vector.ts';
import type { EnvProbeAnchor, EnvProbeWorld } from './EnvProbePlacement.ts';

/** The most glints a draw shows. Phase 10 sizes its uniform arrays with it. */
export const MAX_GLINTS = 8;

/** Smallest dot product of the normals of two faces that still merge into one source. */
const MERGE_MIN_DOT = 0.7;

/** Farthest a face is from the current center of a source and still merges into it, in units. */
const MERGE_DISTANCE = 48;

/** Largest radius a merged source grows to, in units. */
const MAX_MERGED_RADIUS = 64;

/** Emission (largest channel, 0..1) below which a glowing thing is not a source. */
export const MIN_EMISSION = 0.004;

/** Most sources a map keeps; the weakest are dropped past it. */
const MAX_SOURCES = 2048;

/** Farthest a light entity is from a source and still lights it, in units. */
const LINK_DISTANCE = 96;

/** Brightness of a light entity without a `light` key, and the one a source's brightness factor is relative to. */
const DEFAULT_LIGHT_VALUE = 300;

/** Range the brightness factor of a linked light is clamped to. */
const MIN_FACTOR = 0.25;
const MAX_FACTOR = 4;

/** Most sources a probe lists. */
const MAX_SOURCES_PER_PROBE = 32;

/** Most traces a probe spends finding its sources. */
const MAX_PROBE_TRACES = 96;

/** How far in front of a face the point lies that is traced to and from, so that the trace does not start in the wall. */
const FACE_OFFSET = 2;

/** Lightstyle value of a lamp at its normal brightness (`m`, 12). */
const NORMAL_STYLE_VALUE = 12;

/** Weights of the channels in a luminance, the same as the shaders' `LUMINANCE_WEIGHTS`. */
const LUMINANCE_WEIGHTS = [0.2126, 0.7152, 0.0722] as const;

/** A glowing thing of the map, as a sphere. */
export interface GlintSource {
  /** A world face (or several merged) or a static model. */
  readonly kind: 'face' | 'model';

  /** Material or model name, for the listing and for the link to a `_surface` light. */
  readonly name: string;

  /** Center of the sphere. */
  readonly center: Vector;

  /**
   * Radius of the sphere: `√(glowing area / π)` for faces, the glowing area being the faces' area times the share of
   * their texels that glow, so a lamp of which a tenth glows is a small bright sphere, not a big dim one.
   */
  readonly radius: number;

  /** The side a face glows to, `null` for a model, which glows to all sides. */
  readonly normal: Vector | null;

  /** Leaf of the point in front of the face (the center of a model). */
  readonly leaf: number;

  /** What the texture writes to the emissive output per glowing texel, 0..1 per channel. */
  readonly emission: readonly [number, number, number];

  /** The share of the faces' area (of the model's skin) that glows, 0..1. */
  readonly coverage: number;

  /** Lightstyle of the linked light, 0..63. */
  readonly style: number;

  /** Brightness factor of the linked light, 1 without one. */
  readonly factor: number;
}

/** A light entity of the map, as far as glints care. */
export interface GlintLight {
  readonly origin: Vector;

  /** `light` or `_light`, 300 by default. */
  readonly value: number;

  /** `style`, 0 by default. */
  readonly style: number;

  /** `_surface`, lower case: a light that lights every face of that texture. */
  readonly surface: string | null;
}

/** One glowing face before merging. */
export interface GlintFace {
  /** Faces merge only with faces of the same key: the material. */
  readonly key: object;
  readonly name: string;
  readonly center: Vector;
  readonly normal: Vector;
  readonly area: number;

  /** What the material emits per glowing texel (`EmissionMeasurement.emission`). */
  readonly emission: readonly [number, number, number];

  /** The share of the material's texels that glow, 0..1 (`EmissionMeasurement.coverage`). */
  readonly coverage: number;
}

/** What the sources need of the map: a subset of `EnvProbeWorld`, so `BrushEnvProbeWorld` serves. */
export type GlintWorld = Pick<EnvProbeWorld, 'leafOfPoint' | 'isRevealed' | 'traceFraction'>;

/** The glints one draw shows, as the arrays a shader uniform takes. Reused from draw to draw. */
export class GlintSelection {
  /** Center (xyz) and radius (w) of each glint. */
  readonly positions = new Float32Array(MAX_GLINTS * 4);

  /** Radiance (rgb) of each glint, w is 0. */
  readonly radiance = new Float32Array(MAX_GLINTS * 4);
}

/** A source being built from faces. */
interface Cluster {
  readonly key: object;
  readonly name: string;
  /** The glowing area. */
  area: number;
  /** The whole area of the faces. */
  faceArea: number;
  readonly center: Vector;
  readonly normal: Vector;
  readonly emission: [number, number, number];
}

const scratchScores = new Float32Array(MAX_GLINTS);
const scratchIndices = new Int32Array(MAX_GLINTS);

/**
 * @param color Red, green and blue.
 * @returns The luminance of the color.
 */
function luminanceOf(color: readonly [number, number, number]): number {
  return color[0] * LUMINANCE_WEIGHTS[0] + color[1] * LUMINANCE_WEIGHTS[1] + color[2] * LUMINANCE_WEIGHTS[2];
}

/**
 * @param source A source.
 * @returns The point lines to the source end at: in front of a face, the middle of a model.
 */
function anchorOf(source: GlintSource): Vector {
  if (source.normal === null) {
    return source.center;
  }

  return source.center.copy().add(source.normal.copy().multiply(FACE_OFFSET));
}

/**
 * Finds the glowing things of a map and decides which of them a spot of the map sees. Plain logic over a small world
 * interface, no GL: the adapter that reads the map is `Glints`.
 */
export class GlintSources {
  /**
   * Reads the light entities out of the parsed entity lump. Everything whose class is `light` or starts with `light_`
   * and has an origin counts, as for the light compilers.
   * @param entities Key-value pairs of each entity.
   * @returns The lights.
   */
  static LightsFromEntities(entities: Iterable<Record<string, string>>): GlintLight[] {
    const lights: GlintLight[] = [];

    for (const entity of entities) {
      const classname = entity.classname ?? '';

      if (classname !== 'light' && !classname.startsWith('light_')) {
        continue;
      }

      const origin = GlintSources.#parseOrigin(entity.origin);

      if (origin === null) {
        continue;
      }

      const style = parseInt(entity.style ?? '', 10);

      lights.push({
        origin,
        value: GlintSources.#parseValue(entity.light ?? entity._light),
        style: style >= 0 && style <= 63 ? style : 0,
        surface: entity._surface !== undefined && entity._surface !== '' ? entity._surface.toLowerCase() : null,
      });
    }

    return lights;
  }

  /**
   * Merges the neighboring faces of one material that face the same way into one source each, so that a lamp built from
   * six faces is one source. Greedy, in input order. A source's size is the glowing area of its faces (area times
   * coverage), its emission their emission weighted by that area: the same power as the whole faces at their average.
   * @param faces The glowing faces.
   * @param world The map, for the leaf of each source.
   * @returns The sources, with style 0 and factor 1.
   */
  static MergeFaces(faces: readonly GlintFace[], world: GlintWorld): GlintSource[] {
    const clusters: Cluster[] = [];

    for (const face of faces) {
      if (Math.max(face.emission[0], face.emission[1], face.emission[2]) < MIN_EMISSION || !(face.area * face.coverage > 0)) {
        continue;
      }

      const cluster = clusters.find((candidate) => GlintSources.#accepts(candidate, face));

      if (cluster === undefined) {
        clusters.push(GlintSources.#startCluster(face));
      } else {
        GlintSources.#addToCluster(cluster, face);
      }
    }

    const sources = clusters.map((cluster) => GlintSources.#sourceOf(cluster, world));

    if (sources.length <= MAX_SOURCES) {
      return sources;
    }

    const power = (source: GlintSource): number => luminanceOf(source.emission) * source.radius * source.radius;
    const kept = new Set(sources.map((source, index) => ({ source, index })).sort((a, b) => power(b.source) - power(a.source)).slice(0, MAX_SOURCES).map((entry) => entry.index));

    return sources.filter((_source, index) => kept.has(index));
  }

  /**
   * Gives each source the style and brightness of the light that describes it: the nearest `_surface` light of its
   * texture, else the nearest light entity within 96 units that has a clear line to it. A source without one stays as it
   * was.
   * @param sources The sources, not changed.
   * @param lights The light entities of the map.
   * @param world The map, for the traces.
   * @returns New sources.
   */
  static LinkLights(sources: readonly GlintSource[], lights: readonly GlintLight[], world: GlintWorld): GlintSource[] {
    return sources.map((source) => {
      const light = GlintSources.#lightOf(source, lights, world);

      if (light === null) {
        return source;
      }

      return { ...source, style: light.style, factor: Math.min(Math.max(light.value / DEFAULT_LIGHT_VALUE, MIN_FACTOR), MAX_FACTOR) };
    });
  }

  /**
   * Lists, for each probe, the sources it sees: in a leaf its leaf reveals and with a clear line from its origin. The
   * strongest as seen from the probe come first in line for the traces, and 32 are kept at most.
   * @param sources The sources.
   * @param probes The probes.
   * @param world The map, for visibility and traces.
   * @returns Per probe the indices into `sources`, ascending.
   */
  static ForProbes(sources: readonly GlintSource[], probes: readonly EnvProbeAnchor[], world: GlintWorld): Int32Array[] {
    const anchors = sources.map((source) => anchorOf(source));

    return probes.map((probe) => {
      const ranked: { index: number; score: number }[] = [];

      sources.forEach((source, index) => {
        if (!world.isRevealed(probe.leaf, source.leaf)) {
          return;
        }

        const distance = probe.origin.distanceTo(source.center);
        const radiusSquared = source.radius * source.radius;

        ranked.push({ index, score: luminanceOf(source.emission) * source.factor * radiusSquared / Math.max(distance * distance, radiusSquared) });
      });

      ranked.sort((a, b) => b.score - a.score);

      const kept: number[] = [];
      let traces = 0;

      for (const entry of ranked) {
        if (kept.length >= MAX_SOURCES_PER_PROBE || traces >= MAX_PROBE_TRACES) {
          break;
        }

        traces++;

        if (world.traceFraction(probe.origin, anchors[entry.index]) >= 1) {
          kept.push(entry.index);
        }
      }

      return Int32Array.from(kept.sort((a, b) => a - b));
    });
  }

  /**
   * Picks the strongest glints a point sees out of the lists of its probes, at the current lightstyle values. Runs once
   * per model draw: allocates nothing.
   * @param sources The sources.
   * @param lists The lists of the probes of the draw (`null` entries are skipped); a source in two of them counts once.
   * @param point The point the glints are seen at, the model's position.
   * @param styleValues The current value of each lightstyle, 12 being a lamp at normal brightness.
   * @param out Receives centers, radii and radiances of the kept glints.
   * @returns The number of glints written to `out`.
   */
  static Select(sources: readonly GlintSource[], lists: readonly (Int32Array | null)[], point: Vector, styleValues: ArrayLike<number>, out: GlintSelection): number {
    let count = 0;

    for (let listIndex = 0; listIndex < lists.length; listIndex++) {
      const list = lists[listIndex];

      if (list === null) {
        continue;
      }

      for (let position = 0; position < list.length; position++) {
        const index = list[position];

        if (listIndex > 0 && GlintSources.#listed(lists, listIndex, index)) {
          continue;
        }

        const score = GlintSources.#scoreOf(sources[index], point, styleValues);

        if (score > 0) {
          count = GlintSources.#insert(index, score, count);
        }
      }
    }

    for (let slot = 0; slot < count; slot++) {
      GlintSources.#write(sources[scratchIndices[slot]], point, styleValues, out, slot);
    }

    return count;
  }

  static #parseOrigin(value: string | undefined): Vector | null {
    const parts = (value ?? '').trim().split(/\s+/).map(Number);

    if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
      return null;
    }

    return new Vector(parts[0], parts[1], parts[2]);
  }

  /**
   * @param value A `light` or `_light` value; `_light` may be "r g b intensity".
   * @returns The intensity, 300 for a missing or unusable one.
   */
  static #parseValue(value: string | undefined): number {
    const parts = (value ?? '').trim().split(/\s+/);
    const parsed = parseFloat(parts[parts.length - 1]);

    return Number.isFinite(parsed) ? parsed : DEFAULT_LIGHT_VALUE;
  }

  static #accepts(cluster: Cluster, face: GlintFace): boolean {
    if (cluster.key !== face.key) {
      return false;
    }

    const normal = GlintSources.#clusterNormal(cluster);

    if (normal.dot(face.normal) < MERGE_MIN_DOT) {
      return false;
    }

    const center = cluster.center.copy().multiply(1 / cluster.area);

    if (center.distanceTo(face.center) > MERGE_DISTANCE) {
      return false;
    }

    return Math.sqrt((cluster.area + face.area * face.coverage) / Math.PI) <= MAX_MERGED_RADIUS;
  }

  static #clusterNormal(cluster: Cluster): Vector {
    const normal = cluster.normal.copy();

    normal.normalize();

    return normal;
  }

  static #startCluster(face: GlintFace): Cluster {
    const cluster: Cluster = {
      key: face.key,
      name: face.name,
      area: 0,
      faceArea: 0,
      center: new Vector(),
      normal: new Vector(),
      emission: [0, 0, 0],
    };

    GlintSources.#addToCluster(cluster, face);

    return cluster;
  }

  /**
   * Adds a face to a cluster. The area is the glowing area; the vectors and emission hold sums weighted by it until
   * {@link GlintSources.#sourceOf}.
   */
  static #addToCluster(cluster: Cluster, face: GlintFace): void {
    const glowingArea = face.area * face.coverage;

    cluster.area += glowingArea;
    cluster.faceArea += face.area;
    cluster.center.add(face.center.copy().multiply(glowingArea));
    cluster.normal.add(face.normal.copy().multiply(glowingArea));

    for (let channel = 0; channel < 3; channel++) {
      cluster.emission[channel] += face.emission[channel] * glowingArea;
    }
  }

  static #sourceOf(cluster: Cluster, world: GlintWorld): GlintSource {
    const center = cluster.center.copy().multiply(1 / cluster.area);
    const normal = GlintSources.#clusterNormal(cluster);
    const emission: [number, number, number] = [cluster.emission[0] / cluster.area, cluster.emission[1] / cluster.area, cluster.emission[2] / cluster.area];

    return {
      kind: 'face',
      name: cluster.name,
      center,
      radius: Math.sqrt(cluster.area / Math.PI),
      normal,
      leaf: world.leafOfPoint(center.copy().add(normal.copy().multiply(FACE_OFFSET))),
      emission,
      coverage: cluster.area / cluster.faceArea,
      style: 0,
      factor: 1,
    };
  }

  static #lightOf(source: GlintSource, lights: readonly GlintLight[], world: GlintWorld): GlintLight | null {
    const point = anchorOf(source);
    const name = source.name.toLowerCase();
    let best: GlintLight | null = null;
    let bestDistance = Infinity;

    if (source.kind === 'face') {
      for (const light of lights) {
        const distance = light.origin.distanceTo(source.center);

        if (light.surface === name && distance < bestDistance) {
          best = light;
          bestDistance = distance;
        }
      }

      if (best !== null) {
        return best;
      }
    }

    for (const light of lights) {
      const distance = light.origin.distanceTo(point);

      if (distance <= LINK_DISTANCE && distance < bestDistance && world.traceFraction(point, light.origin) >= 1) {
        best = light;
        bestDistance = distance;
      }
    }

    return best;
  }

  /** @returns Whether an index is in one of the lists before `listIndex`. */
  static #listed(lists: readonly (Int32Array | null)[], listIndex: number, index: number): boolean {
    for (let earlier = 0; earlier < listIndex; earlier++) {
      const list = lists[earlier];

      if (list !== null && list.includes(index)) {
        return true;
      }
    }

    return false;
  }

  /**
   * @returns The facing of a source toward a point (1 for a model, 0 or less when the point is behind the face), 0 when
   * the point is in the center.
   */
  static #facingOf(source: GlintSource, point: Vector): number {
    if (source.normal === null) {
      return 1;
    }

    const dx = point[0] - source.center[0];
    const dy = point[1] - source.center[1];
    const dz = point[2] - source.center[2];
    const length = Math.sqrt(dx * dx + dy * dy + dz * dz);

    if (length < 0.0001) {
      return 1;
    }

    return (source.normal[0] * dx + source.normal[1] * dy + source.normal[2] * dz) / length;
  }

  static #scoreOf(source: GlintSource, point: Vector, styleValues: ArrayLike<number>): number {
    const facing = GlintSources.#facingOf(source, point);
    const styleScale = (styleValues[source.style] ?? 0) / NORMAL_STYLE_VALUE;

    if (facing <= 0 || styleScale <= 0) {
      return 0;
    }

    const dx = point[0] - source.center[0];
    const dy = point[1] - source.center[1];
    const dz = point[2] - source.center[2];
    const radiusSquared = source.radius * source.radius;

    return luminanceOf(source.emission) * source.factor * styleScale * facing * radiusSquared / Math.max(dx * dx + dy * dy + dz * dz, radiusSquared);
  }

  /**
   * Inserts a candidate into the sorted scratch of the best ones.
   * @returns The new number of entries.
   */
  static #insert(index: number, score: number, count: number): number {
    let slot = count < MAX_GLINTS ? count : MAX_GLINTS - 1;

    if (count >= MAX_GLINTS && score <= scratchScores[slot]) {
      return count;
    }

    while (slot > 0 && scratchScores[slot - 1] < score) {
      scratchScores[slot] = scratchScores[slot - 1];
      scratchIndices[slot] = scratchIndices[slot - 1];
      slot--;
    }

    scratchScores[slot] = score;
    scratchIndices[slot] = index;

    return Math.min(count + 1, MAX_GLINTS);
  }

  static #write(source: GlintSource, point: Vector, styleValues: ArrayLike<number>, out: GlintSelection, slot: number): void {
    const scale = source.factor * ((styleValues[source.style] ?? 0) / NORMAL_STYLE_VALUE) * GlintSources.#facingOf(source, point);
    const offset = slot * 4;

    out.positions[offset] = source.center[0];
    out.positions[offset + 1] = source.center[1];
    out.positions[offset + 2] = source.center[2];
    out.positions[offset + 3] = source.radius;
    out.radiance[offset] = source.emission[0] * scale;
    out.radiance[offset + 1] = source.emission[1] * scale;
    out.radiance[offset + 2] = source.emission[2] * scale;
    out.radiance[offset + 3] = 0;
  }
}

export default GlintSources;
