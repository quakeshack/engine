import GL, { type GLCubeTexture, type GLProgramInfo } from '../../GL.ts';
import { eventBus } from '../../../common/EventBus.ts';
import type { ClientEdict } from '../../ClientEntities.ts';
import type { CollisionTrace } from '../../../server/physics/ServerCollisionSupport.ts';
import type { content } from '../../../../shared/Defs.ts';
import type { BrushModel, Visibility, WorldSurfaceBatch } from '../../../common/model/BSP.ts';
import Vector from '../../../../shared/Vector.ts';
import Cmd from '../../../common/Cmd.ts';
import COM from '../../../common/Com.ts';
import Con from '../../../common/Console.ts';
import { WorldRenderState } from '../../../common/model/WorldRenderState.ts';
import { clientCollision } from '../../ClientPhysics.ts';
import rendererCvars from '../resources/RendererCvars.ts';
import { EntityLighting } from './EntityLighting.ts';
import DefaultTextures from '../resources/DefaultTextures.ts';
import EnvProbeBaker from './EnvProbeBaker.ts';
import Glints from './Glints.ts';
import { EnvProbePlacement, type EnvProbeFace, type EnvProbeSite, type EnvProbeWorld } from './EnvProbePlacement.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

/** How far the walls around a probe are searched for, in units: the longest a Quake map is wide. */
const PROJECTION_REACH = 4096;

/** The ambient cube of a probe that is off or not there: six black colors. */
const ZERO_AMBIENT = new Float32Array(18);

/** A reflection probe: a point the surroundings are baked from, and what the shaders need to sample the bake. */
export interface EnvProbe {
  /** Position the probe is baked from. */
  readonly origin: Vector;

  /** Leaf the probe is in. */
  readonly leaf: number;

  /** Minimum corner of the box the reflection is first projected onto: the room as 26 traces found it, grown to the leafs the probe serves. */
  readonly boxMins: Vector;

  /** Maximum corner of the box the reflection is first projected onto, see {@link EnvProbe.boxMins}. */
  readonly boxMaxs: Vector;

  /** The lightstyles the probe sees, 64 bits in two words. */
  readonly styleMask: Uint32Array;

  /** Whether an `env_cubemap` entity placed it, not the automatic placement. */
  readonly fromEntity: boolean;

  /** The baked cube map, prefiltered into mip levels by roughness; `null` until it is baked for the first time. */
  texture: GLCubeTexture | null;

  /** Index of the last mip level of `texture`, what the shaders scale the roughness with. */
  maxLod: number;

  /** Luminance of the light at the probe for the bake that is shown, in shader units; 0 = unknown, no occlusion. */
  light: number;

  /** Whether `texture` is the bake of the map as it is now; false while a (re)bake is due. */
  baked: boolean;

  /**
   * The ambient cube of the bake that is shown: six RGB colors (+X, -X, +Y, -Y, +Z, -Z) of the light a white surface
   * facing that way receives from the probe's picture, in the units of the probe. All zero until measured, which the GPU
   * finishes a few frames after a bake (`EnvProbeAmbient`); it is the array of the bake itself, so a result that lands
   * later shows without being assigned again.
   */
  ambient: Float32Array;
}

/** What the world adapter asks of collision. */
export interface EnvProbeCollision {
  /** Contents of the static world at a point. */
  pointContents(point: Vector): content;

  /** Traces a point along a line against the static world. */
  traceStaticWorldLine(start: Vector, end: Vector): Pick<CollisionTrace, 'fraction'>;
}

/**
 * A map as the probe placement reads it: the tree and faces of a brush model, and the traces of the client's collision.
 */
export class BrushEnvProbeWorld implements EnvProbeWorld {
  readonly mins: Vector;
  readonly maxs: Vector;
  readonly leafCount: number;

  readonly #model: BrushModel;
  readonly #collision: EnvProbeCollision;
  readonly #visibility = new Map<number, Visibility>();
  readonly #faces = new Map<number, EnvProbeFace>();

  constructor(model: BrushModel, collision: EnvProbeCollision) {
    this.#model = model;
    this.#collision = collision;
    this.mins = model.mins;
    this.maxs = model.maxs;
    this.leafCount = model.leafTable.count;
  }

  pointContents(point: Vector): content {
    return this.#collision.pointContents(point);
  }

