import GL, { type GLProgramInfo } from '../../GL.ts';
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
import EnvProbeBaker from './EnvProbeBaker.ts';
import { ENTITY_PROBE_SLOTS, EnvProbeEntityChoices } from './EnvProbeEntityChoices.ts';
import EnvProbeAtlas, { MAX_PROBE_LAYERS, type EnvProbeBake } from './EnvProbeAtlas.ts';
import Glints from './Glints.ts';
import { EnvProbePlacement, PROBE_LIST_SIZE, type EnvProbeFace, type EnvProbeSite, type EnvProbeWorld } from './EnvProbePlacement.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

/** How far the walls around a probe are searched for, in units: the longest a Quake map is wide. */
export const PROJECTION_REACH = 4096;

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

  /**
   * How far outside its box the probe's influence falls from 1 to 0, in units (`r_envprobe_blend_distance` when the map
   * was loaded): inside the box a pixel weighs it fully (`EnvProbePlacement.InfluenceWeight`).
   */
  readonly blendDistance: number;

  /** The lightstyles the probe sees, 64 bits in two words. */
  readonly styleMask: Uint32Array;

  /** Whether an `env_cubemap` entity placed it, not the automatic placement. */
  readonly fromEntity: boolean;

  /**
   * The bake that is shown: it is in the probe's layer of the atlas (the layer's index is the probe's), prefiltered into
   * mip levels by roughness; `null` until the probe is baked for the first time.
   */
  bake: EnvProbeBake | null;

  /** Index of the last mip level of the probe's layer, what the shaders scale the roughness with. */
  maxLod: number;

  /** Luminance of the light at the probe for the bake that is shown, in shader units; 0 = unknown, no occlusion. */
  light: number;

  /** Whether `bake` is the bake of the map as it is now; false while a (re)bake is due. */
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

  leafsInBox(mins: Vector, maxs: Vector): number[] {
    const leafs: number[] = [];

    this.#collectLeafs(0, mins, maxs, leafs);

    return leafs;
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
   * Walks the tree down every side of a node's plane the box touches.
   * @param reference A node (its index), or a leaf (`~index`).
   */
  #collectLeafs(reference: number, mins: Vector, maxs: Vector, leafs: number[]): void {
    if (reference < 0) {
      leafs.push(~reference);

      return;
    }

    const model = this.#model;
    const nodes = model.nodeTable;
    const sides = Vector.boxOnPlaneSide(mins, maxs, model.planes[nodes.planeNums[reference]]);

    if ((sides & 1) !== 0) {
      this.#collectLeafs(nodes.children[reference * 2], mins, maxs, leafs);
    }

    if ((sides & 2) !== 0) {
      this.#collectLeafs(nodes.children[reference * 2 + 1], mins, maxs, leafs);
    }
  }

  /**
   * @returns The face with its center and bounds, from the corners of its edges.
   */
  #faceOf(faceIndex: number): EnvProbeFace {
    let result = this.#faces.get(faceIndex);

    if (result === undefined) {
      const model = this.#model;
      const face = model.faces[faceIndex];
      const center = new Vector();
      const mins = new Vector(Infinity, Infinity, Infinity);
      const maxs = new Vector(-Infinity, -Infinity, -Infinity);

      for (let index = 0; index < face.numedges; index++) {
        const edge = model.surfedges[face.firstedge + index];
        const vertex = model.vertexes[edge >= 0 ? model.edges[edge][0] : model.edges[-edge][1]];

        center.add(vertex);

        for (let axis = 0; axis < 3; axis++) {
          mins[axis] = Math.min(mins[axis], vertex[axis]);
          maxs[axis] = Math.max(maxs[axis], vertex[axis]);
        }
      }

      center.multiply(1 / Math.max(face.numedges, 1));
      result = { center, normal: face.normal, styles: face.styles, mins, maxs };
      this.#faces.set(faceIndex, result);
    }

    return result;
  }
}

/** Scratch point `leafOfBrushEntity` looks the leaf up at. */
const brushEntityCenter = new Vector();

/** Scratch list of the probes a draw weighs, after the ones that cannot be shown were taken out. */
const usableList = new Int32Array(PROBE_LIST_SIZE);

/** A list of no probes. */
const NO_PROBES = new Int16Array(PROBE_LIST_SIZE).fill(-1);

/** The weights of a model's list without probes (`uEntityProbeWeights`). */
const NO_WEIGHTS = new Float32Array(ENTITY_PROBE_SLOTS);

