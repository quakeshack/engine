import type Vector from '../../../../shared/Vector.ts';
import { eventBus } from '../../../common/EventBus.ts';
import { BrushModel, type FogVolumeInfo, type WorldSurfaceBatch } from '../../../common/model/BSP.ts';
import { SpriteModel } from '../../../common/model/SpriteModel.ts';
import type { ClientEdict } from '../../ClientEntities.ts';
import { clientRuntimeState } from '../../ClientState.ts';
import GL, { type GLTexture } from '../../GL.ts';
import Decals, { type Decal } from '../effects/Decals.ts';
import Particles, { type Particle } from '../effects/Particles.ts';
import type { BrushModelRenderer } from '../models/BrushModelRenderer.ts';
import type { ModelRenderer } from '../models/ModelRenderer.ts';
import { modelRendererRegistry } from '../models/ModelRendererRegistry.ts';
import PostProcess from '../postprocess/PostProcess.ts';
import ScreenSpaceReflections from '../postprocess/ScreenSpaceReflections.ts';
import rendererCvars from '../resources/RendererCvars.ts';
import Camera, { type ScreenRect } from './Camera.ts';
import PlanarReflections from './PlanarReflections.ts';
import FrameProfiler from '../../FrameProfiler.ts';
import RenderStats from './RenderStats.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

/**
 * What a blended thing is, which decides how it is drawn and how it ranks against another at the same depth.
 */
export enum TransparentKind {
  WorldSurface = 0,
  Turbulent = 1,
  FogVolume = 2,
  Entity = 3,
  Sprite = 4,
  Decal = 5,
  Particle = 6,
  RefractiveWorldSurface = 7,
}

/** What the `r_speeds` section of each kind is called, by {@link TransparentKind}. */
const KIND_SECTION_NAMES: readonly string[] = [
  'world surfaces',
  'liquids',
  'fog volumes',
  'entities',
  'sprites',
  'decals',
  'particles',
  'refracting surfaces',
];

/**
 * The two things the transparent sort looks at.
 */
export interface SortKindDistance {
  readonly dist: number;
  readonly kind: TransparentKind;
}

/**
 * One blended thing of a frame, with what it takes to draw it.
 */
export interface TransparentItem extends SortKindDistance {
  readonly data: WorldSurfaceBatch | FogVolumeInfo | ClientEdict | Particle | Decal;
}

/** Depths closer than this count as equal, so fog and the water that shares its boundary rank by kind. */
const SORT_EPSILON = 0.0001;

/**
 * Largest shift of a refracting surface per axis and unit of strength, as a share of the screen. Must match
 * `REFRACTION_MAX_SHIFT` in `include/refraction.glsl`: the copy of the scene has to reach as far as the shader samples.
 */
export const REFRACTION_MAX_SHIFT = 0.02;

/**
 * Everything blended in a frame, drawn in one back-to-front pass: translucent world surfaces, turbulent surfaces,
 * fog volumes, translucent entities, sprites, decals and particles. Gathering the items and drawing them are
 * separate steps so the order can be tested without a GL context.
 */
class TransparentPass {
  /** The items of the frame being drawn; truncated after every pass. */
  static readonly #items: TransparentItem[] = [];

  /** What the pass is drawing the world with, set by `Collect()` and `Render()`. */
  static #worldmodel: BrushModel | null = null;
  static #brushRenderer: BrushModelRenderer | null = null;
  static #spriteRenderer: ModelRenderer | null = null;

  /** The kind whose GL state is set up right now, -1 between kinds. */
  static #activeKind: TransparentKind | -1 = -1;

  /** The decal texture bound right now, so a run of decals with one texture flushes once. */
  static #currentDecalTexture: GLTexture | null = null;

  /** Where the scene is copied for the refracting items of the frame being drawn, see `PlanSceneCopies()`. */
  static readonly #copyBefore: boolean[] = [];

  /** What each copy of the frame being drawn has to cover, see `PlanCopyRects()`. Reused, it only holds numbers. */
  static readonly #copyRects: ScreenRect[] = [];