  leafOfPoint(point: Vector): number {
    return this.#model.getLeafIndexForPoint(point);
  }

  leafContents(leaf: number): content {
    return this.#model.leafTable.contents[leaf];
  }

  leafBounds(leaf: number): ArrayLike<number> {
    return this.#model.leafTable.bounds.subarray(leaf * 6, leaf * 6 + 6);
  }

  *leafFaces(leaf: number): Generator<EnvProbeFace, void, void> {
    const leafs = this.#model.leafTable;
    const first = leafs.firstMarkSurfaces[leaf];

    for (let index = 0; index < leafs.numMarkSurfaces[leaf]; index++) {
      yield this.#faceOf(this.#model.marksurfaces[first + index]);
    }
  }

  traceFraction(start: Vector, end: Vector): number {
    return this.#collision.traceStaticWorldLine(start, end).fraction;
  }

  isRevealed(fromLeaf: number, leaf: number): boolean {
    let visibility = this.#visibility.get(fromLeaf);

    if (visibility === undefined) {
      visibility = this.#model.getPvsByLeaf(fromLeaf);
      this.#visibility.set(fromLeaf, visibility);
    }

    return visibility.isRevealed(leaf);
  }

  /**
   * @returns The face with its center, from the corners of its edges.
   */
  #faceOf(faceIndex: number): EnvProbeFace {
    let result = this.#faces.get(faceIndex);

    if (result === undefined) {
      const model = this.#model;
      const face = model.faces[faceIndex];
      const center = new Vector();

      for (let index = 0; index < face.numedges; index++) {
        const edge = model.surfedges[face.firstedge + index];
        const vertex = model.vertexes[edge >= 0 ? model.edges[edge][0] : model.edges[-edge][1]];

        center.add(vertex);
      }

      center.multiply(1 / Math.max(face.numedges, 1));
      result = { center, normal: face.normal, styles: face.styles };
      this.#faces.set(faceIndex, result);
    }

    return result;
  }
}

/** Scratch copy of the point `bindEntity` lights an entity at. */
const entityPoint = new Vector();

/**
 * The reflection probes of the current map: where they are, which one each leaf, batch and entity takes its reflection
 * from, and which lightstyles each one sees. Placement is plain logic (`EnvProbePlacement`); this is the state of the
 * loaded map around it. It holds no pixels yet: the probes are not baked.
 */
export class EnvProbes {
  /** The probes of the map, in the order they were placed: the ones the map asked for, else the automatic ones. */
  static readonly probes: EnvProbe[] = [];

  static #worldmodel: BrushModel | null = null;
  static #leafProbes: Int16Array = new Int16Array(0);
  static #leafSecondary: Int16Array = new Int16Array(0);
  static #batchProbes = new Map<WorldSurfaceBatch, number>();
  static #batchSecondary = new Map<WorldSurfaceBatch, number>();
  static readonly #boundProbes = new Map<GLProgramInfo, number>();

  /**
   * Registers the console command. Called once by `R.Init()`.
   */
  static Init(): void {
    Cmd.AddCommand('r_envprobe_list', EnvProbes.List_f);
    Cmd.AddCommand('r_envprobe_rebake', EnvProbes.Rebake_f);
    Cmd.AddCommand('r_envprobe_glint_list', Glints.List_f);
  }