/**
 * The reflection probes of the current map: where they are, which probes each leaf, batch and entity weighs per pixel
 * and falls back to, and which lightstyles each one sees. Placement is plain logic (`EnvProbePlacement`); this is the
 * state of the loaded map around it.
 */
export class EnvProbes {
  /** The probes of the map, in the order they were placed: the ones the map asked for, else the automatic ones. */
  static readonly probes: EnvProbe[] = [];

  static #worldmodel: BrushModel | null = null;
  static #leafProbes: Int16Array = new Int16Array(0);
  static #leafLists: Int16Array = new Int16Array(0);
  /** Each probe's place in the order of the lists, smallest box first (`EnvProbePlacement.RankBySize`). */
  static #rank: Int32Array = new Int32Array(0);
  static #generation = 0;
  static #batchProbes = new Map<WorldSurfaceBatch, number>();
  static #batchLists = new Map<WorldSurfaceBatch, Int16Array>();
  /** What each program was last given: the list, then the fallback. */
  static readonly #boundLists = new Map<GLProgramInfo, Int32Array>();
  /**
   * The probes each entity weighs ({@link EnvProbes.bindEntity}); built per map over a world of its own, so it caches
   * the PVS of the probes' leafs only.
   */
  static #entityChoices: EnvProbeEntityChoices | null = null;

  /**
   * Registers the console command. Called once by `R.Init()`.
   */
  static Init(): void {
    Cmd.AddCommand('r_envprobe_list', EnvProbes.List_f);
    Cmd.AddCommand('r_envprobe_rebake', EnvProbes.Rebake_f);
    Cmd.AddCommand('r_envprobe_glint_list', Glints.List_f);
  }

  /**
   * Places the probes of the map that was just loaded and finds, for its leafs and batches, the probes they weigh and
   * the one they fall back to. Needs the display lists, so it runs after the models are prepared.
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
    const blendDistance = Math.max(rendererCvars.envProbeBlendDistance.value, 0);

    const { anchors, primary, boxes, influence } = EnvProbePlacement.Assign(world, sites, PROJECTION_REACH, blendDistance);

    for (const [index, site] of sites.entries()) {
      EnvProbes.probes.push({
        origin: site.origin,
        leaf: anchors[index].leaf,
        boxMins: boxes[index].mins,
        boxMaxs: boxes[index].maxs,
        blendDistance,
        styleMask: EnvProbePlacement.StyleMask(world, anchors[index].leaf),
        fromEntity: site.fromEntity,
        bake: null,
        maxLod: 0,
        light: 0,
        baked: false,
        ambient: new Float32Array(18),
      });
    }

    EnvProbes.#worldmodel = worldmodel;
    EnvProbes.#entityChoices = new EnvProbeEntityChoices(new BrushEnvProbeWorld(worldmodel, collision), EnvProbes.probes, (leaf: number): number => EnvProbes.probeOfLeaf(leaf));
    EnvProbes.#leafProbes = primary;
    EnvProbes.#leafLists = influence.leafLists;
    EnvProbes.#rank = EnvProbePlacement.RankBySize(boxes);

    const state = WorldRenderState.of(worldmodel);
    const chains = state.turbulentChains.map((chain, leaf) => [...chain, ...state.transparentBatches[leaf]]);

    EnvProbes.#batchProbes = EnvProbePlacement.AssignBatches(chains, primary);
    EnvProbes.#batchLists = EnvProbePlacement.BatchLists(chains, influence.leafLists, boxes);

    Con.DPrint(`Env probes: ${EnvProbes.probes.length} in ${(performance.now() - started).toFixed(1)} ms, ${influence.overflows.length} leafs with more than ${PROBE_LIST_SIZE} candidates\n`);
    Glints.NewMap(worldmodel, world, EnvProbes.probes);
  }

  /**
   * Forgets the probes and frees what they hold, for a disconnect and before the next map.
   */
  static Clear(): void {
    EnvProbes.probes.length = 0;
    EnvProbeAtlas.free();
    EnvProbeBaker.ForgetProbes();
    Glints.Clear();
    EnvProbes.#worldmodel = null;
    EnvProbes.#entityChoices = null;
    EnvProbes.#leafProbes = new Int16Array(0);
    EnvProbes.#leafLists = new Int16Array(0);
    EnvProbes.#rank = new Int32Array(0);
    EnvProbes.#generation++;
    EnvProbes.#batchProbes.clear();
    EnvProbes.#batchLists.clear();
    EnvProbes.#boundLists.clear();
  }

