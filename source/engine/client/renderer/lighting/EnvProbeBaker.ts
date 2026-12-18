import Vector from '../../../../shared/Vector.ts';
import { effect, moveType } from '../../../../shared/Defs.ts';
import { eventBus } from '../../../common/EventBus.ts';
import Con from '../../../common/Console.ts';
import { BrushModel, type Visibility as VisibilityData } from '../../../common/model/BSP.ts';
import GL, { GLCubeTexture, GLRenderTexture } from '../../GL.ts';
import { clientRuntimeState } from '../../ClientState.ts';
import type { ClientEdict } from '../../ClientEntities.ts';
import R from '../../R.ts';
import Frame from '../frame/Frame.ts';
import RenderTarget from '../frame/RenderTarget.ts';
import SavedDrawState from '../frame/SavedDrawState.ts';
import rendererCvars from '../resources/RendererCvars.ts';
import Camera, { type RefdefRect } from '../scene/Camera.ts';
import FrameUniforms, { type FrameUniformOverrides } from '../scene/FrameUniforms.ts';
import Visibility from '../scene/Visibility.ts';
import EnvProbes, { type EnvProbe } from './EnvProbes.ts';
import LightSampler from './LightSampler.ts';
import LightStyles from './LightStyles.ts';
import EnvProbeSchedule from './EnvProbeSchedule.ts';
import EnvProbeAmbient from './EnvProbeAmbient.ts';
import EnvProbeVariantCache from './EnvProbeVariantCache.ts';
import EnvProbeAtlas, { type EnvProbeAtlasFormat, type EnvProbeBake, type EnvProbeBakePlace } from './EnvProbeAtlas.ts';

let gl: WebGL2RenderingContext = null!;

/** Whether the context renders to float formats; read once per context. */
let hdr: boolean | null = null;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
  hdr = null;
});

eventBus.subscribe('gl.shutdown', () => {
  EnvProbeBaker.Forget();
  gl = null!;
  hdr = null;
});

/** Faces of a cube map. */
const FACE_COUNT = 6;

/** Samples per Hammersley set are fixed in the filter shader; the smallest mip level a probe keeps is this wide. */
const SMALLEST_LEVEL_SIZE = 4;

/** Smallest and largest face size `r_envprobe_size` is clamped to. */
const MIN_SIZE = 32;
const MAX_SIZE = 256;

/**
 * The view angles that make the camera look through each face of a cube map: `POSITIVE_X` to `NEGATIVE_Z`, as the
 * selection table of the GL ES 3.0 specification orders them. Derived against the engine's view math (see
 * `plans/reflections.md`) and checked by `test/renderer/env-probe-faces.test.ts`; a wrong entry mirrors or rotates the
 * reflection of that face.
 */
export const ENV_PROBE_FACE_ANGLES: readonly (readonly [number, number, number])[] = [
  [0, 0, 90],
  [0, 180, 270],
  [0, 90, 0],
  [0, 270, 180],
  [270, 0, 90],
  [90, 0, 90],
];

/**
 * The overrides of a probe bake: linear light, no fog, no shadows, no dynamic point lights and no highlights of static
 * light. A bake has no screen-space reflections either: it draws only the opaque programs, which do not march.
 */
export const ENV_PROBE_BAKE_UNIFORMS: FrameUniformOverrides = {
  gamma: 1.0,
  fog: false,
  shadows: false,
  pointLights: false,
  staticHighlight: false,
};

/** What the camera is before a bake takes it over, to put back afterwards. */
interface SavedView {
  readonly vieworg: Vector;
  readonly viewangles: Vector;
  readonly fovX: number;
  readonly fovY: number;
  readonly vrect: RefdefRect;
  readonly perspective0: number;
  readonly perspective5: number;
  readonly viewleaf: number | null;
  readonly draw: SavedDrawState;
}

/** Most bakes of different light states kept per probe: the most `r_envprobe_variants` is clamped to. */
const MAX_VARIANTS = 8;

/** The probe that is being baked and the faces that are done. */
interface BakeJob {
  /** Index into {@link EnvProbes.probes}. */
  readonly index: number;
  readonly probe: EnvProbe;

  /** The light state the bake is made for ({@link EnvProbeSchedule.signatureOf} at the start). */
  readonly signature: string;