  /**
   * Places the probes of the map that was just loaded and assigns them to its leafs and batches. Needs the display lists,
   * so it runs after the models are prepared.
   * @param worldmodel The world.
   * @param collision Traces and contents of the static world.
   */
  static NewMap(worldmodel: BrushModel, collision: EnvProbeCollision = clientCollision): void {
    EnvProbes.Clear();

    if (rendererCvars.envProbe.value === 0) {
      return;
    }

    const started = performance.now();
    const world = new BrushEnvProbeWorld(worldmodel, collision);
    const sites = EnvProbes.#placeSites(worldmodel, world);

    const anchors = sites.map((site) => ({ origin: site.origin, leaf: world.leafOfPoint(site.origin) }));
    const pairs = EnvProbePlacement.AssignLeafs(world, anchors);
    const boxes = EnvProbePlacement.GrowBoxes(
      world,
      anchors,
      sites.map((site) => EnvProbePlacement.ProjectionBox(world, site.origin, PROJECTION_REACH)),
      pairs.primary,
    );

    for (const [index, site] of sites.entries()) {
      EnvProbes.probes.push({
        origin: site.origin,
        leaf: anchors[index].leaf,
        boxMins: boxes[index].mins,
        boxMaxs: boxes[index].maxs,
        styleMask: EnvProbePlacement.StyleMask(world, anchors[index].leaf),
        fromEntity: site.fromEntity,
        texture: null,
        maxLod: 0,
        light: 0,
        baked: false,
        ambient: new Float32Array(18),
      });
    }

    EnvProbes.#worldmodel = worldmodel;
    EnvProbes.#leafProbes = pairs.primary;
    EnvProbes.#leafSecondary = pairs.secondary;

    const state = WorldRenderState.of(worldmodel);
    const chains = state.turbulentChains.map((chain, leaf) => [...chain, ...state.transparentBatches[leaf]]);

    EnvProbes.#batchProbes = EnvProbePlacement.AssignBatches(chains, pairs.primary);
    EnvProbes.#batchSecondary = EnvProbePlacement.AssignBatches(chains, pairs.secondary);

    Con.DPrint(`Env probes: ${EnvProbes.probes.length} in ${(performance.now() - started).toFixed(1)} ms\n`);
    Glints.NewMap(worldmodel, world, EnvProbes.probes);
  }

  /**
   * Forgets the probes and frees what they hold, for a disconnect and before the next map.
   */
  static Clear(): void {
    for (const probe of EnvProbes.probes) {
      probe.texture?.free();
    }

    EnvProbes.probes.length = 0;
    EnvProbeBaker.ForgetProbes();
    Glints.Clear();
    EnvProbes.#worldmodel = null;
    EnvProbes.#leafProbes = new Int16Array(0);
    EnvProbes.#leafSecondary = new Int16Array(0);
    EnvProbes.#batchProbes.clear();
    EnvProbes.#batchSecondary.clear();
    EnvProbes.#boundProbes.clear();
  }

  /**
   * Forgets which probe each program was given, so the next {@link EnvProbes.bind} writes its uniforms again. Run when
   * the frame starts and whenever something else may have written them (a bake).
   */
  static resetBinds(): void {
    EnvProbes.#boundProbes.clear();
  }