  /**
   * Counts the times the probes were placed or forgotten (every map, every disconnect): what was found from them
   * ({@link EnvProbes.probesOfLeafs}) and kept is stale once this changes.
   * @returns The count.
   */
  static get generation(): number {
    return EnvProbes.#generation;
  }

  /**
   * Forgets which probes each program was given, so the next {@link EnvProbes.bind} writes its uniforms again. Run when
   * the frame starts and whenever something else may have written them (a bake).
   */
  static resetBinds(): void {
    EnvProbes.#boundLists.clear();
  }

  /**
   * Gives a program the probes a draw weighs: the atlas and the data texture on its `tEnvProbes` and `tEnvProbeData`
   * units (every call: another program may have used the units), the list in `uProbeList` and the fallback in
   * `uProbeFallback`, and the frame-wide switches, among them `uEnvProbeParallax`: 1 when `r_envprobe_parallax` is on
   * and the probes are HDR (their alpha holds distances). The shader weighs the list per pixel by each probe's influence
   * (`envprobe.glsl`, the data row of `EnvProbeAtlas.writeRow`), and what the list leaves gets the fallback. A probe that
   * is not baked yet is -1, and so is every probe during a bake (so that no probe reflects another, and a layer being
   * filtered into is never sampled); with nothing left the debug view is off, and the shaders reflect no probe
   * (`hasEnvProbe()`), only a planar picture where the draw has one. `uEnvProbeStrength` (`r_envprobe_strength`) scales
   * the whole reflection, probe, picture and screen alike, so it is written either way. Written only when it differs
   * from what the program was given last.
   * @param program A program that includes `envprobe.glsl`, the brush and model programs.
   * @param list Indices into {@link EnvProbes.probes}, {@link PROBE_LIST_SIZE} entries, smallest box first, -1 unused.
   * @param fallback Index of the probe that takes what the list leaves, -1 for none.
   */
  static bind(program: GLProgramInfo, list: ArrayLike<number>, fallback: number): void {
    const usable = !EnvProbeBaker.baking && rendererCvars.envProbe.value !== 0;
    let any = false;

    for (let slot = 0; slot < PROBE_LIST_SIZE; slot++) {
      const probe = usable ? list[slot] ?? -1 : -1;

      usableList[slot] = probe >= 0 && (EnvProbes.probes[probe]?.bake ?? null) !== null ? probe : -1;
      any ||= usableList[slot] >= 0;
    }

    const fallbackSlot = usable && (EnvProbes.probes[fallback]?.bake ?? null) !== null ? fallback : -1;

    EnvProbeAtlas.bind(program);

    let bound = EnvProbes.#boundLists.get(program);

    if (bound !== undefined && bound[PROBE_LIST_SIZE] === fallbackSlot && EnvProbes.#sameList(bound)) {
      return;
    }

    if (bound === undefined) {
      bound = new Int32Array(PROBE_LIST_SIZE + 1);
      EnvProbes.#boundLists.set(program, bound);
    }

    bound.set(usableList);
    bound[PROBE_LIST_SIZE] = fallbackSlot;
    gl.uniform4iv(program['uProbeList[0]']!, usableList);
    gl.uniform1i(program.uProbeFallback!, fallbackSlot);
    gl.uniform1f(program.uEnvProbeStrength!, rendererCvars.envProbeStrength.value);

    if (!any && fallbackSlot < 0) {
      gl.uniform1i(program.uEnvProbeDebug!, 0);

      return;
    }

    gl.uniform1i(program.uEnvProbeDebug!, rendererCvars.envProbeDebug.value);
    gl.uniform1f(program.uEnvProbeOcclusion!, Math.min(Math.max(rendererCvars.envProbeOcclusion.value, 0), 1));
    gl.uniform1f(program.uEnvProbeAmbient!, Math.min(Math.max(rendererCvars.envProbeAmbient.value, 0), 1));
    // LDR probes have no distances in their alpha
    gl.uniform1i(program.uEnvProbeParallax!, rendererCvars.envProbeParallax.value !== 0 && EnvProbeBaker.isHDR ? 1 : 0);
  }

  /**
   * Binds the probes of a world leaf.
   * @param program A program that includes `envprobe.glsl`.
   * @param leaf Index of a leaf of the world, -1 for none.
   */
  static bindLeaf(program: GLProgramInfo, leaf: number): void {
    EnvProbes.bind(program, EnvProbes.probesOfLeaf(leaf), EnvProbes.probeOfLeaf(leaf));
  }