  /**
   * The bake being made: a new one, a kept one handed back to bake over (with its texture), or the bake the probe shows
   * when it is the only one left, which is then baked over in its layer. Not shown until it is done and still wanted.
   */
  readonly bake: EnvProbeBake;

  /** Luminance of the light at the probe at the lightstyle values this bake is made for, see {@link EnvProbe.light}. */
  readonly light: number;

  /** Whether the probe had no cube map when the job started: the first bake renders all faces in one frame. */
  readonly initial: boolean;
  nextFace: number;
}

/**
 * Bakes the reflection probes at runtime: renders the map around a probe into six faces, joins what is lit and what
 * glows into one HDR image per face, and prefilters the six faces into the mip chain of an octahedral map by roughness:
 * the probe's layer of the atlas (`EnvProbeAtlas`) when the bake is to be shown, else a texture of its own. It is
 * time-sliced: the first bake of the map bakes one probe a frame (six faces), later bakes `r_envprobe_faces` faces a
 * frame, and the probe the shaders read is only replaced when the last face is done.
 *
 * A probe is baked again when a lightstyle it sees changes its baked brightness (`EnvProbeSchedule`). The bakes of the
 * last `r_envprobe_variants` light states of each probe are kept (`EnvProbeVariantCache`), so a light that is switched
 * or cycles through a few states shows a bake it already has, in the frame the style changes, without rendering. A bake
 * is held once: the shown one in the layer, each other kept one in a 2D texture; showing a kept bake swaps the two by
 * copying.
 *
 * What a bake leaves out and why is in `docs/reflections.md`.
 */
export class EnvProbeBaker {
  static #baking = false;
  static #size = 0;
  static #levels = 0;
  static #bakeTarget: RenderTarget | null = null;
  static #cubeTarget: RenderTarget | null = null;
  static #scratch: GLCubeTexture | null = null;
  static #job: BakeJob | null = null;
  static #schedule: EnvProbeSchedule | null = null;
  static readonly #variants = new EnvProbeVariantCache<EnvProbeBake>();

  /** A bake texture no bake holds, left by the last swap, for the next one. */
  static #spareTexture: GLRenderTexture | null = null;
  static #emissiveScale = -1;
  static #fullbright = -1;
  static #entities: ClientEdict[] = [];
  static #reportedLdr = false;

  /**
   * Whether a probe face is being rendered right now. The passes of the scene read it in exactly these places, so that
   * what a probe holds is the map and not the moment: `EntityLighting.CalculateLightValues` (no dynamic lights, no
   * smoothing), `BrushModelRenderer._setupBrushShaderCommon` (no dynamic lightmap), `brushBloomDlightScale` and
   * `brushBloomSpecularScale` (no highlight or dynamic light in the emissive output, which the bake boosts as glow),
   * `EnvProbes.bind` (no probe, so no probe reflects another) and `PlanarReflections.Render` (no mirrored view, which
   * would draw over the face).
   * @returns True only inside a face.
   */
  static get baking(): boolean {
    return EnvProbeBaker.#baking;
  }