  /**
   * Gives a program the two probes a draw reflects: the cube maps on the units of its `tEnvProbe` and `tEnvProbeB` and
   * the uniforms of both, with the ambient cube of each (18 floats, zeros included, see {@link EnvProbe.ambient}) and
   * `uEnvProbeParallax`: 1 when `r_envprobe_parallax` is on and the probes are HDR (their alpha holds distances). A probe that is not baked yet, no probe (-1) and every draw of a bake (so that no probe
   * reflects another, and a cube being rendered into is never sampled) get the black cube and a probe that is off. Without
   * a usable primary the secondary is off too.
   * @param program A program with `tEnvProbe` and `tEnvProbeB`, the brush and model programs.
   * @param primary Index into {@link EnvProbes.probes} of the probe the surface mostly reflects, -1 for none.
   * @param secondary Index of the probe blended in near the middle between the two, -1 for none.
   */
  static bind(program: GLProgramInfo, primary: number, secondary = -1): void {
    const usable = !EnvProbeBaker.baking && rendererCvars.envProbe.value !== 0;
    const probe = usable ? EnvProbes.probes[primary] : undefined;
    const cube = probe?.texture ?? null;
    const probeB = cube === null ? undefined : EnvProbes.probes[secondary];
    const cubeB = probeB?.texture ?? null;

    (cube ?? DefaultTextures.blackCube).bind(program.tEnvProbe!);
    (cubeB ?? DefaultTextures.blackCube).bind(program.tEnvProbeB!);

    const keyA = cube === null ? -1 : primary;
    const keyB = cubeB === null ? -1 : secondary;
    const key = (keyA + 1) * 65536 + (keyB + 1);

    if (EnvProbes.#boundProbes.get(program) === key) {
      return;
    }

    EnvProbes.#boundProbes.set(program, key);

    if (probe === undefined || cube === null) {
      gl.uniform4f(program.uProbeOrigin!, 0.0, 0.0, 0.0, 0.0);
      gl.uniform4f(program.uProbeOriginB!, 0.0, 0.0, 0.0, 0.0);
      gl.uniform1f(program.uEnvProbeStrength!, 0.0);
      gl.uniform1i(program.uEnvProbeDebug!, 0);

      return;
    }

    gl.uniform4f(program.uProbeOrigin!, probe.origin[0], probe.origin[1], probe.origin[2], primary + 1);
    gl.uniform3fv(program.uProbeBoxMins!, probe.boxMins);
    gl.uniform3fv(program.uProbeBoxMaxs!, probe.boxMaxs);
    gl.uniform1f(program.uProbeMaxLod!, probe.maxLod);
    gl.uniform1f(program.uProbeLight!, probe.light);
    gl.uniform1f(program.uEnvProbeStrength!, rendererCvars.envProbeStrength.value);
    gl.uniform1i(program.uEnvProbeDebug!, rendererCvars.envProbeDebug.value);
    gl.uniform1f(program.uEnvProbeBlend!, Math.min(Math.max(rendererCvars.envProbeBlend.value, 0), 0.5));
    gl.uniform1f(program.uEnvProbeOcclusion!, Math.min(Math.max(rendererCvars.envProbeOcclusion.value, 0), 1));
    gl.uniform1f(program.uEnvProbeAmbient!, Math.min(Math.max(rendererCvars.envProbeAmbient.value, 0), 1));
    // LDR probes have no distances in their alpha
    gl.uniform1i(program.uEnvProbeParallax!, rendererCvars.envProbeParallax.value !== 0 && EnvProbeBaker.isHDR ? 1 : 0);
    // both arrays are written on every bind, zeros included: skipping the zeros of a probe that is not measured yet would
    // leave the cube of the previous probe in the uniforms
    gl.uniform3fv(program['uProbeAmbient[0]']!, probe.ambient);

    if (probeB === undefined || cubeB === null) {
      gl.uniform4f(program.uProbeOriginB!, 0.0, 0.0, 0.0, 0.0);
      gl.uniform3fv(program['uProbeAmbientB[0]']!, ZERO_AMBIENT);

      return;
    }

    gl.uniform4f(program.uProbeOriginB!, probeB.origin[0], probeB.origin[1], probeB.origin[2], secondary + 1);
    gl.uniform3fv(program.uProbeBoxMinsB!, probeB.boxMins);
    gl.uniform3fv(program.uProbeBoxMaxsB!, probeB.boxMaxs);
    gl.uniform1f(program.uProbeMaxLodB!, probeB.maxLod);
    gl.uniform1f(program.uProbeLightB!, probeB.light);
    gl.uniform3fv(program['uProbeAmbientB[0]']!, probeB.ambient);
  }