  /**
   * Binds the probes of a batch of the sorted passes.
   * @param program A program that includes `envprobe.glsl`.
   * @param batch A liquid or translucent batch.
   */
  static bindBatch(program: GLProgramInfo, batch: WorldSurfaceBatch): void {
    EnvProbes.bind(program, EnvProbes.#batchLists.get(batch) ?? NO_PROBES, EnvProbes.probeOfBatch(batch));
  }

  /**
   * Gives a model program the probes of the entity it draws: the nearest probes that see the entity's lighting point,
   * weighed by inverse squared distance (`EnvProbePlacement.NearestVisible`, `uEntityProbeWeights`), the same over the
   * whole model; without one that sees it, the fallback of its leaf. Not the leaf's list: that is made for the leaf's
   * surfaces, and a probe whose box holds the leaf takes all its weight even where it cannot see the entity (a probe in
   * a slime trench lit a walkway's models green). The choice is {@link EnvProbeEntityChoices}': a lighting point in a
   * solid leaf is lifted, and the choice is kept while the entity stays near and the probes are not placed again. Also
   * the `r_envprobe_entities` scale the model programs multiply the reflection with, and the glints of the glowing
   * things those probes see ({@link Glints.bind}).
   * @param program A model program (it includes `entity-lighting.glsl`).
   * @param entity The entity about to be drawn.
   */
  static bindEntity(program: GLProgramInfo, entity: ClientEdict): void {
    const sample = EntityLighting.GetEntityLightSamplePoint(entity);
    const choices = EnvProbes.#entityChoices;

    if (choices === null) {
      EnvProbes.bind(program, NO_PROBES, -1);
      gl.uniform4fv(program.uEntityProbeWeights!, NO_WEIGHTS);
      Glints.bind(program, sample, NO_PROBES, -1);
    } else {
      const probes = choices.of(entity, sample);

      EnvProbes.bind(program, probes.list, probes.fallback);
      gl.uniform4fv(program.uEntityProbeWeights!, probes.weights);
      Glints.bind(program, probes.point, probes.list, probes.fallback);
    }

    gl.uniform1f(program.uEnvProbeEntities!, rendererCvars.envProbeEntities.value);
  }

  /**
   * @param leaf Index of a leaf of the world.
   * @returns The probe the leaf falls back to where its list does not cover a pixel, -1 for none.
   */
  static probeOfLeaf(leaf: number): number {
    return EnvProbes.#leafProbes[leaf] ?? -1;
  }

  /**
   * @param leaf Index of a leaf of the world.
   * @returns The probes the leaf weighs per pixel, {@link PROBE_LIST_SIZE} entries, -1 after the last (a view, not a
   * copy).
   */
  static probesOfLeaf(leaf: number): Int16Array {
    if (leaf < 0 || (leaf + 1) * PROBE_LIST_SIZE > EnvProbes.#leafLists.length) {
      return NO_PROBES;
    }

    return EnvProbes.#leafLists.subarray(leaf * PROBE_LIST_SIZE, (leaf + 1) * PROBE_LIST_SIZE);
  }

  /**
   * @param batch A batch of the sorted passes (a liquid or a translucent surface).
   * @returns The fallback probe of the lowest leaf that lists it, -1 for none.
   */
  static probeOfBatch(batch: WorldSurfaceBatch): number {
    return EnvProbes.#batchProbes.get(batch) ?? -1;
  }

  /**
   * @param batch A batch of the sorted passes.
   * @returns The probes it weighs per pixel: those of every leaf that lists it, {@link PROBE_LIST_SIZE} entries.
   */
  static probesOfBatch(batch: WorldSurfaceBatch): Int16Array {
    return EnvProbes.#batchLists.get(batch) ?? NO_PROBES;
  }

  /**
   * The probes a surface drawn once for several leafs of the world weighs, as a batch's ({@link EnvProbes.bindBatch}):
   * those of all their lists, smallest box first. The fallback is that of the lowest of them that has one, where a
   * batch takes the lowest leaf's: the leafs around a plane's faces include rock, which has none. For a plane of a
   * brush entity, whose faces may lie where the middle of the entity is not (`BrushModelRenderer`: a `func_wall` with
   * a window above and one below has its middle in the wall between them, which has no probes).
   * @param leafs Leafs of the world.
   * @param out Receives the list, {@link PROBE_LIST_SIZE} entries, -1 after the last.
   * @returns The fallback, -1 for none.
   */
  static probesOfLeafs(leafs: readonly number[], out: Int16Array): number {
    let lowest = -1;
    let fallback = -1;

    EnvProbePlacement.MergeLists(leafs, EnvProbes.#leafLists, EnvProbes.#rank, out);

    for (const leaf of leafs) {
      const probe = EnvProbes.#leafProbes[leaf] ?? -1;

      if (probe >= 0 && (lowest < 0 || leaf < lowest)) {
        lowest = leaf;
        fallback = probe;
      }
    }

    return fallback;
  }

  /**
   * The leaf whose probes a brush entity's surfaces that lie on no plane of their own reflect (a plane's take
   * {@link EnvProbes.probesOfLeafs} of its faces' leafs): the one at the middle of its bounds, moved by its origin. Not
   * the one at its origin: an inline submodel keeps world coordinates, so a door or a wall that has not moved has the
   * origin 0 0 0 wherever it is in the map, often inside rock, which has no probes (every glass `func_wall` of a map
   * reflected nothing). Rotation is ignored, as in the bounds the transparent pass sorts by.
   * @param clmodel The entity's brush model.
   * @param entity The brush entity.
   * @returns The leaf, -1 without a world.
   */
  static leafOfBrushEntity(clmodel: BrushModel, entity: ClientEdict): number {
    const origin = entity.worldOrigin;

    for (let axis = 0; axis < 3; axis++) {
      brushEntityCenter[axis] = origin[axis] + (clmodel.mins[axis] + clmodel.maxs[axis]) * 0.5;
    }

    return EnvProbes.#leafOfPoint(brushEntityCenter);
  }

  /**
   * @returns Whether a program's list is the one in `usableList`.
   */
  static #sameList(bound: Int32Array): boolean {
    for (let slot = 0; slot < PROBE_LIST_SIZE; slot++) {
      if (bound[slot] !== usableList[slot]) {
        return false;
      }
    }

    return true;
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
    Con.Print(`${EnvProbes.probes.length} env probes, ${(EnvProbeBaker.memoryBytes / (1024 * 1024)).toFixed(1)} MB of textures, atlas ${EnvProbeAtlas.edge}x${EnvProbeAtlas.edge}, ${EnvProbeAtlas.levels} levels, ${EnvProbeAtlas.layers} layers\n`);

    EnvProbes.probes.forEach((probe, index) => {
      const size = new Vector().add(probe.boxMaxs).subtract(probe.boxMins);
      const styles = EnvProbes.#styleList(probe.styleMask);

      const glints = Glints.listOf(index)?.length ?? 0;
      const ambient = [...probe.ambient].map((value) => value.toFixed(2));
      const ambientText = ambient.every((value) => value === '0.00') ? 'ambient not measured' : `ambient ${[0, 1, 2, 3, 4, 5].map((axis) => `(${ambient.slice(axis * 3, axis * 3 + 3).join(' ')})`).join(' ')}`;

      Con.Print(`${index}: ${probe.fromEntity ? 'entity' : 'auto'} origin ${probe.origin[0].toFixed(0)} ${probe.origin[1].toFixed(0)} ${probe.origin[2].toFixed(0)}, leaf ${probe.leaf}, box ${size[0].toFixed(0)}x${size[1].toFixed(0)}x${size[2].toFixed(0)}, ${styles.length} styles${styles.length > 0 ? ` (${styles.join(' ')})` : ''}, ${glints} glint sources, ${ambientText}, layer ${index} ${probe.bake === null ? 'not baked' : (probe.baked ? 'baked' : 'baking again')}\n`);
    });
  }

  /**
   * @returns The sites the map asks for, else the automatic ones.
   */
  static #placeSites(worldmodel: BrushModel, world: EnvProbeWorld): EnvProbeSite[] {
    // a probe is a layer of the atlas
    const limit = MAX_PROBE_LAYERS;
    const requested = EnvProbePlacement.FromEntities(COM.ParseEntityLump(worldmodel.entities));

    if (requested.length > 0) {
      return requested.slice(0, limit);
    }

    const override = parseFloat(worldmodel.worldspawnInfo._qs_envprobe_spacing ?? '');
    const spacing = override > 0 ? override : rendererCvars.envProbeSpacing.value;

    return EnvProbePlacement.Automatic(world, spacing, Math.min(rendererCvars.envProbeMax.value, limit));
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