  /**
   * Bytes the probes of the map (the atlas and the kept bakes) and the bake resources hold, for `r_envprobe_list`.
   * @returns The size of the textures.
   */
  static get memoryBytes(): number {
    const size = EnvProbeBaker.#size;

    if (size === 0) {
      return 0;
    }

    const textures = new Set<GLRenderTexture>();

    for (const bake of EnvProbeBaker.#variants.values()) {
      if (bake.texture !== null) {
        textures.add(bake.texture);
      }
    }

    const jobTexture = EnvProbeBaker.#job?.bake.texture ?? null;

    for (const texture of [jobTexture, EnvProbeBaker.#spareTexture]) {
      if (texture !== null) {
        textures.add(texture);
      }
    }

    const probes = EnvProbeAtlas.memoryBytes + textures.size * EnvProbeAtlas.bakeBytes;
    const scratch = FACE_COUNT * EnvProbeBaker.#levelTexels(Math.log2(size) + 1) * EnvProbeBaker.#format().bytes;
    const bakeTarget = size * size * (EnvProbeBaker.#format().bytes * 2 + 4);

    return probes + scratch + bakeTarget;
  }

  /**
   * Bakes what is due this frame. Runs at the start of the frame's 3D view (`R.RenderView`), before any state of the
   * frame is set: the camera, visibility and render target a bake takes over are put back before it returns.
   */
  static Step(): void {
    EnvProbeBaker.#writeMeasuredRows(EnvProbeAmbient.Poll());

    const worldmodel = clientRuntimeState.worldmodel;

    if (rendererCvars.envProbe.value === 0 || EnvProbes.probes.length === 0 || worldmodel === null || Visibility.viewleaf === null) {
      return;
    }

    EnvProbeBaker.#checkSettings();

    const schedule = EnvProbeBaker.#ensureSchedule();
    const now = clientRuntimeState.time;

    for (const index of schedule.noteLightstyles(clientRuntimeState.clientEntities.lightstyle, now)) {
      EnvProbeBaker.#showKnownBake(index);
    }

    if (EnvProbeBaker.#job === null) {
      // decompressed once for every dirty probe the schedule ranks
      const visibility = worldmodel.getPvsByLeaf(Visibility.viewleaf);
      const index = schedule.next(now, (index) => EnvProbeBaker.#priority(index, visibility));

      if (index === null) {
        return;
      }

      EnvProbeBaker.#startJob(index);
    }

    const job = EnvProbeBaker.#job!;
    const bakedFaces = job.nextFace;
    const facesPerFrame = Math.max(1, Math.min(FACE_COUNT, Math.floor(rendererCvars.envProbeFaces.value)));
    const faces = job.initial ? FACE_COUNT : facesPerFrame;

    for (let count = 0; count < faces && job.nextFace < FACE_COUNT; count++) {
      EnvProbeBaker.#renderFace(job.probe, job.nextFace);
      job.nextFace++;
    }

    if (job.nextFace >= FACE_COUNT) {
      EnvProbeBaker.#finishJob(job);
    }

    // the programs hold the uniforms of the last face, the frame writes its own again in R.SetupGL; the passes before it
    // (shadow maps, dynamic lightmap) draw with what is there
    if (job.nextFace !== bakedFaces || EnvProbeBaker.#job === null) {
      FrameUniforms.Upload();
    }
  }

  /**
   * Frees the bake resources and forgets a bake in progress, for a disconnect and before the next map. The probes
   * themselves are freed by `EnvProbes.Clear`.
   */
  static Clear(): void {
    EnvProbeBaker.ForgetProbes();
    EnvProbeBaker.#bakeTarget?.free();
    EnvProbeBaker.#cubeTarget?.free();
    EnvProbeBaker.#scratch?.free();
    EnvProbeBaker.Forget();
  }

  /**
   * Drops the bake resources, the kept bakes and a bake in progress without freeing them, for a context that is gone
   * (`gl.shutdown`): the handles of a lost context cannot be deleted.
   */
  static Forget(): void {
    EnvProbeBaker.#job = null;

    for (const bake of EnvProbeBaker.#variants.values()) {
      bake.texture = null;
    }

    EnvProbeBaker.#variants.clear();
    EnvProbeBaker.#spareTexture = null;
    EnvProbeBaker.#schedule = null;
    EnvProbeBaker.#bakeTarget = null;
    EnvProbeBaker.#cubeTarget = null;
    EnvProbeBaker.#scratch = null;
    EnvProbeBaker.#size = 0;
    EnvProbeBaker.#emissiveScale = -1;
    EnvProbeBaker.#fullbright = -1;
    EnvProbeBaker.#entities.length = 0;
  }

  /**
   * Frees the kept bakes and forgets the schedule and a bake in progress, because the probes are gone (a new map, a
   * disconnect). The atlas the probes show is freed by `EnvProbes.Clear`, which calls this.
   */
  static ForgetProbes(): void {
    EnvProbeBaker.#abandonJob();
    EnvProbeAmbient.Cancel();

    for (const bake of EnvProbeBaker.#variants.values()) {
      bake.texture?.free();
      bake.texture = null;
    }

    EnvProbeBaker.#variants.clear();
    EnvProbeBaker.#spareTexture?.free();
    EnvProbeBaker.#spareTexture = null;
    EnvProbeBaker.#schedule = null;
  }

  /**
   * Bakes every probe again, for `r_envprobe_rebake`: what is shown stays until the new bake of a probe is done.
   */
  static RebakeAll(): void {
    EnvProbeBaker.#markAll();
  }

  /**
   * The edge of a probe face for a cvar value.
   * @param value `r_envprobe_size`.
   * @returns A power of two from 32 to 256.
   */
  static SizeOf(value: number): number {
    const clamped = Math.min(MAX_SIZE, Math.max(MIN_SIZE, Number.isFinite(value) ? value : 64));

    return 2 ** Math.round(Math.log2(clamped));
  }

  /**
   * Number of mip levels a probe of an edge keeps, down to {@link SMALLEST_LEVEL_SIZE} texels.
   * @param size The edge of level 0.
   * @returns The level count.
   */
  static LevelsOf(size: number): number {
    return Math.log2(size) - Math.log2(SMALLEST_LEVEL_SIZE) + 1;
  }

  /**
   * Whether the context renders to float formats (`EXT_color_buffer_float`), read once per context. The bake says it
   * when it does not ({@link EnvProbeBaker.#createResources}).
   * @returns True for HDR probes.
   */
  static get isHDR(): boolean {
    if (hdr === null) {
      hdr = gl.getExtension('EXT_color_buffer_float') !== null;
    }

    return hdr;
  }

  /**
   * @returns The format a bake renders into and probes are stored in: color in RGB and, for HDR, the distance from the
   * probe to the surface each texel shows in alpha (`PROBE_DISTANCE_INFINITE` for the sky), which the shaders correct
   * parallax with; RGBA8 keeps no distance.
   */
  static #format(): EnvProbeAtlasFormat {
    return EnvProbeBaker.isHDR ? { internal: gl.RGBA16F, bytes: 8 } : { internal: gl.RGBA8, bytes: 4 };
  }

  /**
   * Texels of the mip levels of a square face, summed.
   * @param levels How many levels from the size down.
   * @returns The texel count.
   */
  static #levelTexels(levels: number): number {
    let texels = 0;

    for (let level = 0; level < levels; level++) {
      texels += (EnvProbeBaker.#size >> level) ** 2;
    }

    return texels;
  }

  /**
   * Notices a change of what a probe is made of and bakes everything again: the size, the factor glowing surfaces
   * count with, `r_fullbright`. Creates the bake resources and the atlas on the first call and for a map with another
   * number of probes.
   */
  static #checkSettings(): void {
    const size = EnvProbeBaker.SizeOf(rendererCvars.envProbeSize.value);
    const emissive = rendererCvars.envProbeEmissive.value;
    const fullbright = rendererCvars.fullbright.value;

    if (size !== EnvProbeBaker.#size || EnvProbeAtlas.layers !== EnvProbes.probes.length) {
      EnvProbeBaker.#createResources(size);
    } else if (emissive !== EnvProbeBaker.#emissiveScale || fullbright !== EnvProbeBaker.#fullbright) {
      EnvProbeBaker.#markAll();
    }

    EnvProbeBaker.#emissiveScale = emissive;
    EnvProbeBaker.#fullbright = fullbright;
  }

  /**
   * Marks every probe as due, so the next steps bake them again.
   */
  static #markAll(): void {
    for (const probe of EnvProbes.probes) {
      probe.baked = false;
    }

    EnvProbeBaker.#abandonJob();
    EnvProbeAmbient.Cancel();
    EnvProbeBaker.#variants.invalidate();
    EnvProbeBaker.#schedule?.markAll();
  }

