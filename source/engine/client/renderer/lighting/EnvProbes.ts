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

/** A reflection probe: a point the surroundings are baked from, and what the shaders need to sample the bake. */
export interface EnvProbe {
  /** Position the probe is baked from. */
  readonly origin: Vector;

  /** Leaf the probe is in. */
  readonly leaf: number;

  /** Minimum corner of the box the reflection is projected onto. */
  readonly boxMins: Vector;

  /** Maximum corner of the box the reflection is projected onto. */
  readonly boxMaxs: Vector;

  /** The lightstyles the probe sees, 64 bits in two words. */
  readonly styleMask: Uint32Array;

  /** Whether an `env_cubemap` entity placed it, not the automatic placement. */
  readonly fromEntity: boolean;

  /** The baked cube map, prefiltered into mip levels by roughness; `null` until it is baked for the first time. */
  texture: GLCubeTexture | null;

  /** Index of the last mip level of `texture`, what the shaders scale the roughness with. */
  maxLod: number;

  /** Whether `texture` is the bake of the map as it is now; false while a (re)bake is due. */
  baked: boolean;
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
  static #batchProbes = new Map<WorldSurfaceBatch, number>();
  static readonly #boundProbes = new Map<GLProgramInfo, number>();

  /**
   * Registers the console command. Called once by `R.Init()`.
   */
  static Init(): void {
    Cmd.AddCommand('r_envprobe_list', EnvProbes.List_f);
    Cmd.AddCommand('r_envprobe_rebake', EnvProbes.Rebake_f);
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

    for (const site of sites) {
      const box = EnvProbePlacement.ProjectionBox(world, site.origin, PROJECTION_REACH);
      const leaf = world.leafOfPoint(site.origin);

      EnvProbes.probes.push({
        origin: site.origin,
        leaf,
        boxMins: box.mins,
        boxMaxs: box.maxs,
        styleMask: EnvProbePlacement.StyleMask(world, leaf),
        fromEntity: site.fromEntity,
        texture: null,
        maxLod: 0,
        baked: false,
      });
    }

    EnvProbes.#worldmodel = worldmodel;
    EnvProbes.#leafProbes = EnvProbePlacement.AssignLeafs(world, EnvProbes.probes);

    const state = WorldRenderState.of(worldmodel);

    EnvProbes.#batchProbes = EnvProbePlacement.AssignBatches(
      state.turbulentChains.map((chain, leaf) => [...chain, ...state.transparentBatches[leaf]]),
      EnvProbes.#leafProbes,
    );

    Con.DPrint(`Env probes: ${EnvProbes.probes.length} in ${(performance.now() - started).toFixed(1)} ms\n`);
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
    EnvProbes.#worldmodel = null;
    EnvProbes.#leafProbes = new Int16Array(0);
    EnvProbes.#batchProbes.clear();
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
   * Gives a program the probe a draw reflects: the cube map on the unit of its `tEnvProbe` and the uniforms of the
   * probe. A probe that is not baked yet, no probe (-1) and every draw of a bake (so that no probe reflects another)
   * get the black cube and a probe that is off.
   * @param program A program with `tEnvProbe`, the brush programs.
   * @param probeIndex Index into {@link EnvProbes.probes}, -1 for none.
   */
  static bind(program: GLProgramInfo, probeIndex: number): void {
    const probe = EnvProbeBaker.baking || rendererCvars.envProbe.value === 0 ? undefined : EnvProbes.probes[probeIndex];
    const cube = probe?.texture ?? null;

    (cube ?? DefaultTextures.blackCube).bind(program.tEnvProbe!);

    const key = cube === null ? -1 : probeIndex;

    if (EnvProbes.#boundProbes.get(program) === key) {
      return;
    }

    EnvProbes.#boundProbes.set(program, key);

    if (probe === undefined || cube === null) {
      gl.uniform4f(program.uProbeOrigin!, 0.0, 0.0, 0.0, 0.0);
      gl.uniform1f(program.uEnvProbeStrength!, 0.0);
      gl.uniform1i(program.uEnvProbeDebug!, 0);

      return;
    }

    gl.uniform4f(program.uProbeOrigin!, probe.origin[0], probe.origin[1], probe.origin[2], probeIndex + 1);
    gl.uniform3fv(program.uProbeBoxMins!, probe.boxMins);
    gl.uniform3fv(program.uProbeBoxMaxs!, probe.boxMaxs);
    gl.uniform1f(program.uProbeMaxLod!, probe.maxLod);
    gl.uniform1f(program.uEnvProbeStrength!, rendererCvars.envProbeStrength.value);
    gl.uniform1i(program.uEnvProbeDebug!, rendererCvars.envProbeDebug.value);
  }

  /**
   * Gives a model program the probe of the entity it draws: {@link EnvProbes.bind} with the probe of the leaf of the
   * entity's lighting point, and the `r_envprobe_entities` scale the model programs multiply the reflection with.
   * @param program A model program with `tEnvProbe` and `uEnvProbeEntities`.
   * @param entity The entity about to be drawn.
   */
  static bindEntity(program: GLProgramInfo, entity: ClientEdict): void {
    EnvProbes.bind(program, EnvProbes.probeOfEntity(entity));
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
    const worldmodel = EnvProbes.#worldmodel;

    if (worldmodel === null) {
      return -1;
    }

    return EnvProbes.probeOfLeaf(worldmodel.getLeafIndexForPoint(EntityLighting.GetEntityLightSamplePoint(entity)));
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

      Con.Print(`${index}: ${probe.fromEntity ? 'entity' : 'auto'} origin ${probe.origin[0].toFixed(0)} ${probe.origin[1].toFixed(0)} ${probe.origin[2].toFixed(0)}, leaf ${probe.leaf}, box ${size[0].toFixed(0)}x${size[1].toFixed(0)}x${size[2].toFixed(0)}, ${styles.length} styles${styles.length > 0 ? ` (${styles.join(' ')})` : ''}, ${probe.texture === null ? 'not baked' : (probe.baked ? 'baked' : 'baking again')}\n`);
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
