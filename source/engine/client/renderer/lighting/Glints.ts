import Vector from '../../../../shared/Vector.ts';
import COM from '../../../common/Com.ts';
import Con from '../../../common/Console.ts';
import { AliasModel } from '../../../common/model/AliasModel.ts';
import type { BrushModel } from '../../../common/model/BSP.ts';
import { clientRuntimeState, clientStaticState } from '../../ClientState.ts';
import type { ClientEdict } from '../../ClientEntities.ts';
import GL, { type GLProgramInfo, type GLTexture } from '../../GL.ts';
import { eventBus } from '../../../common/EventBus.ts';
import { BaseMaterial, MaterialFlags, PBRMaterial, QuakeMaterial } from '../models/Materials.ts';
import { resolveMaterialLuminanceTexture } from '../models/MaterialBinder.ts';
import { getEntityBloomEmissiveScale } from '../postprocess/BloomEffect.ts';
import DefaultTextures from '../resources/DefaultTextures.ts';
import EmissionMeter, { type EmissionMeasurement } from './EmissionMeter.ts';
import rendererCvars from '../resources/RendererCvars.ts';
import EnvProbeBaker from './EnvProbeBaker.ts';
import LightStyles from './LightStyles.ts';
import type { EnvProbeAnchor } from './EnvProbePlacement.ts';
import { GlintSelection, GlintSources, MAX_GLINTS, MIN_EMISSION, type GlintFace, type GlintLight, type GlintSource, type GlintWorld } from './GlintSources.ts';

/** Smallest radius of a model source, in units. */
const MIN_MODEL_RADIUS = 2;

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

/** The radiance of the selection scaled by `r_envprobe_glints`, what is uploaded. */
const scaledRadiance = new Float32Array(MAX_GLINTS * 4);

/** What {@link Glints.bind} selected for the draw. */
const selection = new GlintSelection();

/** Scratch: the source lists of the probes of a draw, the list's then the fallback's, `null` for none. */
const sourceLists: (Int32Array | null)[] = [];


/**
 * The glint sources of the loaded map: its glowing faces and its glowing static decorations as spheres, linked to the
 * light entities that describe them, and listed per reflection probe. The logic is `GlintSources`; this reads the map.
 * Faces are found when the map loads, decorations once the server has sent them (`Update`).
 */
export class Glints {
  static #faceSources: GlintSource[] = [];
  static #modelSources: GlintSource[] = [];
  static #sources: readonly GlintSource[] = [];
  static #lists: Int32Array[] = [];
  static #lights: GlintLight[] = [];
  static #probes: readonly EnvProbeAnchor[] = [];
  static #world: GlintWorld | null = null;
  static #builtStatics = -1;

  /**
   * Every source of the map: the faces first, then the decorations.
   * @returns The sources, indexed by the probe lists.
   */
  static get sources(): readonly GlintSource[] {
    return Glints.#sources;
  }

  /**
   * Finds the glowing faces of a map and lists the sources per probe. Runs at the end of `EnvProbes.NewMap`.
   * @param worldmodel The world.
   * @param world The map as the placement reads it.
   * @param probes The probes of the map.
   */
  static NewMap(worldmodel: BrushModel, world: GlintWorld, probes: readonly EnvProbeAnchor[]): void {
    Glints.Clear();

    if (probes.length === 0) {
      return;
    }

    const started = performance.now();

    Glints.#world = world;
    Glints.#probes = probes;
    Glints.#lights = GlintSources.LightsFromEntities(COM.ParseEntityLump(worldmodel.entities));
    Glints.#faceSources = GlintSources.LinkLights(GlintSources.MergeFaces(Glints.#glowingFaces(worldmodel), world), Glints.#lights, world);
    Glints.#rebuildLists();

    Con.DPrint(`Glint sources: ${Glints.#faceSources.length} faces in ${(performance.now() - started).toFixed(1)} ms\n`);
  }

  /**
   * Adds the static decorations once the server has sent them, and again when their number changes. Runs once a frame,
   * after the bake step, because it may draw (measuring a skin).
   */
  static Update(): void {
    const statics = clientRuntimeState.clientEntities.static_entities;

    if (Glints.#world === null || clientStaticState.signon !== 4 || statics.length === Glints.#builtStatics) {
      return;
    }

    const started = performance.now();
    const sources: GlintSource[] = [];

    for (const entity of statics) {
      const source = EnvProbeBaker.IsStaticDecoration(entity) ? Glints.#modelSource(entity) : null;

      if (source !== null) {
        sources.push(source);
      }
    }

    Glints.#builtStatics = statics.length;
    Glints.#modelSources = GlintSources.LinkLights(sources, Glints.#lights, Glints.#world);
    Glints.#rebuildLists();

    Con.DPrint(`Glint sources: ${Glints.#modelSources.length} models in ${(performance.now() - started).toFixed(1)} ms\n`);
  }