  /**
   * Binds the pair of probes of a world leaf.
   * @param program A program with `tEnvProbe` and `tEnvProbeB`.
   * @param leaf Index of a leaf of the world, -1 for none.
   */
  static bindLeaf(program: GLProgramInfo, leaf: number): void {
    EnvProbes.bind(program, EnvProbes.probeOfLeaf(leaf), EnvProbes.#leafSecondary[leaf] ?? -1);
  }

  /**
   * Binds the pair of probes of a batch of the sorted passes.
   * @param program A program with `tEnvProbe` and `tEnvProbeB`.
   * @param batch A liquid or translucent batch.
   */
  static bindBatch(program: GLProgramInfo, batch: WorldSurfaceBatch): void {
    EnvProbes.bind(program, EnvProbes.probeOfBatch(batch), EnvProbes.#batchSecondary.get(batch) ?? -1);
  }

  /**
   * Gives a model program the probes of the entity it draws: {@link EnvProbes.bindLeaf} with the leaf of the entity's
   * lighting point, the `r_envprobe_entities` scale the model programs multiply the reflection with, and the glints
   * of the glowing things those probes see ({@link Glints.bind}).
   * @param program A model program with `tEnvProbe`, `tEnvProbeB` and `uEnvProbeEntities`.
   * @param entity The entity about to be drawn.
   */
  static bindEntity(program: GLProgramInfo, entity: ClientEdict): void {
    entityPoint.set(EntityLighting.GetEntityLightSamplePoint(entity));

    const leaf = EnvProbes.#leafOfPoint(entityPoint);

    EnvProbes.bindLeaf(program, leaf);
    Glints.bind(program, entityPoint, EnvProbes.probeOfLeaf(leaf), EnvProbes.#leafSecondary[leaf] ?? -1);
    gl.uniform1f(program.uEnvProbeEntities!, rendererCvars.envProbeEntities.value);
  }

  /**
   * @param leaf Index of a leaf of the world.
   * @returns The probe the leaf takes its reflection from, -1 for none.
   */
  static probeOfLeaf(leaf: number): number {
    return EnvProbes.#leafProbes[leaf] ?? -1;
  }

  /**
   * @param batch A batch of the sorted passes (a liquid or a translucent surface).
   * @returns The probe of the lowest leaf that lists it, -1 for none.
   */
  static probeOfBatch(batch: WorldSurfaceBatch): number {
    return EnvProbes.#batchProbes.get(batch) ?? -1;
  }

  /**
   * @param entity An entity.
   * @returns The probe of the leaf its light is sampled in, -1 for none.
   */
  static probeOfEntity(entity: ClientEdict): number {
    return EnvProbes.probeOfLeaf(EnvProbes.leafOfEntity(entity));
  }

  /**
   * @param entity An entity.
   * @returns The leaf its light is sampled in, -1 without a world.
   */
  static leafOfEntity(entity: ClientEdict): number {
    return EnvProbes.#leafOfPoint(EntityLighting.GetEntityLightSamplePoint(entity));
  }

  static #leafOfPoint(point: Vector): number {
    return EnvProbes.#worldmodel?.getLeafIndexForPoint(point) ?? -1;
  }

  /** `r_envprobe_rebake`: bakes every probe again; what is shown stays until the new bake of a probe is done. */
  static Rebake_f(this: void): void {
    EnvProbeBaker.RebakeAll();
    Con.Print(`Baking ${EnvProbes.probes.length} env probes again\n`);
  }

  /** `r_envprobe_list`: prints every probe with its leaf, box and styles. */
  static List_f(this: void): void {
    Con.Print(`${EnvProbes.probes.length} env probes, ${(EnvProbeBaker.memoryBytes / (1024 * 1024)).toFixed(1)} MB of textures\n`);

    EnvProbes.probes.forEach((probe, index) => {
      const size = new Vector().add(probe.boxMaxs).subtract(probe.boxMins);
      const styles = EnvProbes.#styleList(probe.styleMask);

      const glints = Glints.listOf(index)?.length ?? 0;
      const ambient = [...probe.ambient].map((value) => value.toFixed(2));
      const ambientText = ambient.every((value) => value === '0.00') ? 'ambient not measured' : `ambient ${[0, 1, 2, 3, 4, 5].map((axis) => `(${ambient.slice(axis * 3, axis * 3 + 3).join(' ')})`).join(' ')}`;

      Con.Print(`${index}: ${probe.fromEntity ? 'entity' : 'auto'} origin ${probe.origin[0].toFixed(0)} ${probe.origin[1].toFixed(0)} ${probe.origin[2].toFixed(0)}, leaf ${probe.leaf}, box ${size[0].toFixed(0)}x${size[1].toFixed(0)}x${size[2].toFixed(0)}, ${styles.length} styles${styles.length > 0 ? ` (${styles.join(' ')})` : ''}, ${glints} glint sources, ${ambientText}, ${probe.texture === null ? 'not baked' : (probe.baked ? 'baked' : 'baking again')}\n`);
    });
  }

  /**
   * @returns The sites the map asks for, else the automatic ones.
   */
  static #placeSites(worldmodel: BrushModel, world: EnvProbeWorld): EnvProbeSite[] {
    const requested = EnvProbePlacement.FromEntities(COM.ParseEntityLump(worldmodel.entities));

    if (requested.length > 0) {
      return requested;
    }

    const override = parseFloat(worldmodel.worldspawnInfo._qs_envprobe_spacing ?? '');
    const spacing = override > 0 ? override : rendererCvars.envProbeSpacing.value;

    return EnvProbePlacement.Automatic(world, spacing, rendererCvars.envProbeMax.value);
  }

  static #styleList(mask: Uint32Array): number[] {
    const styles: number[] = [];

    for (let style = 0; style < mask.length * 32; style++) {
      if ((mask[style >> 5] & (1 << (style & 31))) !== 0) {
        styles.push(style);
      }
    }

    return styles;
  }
}

export default EnvProbes;