  /** The screen bounds of the item `PlanCopyRects()` is looking at. */
  static readonly #itemBounds: ScreenRect = { x0: 0.0, y0: 0.0, x1: 1.0, y1: 1.0 };

  /**
   * Resolves deterministic tie-break priority for the kinds.
   * @returns Higher values are sorted earlier on near-equal depth.
   */
  static #getKindPriority(kind: TransparentKind): number {
    switch (kind) {
      case TransparentKind.FogVolume:
        return 7;
      case TransparentKind.Turbulent:
        return 6;
      case TransparentKind.WorldSurface:
      case TransparentKind.RefractiveWorldSurface:
        return 5;
      case TransparentKind.Entity:
        return 4;
      case TransparentKind.Sprite:
        return 3;
      case TransparentKind.Decal:
        return 2;
      case TransparentKind.Particle:
        return 1;
      default:
        return 0;
    }
  }

  /**
   * Compares two items for a single back-to-front pass. Distances sort far to near. Near ties use the kind
   * priority, with fog volumes before turbulent surfaces so liquid can blend over fog.
   * @returns Sort comparator result.
   */
  static Compare(this: void, itemA: SortKindDistance, itemB: SortKindDistance): number {
    const distDelta = itemB.dist - itemA.dist;

    if (Math.abs(distDelta) > SORT_EPSILON) {
      return distDelta;
    }

    return TransparentPass.#getKindPriority(itemB.kind) - TransparentPass.#getKindPriority(itemA.kind);
  }

  /**
   * Decides before which items of a sorted pass the scene color is copied for the items that refract what is behind
   * them. A refracting item replaces its pixels with the copy, so everything drawn before it has to be in the copy,
   * or it vanishes behind it. A copy is made before the first item of every run of refracting items, and again within
   * a run where the owner changes (`sharesCopy`), such as a glass wall in front of a pool. Within one owner the copy
   * is shared: a full-screen blit per refracting item would be too much on maps full of liquid, and the price is that
   * a refracting item does not see another one of its owner behind it.
   * @param items The items in drawing order.
   * @param isRefractive Whether an item refracts.
   * @param copyBefore Filled with one entry per item, true where the copy is made before drawing it.
   * @param sharesCopy Whether a refracting item can do with the copy made for the refracting item drawn right before it.
   * @returns `copyBefore`.
   */
  static PlanSceneCopies<T extends SortKindDistance>(
    items: readonly T[],
    isRefractive: (item: T) => boolean,
    copyBefore: boolean[],
    sharesCopy: (previous: T, item: T) => boolean = () => true,
  ): boolean[] {
    let previousRefractive = false;

    copyBefore.length = items.length;

    for (let i = 0; i < items.length; i++) {
      const refractive = isRefractive(items[i]);

      copyBefore[i] = refractive && (!previousRefractive || !sharesCopy(items[i - 1], items[i]));
      previousRefractive = refractive;
    }

    return copyBefore;
  }

  /**
   * Works out what each copy of a plan from `PlanSceneCopies` has to cover: the screen bounds of the refracting items
   * that use it, each grown by how far it can shift. Strength has no upper limit, it comes from the map, the material
   * and `r_refraction`, so the shift is taken from the strength of the item.
   * @param items The items in drawing order.
   * @param copyBefore The plan.
   * @param strengthOf How strongly an item refracts, 0 when it does not.
   * @param boundsOf Fills in the screen bounds of an item.
   * @param rects Receives one rectangle per copy, in drawing order. Reused, and only as long as it has to be.
   */
  static PlanCopyRects<T>(
    items: readonly T[],
    copyBefore: readonly boolean[],
    strengthOf: (item: T) => number,
    boundsOf: (item: T, out: ScreenRect) => void,
    rects: ScreenRect[],
  ): void {
    const bounds = TransparentPass.#itemBounds;
    let copies = 0;
    let rect: ScreenRect | null = null;

    for (let i = 0; i < items.length; i++) {
      if (copyBefore[i]) {
        if (copies === rects.length) {
          rects.push({ x0: 0.0, y0: 0.0, x1: 0.0, y1: 0.0 });
        }

        rect = rects[copies++];
        rect.x0 = Infinity;
        rect.y0 = Infinity;
        rect.x1 = -Infinity;
        rect.y1 = -Infinity;
      }

      if (rect === null) {
        continue;
      }

      const strength = strengthOf(items[i]);

      if (strength <= 0.0) {
        continue;
      }

      const shift = strength * REFRACTION_MAX_SHIFT;

      boundsOf(items[i], bounds);
      rect.x0 = Math.min(rect.x0, bounds.x0 - shift);
      rect.y0 = Math.min(rect.y0, bounds.y0 - shift);
      rect.x1 = Math.max(rect.x1, bounds.x1 + shift);
      rect.y1 = Math.max(rect.y1, bounds.y1 + shift);
    }
  }

  /**
   * Whether two refracting items drawn one after the other can use one copy of the scene: the liquids of the world
   * and its glass among themselves can, but not a brush entity, which can stand in front of what the world drew
   * before it, nor the world liquids and the world glass, which cover each other.
   * @returns True when the second item does not need what the first one drew.
   */
  static SharesCopy(this: void, previous: TransparentItem, item: TransparentItem): boolean {
    return previous.kind === item.kind && (item.kind !== TransparentKind.Entity || previous.data === item.data);
  }

  /**
   * Computes the sort distance of an entity. A brush entity sorts by its bounds, like the world surfaces it
   * ranks against, because its origin is usually not where its geometry is. The other models sort by the
   * distance of their origin, because model bounds are not uniformly available here.
   * @returns Distance from the view origin to the entity.
   */
  static #getEntityDistance(entity: ClientEdict, vieworg: Vector): number {
    const model = entity.model;
    const brushRenderer = TransparentPass.#brushRenderer;

    if (model instanceof BrushModel && brushRenderer !== null) {
      return brushRenderer.getEntityViewDistance(model, entity, vieworg);
    }

    const dx = entity.worldOrigin[0] - vieworg[0];
    const dy = entity.worldOrigin[1] - vieworg[1];
    const dz = entity.worldOrigin[2] - vieworg[2];

    return Math.hypot(dx, dy, dz);
  }

  /**
   * Gathers everything blended that the view may show, unsorted.
   * @param worldEntity The world entity, whose brush model supplies the translucent surfaces, turbulent chains and fog volumes.
   * @returns The items of this frame. The array is reused by the next call.
   */
  static Collect(worldEntity: ClientEdict): TransparentItem[] {
    const items = TransparentPass.#items;
    const worldmodel = worldEntity.model instanceof BrushModel ? worldEntity.model : null;
    const vieworg = Camera.refdef.vieworg;

    items.length = 0;

    // Brush entities need the renderer for their bounds even where there is no world model.
    const brushRenderer = modelRendererRegistry.getRendererForModelClass(BrushModel) as BrushModelRenderer | null;

    TransparentPass.#worldmodel = worldmodel;
    TransparentPass.#brushRenderer = brushRenderer;

    if (worldmodel !== null) {
      console.assert(brushRenderer !== null, 'brush renderer required');

      brushRenderer!.prepareRefraction(worldmodel);

      const worldSurfaces = brushRenderer!.getWorldTransparentBatches(worldmodel, vieworg);
      for (let i = 0; i < worldSurfaces.length; i++) {
        const batch = worldSurfaces[i].batch;
        brushRenderer!.setRefractionDistance(worldSurfaces[i].dist);
        const kind = brushRenderer!.refractionOfWorldBatch(worldmodel, batch) ? TransparentKind.RefractiveWorldSurface : TransparentKind.WorldSurface;
        items.push({ dist: worldSurfaces[i].dist, kind, data: batch });
      }

      if (rendererCvars.drawturbulents.value !== 0) {
        const turbulentChains = brushRenderer!.getWorldTurbulentChains(worldmodel, vieworg);
        for (let i = 0; i < turbulentChains.length; i++) {
          items.push({ dist: turbulentChains[i].dist, kind: TransparentKind.Turbulent, data: turbulentChains[i].batch });
        }
      }

      if (PostProcess.active && worldmodel.fogVolumes && worldmodel.fogVolumes.length > 0) {
        const fogItems = brushRenderer!.getFogVolumeItems(worldmodel, vieworg);
        for (let i = 0; i < fogItems.length; i++) {
          items.push({ dist: fogItems[i].dist, kind: TransparentKind.FogVolume, data: fogItems[i].fogVolume });
        }
      }
    }

    Decals.PruneExpired();
    for (let i = 0; i < Decals.list.length; i++) {
      const decal = Decals.list[i];
      const dx = decal.origin[0] - vieworg[0];
      const dy = decal.origin[1] - vieworg[1];
      const dz = decal.origin[2] - vieworg[2];
      items.push({
        dist: Math.hypot(dx, dy, dz),
        kind: TransparentKind.Decal,
        data: decal,
      });
    }

    for (let i = 0; i < Particles.numparticles; i++) {
      const particle = Particles.particles[i];
      if (particle.die < clientRuntimeState.time) {
        continue;
      }

      const dx = particle.org[0] - vieworg[0];
      const dy = particle.org[1] - vieworg[1];
      const dz = particle.org[2] - vieworg[2];
      items.push({
        dist: Math.hypot(dx, dy, dz),
        kind: TransparentKind.Particle,
        data: particle,
      });
    }

    if (rendererCvars.drawentities.value !== 0) {
      const spriteRenderer = modelRendererRegistry.getRendererForModelClass(SpriteModel);

      for (const entity of clientRuntimeState.clientEntities.getVisibleEntities()) {
        if (entity.model === null || entity.alpha === 0.0) {
          continue;
        }

        const renderer = modelRendererRegistry.getRendererForModel(entity.model);
        console.assert(renderer !== null, `renderer required for ${entity.model.constructor.name}`);

        if (renderer === spriteRenderer) {
          items.push({
            dist: TransparentPass.#getEntityDistance(entity, vieworg),
            kind: TransparentKind.Sprite,
            data: entity,
          });
          continue;
        }

        if (!renderer!.rendersTransparentPass(entity.model, entity)) {
          continue;
        }

        items.push({
          dist: TransparentPass.#getEntityDistance(entity, vieworg),
          kind: TransparentKind.Entity,
          data: entity,
        });
      }
    }

    return items;
  }

  /**
   * Draws everything blended in a single back-to-front sorted pass.
   * @param worldEntity The world entity, as for `Collect()`.
   */
  static Render(worldEntity: ClientEdict): void {
    FrameProfiler.begin('collect');
    const items = TransparentPass.Collect(worldEntity);
    FrameProfiler.end();

    RenderStats.c_transparent_items = items.length;

    if (items.length === 0) {
      TransparentPass.#brushRenderer?.prepareRefraction(null);
      return;
    }

    items.sort(TransparentPass.Compare);

    // the opaque geometry was drawn since any copy of the depth that may have been made
    PostProcess.invalidateSceneDepthCopy();

    const copyBefore = TransparentPass.PlanSceneCopies(items, TransparentPass.#isRefractive, TransparentPass.#copyBefore, TransparentPass.SharesCopy);
    const copyRects = TransparentPass.#copyRects;
    let copies = 0;

    TransparentPass.PlanCopyRects(items, copyBefore, TransparentPass.#refractionOf, TransparentPass.#screenBoundsOf, copyRects);

    // the picture liquids and glass reflect is of the opaque scene, made before anything blended is drawn over it
    if (TransparentPass.#anyMayMarchScreen(items)) {
      FrameProfiler.begin('reflected picture');
      ScreenSpaceReflections.PrepareForwardMarch();
      FrameProfiler.end();
    }

    gl.depthMask(false);

    TransparentPass.#spriteRenderer = modelRendererRegistry.getRendererForModelClass(SpriteModel);
    TransparentPass.#currentDecalTexture = null;
    TransparentPass.#activeKind = -1;

    const particleFrame = Particles.BeginFrame();

    for (let i = 0; i < items.length; i++) {
      const item = items[i];

      const kindChanges = item.kind !== TransparentPass.#activeKind;

      // ending a kind flushes what it streamed, which has to be in the copy
      if (kindChanges) {
        TransparentPass.#endActiveKind();
      }

      // the depth is only copied again when something wrote it since the last copy, an opaque liquid
      if (copyBefore[i]) {
        FrameProfiler.begin('scene copies');
        PostProcess.sceneDepthCopy();
        PostProcess.copySceneColor(copyRects[copies++]);
        FrameProfiler.end();
      }

      if (kindChanges) {
        if (!TransparentPass.#beginKind(item.kind)) {
          continue;
        }
        TransparentPass.#activeKind = item.kind;
        // closed by #endActiveKind, which only closes a kind that began
        FrameProfiler.begin(KIND_SECTION_NAMES[item.kind]);
      }

      TransparentPass.#drawItem(item, particleFrame);
    }

    TransparentPass.#endActiveKind();
    gl.enable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.depthMask(true);

    TransparentPass.#brushRenderer?.prepareRefraction(null);

    // do not keep the frame's entities and particles alive
    items.length = 0;
    copyBefore.length = 0;
    TransparentPass.#worldmodel = null;
    TransparentPass.#brushRenderer = null;
    TransparentPass.#spriteRenderer = null;
    TransparentPass.#currentDecalTexture = null;
  }

  /**
   * Whether an item may reflect what is on screen through the forward march (`ssr.glsl`), so the picture it reads has
   * to be made (`ScreenSpaceReflections.PrepareForwardMarch`): a liquid of the world that reflects, glass of the world
   * that refracts, or a brush entity with either, unless the plane it lies on has a planar reflection that is all of
   * its reflection this frame (`PlanarReflections.pictureCovers`). A liquid that does not reflect (the map did
   * not opt in, its material has no `reflectivity`) and glass that does not refract (drawn by `brush`, or beyond
   * `r_refraction_distance`) do not march; sprites, particles, decals, fog volumes and models do not either.
   * @param item An item of the pass.
   * @param brushRenderer The renderer that draws the liquids and glass, `null` for none.
   * @param worldmodel The world of the pass, `null` for none.
   * @returns True when the item may march.
   */
  static MayMarchScreen(item: TransparentItem, brushRenderer: BrushModelRenderer | null, worldmodel: BrushModel | null): boolean {
    if (brushRenderer === null) {
      return false;
    }

    switch (item.kind) {
      case TransparentKind.Turbulent: {
        const batch = item.data as WorldSurfaceBatch;

        return worldmodel !== null && brushRenderer.reflectionOfWorldTurbulentChain(worldmodel, batch) > 0.0 && !TransparentPass.#pictureCovers(batch);
      }
      case TransparentKind.RefractiveWorldSurface:
        return !TransparentPass.#pictureCovers(item.data as WorldSurfaceBatch);
      case TransparentKind.Entity: {
        const entity = item.data as ClientEdict;

        if (!(entity.model instanceof BrushModel)) {
          return false;
        }

        // whether its glass refracts, and so is drawn by brush-refract, depends on its distance
        brushRenderer.setRefractionDistance(item.dist);
        return brushRenderer.entityMarchesScreen(entity.model, entity);
      }
      default:
        return false;
    }
  }

  /**
   * @returns Whether a batch of the world lies on a plane whose planar reflection is all of its reflection this frame,
   * which it reflects instead of marching the screen.
   */
  static #pictureCovers(batch: WorldSurfaceBatch): boolean {
    return batch.plane !== null && PlanarReflections.pictureCovers(batch.plane);
  }

  /**
   * @returns Whether an item of the pass may march what is on screen ({@link TransparentPass.MayMarchScreen}).
   */
  static #anyMayMarchScreen(items: readonly TransparentItem[]): boolean {
    for (const item of items) {
      if (TransparentPass.MayMarchScreen(item, TransparentPass.#brushRenderer, TransparentPass.#worldmodel)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Whether an item refracts what is behind it, so the scene has to be copied before it is drawn.
   * @returns True for the liquids and glass that refract in this pass at the distance of the item.
   */
  static #isRefractive(this: void, item: TransparentItem): boolean {
    return TransparentPass.#refractionOf(item) > 0.0;
  }

  /**
   * How strongly an item refracts what is behind it.
   * @returns The strength at the distance of the item, 0 when it does not refract.
   */
  static #refractionOf(this: void, item: TransparentItem): number {
    const brushRenderer = TransparentPass.#brushRenderer;
    const worldmodel = TransparentPass.#worldmodel;

    if (brushRenderer === null) {
      return 0.0;
    }

    brushRenderer.setRefractionDistance(item.dist);

    switch (item.kind) {
      case TransparentKind.RefractiveWorldSurface:
        return worldmodel !== null ? brushRenderer.refractionOfWorldBatch(worldmodel, item.data as WorldSurfaceBatch) : 0.0;
      case TransparentKind.Turbulent:
        return worldmodel !== null ? brushRenderer.refractionOfWorldTurbulentChain(worldmodel, item.data as WorldSurfaceBatch) : 0.0;
      case TransparentKind.Entity: {
        const entity = item.data as ClientEdict;
        return entity.model !== null ? brushRenderer.refractionOfEntity(entity.model, entity) : 0.0;
      }
      default:
        return 0.0;
    }
  }

  /**
   * The part of the view a refracting item covers.
   * @param out Filled with the rectangle.
   */
  static #screenBoundsOf(this: void, item: TransparentItem, out: ScreenRect): void {
    switch (item.kind) {
      case TransparentKind.RefractiveWorldSurface:
      case TransparentKind.Turbulent: {
        const batch = item.data as WorldSurfaceBatch;
        Camera.ScreenBounds(batch.mins, batch.maxs, out);
        break;
      }
      case TransparentKind.Entity: {
        const entity = item.data as ClientEdict;
        TransparentPass.#brushRenderer!.getEntityScreenBounds(entity.model as BrushModel, entity, out);
        break;
      }
      default:
        Camera.WholeScreen(out);
        break;
    }
  }

  /**
   * Leaves the GL state of the kind that was being drawn.
   */
  static #endActiveKind(): void {
    const brushRenderer = TransparentPass.#brushRenderer;
    const spriteRenderer = TransparentPass.#spriteRenderer;

    switch (TransparentPass.#activeKind) {
      case TransparentKind.WorldSurface:
      case TransparentKind.RefractiveWorldSurface:
        brushRenderer?.endWorldTransparentPass();
        GL.StreamFlush();
        break;
      case TransparentKind.Turbulent:
        brushRenderer?.endWorldTurbulentPass();
        break;
      case TransparentKind.FogVolume:
        brushRenderer?.endFogVolumePass();
        break;
      case TransparentKind.Entity:
        GL.StreamFlush();
        break;
      case TransparentKind.Sprite:
        if (spriteRenderer !== null) {
          spriteRenderer.cleanupRenderState(1);
        }
        GL.StreamFlush();
        break;
      case TransparentKind.Decal:
        GL.StreamFlush();
        break;
      case TransparentKind.Particle:
        GL.StreamFlush();
        break;
      default:
        break;
    }

    if (TransparentPass.#activeKind !== -1) {
      FrameProfiler.end();
    }

    TransparentPass.#activeKind = -1;
  }

  /**
   * Sets up the GL state for a run of items of one kind.
   * @returns false when the kind cannot be drawn, so its items are skipped.
   */
  static #beginKind(kind: TransparentKind): boolean {
    const brushRenderer = TransparentPass.#brushRenderer;
    const worldmodel = TransparentPass.#worldmodel;
    const spriteRenderer = TransparentPass.#spriteRenderer;

    gl.enable(gl.BLEND);
    gl.depthMask(false);

    switch (kind) {
      case TransparentKind.WorldSurface:
        if (brushRenderer === null || worldmodel === null) {
          return false;
        }
        gl.enable(gl.CULL_FACE);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        brushRenderer.beginWorldTransparentPass(worldmodel);
        return true;
      case TransparentKind.RefractiveWorldSurface:
        if (brushRenderer === null || worldmodel === null) {
          return false;
        }
        gl.enable(gl.CULL_FACE);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        brushRenderer.beginWorldRefractivePass(worldmodel);
        return true;
      case TransparentKind.Turbulent:
        if (brushRenderer === null || worldmodel === null) {
          return false;
        }
        gl.enable(gl.CULL_FACE);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        brushRenderer.beginWorldTurbulentPass(worldmodel);
        return true;
      case TransparentKind.FogVolume:
        if (brushRenderer === null || worldmodel === null) {
          return false;
        }
        if (!brushRenderer.beginFogVolumePass(worldmodel)) {
          gl.enable(gl.CULL_FACE);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          return false;
        }
        return true;
      case TransparentKind.Entity:
        gl.enable(gl.CULL_FACE);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        return true;
      case TransparentKind.Sprite:
        gl.enable(gl.CULL_FACE);
        // sprite textures and the sprite shader's output are premultiplied
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        if (spriteRenderer !== null) {
          spriteRenderer.setupRenderState(1);
          return true;
        }
        return false;
      case TransparentKind.Decal: {
        gl.disable(gl.CULL_FACE);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        const program = GL.UseProgram('decal')!;
        console.assert(program !== null, 'decal program required');
        gl.uniform1f(program.uAlpha!, 1.0);
        TransparentPass.#currentDecalTexture = null;
        return true;
      }
      case TransparentKind.Particle:
        gl.disable(gl.CULL_FACE);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        GL.UseProgram('particle');
        return true;
      default:
        return false;
    }
  }

  /**
   * Draws one item. The GL state of its kind is already set up.
   */
  static #drawItem(item: TransparentItem, particleFrame: ReturnType<typeof Particles.BeginFrame>): void {
    const brushRenderer = TransparentPass.#brushRenderer;
    const worldmodel = TransparentPass.#worldmodel;
    const spriteRenderer = TransparentPass.#spriteRenderer;

    // the strength of the refraction fades with the distance, as it did when the copies were planned
    brushRenderer?.setRefractionDistance(item.dist);

    switch (item.kind) {
      case TransparentKind.WorldSurface:
      case TransparentKind.RefractiveWorldSurface:
        if (brushRenderer === null || worldmodel === null) {
          break;
        }
        brushRenderer.renderWorldTransparentBatch(worldmodel, item.data as WorldSurfaceBatch);
        break;
      case TransparentKind.Turbulent:
        if (brushRenderer === null || worldmodel === null) {
          break;
        }
        brushRenderer.renderWorldTurbulentChain(worldmodel, item.data as WorldSurfaceBatch);
        break;
      case TransparentKind.FogVolume:
        if (brushRenderer === null || worldmodel === null) {
          break;
        }
        brushRenderer.renderSingleFogVolume(worldmodel, item.data as FogVolumeInfo);
        break;
      case TransparentKind.Entity: {
        const entity = item.data as ClientEdict;
        if (entity.model === null) {
          break;
        }

        const renderer = modelRendererRegistry.getRendererForModel(entity.model);
        console.assert(renderer !== null, `renderer required for ${entity.model.constructor.name}`);

        renderer!.setupRenderState(2);
        renderer!.render(entity.model, entity, 2);
        renderer!.cleanupRenderState(2);
        GL.StreamFlush();
        break;
      }
      case TransparentKind.Sprite: {
        const entity = item.data as ClientEdict;
        if (entity.model === null || spriteRenderer === null) {
          break;
        }

        spriteRenderer.render(entity.model, entity, 1);
        break;
      }
      case TransparentKind.Decal: {
        const decal = item.data as Decal;
        const program = GL.UseProgram('decal')!;
        console.assert(program !== null, 'decal program required');

        if (decal.texture !== TransparentPass.#currentDecalTexture) {
          GL.StreamFlush();
          decal.texture.bind(program.tTexture!);
          TransparentPass.#currentDecalTexture = decal.texture;
        }

        Decals.EmitQuad(decal);
        break;
      }
      case TransparentKind.Particle: {
        const particle = item.data as Particle;
        if (particle.die < clientRuntimeState.time) {
          break;
        }

        Particles.RenderAndAdvance(particle, particleFrame);
        break;
      }
      default:
        break;
    }
  }
}

export default TransparentPass;