  /**
   * Gives a model program the glints of one draw: the strongest {@link MAX_GLINTS} sources of the entity's probes,
   * seen from `point`, with their current lightstyle value, as `uGlintPosition`, `uGlintRadiance` and `uGlintCount`.
   * The radiance is scaled by `r_envprobe_glints` in a copy, `selection` stays unscaled. Count 0 (nothing else written)
   * while baking, with `r_envprobe_glints` or `r_envprobe` at 0 and without any probe, so a count of an earlier draw
   * never survives into one of those.
   * @param program A model program with the glint uniforms.
   * @param point The point the entity is lit at.
   * @param list The probes the entity weighs (`EnvProbes.probesOfLeaf`), -1 unused.
   * @param fallback Index of the probe it falls back to, -1 for none.
   */
  static bind(program: GLProgramInfo, point: Vector, list: ArrayLike<number>, fallback: number): void {
    const scale = rendererCvars.envProbeGlints.value;
    let any = fallback >= 0;

    for (let slot = 0; slot < list.length; slot++) {
      sourceLists[slot] = list[slot] >= 0 ? Glints.listOf(list[slot]) : null;
      any ||= list[slot] >= 0;
    }

    sourceLists.length = list.length;
    sourceLists.push(fallback >= 0 ? Glints.listOf(fallback) : null);

    if (EnvProbeBaker.baking || scale <= 0 || rendererCvars.envProbe.value === 0 || !any) {
      gl.uniform1i(program.uGlintCount!, 0);

      return;
    }

    const count = GlintSources.Select(Glints.#sources, sourceLists, point, LightStyles.lightstylevalue_a, selection);

    if (count > 0) {
      const used = count * 4;

      for (let index = 0; index < used; index++) {
        scaledRadiance[index] = selection.radiance[index] * scale;
      }

      gl.uniform4fv(program['uGlintPosition[0]']!, selection.positions);
      gl.uniform4fv(program['uGlintRadiance[0]']!, scaledRadiance);
    }

    gl.uniform1i(program.uGlintCount!, count);
  }

  /**
   * Forgets the sources, for a disconnect and before the next map.
   */
  static Clear(): void {
    Glints.#faceSources = [];
    Glints.#modelSources = [];
    Glints.#sources = [];
    Glints.#lists = [];
    Glints.#lights = [];
    Glints.#probes = [];
    Glints.#world = null;
    Glints.#builtStatics = -1;
    EmissionMeter.ForgetMeasurements();
  }

  /**
   * @param probe Index into `EnvProbes.probes`.
   * @returns The indices into {@link Glints.sources} the probe sees, `null` for an unknown probe.
   */
  static listOf(probe: number): Int32Array | null {
    return Glints.#lists[probe] ?? null;
  }

  /** `r_envprobe_glint_list`: prints every glint source and in how many probes it is listed. */
  static List_f(this: void): void {
    const sources = Glints.#sources;

    Con.Print(`${sources.length} glint sources (${Glints.#faceSources.length} faces, ${Glints.#modelSources.length} models)\n`);

    sources.forEach((source, index) => {
      const probes = Glints.#lists.filter((list) => list.includes(index)).length;
      const center = source.center;
      const emission = source.emission.map((channel) => channel.toFixed(2)).join(' ');

      Con.Print(`${index}: ${source.kind} ${source.name} at ${center[0].toFixed(0)} ${center[1].toFixed(0)} ${center[2].toFixed(0)}, radius ${source.radius.toFixed(1)}, emission ${emission}, coverage ${source.coverage.toFixed(3)}, style ${source.style}, factor ${source.factor.toFixed(2)}, in ${probes} probes\n`);
    });
  }

  static #rebuildLists(): void {
    Glints.#sources = [...Glints.#faceSources, ...Glints.#modelSources];
    Glints.#lists = Glints.#world === null ? [] : GlintSources.ForProbes(Glints.#sources, Glints.#probes, Glints.#world);
  }

  /**
   * @returns The faces of the world whose material glows, with center, normal and area from their vertices.
   */
  static #glowingFaces(worldmodel: BrushModel): GlintFace[] {
    const emissions = new Map<BaseMaterial, EmissionMeasurement | null>();
    const faces: GlintFace[] = [];