  /**
   * Drops the bake in progress, and its texture when it is not one that is shown or kept.
   */
  static #abandonJob(): void {
    const job = EnvProbeBaker.#job;

    EnvProbeBaker.#job = null;

    if (job !== null && job.probe.bake !== job.bake) {
      job.bake.texture?.free();
      job.bake.texture = null;
    }
  }

  /**
   * @returns The schedule of the current probes, made on the first step after they were placed (forgetting the probes
   * drops it).
   */
  static #ensureSchedule(): EnvProbeSchedule {
    if (EnvProbeBaker.#schedule === null) {
      const masks = EnvProbes.probes.map((probe) => probe.styleMask);

      EnvProbeBaker.#schedule = new EnvProbeSchedule(masks, (style) => LightStyles.BakedValue(style));
    }

    return EnvProbeBaker.#schedule;
  }

  /**
   * The lightstyles of a probe changed: shows the bake of the new state when one is kept, else the probe waits for its
   * turn and keeps showing the old one.
   * @param index Index of the probe.
   */
  static #showKnownBake(index: number): void {
    const probe = EnvProbes.probes[index];
    const known = EnvProbeBaker.#variants.find(index, EnvProbeBaker.#schedule!.signatureOf(index));

    probe.baked = known !== null;

    if (known === null) {
      return;
    }

    if (known !== probe.bake) {
      EnvProbeBaker.#moveIntoLayer(index, known);
    }

    probe.light = EnvProbeBaker.#lightAt(probe.origin);
    probe.maxLod = EnvProbeBaker.#levels - 1;
    EnvProbeBaker.#schedule!.clean(index);
    EnvProbeAtlas.writeRow(index, probe);
    EnvProbes.resetBinds();
  }

  /**
   * Shows a kept bake: the bake the layer holds is copied out into a texture of its own when it is kept too, then the
   * kept bake is copied into the layer, and its texture is left as the spare for the next swap.
   * @param index Index of the probe, its layer.
   * @param kept A kept bake with a texture of its own.
   */
  static #moveIntoLayer(index: number, kept: EnvProbeBake): void {
    const probe = EnvProbes.probes[index];

    console.assert(kept.texture !== null, 'a kept bake that is not shown has a texture of its own');
    EnvProbeBaker.#keepShownBake(index, null);
    EnvProbeAtlas.copy(kept.texture!, index);
    EnvProbeBaker.#spareTexture?.free();
    EnvProbeBaker.#spareTexture = kept.texture;
    kept.texture = null;
    probe.bake = kept;
    probe.ambient = kept.ambient;
  }

  /**
   * Copies the bake a probe shows out of its layer into a texture of its own when the cache keeps it, because the layer
   * is about to take another bake. A bake that is not kept is simply overwritten.
   * @param index Index of the probe, its layer.
   * @param holder A texture to copy into, `null` to take the spare or make one.
   * @returns The holder when it was not needed (the caller frees it), else `null`.
   */
  static #keepShownBake(index: number, holder: GLRenderTexture | null): GLRenderTexture | null {
    const shown = EnvProbes.probes[index].bake;

    if (shown === null || !EnvProbeBaker.#variants.contains(index, shown)) {
      return holder;
    }

    let texture = holder;

    if (texture === null) {
      texture = EnvProbeBaker.#spareTexture ?? EnvProbeAtlas.createBakeTexture();
      EnvProbeBaker.#spareTexture = null;
    }

    EnvProbeAtlas.copy(index, texture);
    shown.texture = texture;

    return null;
  }

  /**
   * Stores the bake that is done, shows it when it is what the probe has to show (or all it has), and looks at the next.
   * @param job The job whose faces are all rendered.
   */
  static #finishJob(job: BakeJob): void {
    const schedule = EnvProbeBaker.#schedule!;
    const { probe, bake } = job;
    const wanted = schedule.signatureOf(job.index) === job.signature;
    // a bake over the shown one is in the layer already; a wanted one, or the first of a probe, goes there
    const inPlace = bake === probe.bake;
    const shown = inPlace || wanted || probe.bake === null;

    EnvProbeBaker.#job = null;

    if (shown) {
      if (!inPlace) {
        // the texture the new bake brought along takes the bake the layer shows now, or is not needed any more
        EnvProbeBaker.#keepShownBake(job.index, bake.texture)?.free();
        bake.texture = null;
      }

      EnvProbeBaker.#filter(job.index);
    } else {
      bake.texture ??= EnvProbeAtlas.createBakeTexture();
      EnvProbeBaker.#filter(bake.texture);
    }

    EnvProbeAmbient.Measure(EnvProbeBaker.#scratch!, EnvProbeBaker.#size, EnvProbeBaker.isHDR, bake.ambient);

    const replaced = EnvProbeBaker.#variants.store(job.index, job.signature, bake);

    if (replaced !== null && replaced !== probe.bake) {
      replaced.texture?.free();
      replaced.texture = null;
    }

    schedule.finished(job.index, job.signature);

    if (shown) {
      probe.bake = bake;
      probe.ambient = bake.ambient;
      probe.light = job.light;
      probe.maxLod = EnvProbeBaker.#levels - 1;
    }

    probe.baked = wanted;
    EnvProbeAtlas.writeRow(job.index, probe);
    EnvProbes.resetBinds();
  }

  /**
   * Writes the rows of the probes whose shown ambient cube a landed measurement filled; a kept variant's cube is written
   * when it is shown.
   * @param landed The arrays that received a measurement ({@link EnvProbeAmbient.Poll}).
   */
  static #writeMeasuredRows(landed: readonly Float32Array[]): void {
    if (landed.length === 0) {
      return;
    }

    let written = false;

    for (const [index, probe] of EnvProbes.probes.entries()) {
      if (landed.includes(probe.ambient)) {
        EnvProbeAtlas.writeRow(index, probe);
        written = true;
      }
    }

    if (written) {
      EnvProbes.resetBinds();
    }
  }

  /**
   * Ranks a dirty probe for the schedule: the ones the view can see first, then the nearest.
   * @param index Index of the probe.
   * @param visibility What the view leaf's PVS reveals.
   * @returns The rank, lowest first.
   */
  static #priority(index: number, visibility: VisibilityData): number {
    const probe = EnvProbes.probes[index];

    return probe.origin.distanceTo(Camera.refdef.vieworg) + (visibility.isRevealed(probe.leaf) ? 0 : 1e6);
  }

  /**
   * (Re)creates the targets and the scratch cube for a face size, and drops the probes made at another size.
   * @param size The edge of a face.
   */
  static #createResources(size: number): void {
    for (const probe of EnvProbes.probes) {
      probe.bake = null;
      probe.baked = false;
    }

    EnvProbeBaker.Clear();

    if (!EnvProbeBaker.isHDR && !EnvProbeBaker.#reportedLdr) {
      EnvProbeBaker.#reportedLdr = true;
      Con.Print('Reflection probes are LDR: the context cannot render to float textures, lamps reflect no brighter than walls.\n');
    }

    const format = EnvProbeBaker.isHDR ? 'rgba16f' : 'rgba8';

    EnvProbeBaker.#size = size;
    EnvProbeBaker.#levels = EnvProbeBaker.LevelsOf(size);
    EnvProbeBaker.#bakeTarget = new RenderTarget({
      name: 'envprobe-scene',
      color: [{ storage: 'texture', filter: 'nearest', format }, { storage: 'texture', filter: 'nearest', format }],
      depth: { storage: 'texture', filter: 'nearest' },
    });
    EnvProbeBaker.#bakeTarget.resize(size, size);
    EnvProbeBaker.#cubeTarget = new RenderTarget({ name: 'envprobe-cube', color: [], depth: null });

    const scratch = new GLCubeTexture();

    scratch.bind(0);
    gl.texStorage2D(gl.TEXTURE_CUBE_MAP, Math.log2(size) + 1, EnvProbeBaker.#format().internal, size, size);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    EnvProbeBaker.#scratch = scratch;

    // a layer is twice a face wide, so an octahedral map has about as many texels as the six faces of the cube
    EnvProbeAtlas.create(size * 2, EnvProbeBaker.#levels, EnvProbes.probes.length, EnvProbeBaker.#format());
    EnvProbeAtlas.writeRows(EnvProbes.probes);
  }

  /**
   * Starts the bake of a probe for its current light state: takes the bake to make (the least recently used kept bake
   * once the probe is at its limit, else a new one) and collects the entities its faces draw.
   * @param index Index of the probe.
   */
  static #startJob(index: number): void {
    const probe = EnvProbes.probes[index];
    const limit = Math.min(MAX_VARIANTS, Math.max(1, Math.floor(rendererCvars.envProbeVariants.value)));
    const { reuse, discard } = EnvProbeBaker.#variants.spare(index, probe.bake, limit);

    for (const bake of discard) {
      bake.texture?.free();
      bake.texture = null;
    }

    EnvProbeBaker.#collectEntities();
    EnvProbeBaker.#job = {
      index,
      probe,
      signature: EnvProbeBaker.#schedule!.signatureOf(index),
      light: EnvProbeBaker.#lightAt(probe.origin),
      bake: reuse ?? { texture: null, ambient: new Float32Array(18) },
      initial: probe.bake === null,
      nextFace: 0,
    };
  }

  /**
   * Measures the light at a probe at the baked lightstyle values, which is the state a bake (or a kept bake) shows.
   * @param origin Position of the probe.
   * @returns The luminance of the light there, in the units the shaders compare surface light in.
   */
  static #lightAt(origin: Vector): number {
    LightStyles.BeginBake(clientRuntimeState.clientEntities.lightstyle);

    try {
      const [light] = LightSampler.LightPoint(origin);

      // LightPoint sums byte * style * 22 / 256; the shaders' lightmap term and uAmbientLight are that value / 128
      return (0.2126 * light[0] + 0.7152 * light[1] + 0.0722 * light[2]) / 128;
    } finally {
      LightStyles.EndBake();
    }
  }

  /**
   * Collects what a probe shows besides the world: the decorations that do not move (torches, flames) and the brush
   * entities (doors, platforms) where they are now. No monsters, players, items, sprites or the view model.
   */
  static #collectEntities(): void {
    const entities = EnvProbeBaker.#entities;
    const clientEntities = clientRuntimeState.clientEntities;

    entities.length = 0;

    for (const entity of clientEntities.static_entities) {
      if (EnvProbeBaker.#isStaticDecoration(entity)) {
        entities.push(entity);
      }
    }

    for (let index = 1; index < clientEntities.entities.length; index++) {
      const entity = clientEntities.entities[index];

      if (entity !== undefined && EnvProbeBaker.#isDrawable(entity) && entity.model instanceof BrushModel && entity.model.submodel) {
        entities.push(entity);
      }
    }
  }

  /**
   * @param entity A client entity.
   * @returns Whether it is a static decoration the bake draws: drawable and not moving
   * (`MOVETYPE_NONE`), like the torch flames `svc_spawnstatic` creates.
   */
  static #isStaticDecoration(entity: ClientEdict): boolean {
    return EnvProbeBaker.#isDrawable(entity) && entity.movetype === moveType.MOVETYPE_NONE;
  }

  /**
   * @returns Whether an entity is in the world, has a model, is shown and not attached to another.
   */
  static #isDrawable(entity: ClientEdict): boolean {
    return !entity.free && entity.model !== null && entity.updatecount > 0 && entity.alpha >= 1.0
      && (entity.effects & effect.EF_NODRAW) === 0 && entity.attachmentParent === null;
  }

  /**
   * Takes the state a bake changes, for {@link EnvProbeBaker.#restore}.
   * @returns The camera, visibility, target, viewport and the few GL switches.
   */
  static #save(): SavedView {
    const { refdef } = Camera;

    return {
      vieworg: refdef.vieworg.copy(),
      viewangles: refdef.viewangles.copy(),
      fovX: refdef.fov_x,
      fovY: refdef.fov_y,
      vrect: { ...refdef.vrect },
      perspective0: Camera.perspective[0],
      perspective5: Camera.perspective[5],
      viewleaf: Visibility.viewleaf,
      draw: SavedDrawState.Save(),
    };
  }

  /**
   * Puts back what {@link EnvProbeBaker.#save} took. The view re-marks the leafs when its own pass starts; the frame
   * uniforms are written back once at the end of {@link EnvProbeBaker.Step}.
   * @param saved The state before the bake.
   */
  static #restore(saved: SavedView): void {
    const { refdef } = Camera;

    refdef.vieworg.set(saved.vieworg);
    refdef.viewangles.set(saved.viewangles);
    refdef.fov_x = saved.fovX;
    refdef.fov_y = saved.fovY;
    Object.assign(refdef.vrect, saved.vrect);
    Camera.perspective[0] = saved.perspective0;
    Camera.perspective[5] = saved.perspective5;
    Camera.UpdateView();
    Camera.SetFrustum();

    Visibility.viewleaf = saved.viewleaf;
    Visibility.oldviewleaf = null;

    saved.draw.restore();

    EnvProbes.resetBinds();
  }

  /**
   * Renders one face of a probe and joins it into the scratch cube.
   * @param probe The probe.
   * @param face The face, 0 to 5 in `POSITIVE_X` to `NEGATIVE_Z` order.
   */
  static #renderFace(probe: EnvProbe, face: number): void {
    const saved = EnvProbeBaker.#save();
    const size = EnvProbeBaker.#size;
    const bakeTarget = EnvProbeBaker.#bakeTarget!;
    const cubeTarget = EnvProbeBaker.#cubeTarget!;

    EnvProbeBaker.#baking = true;
    LightStyles.BeginBake(clientRuntimeState.clientEntities.lightstyle);

    try {
      const { refdef } = Camera;
      const [pitch, yaw, roll] = ENV_PROBE_FACE_ANGLES[face];

      refdef.vieworg.set(probe.origin);
      refdef.viewangles.setTo(pitch, yaw, roll);
      refdef.fov_x = 90;
      refdef.fov_y = 90;
      refdef.vrect.x = 0;
      refdef.vrect.y = 0;
      refdef.vrect.width = size;
      refdef.vrect.height = size;
      Camera.UpdateProjection(90, 1);
      Camera.UpdateView();
      Camera.SetFrustum();

      Visibility.viewleaf = probe.leaf;
      Visibility.oldviewleaf = null;
      Visibility.MarkLeafs();

      Frame.beginPass('envprobe-scene', bakeTarget);
      bakeTarget.bind();
      gl.viewport(0, 0, size, size);
      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
      gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
      gl.clearBufferfv(gl.DEPTH, 0, [1]);

      FrameUniforms.Upload(ENV_PROBE_BAKE_UNIFORMS);
      EnvProbes.resetBinds();
      R.RenderProbeScene(EnvProbeBaker.#entities);
      GL.StreamFlush();
      Frame.endPass();

      EnvProbeBaker.#compose(face, bakeTarget, cubeTarget);
    } finally {
      LightStyles.EndBake();
      EnvProbeBaker.#baking = false;
      EnvProbeBaker.#restore(saved);
    }
  }

  /**
   * Writes a rendered face to the scratch cube: what is lit plus what glows, again.
   * @param face The face.
   * @param bakeTarget The target the face was drawn into.
   * @param cubeTarget The target that has the faces of cubes attached.
   */
  static #compose(face: number, bakeTarget: RenderTarget, cubeTarget: RenderTarget): void {
    const size = EnvProbeBaker.#size;
    const color = bakeTarget.colorTexture(0);
    const emissive = bakeTarget.colorTexture(1);
    const depth = bakeTarget.depthTexture!;

    Frame.beginPass('envprobe-compose', cubeTarget, color, [emissive, depth]);
    cubeTarget.bind();
    cubeTarget.attachColorCubeFace(EnvProbeBaker.#scratch!.texture, face, 0);
    gl.viewport(0, 0, size, size);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);

    const program = GL.UseProgram('envprobe-compose')!;

    color.bind(program.tColor!);
    emissive.bind(program.tEmissive!);
    depth.bind(program.tDepth!);
    // the projection of the face that was just drawn, which the distance is read from the depth with
    gl.uniformMatrix4fv(program.uPerspective!, false, Camera.perspective);
    gl.uniform1f(program.uEmissiveScale!, EnvProbeBaker.isHDR ? rendererCvars.envProbeEmissive.value : 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    Frame.endPass();
  }

  /**
   * Prefilters the six faces of the scratch cube into the mip chain of an octahedral map, one roughness per level, and
   * writes it in one go so a half-baked probe is never seen.
   * @param destination The probe's layer of the atlas, or the texture of a bake that is kept and not shown.
   */
  static #filter(destination: EnvProbeBakePlace): void {
    const saved = EnvProbeBaker.#save();
    const cubeTarget = EnvProbeBaker.#cubeTarget!;
    const levels = EnvProbeBaker.#levels;

    try {
      const scratch = EnvProbeBaker.#scratch!;

      scratch.bind(0);
      gl.generateMipmap(gl.TEXTURE_CUBE_MAP);

      Frame.beginPass('envprobe-filter', cubeTarget);
      cubeTarget.bind();
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);

      const program = GL.UseProgram('envprobe-filter')!;

      scratch.bind(program.tSource!);
      gl.uniform1f(program.uSourceSize!, EnvProbeBaker.#size);

      for (let level = 0; level < levels; level++) {
        const edge = EnvProbeAtlas.edge >> level;

        EnvProbeAtlas.attach(cubeTarget, destination, level);
        gl.viewport(0, 0, edge, edge);
        gl.uniform1f(program.uRoughness!, level / (levels - 1));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      Frame.endPass();
    } finally {
      EnvProbeBaker.#restore(saved);
    }
  }
}

export default EnvProbeBaker;