    for (const face of worldmodel.facesIter()) {
      const material = worldmodel.textures[face.texture];

      if (face.sky || face.turbulent || material === undefined) {
        continue;
      }

      let measurement = emissions.get(material);

      if (measurement === undefined) {
        measurement = Glints.#measureMaterial(material);
        emissions.set(material, measurement);
      }

      if (measurement === null) {
        continue;
      }

      const corners: Vector[] = [];

      for (let index = 0; index < face.numedges; index++) {
        const edge = worldmodel.surfedges[face.firstedge + index];

        corners.push(worldmodel.vertexes[edge >= 0 ? worldmodel.edges[edge][0] : worldmodel.edges[-edge][1]]);
      }

      faces.push({ key: material, name: material.name, center: Glints.#centerOf(corners), normal: face.normal, area: Glints.#areaOf(corners), emission: measurement.emission, coverage: measurement.coverage });
    }

    return faces;
  }

  /**
   * @returns How much a material glows, `null` when it does not glow at all.
   */
  static #measureMaterial(material: BaseMaterial): EmissionMeasurement | null {
    const flags = material.flags;

    if ((flags & (MaterialFlags.MF_SKY | MaterialFlags.MF_TURBULENT | MaterialFlags.MF_SKIP)) !== 0) {
      return null;
    }

    let diffuse: GLTexture | null = null;
    let luminance: GLTexture | null = null;

    if (material instanceof QuakeMaterial) {
      diffuse = material.texture;
      luminance = material.luminanceTexture;
    } else if (material instanceof PBRMaterial) {
      diffuse = material.diffuse;
      luminance = material.luminance;
    }

    if (diffuse === null) {
      return null;
    }

    const resolved = resolveMaterialLuminanceTexture(flags, luminance, diffuse, DefaultTextures.blacktexture);

    if (resolved === DefaultTextures.blacktexture) {
      return null;
    }

    const measurement = EmissionMeter.Measure(diffuse, resolved, 0);
    const emission = measurement.emission;

    return Math.max(emission[0], emission[1], emission[2]) < MIN_EMISSION ? null : measurement;
  }

  /**
   * @returns The source of a static decoration that glows (fullbright effect or a luminance layer in its skin), else `null`.
   */
  static #modelSource(entity: ClientEdict): GlintSource | null {
    const model = entity.model;

    if (!(model instanceof AliasModel) || Glints.#world === null) {
      return null;
    }

    const entry = model.skins[entity.skinnum] ?? model.skins[0];
    const skin = entry === undefined ? undefined : (entry.group ? entry.skins[0] : entry);
    const bias = getEntityBloomEmissiveScale(entity.effects);

    if (skin?.texturenum === undefined || skin.texturenum === null || (bias === 0 && !skin.luminanceTexture)) {
      return null;
    }

    const { emission, coverage } = EmissionMeter.Measure(skin.texturenum, skin.luminanceTexture ?? DefaultTextures.blacktexture, bias);

    if (Math.max(emission[0], emission[1], emission[2]) < MIN_EMISSION) {
      return null;
    }

    const middle = model.mins.copy().add(model.maxs).multiply(0.5);
    const center = entity.origin.copy().add(middle);
    const extent = model.maxs.copy().subtract(model.mins);

    return {
      kind: 'model',
      name: model.name,
      center,
      // the sphere of the glowing share of the skin: the same power, smaller and brighter
      radius: Math.max(Math.min(extent[0], extent[1], extent[2]) / 2 * Math.sqrt(coverage), MIN_MODEL_RADIUS),
      normal: null,
      leaf: Glints.#world.leafOfPoint(center),
      emission,
      coverage,
      style: 0,
      factor: 1,
    };
  }

  static #centerOf(corners: readonly Vector[]): Vector {
    const center = new Vector();

    for (const corner of corners) {
      center.add(corner);
    }

    return center.multiply(1 / Math.max(corners.length, 1));
  }

  /** @returns The area of a convex polygon, as a fan of triangles from its first corner. */
  static #areaOf(corners: readonly Vector[]): number {
    let area = 0;

    for (let index = 1; index + 1 < corners.length; index++) {
      const first = corners[index].copy().subtract(corners[0]);
      const second = corners[index + 1].copy().subtract(corners[0]);

      area += first.cross(second).len() / 2;
    }

    return area;
  }
}

export default Glints;
