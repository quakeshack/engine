import Vector from '../../../../shared/Vector.ts';
import { ModelRenderer, type ShadowRenderContext } from './ModelRenderer.ts';
import { eventBus } from '../../../common/EventBus.ts';
import GL, { type GLProgramInfo, type GLRenderTexture, ATTRIB_LOCATIONS, BRUSH_VERTEX_STRIDE, GLVolumeTexture } from '../../GL.ts';
import { getEntityBloomEmissiveScale } from '../postprocess/BloomEffect.ts';
import { MaterialFlags, PBRMaterial, type BaseMaterial } from './Materials.ts';
import { BrushModel, type ChainPlaneBounds, type FogVolumeInfo, type WorldSurfaceBatch } from '../../../common/model/BSP.ts';
import { WorldRenderState } from '../../../common/model/WorldRenderState.ts';
import { Plane, type Face, type BaseModel } from '../../../common/model/BaseModel.ts';
import type { ClientEdict } from '../../ClientEntities.ts';
import Mesh from './Mesh.ts';
import PostProcess from '../postprocess/PostProcess.ts';
import ScreenSpaceReflections from '../postprocess/ScreenSpaceReflections.ts';
import * as Def from '../../../common/Def.ts';
import { content } from '../../../../shared/Defs.ts';
import { clientRuntimeState } from '../../ClientState.ts';
import Interpolation from '../scene/Interpolation.ts';
import LightStyles from '../lighting/LightStyles.ts';
import Lightmaps, { LIGHTMAP_BLOCK_SIZE } from '../lighting/Lightmaps.ts';
import ShadowMap from '../lighting/ShadowMap.ts';
import LightSampler from '../lighting/LightSampler.ts';
import EntityLighting from '../lighting/EntityLighting.ts';
import EnvProbes from '../lighting/EnvProbes.ts';
import EnvProbeBaker from '../lighting/EnvProbeBaker.ts';
import ModelPreview from '../scene/ModelPreview.ts';
import rendererCvars from '../resources/RendererCvars.ts';
import Host from '../../../common/Host.ts';
import Camera, { type ScreenRect } from '../scene/Camera.ts';
import Visibility from '../scene/Visibility.ts';
import PlanarReflections from '../scene/PlanarReflections.ts';
import type { PlanarSurface } from '../scene/PlanarSelection.ts';
import DefaultTextures from '../resources/DefaultTextures.ts';
import MaterialBinder from './MaterialBinder.ts';
import RenderStats from '../scene/RenderStats.ts';


let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

const TURBULENT_FALLBACK_NORMAL_OFFSET = 2.0;
// Deeper along-normal probe distance used to punch through a large/deep liquid volume down to
// the real (lightmapped) floor beneath it. The shallow TURBULENT_FALLBACK_NORMAL_OFFSET probe
// only clears thin water; for deep lava/water bodies (e.g. e4m1's lava lake) it can still land
// close enough to the surface plane to re-hit the turbulent face itself and fail.
const TURBULENT_FALLBACK_DEEP_NORMAL_OFFSET = 48.0;
const TURBULENT_FALLBACK_LATERAL_OFFSET = 12.0;
const TURBULENT_FALLBACK_NEIGHBOR_COUNT = 6;
const TURBULENT_FALLBACK_NEIGHBOR_GAIN = 1.4;
const TURBULENT_FALLBACK_MAX_BOOST = 1.3;
const TURBULENT_FALLBACK_SCALE = 0.0078125;
const TURBULENT_FALLBACK_EPSILON = 0.0001;

// Fresnel F0 of water at a `_qs_waterreflection` strength of 1.
const LIQUID_REFLECTANCE = 0.02;
// Position quantization factor for the vertex-light averaging map (1/16 Quake unit precision).
const TURBULENT_FALLBACK_POS_QUANT = 16.0;
// Fraction of the model's own average sampled turbulent light used as a per-vertex minimum,
// so vertices whose probes found no nearby lit geometry (e.g. mid-lake) are lifted toward the
// map's general brightness instead of collapsing to black.
const TURBULENT_FALLBACK_FLOOR_FRACTION = 0.55;
// Last-resort floor used only when a model has no valid turbulent samples at all.
const TURBULENT_FALLBACK_DEFAULT_FLOOR = 0.4;

/**
 * Whether a brush draw adds its dynamic light, highlight and reflection to the emissive output: only while bloom, the
 * one reader that wants them, is on, and never in a probe bake, a mirrored view or the small view of the screen-space
 * reflections. The bake, the mirrored view's picture (`planar-compose`) and the small view's passes (`ssr-march`,
 * `ssr-source`) add the emissive output back at `r_envprobe_emissive` as glow, so these terms would come back about twice
 * as bright there.
 * @returns Whether the bloom terms go to the emissive output.
 */
function brushBloomTermsWritten(): boolean {
  return rendererCvars.bloom.value !== 0 && !EnvProbeBaker.baking && !PlanarReflections.rendering && !ScreenSpaceReflections.rendering;
}

/**
 * The share of a brush surface's dynamic light that goes to the emissive output: `r_bloom_dlight_strength` while bloom
 * is on, else zero (see `brushBloomTermsWritten`).
 * @returns The `uBloomDlightScale` of a brush draw.
 */
export function brushBloomDlightScale(): number {
  return brushBloomTermsWritten() ? rendererCvars.bloomDlightStrength.value : 0.0;
}

/**
 * The share of a brush surface's highlight and reflection that goes to the emissive output: `r_bloom_specular_strength`
 * while bloom is on, else zero (see `brushBloomTermsWritten`).
 * @returns The `uBloomSpecularScale` of a brush draw.
 */
export function brushBloomSpecularScale(): number {
  return brushBloomTermsWritten() ? rendererCvars.bloomSpecularStrength.value : 0.0;
}

/** Faces drawn as one chain or batch, with the plane they share (`null` where the plane does not matter). */
interface FacesOnPlane {
  readonly plane: Plane | null;
  readonly faces: Face[];
}

/**
 * A plane of a brush entity's glass, which the transparent pass draws as an item of its own
 * ({@link BrushModelRenderer.collectEntityGlassPlanes}).
 */
export interface EntityGlassPlane {
  /** The brush entity. */
  readonly entity: ClientEdict;

  /** Its model. */
  readonly model: BrushModel;

  /** Index of the plane in the model's `chainPlanes`. */
  readonly plane: number;

  /** Distance from the view to the nearest point of the box of the plane's faces, where the entity puts them. */
  readonly dist: number;

  /** The plane where the entity puts it, facing the way its faces face, world space. */
  readonly worldPlane: Plane;

  /** The box of the plane's faces where the entity puts them, world space. */
  readonly mins: Vector;
  readonly maxs: Vector;
}

/**
 * Where the faces a brush entity has on one plane of its model are in the map, the entity where it was when this was
 * found: what the plane is measured on screen by, the leafs its mirrored view sees from and the probes it reflects.
 */
interface EntityPlaneReach {
  /** The box of the faces, turned and moved as the vertex stage moves them, world space. */
  readonly mins: Vector;
  readonly maxs: Vector;

  /** The plane, turned and moved as well ({@link BrushModelRenderer.EntityPlane}). */
  readonly plane: Plane;

  /** The leafs of the map the box reaches into, a unit beyond it, so that the leafs on both sides of the faces count. */
  readonly leafs: number[];

  /** The probes those leafs weigh, as `EnvProbes.probesOfLeafs` merges them. */
  readonly probes: Int16Array;

  /** The probe they fall back to, -1 for none. */
  readonly fallback: number;
}

/** The reach of every plane of a brush entity's model, and what it was found for. */
interface EntityReach {
  readonly model: BrushModel;

  /** `EnvProbes.generation` when it was found: the map and its probes. */
  readonly generation: number;

  /** The entity's origin and rotation (`ClientEdict.lerp`) then. */
  readonly origin: number[];
  readonly rotation: number[];

  /** One per plane of the model, in the order of its `chainPlanes`. */
  readonly planes: EntityPlaneReach[];
}

/** Internal data held per fog volume light probe. */
interface FogLightProbeData {
  texture: GLVolumeTexture;
  resX: number;
  resY: number;
  resZ: number;
  data: Uint8Array;
}

/** Dynamic light entry used for fog volume dlight uploads. */
interface FogDlightEntry {
  origin: Vector;
  radius: number;
  color: Vector;
  distSq: number;
}

/**
 * Resolver return type for entity lighting state.
 */
interface EntityLightingState {
  ambientlight: Vector;
  shadelight: Vector;
  lightPosition: Vector;
  dynamicShadeLight: Vector;
  dynamicLightPosition: Vector;
  hasDeluxemap: boolean;
}

/**
 * Renderer for BSP brush models (maps and inline models like doors, platforms).
 * Handles both static world geometry and dynamic brush entities.
 */
export class BrushModelRenderer extends ModelRenderer {
  // ─── Static properties ────────────────────────────────────────────

  /** Resolution of the 3D light probe grid per axis. */
  static FOG_LIGHT_PROBE_RES = 8;

  /**
   * Maximum number of dynamic lights passed to the fog volume shader.
   * Must match MAX_FOG_DLIGHTS in fog-volume.frag.
   */
  static MAX_FOG_DLIGHTS = 8;

  /** Bounds of the leaf a loop looks at, see `#loadLeafBounds()`. */
  static readonly #leafMins = new Vector();
  static readonly #leafMaxs = new Vector();

  /** Bounds of the brush entity being looked at, see `#loadEntityBounds()`. Reused, this runs per entity and frame. */
  static readonly #entityMins = new Vector();
  static readonly #entityMaxs = new Vector();

  /** A unit on every axis, by which a surface's box reaches into the leafs on both sides of it. */
  static readonly #unitBox = new Vector(1.0, 1.0, 1.0);

  /**
   * What {@link BrushModelRenderer.#bindEntityChainPlane} bound last, in the run of draws of one entity's chains: the
   * plane's index in `chainPlanes` (-1 for none) and whether its picture.
   */
  static readonly #chainBinding = { plane: -1, picture: false };

  /** The world's origin, where its vertices are. */
  static readonly #worldOrigin = new Float32Array(3);

  /** Where the planes of each brush entity are in the map, found again only when it moves (see `#reachOf`). */
  static readonly #entityReach = new WeakMap<ClientEdict, EntityReach>();

  // ─── Private instance fields ──────────────────────────────────────

  /**
   * Light probe textures for fog volumes, keyed by the fog volume object.
   * Each entry holds a raw WebGL texture, the grid resolution, and a reusable
   * pixel buffer to avoid reallocating on every lightstyle update.
   */
  #fogLightProbes: Map<FogVolumeInfo, FogLightProbeData> = new Map();

  /**
   * The lightstyle animation frame index when probes were last rebuilt.
   * Lightstyles tick at 10 Hz (floor(time * 10)), so probes are only
   * regenerated when this value changes.
   */
  #fogProbeStyleFrame: number = -1;

  /** A 1×1 white texture used as a fallback when no light probe is available. */
  #fogLightProbeWhite: GLVolumeTexture | null = null;

  /**
   * Lazily created unit cube VBO for rendering world-level fog volumes.
   * The cube spans [0,1]^3 and is transformed via uOrigin/uAngles.
   */
  #fogCubeVBO: WebGLBuffer | null = null;

  /** Lazily created VAO for the fog cube VBO (position-only, 12-byte stride). */
  #fogCubeVAO: WebGLVertexArrayObject | null = null;

  // ─── Runtime program/model state ─────────────────────────────────

  /** Active 'brush' program during world transparent pass. */
  _worldTransparentProgram: GLProgramInfo | null = null;

  /** World model associated with the current transparent pass. */
  _worldTransparentModel: BrushModel | null = null;

  /** Whether the current transparent pass's model carries deluxemap data. */
  _worldTransparentHasDeluxemap = false;

  /** Active 'turbulent' program during world turbulent pass. */
  _worldTurbulentProgram: GLProgramInfo | null = null;

  /** World model associated with the current turbulent pass. */
  _worldTurbulentModel: BrushModel | null = null;

  /** Active 'fog-volume' program during fog volume pass. */
  _fogVolumeProgram: GLProgramInfo | null = null;

  /** The depth copy a fog volume pass samples, kept so that it can be bound again after a light probe was uploaded. */
  _fogVolumeDepth: GLRenderTexture | null = null;

  /** The batches `#collectVisibleBatches` has handed out in this call, reused by every call. */
  static readonly #seenBatches = new Set<WorldSurfaceBatch>();

  /**
   * How strongly translucent liquids refract in the transparent pass being drawn, 0 when they do not. Set by
   * {@link BrushModelRenderer.prepareRefraction} for the pass and back to 0 after it, so nothing outside the
   * pass samples a scene copy that was not made for it.
   */
  #liquidRefraction = 0.0;

  /** The `_qs_waterreflection` value {@link BrushModelRenderer.#liquidReflection} was parsed from. */
  #liquidReflectionValue: string | undefined = undefined;

  /** The map's liquid reflection strength, see {@link BrushModelRenderer.#mapLiquidReflection}. */
  #liquidReflection = 0.0;

  /**
   * The player's `r_refraction` for the transparent pass being drawn, 0 when nothing refracts. It scales the strength
   * of a material that sets its own, see {@link BrushModelRenderer.#refractionOf}. Set and cleared like `#liquidRefraction`.
   */
  #refractionScale = 0.0;

  /**
   * How much of its strength the item of the transparent pass that is checked or drawn next refracts with, by how far
   * it is, see {@link BrushModelRenderer.setRefractionDistance}. 1 outside the pass.
   */
  #refractionFade = 1.0;

  // ─── Static methods ───────────────────────────────────────────────

  /**
   * Whether a map has materials that refract what is behind them, so the scene has to be captured: the ones the
   * transparent pass draws refracting (liquids capture it anyway).
   * @returns True when one of its textures refracts.
   */
  static HasRefractingMaterials(model: BrushModel): boolean {
    for (let i = 0; i < model.textures.length; i++) {
      if (BrushModelRenderer.#isRefractingMaterial(model.textures[i] as BaseMaterial)) {
        return true;
      }
    }

    return false;
  }

  /**
   * How strongly a map's translucent liquids refract.
   * @param value The worldspawn `_qs_waterrefraction` value: a strength, `"1"` being the default one.
   * @param scale The player's scale, `r_refraction`.
   * @returns The strength, 0 when the map does not ask for refraction, the value is not a number, or the player
   * turned it off.
   */
  static ResolveLiquidRefraction(value: string | undefined, scale: number): number {
    if (value === undefined) {
      return 0.0;
    }

    const strength = Number.parseFloat(value) * scale;

    return Number.isFinite(strength) && strength > 0.0 ? strength : 0.0;
  }

  /**
   * How strongly a map's liquids reflect their surroundings.
   * @param value The worldspawn `_qs_waterreflection` value: a strength, `"1"` being the default one.
   * @returns The strength, 0 when the map does not ask for reflections or the value is not a number.
   */
  static ResolveLiquidReflection(value: string | undefined): number {
    if (value === undefined) {
      return 0.0;
    }

    const strength = Number.parseFloat(value);

    return Number.isFinite(strength) && strength > 0.0 ? strength : 0.0;
  }

  /**
   * The Fresnel reflectance F0 of a liquid looking straight at it: the `reflectivity` of its material, which wins over
   * the map (0 turns it off), otherwise water's 0.02 scaled by the map's `_qs_waterreflection`.
   * @param material The liquid's material.
   * @param mapStrength The map's strength, see {@link BrushModelRenderer.ResolveLiquidReflection}.
   * @param enabled False when reflection probes are off.
   * @returns F0, 0 when the liquid does not reflect.
   */
  static LiquidReflectance(material: BaseMaterial, mapStrength: number, enabled: boolean): number {
    if (!enabled) {
      return 0.0;
    }

    return material.reflectivity ?? mapStrength * LIQUID_REFLECTANCE;
  }

  /**
   * Determine whether a brush model should sample the shared deluxemap atlas.
   * Inline BSP submodels reuse the world atlas even when they do not carry
   * their own `deluxemap` pointer.
   * @returns True when the model references the shared world deluxemap atlas.
   */
  static usesDeluxemap(clmodel: BrushModel, worldModel: BrushModel | null): boolean {
    return (clmodel.deluxemap !== null || (clmodel.submodel && worldModel !== null && worldModel.deluxemap !== null));
  }

  /**
   * Build the lighting state used by inline brush entities.
   * Brush models should use the same BSP + dynamic-light sampling as alias/mesh entities.
   * @returns The resolved entity lighting state.
   */
  static resolveEntityLightingState(
    clmodel: BrushModel,
    entity: ClientEdict,
    calculateLightValues: (entity: ClientEdict) => [Vector, Vector, Vector, Vector, Vector],
    worldModel: BrushModel | null = null,
  ): EntityLightingState {
    const [ambientlight, shadelight, lightPosition, dynamicShadeLight, dynamicLightPosition] = calculateLightValues(entity);
    const usesSharedWorldLightmap = clmodel.submodel && (clmodel.lightdata !== null || clmodel.lightdata_rgb !== null);

    return {
      ambientlight: usesSharedWorldLightmap ? new Vector(1.0, 1.0, 1.0) : ambientlight,
      shadelight: usesSharedWorldLightmap ? new Vector(0.0, 0.0, 0.0) : shadelight,
      lightPosition,
      dynamicShadeLight,
      dynamicLightPosition,
      hasDeluxemap: BrushModelRenderer.usesDeluxemap(clmodel, worldModel),
    };
  }

  /**
   * Projects and normalises a tangent axis against the surface normal.
   * @private
   * @returns The projected axis, or null when the result is degenerate.
   */
  static _projectTurbulentFallbackAxis(axis: Vector, normal: Vector): Vector | null {
    const projectedAxis = axis.copy().subtract(normal.copy().multiply(axis.dot(normal)));

    if (projectedAxis.normalize() <= TURBULENT_FALLBACK_EPSILON) {
      return null;
    }

    return projectedAxis;
  }

  /**
   * Computes an orthonormal tangent/bitangent basis for turbulent UV fallback.
   * @private
   * @returns Tangent and bitangent vectors aligned to the surface.
   */
  static _getTurbulentFallbackBasis(model: BrushModel, face: Face): { tangent: Vector; bitangent: Vector } {
    const normal = face.normal.copy();

    if (normal.normalize() <= TURBULENT_FALLBACK_EPSILON) {
      return {
        tangent: new Vector(1.0, 0.0, 0.0),
        bitangent: new Vector(0.0, 1.0, 0.0),
      };
    }

    const texinfo = model.texinfo?.[face.texinfo] ?? null;
    let tangent = texinfo
      ? BrushModelRenderer._projectTurbulentFallbackAxis(new Vector(texinfo.vecs[0][0], texinfo.vecs[0][1], texinfo.vecs[0][2]), normal)
      : null;
    let bitangent = texinfo
      ? BrushModelRenderer._projectTurbulentFallbackAxis(new Vector(texinfo.vecs[1][0], texinfo.vecs[1][1], texinfo.vecs[1][2]), normal)
      : null;

    if (tangent === null && face.verts && face.verts.length >= 2) {
      const edge = new Vector(
        face.verts[1][0] - face.verts[0][0],
        face.verts[1][1] - face.verts[0][1],
        face.verts[1][2] - face.verts[0][2],
      );
      tangent = BrushModelRenderer._projectTurbulentFallbackAxis(edge, normal);
    }

    if (tangent === null) {
      tangent = normal.perpendicular();
    }

    if (bitangent === null || Math.abs(bitangent.dot(tangent)) >= 0.99) {
      bitangent = normal.cross(tangent);
      if (bitangent.normalize() <= TURBULENT_FALLBACK_EPSILON) {
        bitangent = normal.perpendicular();
      }
    }

    return { tangent, bitangent };
  }

  /**
   * Sample fallback light at a vertex position by probing the world in a neighborhood.
   * @param sampleLightPoint Light sampler callback from LightSampler.LightPoint.
   * @returns RGB light values in the 0..1 renderer range.
   */
  static sampleTurbulentFallbackLight(
    model: BrushModel,
    face: Face,
    worldPos: Vector,
    sampleLightPoint: (position: Vector) => [Vector, Vector],
  ): number[] {
    const normal = face.normal.copy();

    if (normal.normalize() <= TURBULENT_FALLBACK_EPSILON) {
      return [0.0, 0.0, 0.0];
    }

    const { tangent, bitangent } = BrushModelRenderer._getTurbulentFallbackBasis(model, face);
    const normalOffset = normal.copy().multiply(TURBULENT_FALLBACK_NORMAL_OFFSET);
    const tangentOffset = tangent.copy().multiply(TURBULENT_FALLBACK_LATERAL_OFFSET);
    const bitangentOffset = bitangent.copy().multiply(TURBULENT_FALLBACK_LATERAL_OFFSET);
    const diagonalOffset = tangent.copy().add(bitangent);
    diagonalOffset.normalize();
    diagonalOffset.multiply(TURBULENT_FALLBACK_LATERAL_OFFSET);
    const antiDiagonalOffset = tangent.copy().subtract(bitangent);
    antiDiagonalOffset.normalize();
    antiDiagonalOffset.multiply(TURBULENT_FALLBACK_LATERAL_OFFSET);
    const deepNormalOffset = normal.copy().multiply(TURBULENT_FALLBACK_DEEP_NORMAL_OFFSET);
    const samplePositions = [
      worldPos,
      worldPos.copy().add(normalOffset),
      worldPos.copy().subtract(normalOffset),
      worldPos.copy().add(tangentOffset),
      worldPos.copy().subtract(tangentOffset),
      worldPos.copy().add(bitangentOffset),
      worldPos.copy().subtract(bitangentOffset),
      worldPos.copy().add(diagonalOffset),
      worldPos.copy().subtract(diagonalOffset),
      worldPos.copy().add(antiDiagonalOffset),
      worldPos.copy().subtract(antiDiagonalOffset),
      new Vector(worldPos[0], worldPos[1], worldPos[2] - TURBULENT_FALLBACK_NORMAL_OFFSET),
      // Deep probes: punch further into the liquid volume to reach the real floor beneath
      // deep water/lava, where the shallow normal offset above can still self-hit the surface.
      worldPos.copy().subtract(deepNormalOffset),
      new Vector(worldPos[0], worldPos[1], worldPos[2] - TURBULENT_FALLBACK_DEEP_NORMAL_OFFSET),
    ];
    const visibleSamples: { color: Vector; intensity: number }[] = [];
    let bestColor = new Vector(0.0, 0.0, 0.0);
    let bestIntensity = 0.0;

    for (let i = 0; i < samplePositions.length; i++) {
      const [color] = sampleLightPoint(samplePositions[i]);
      const intensity = Math.max(color[0], color[1], color[2]);

      if (intensity <= 0.0) {
        continue;
      }

      visibleSamples.push({ color, intensity });

      if (intensity <= bestIntensity) {
        continue;
      }

      bestColor = color;
      bestIntensity = intensity;
    }

    if (visibleSamples.length === 0) {
      return [0.0, 0.0, 0.0];
    }

    visibleSamples.sort((sampleA, sampleB) => sampleB.intensity - sampleA.intensity);

    const neighborhoodColor = new Vector(0.0, 0.0, 0.0);
    const neighborhoodCount = Math.min(visibleSamples.length, TURBULENT_FALLBACK_NEIGHBOR_COUNT);

    for (let i = 0; i < neighborhoodCount; i++) {
      neighborhoodColor.add(visibleSamples[i].color);
    }

    neighborhoodColor.multiply(1.0 / neighborhoodCount);
    neighborhoodColor.multiply(TURBULENT_FALLBACK_NEIGHBOR_GAIN);

    const neighborhoodIntensity = Math.max(neighborhoodColor[0], neighborhoodColor[1], neighborhoodColor[2]);

    if (neighborhoodIntensity > bestIntensity && bestIntensity > 0.0) {
      const maxBoostedIntensity = bestIntensity * TURBULENT_FALLBACK_MAX_BOOST;
      if (neighborhoodIntensity > maxBoostedIntensity) {
        neighborhoodColor.multiply(maxBoostedIntensity / neighborhoodIntensity);
      }
    }

    const finalColor = new Vector(
      Math.max(bestColor[0], neighborhoodColor[0]),
      Math.max(bestColor[1], neighborhoodColor[1]),
      Math.max(bestColor[2], neighborhoodColor[2]),
    );

    return [
      Math.max(0.0, finalColor[0] * TURBULENT_FALLBACK_SCALE),
      Math.max(0.0, finalColor[1] * TURBULENT_FALLBACK_SCALE),
      Math.max(0.0, finalColor[2] * TURBULENT_FALLBACK_SCALE),
    ];
  }


  // ─── ModelRenderer interface ──────────────────────────────────────

  override get profileName(): string {
    return 'brush models';
  }

  /** @returns BrushModel constructor. */
  override getModelClass(): typeof BrushModel {
    return BrushModel;
  }


  setupRenderState(_pass = 0): void {
    // Brush models bind their own buffers and state per-entity
  }

  rendersOpaquePass(_model: BaseModel, entity: ClientEdict): boolean {
    return entity.alpha >= 1.0;
  }

  /**
   * A brush entity out of view is not part of the pass, so it is neither sorted nor, what matters, worth a copy of the
   * scene: glass behind the camera would pay for a full-screen copy and then draw nothing.
   * @returns True when the entity has surfaces the pass draws and is in view.
   */
  override rendersTransparentPass(model: BaseModel, entity: ClientEdict): boolean {
    const clmodel = model as BrushModel;

    return BrushModelRenderer.#hasTransparentSurfaces(clmodel, entity) && this.isEntityInView(clmodel, entity);
  }

  /**
   * Whether a brush entity is in the frustum of the view.
   * @returns False when its bounds are outside of the frustum.
   */
  isEntityInView(clmodel: BrushModel, entity: ClientEdict): boolean {
    BrushModelRenderer.#loadEntityBounds(clmodel, entity.worldOrigin);

    return !Camera.CullBox(BrushModelRenderer.#entityMins, BrushModelRenderer.#entityMaxs);
  }

  /**
   * The part of the view a brush entity covers while it is drawn, for the copy of the scene it refracts.
   * @param out Filled with the rectangle.
   */
  getEntityScreenBounds(clmodel: BrushModel, entity: ClientEdict, out: ScreenRect): void {
    const angles = entity.lerp.angles;

    // the bounds of an inline submodel are those of its vertices at rest, they say nothing once it has turned
    if (clmodel.submodel && (entity.attachmentResolved || angles[0] !== 0.0 || angles[1] !== 0.0 || angles[2] !== 0.0)) {
      Camera.WholeScreen(out);
      return;
    }

    // not `entity.origin`: a moving pane is drawn at the interpolated origin, and would leave the rectangle behind
    BrushModelRenderer.#loadEntityBounds(clmodel, entity.lerp.origin);
    Camera.ScreenBounds(BrushModelRenderer.#entityMins, BrushModelRenderer.#entityMaxs, out);
  }

  /**
   * Whether a brush entity has anything for its own item of the transparent pass to draw.
   * @returns True when it is translucent as a whole, or has translucent surfaces or liquids, other than its glass on a
   * plane, which the items of its planes draw ({@link BrushModelRenderer.collectEntityGlassPlanes}).
   */
  static #hasTransparentSurfaces(clmodel: BrushModel, entity: ClientEdict): boolean {
    if (entity.alpha <= 0.0 || !clmodel.chains) {
      return false;
    }

    for (let i = 0; i < clmodel.chains.length; i++) {
      const chain = clmodel.chains[i];
      const material = clmodel.textures[chain[0]] as BaseMaterial;

      if (BrushModelRenderer.#isPlaneGlass(clmodel, chain, entity)) {
        continue;
      }

      // liquids of brush entities are drawn in the transparent pass, also opaque ones, see render()
      if (entity.alpha < 1.0 || (material.flags & (MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_TURBULENT)) !== 0) {
        return true;
      }
    }

    return false;
  }

  /**
   * Render a single brush model entity.
   * Handles frustum culling, transforms, lighting, and both opaque and turbulent surfaces.
   * @param pass Rendering pass: 0 opaque, 1 only the liquids of a brush entity, 2 transparent (for a brush entity also
   * its liquids). The liquids of the world come from `getWorldTurbulentChains()` instead.
   */
  render(model: BaseModel, entity: ClientEdict, pass = 0): void {
    const clmodel = model as BrushModel;
    const e = entity;

    // Check if this is the world entity (entity 0)
    if (e === clientRuntimeState.clientEntities.getEntity(0)) {
      // the translucent surfaces and liquids of the world are drawn by the sorted transparent pass, see
      // getWorldTransparentBatches() and getWorldTurbulentChains()
      if (pass === 0) {
        this.renderWorld(clmodel);
      }
      return;
    }

    // Regular brush entity — frustum cull
    if (!this.isEntityInView(clmodel, e)) {
      return;
    }

    const viewMatrix = e.lerp.rotationMatrix;

    if (pass === 0) {
      GL.BindVAO(clmodel.opaqueVAO!);
      RenderStats.c_brush_vbos++;
      this._renderOpaqueSurfaces(clmodel, e, viewMatrix);
      GL.UnbindVAO();
    } else if (pass === 1 && rendererCvars.drawturbulents.value) {
      GL.BindVAO(clmodel.turbulentVAO!);
      RenderStats.c_brush_vbos++;
      this._renderTurbulentSurfaces(clmodel, e, viewMatrix);
      GL.UnbindVAO();
    } else if (pass === 2) {
      GL.BindVAO(clmodel.opaqueVAO!);
      RenderStats.c_brush_vbos++;
      // its glass is drawn by the items of its planes (collectEntityGlassPlanes)
      this._renderTransparentSurfaces(clmodel, e, viewMatrix, false, -1);
      GL.UnbindVAO();

      // Liquids of a brush entity have their own vertex array and program. Nothing draws an entity in pass 1, so
      // they are drawn here, in the sorted transparent pass, opaque ones (which write depth) included.
      if (rendererCvars.drawturbulents.value !== 0 && BrushModelRenderer.#hasTurbulentChains(clmodel)) {
        GL.BindVAO(clmodel.turbulentVAO!);
        RenderStats.c_brush_vbos++;
        this._renderTurbulentSurfaces(clmodel, e, viewMatrix);
        GL.UnbindVAO();
        // back to the state of the transparent pass, which a liquid that writes depth left
        gl.enable(gl.BLEND);
        gl.depthMask(false);
      }
    }
  }

  // ─── Refraction ───────────────────────────────────────────────────

  /**
   * Sets how strongly translucent liquids and `MF_REFRACT` surfaces refract in the transparent pass that is about to
   * be drawn, or turns it off after the pass. Refraction needs the scene capture: the surfaces sample the copies of
   * the scene made during it. Liquids refract when the map asks for it, `MF_REFRACT` surfaces whenever `r_refraction`
   * is on.
   * @param worldmodel The world of the pass, `null` after the pass.
   */
  prepareRefraction(worldmodel: BrushModel | null): void {
    const active = worldmodel !== null && PostProcess.active;

    this.#liquidRefraction = active
      ? BrushModelRenderer.ResolveLiquidRefraction(worldmodel.worldspawnInfo._qs_waterrefraction, rendererCvars.refraction.value)
      : 0.0;
    this.#refractionScale = active ? rendererCvars.refraction.value : 0.0;
    this.#refractionFade = 1.0;
  }

  /**
   * Tells the renderer how far the item of the transparent pass that is checked (`refractionOfWorldBatch`, ...) or drawn
   * next is, so a far one refracts less, and beyond `r_refraction_distance` not at all: there the shift is a pixel
   * or two, not worth a copy of the scene. The transparent pass sets it before each, from the distance it sorts by,
   * so the decision whether to copy the scene and the strength the draw uses agree.
   * @param distance Distance of the item from the view, as sorted.
   */
  setRefractionDistance(distance: number): void {
    this.#refractionFade = BrushModelRenderer.RefractionFade(distance, rendererCvars.refractionDistance.value);
  }

  /**
   * The share of its strength a surface refracts with at a distance: all of it up to three quarters of the limit,
   * then less, down to none at the limit, so a surface does not snap from refracting to blended while moving.
   * @param distance Distance of the surface from the view.
   * @param limit `r_refraction_distance`, 0 or less for no limit.
   * @returns 0..1.
   */
  static RefractionFade(distance: number, limit: number): number {
    if (limit <= 0.0) {
      return 1.0;
    }

    return Math.min(1.0, Math.max(0.0, (limit - distance) / (limit * 0.25)));
  }

  /**
   * How strongly a material refracts in the pass being drawn, at the distance set last
   * ({@link BrushModelRenderer.setRefractionDistance}).
   * @returns The strength, 0 when the material does not refract.
   */
  #refractionOf(material: BaseMaterial): number {
    return this.#nearRefractionOf(material) * this.#refractionFade;
  }

  /**
   * How strongly a material refracts in the pass being drawn where it is near: its own `refraction`, otherwise 1 for
   * `MF_REFRACT`, otherwise the map's strength for a liquid, times the player's `r_refraction`.
   * @returns The strength, 0 when the material does not refract.
   */
  #nearRefractionOf(material: BaseMaterial): number {
    if (material.refraction !== null) {
      return material.refraction * this.#refractionScale;
    }

    if ((material.flags & MaterialFlags.MF_REFRACT) !== 0) {
      return this.#refractionScale;
    }

    return (material.flags & MaterialFlags.MF_TURBULENT) !== 0 ? this.#liquidRefraction : 0.0;
  }

  /**
   * How strongly a translucent world batch refracts in this pass. Above 0 it is drawn by `brush-refract` and the scene
   * has to be copied before it.
   * @returns The strength, 0 when it does not refract.
   */
  refractionOfWorldBatch(clmodel: BrushModel, batch: WorldSurfaceBatch): number {
    return this.#refractionOf(clmodel.textures[batch.texture] as BaseMaterial);
  }

  /**
   * How strongly a turbulent chain of the world refracts in this pass. Above 0 the scene has to be copied before it.
   * @returns The strength, 0 unless it is drawn translucent and refracts, by the map or by its material.
   */
  refractionOfWorldTurbulentChain(clmodel: BrushModel, chain: WorldSurfaceBatch): number {
    const worldspawn = clientRuntimeState.clientEntities.getEntity(0);
    const material = clmodel.textures[chain.texture] as BaseMaterial;

    const strength = this.#refractionOf(material);

    return strength > 0.0 && this.#turbulentAlpha(material, worldspawn) < 1.0 ? strength : 0.0;
  }

  /**
   * How much a liquid of the world reflects: the map opted in with `_qs_waterreflection` or its material has a
   * `reflectivity`, and reflection probes are on. One that does not reflect does not march what is on screen either.
   * @returns F0 for its draw, 0 when it does not reflect.
   */
  reflectionOfWorldTurbulentChain(clmodel: BrushModel, chain: WorldSurfaceBatch): number {
    return this.#liquidReflectionOf(clmodel.textures[chain.texture] as BaseMaterial);
  }

  /**
   * How strongly a brush entity's own item refracts in this pass: the strongest of its liquids that are drawn
   * translucent. Its glass is drawn by the items of its planes ({@link BrushModelRenderer.collectEntityGlassPlanes},
   * {@link BrushModelRenderer.refractionOfEntityGlassPlane}). Above 0 the scene has to be copied before it.
   * @returns The strength, 0 when nothing of it refracts.
   */
  refractionOfEntity(model: BaseModel, entity: ClientEdict): number {
    if (!(model instanceof BrushModel)) {
      return 0.0;
    }

    if (this.#refractionScale === 0.0 || rendererCvars.drawturbulents.value === 0) {
      return 0.0;
    }

    let strongest = 0.0;

    for (let i = 0; i < model.chains.length; i++) {
      const material = model.textures[model.chains[i][0]] as BaseMaterial;

      if ((material.flags & MaterialFlags.MF_SKIP) !== 0 || (material.flags & MaterialFlags.MF_TURBULENT) === 0) {
        continue;
      }

      const strength = this.#refractionOf(material);

      // the alpha of a liquid takes resolving, so only for one that would change the answer
      if (strength > strongest && this.#turbulentAlpha(material, entity) < 1.0) {
        strongest = strength;
      }
    }

    return strongest;
  }

  /**
   * Whether a brush entity's own item marches what is on screen in this pass (`ssr.glsl`): it has a liquid that reflects,
   * on a plane whose planar reflection is not all of its reflection this frame (where it is, the surface reflects its
   * picture alone, `PlanarReflections.pictureCovers`). Its glass marches in the items of its planes
   * ({@link BrushModelRenderer.entityGlassPlaneMarchesScreen}).
   * @returns True when one of its surfaces may march.
   */
  entityMarchesScreen(model: BrushModel, entity: ClientEdict): boolean {
    if (rendererCvars.drawturbulents.value === 0) {
      return false;
    }

    for (let i = 0; i < model.chains.length; i++) {
      const chain = model.chains[i];
      const material = model.textures[chain[0]] as BaseMaterial;
      const marches = (material.flags & MaterialFlags.MF_TURBULENT) !== 0 && (material.flags & MaterialFlags.MF_SKIP) === 0
        && this.#liquidReflectionOf(material) > 0.0;

      if (marches && !BrushModelRenderer.#chainPictureCovers(model, chain, entity)) {
        return true;
      }
    }

    return false;
  }

  /**
   * The planes of a brush entity's glass that refracts, which the transparent pass draws as items of their own, sorted
   * back to front with everything else: a pane behind another one of the entity is drawn first, and where they overlap
   * the pass copies the scene again before the nearer one (`SceneCopyPlan.PlanSceneCopies`), so that one refracts
   * the pane behind it. Glass drawn in one item shared one copy, and the pane behind vanished. Only the planes whose
   * faces are in the frustum, where the entity puts them, and face the view: the others' faces are culled.
   * @param model The entity's model.
   * @param entity The brush entity.
   * @param vieworg Where the view is, for the distances and which way a plane faces.
   * @param out Receives the planes.
   */
  collectEntityGlassPlanes(model: BrushModel, entity: ClientEdict, vieworg: Float32Array | number[], out: EntityGlassPlane[]): void {
    const worldmodel = clientRuntimeState.worldmodel;

    if (worldmodel === null || entity.alpha <= 0.0 || model.chainPlanes.length === 0) {
      return;
    }

    const reach = BrushModelRenderer.#reachOf(worldmodel, model, entity);
    const first = out.length;

    for (const chain of model.chains) {
      if (!BrushModelRenderer.#isPlaneGlass(model, chain, entity) || BrushModelRenderer.#listsPlane(out, first, chain[3])) {
        continue;
      }

      const placed = reach.planes[chain[3]];
      const { normal, dist } = placed.plane;

      // its faces are culled from behind or edge on, so they draw nothing, and would only cost a copy of the scene
      if (normal[0] * vieworg[0] + normal[1] * vieworg[1] + normal[2] * vieworg[2] - dist <= 0.0) {
        continue;
      }

      if (!Camera.CullBox(placed.mins, placed.maxs)) {
        out.push({
          entity,
          model,
          plane: chain[3],
          dist: this._getBoundsDistanceToView(placed.mins, placed.maxs, vieworg),
          worldPlane: placed.plane,
          mins: placed.mins,
          maxs: placed.maxs,
        });
      }
    }
  }

  /**
   * @returns Whether the planes listed from `first` on hold the plane with that index.
   */
  static #listsPlane(planes: readonly EntityGlassPlane[], first: number, plane: number): boolean {
    for (let i = first; i < planes.length; i++) {
      if (planes[i].plane === plane) {
        return true;
      }
    }

    return false;
  }

  /**
   * How strongly the glass of a brush entity's plane refracts in this pass, at the distance set last (see
   * {@link BrushModelRenderer.setRefractionDistance}). Above 0 it is drawn by `brush-refract` and the scene has to be
   * copied before it.
   * @returns The strength, 0 when it does not refract (beyond `r_refraction_distance`, `r_refraction 0`): `brush`
   * draws it then.
   */
  refractionOfEntityGlassPlane(glass: EntityGlassPlane): number {
    let strongest = 0.0;

    for (const chain of glass.model.chains) {
      if (chain[3] === glass.plane && BrushModelRenderer.#isPlaneGlass(glass.model, chain, glass.entity)) {
        strongest = Math.max(strongest, this.#refractionOf(glass.model.textures[chain[0]] as BaseMaterial));
      }
    }

    return strongest;
  }

  /**
   * Whether the glass of a brush entity's plane marches what is on screen in this pass (`ssr.glsl`): it refracts at its
   * distance, so `brush-refract` draws it, and its plane's planar reflection is not all of its reflection this frame.
   * @param distance How far the item of the plane is from the view, as the transparent pass sorts it.
   * @returns True when it may march.
   */
  entityGlassPlaneMarchesScreen(glass: EntityGlassPlane, distance: number): boolean {
    if (BrushModelRenderer.RefractionFade(distance, rendererCvars.refractionDistance.value) <= 0.0) {
      return false;
    }

    let refracts = false;
    let uncovered = false;

    for (const chain of glass.model.chains) {
      if (chain[3] === glass.plane && BrushModelRenderer.#isPlaneGlass(glass.model, chain, glass.entity)) {
        refracts ||= this.#nearRefractionOf(glass.model.textures[chain[0]] as BaseMaterial) > 0.0;
        uncovered ||= !BrushModelRenderer.#chainPictureCovers(glass.model, chain, glass.entity);
      }
    }

    return refracts && uncovered;
  }

  /**
   * The part of the view the glass of a brush entity's plane covers, for the copy of the scene it refracts: the box of
   * its faces where the entity puts them.
   * @param out Filled with the rectangle.
   */
  getEntityGlassPlaneScreenBounds(glass: EntityGlassPlane, out: ScreenRect): void {
    const worldmodel = clientRuntimeState.worldmodel;

    if (worldmodel === null) {
      Camera.WholeScreen(out);
      return;
    }

    const placed = BrushModelRenderer.#reachOf(worldmodel, glass.model, glass.entity).planes[glass.plane];

    Camera.ScreenBounds(placed.mins, placed.maxs, out);
  }

  /**
   * Draws the glass of a brush entity's plane, an item of the transparent pass: with `brush-refract` where it refracts
   * in this pass, else (beyond `r_refraction_distance`) with `brush`.
   */
  renderEntityGlassPlane(glass: EntityGlassPlane): void {
    const { model, entity } = glass;

    GL.BindVAO(model.opaqueVAO!);
    RenderStats.c_brush_vbos++;
    this._renderTransparentSurfaces(model, entity, entity.lerp.rotationMatrix, this.refractionOfEntityGlassPlane(glass) > 0.0, glass.plane);
    GL.UnbindVAO();
  }

  /**
   * Whether a chain of a brush entity lies on a plane whose planar reflection is all of its reflection this frame,
   * where the entity puts the plane.
   * @returns True when the chain's draw reflects its picture alone; false for one whose material does not reflect the
   * picture of its plane ({@link BrushModelRenderer.#reflectsPicture}).
   */
  static #chainPictureCovers(clmodel: BrushModel, chain: number[], entity: ClientEdict): boolean {
    const worldmodel = clientRuntimeState.worldmodel;

    // without a map there is no picture
    if (worldmodel === null || chain.length <= 3 || !BrushModelRenderer.#reflectsPicture(clmodel.textures[chain[0]] as BaseMaterial)) {
      return false;
    }

    return PlanarReflections.pictureCovers(BrushModelRenderer.#reachOf(worldmodel, clmodel, entity).planes[chain[3]].plane);
  }

  /**
   * Whether a material refracts what is behind it where it is drawn translucent: its own `refraction` above 0, or
   * `MF_REFRACT` without one. Liquids, which refract by the map, are not counted.
   * @returns True for glass that refracts while `r_refraction` is on and it is near enough.
   */
  static #isRefractingMaterial(material: BaseMaterial): boolean {
    if ((material.flags & (MaterialFlags.MF_TURBULENT | MaterialFlags.MF_SKIP)) !== 0) {
      return false;
    }

    return material.refraction !== null ? material.refraction > 0.0 : (material.flags & MaterialFlags.MF_REFRACT) !== 0;
  }

  /**
   * Whether a chain of a brush entity is glass that the transparent pass draws per plane, as an item of its own
   * ({@link EntityGlassPlane}): a refracting material on a plane, drawn translucent because the material or the entity
   * is. Whether it refracts in a pass depends on its distance ({@link BrushModelRenderer.refractionOfEntityGlassPlane}).
   * @returns True when the item of its plane draws it.
   */
  static #isPlaneGlass(clmodel: BrushModel, chain: number[], entity: ClientEdict): boolean {
    const material = clmodel.textures[chain[0]] as BaseMaterial;

    return chain.length > 3 && BrushModelRenderer.#isRefractingMaterial(material)
      && ((material.flags & MaterialFlags.MF_TRANSPARENT) !== 0 || entity.alpha < 1.0);
  }

  /**
   * Whether a material reflects the picture of its plane where its chain has one: a liquid (when it reflects at all),
   * or a material with the `mirrorDistort` key. Refracting glass without the key is on a plane only to be drawn per plane.
   * @returns True when the draw binds the picture of the chain's plane.
   */
  static #reflectsPicture(material: BaseMaterial): boolean {
    return material.mirrorDistort !== null || (material.flags & MaterialFlags.MF_TURBULENT) !== 0;
  }

  /**
   * `brush-refract` bends what is behind the surface along its normal map. A PBR material binds its own or a flat one;
   * any other material binds none without a deluxemap, so it gets the flat one here and does not bend.
   */
  static #bindGlassNormal(material: BaseMaterial, program: GLProgramInfo): void {
    if (program.tSceneColor === undefined || material instanceof PBRMaterial) {
      return;
    }

    DefaultTextures.flatnormalmap.bind(program.tNormal!);
  }

  /**
   * Binds what `brush-refract` samples of the scene: the depth and color copies the transparent pass made before the
   * refracting run, and what its reflections march through (`ScreenSpaceReflections.bindForwardMarch`). The strength
   * is set per material, see {@link BrushModelRenderer.#setGlassDrawUniforms}. Undo with `_unbindSceneInputs`.
   */
  #bindRefractionInputs(program: GLProgramInfo): void {
    PostProcess.depthCopy!.depthTexture!.bind(program.tDepth!);
    PostProcess.colorCopy!.colorTexture(0).bind(program.tSceneColor!);
    gl.uniform2f(program.uScreenSize!, PostProcess.width, PostProcess.height);
    ScreenSpaceReflections.bindForwardMarch(program);
  }

  /**
   * Sets the uniforms of one draw of a translucent brush surface that depend on its material: the alpha, and when the
   * program refracts (`brush-refract`) the strength of the refraction and how much of it and of the screen reflection
   * is left at the draw's distance (`uRefractionFade`, {@link BrushModelRenderer.RefractionFade}).
   * @param program The program in use.
   * @param material The material about to be drawn, after `MaterialBinder.Emit`.
   * @param entityAlpha The alpha of the entity it is drawn for, 1 for the world.
   */
  #setGlassDrawUniforms(program: GLProgramInfo, material: BaseMaterial, entityAlpha: number): void {
    gl.uniform1f(program.uAlpha!, entityAlpha * material.currentAlpha);

    if (program.uRefraction !== undefined) {
      gl.uniform1f(program.uRefraction, this.#refractionOf(material));
      gl.uniform1f(program.uRefractionFade!, this.#refractionFade);
    }
  }

  /**
   * The alpha a turbulent material is drawn with for an entity, resolved the way the draw resolves it.
   * @returns Alpha in the 0..1 range.
   */
  #turbulentAlpha(material: BaseMaterial, entity: ClientEdict): number {
    MaterialBinder.Emit(material, entity);

    return this._getTurbulentMaterialAlpha(material, entity);
  }

  /**
   * Whether a brush model has liquid surfaces.
   * @returns True when one of its chains is turbulent.
   */
  static #hasTurbulentChains(clmodel: BrushModel): boolean {
    for (let i = 0; i < clmodel.chains.length; i++) {
      const material = clmodel.textures[clmodel.chains[i][0]] as BaseMaterial;

      if ((material.flags & MaterialFlags.MF_TURBULENT) !== 0 && (material.flags & MaterialFlags.MF_SKIP) === 0) {
        return true;
      }
    }

    return false;
  }

  /**
   * Binds what the turbulent shader samples of the scene: the depth drawn so far (`PostProcess.sceneDepthCopy`, which
   * copies it again only when it changed), the color copy the transparent pass made before the refracting liquids and
   * what their reflections march through (`ScreenSpaceReflections.bindForwardMarch`). Without the scene capture the
   * units get empty textures.
   */
  _bindTurbulentSceneInputs(program: GLProgramInfo): void {
    gl.uniform1f(program.uCameraInside!, Visibility.viewContents <= content.CONTENT_WATER ? 1.0 : 0.0);
    ScreenSpaceReflections.bindForwardMarch(program);
    // a liquid gets its plane's picture per draw (renderWorldTurbulentChain, _renderTurbulentSurfaces)
    PlanarReflections.bind(program, null);

    if (!PostProcess.active) {
      DefaultTextures.null_texture.bind(program.tDepth!);
      DefaultTextures.null_texture.bind(program.tSceneColor!);
      gl.uniform2f(program.uScreenSize!, 1.0, 1.0);
      return;
    }

    PostProcess.sceneDepthCopy().bind(program.tDepth!);
    PostProcess.colorCopy!.colorTexture(0).bind(program.tSceneColor!);
    gl.uniform2f(program.uScreenSize!, PostProcess.width, PostProcess.height);
  }

  /**
   * Puts empty textures on the units the scene inputs of a program (`turbulent`, `brush-refract`) were bound to.
   * Other programs read their own maps from the same units (the brush shader its specular and normal maps),
   * and a material that has none does not rebind them: without this the scene copies would be sampled as the maps
   * of the surfaces that follow. A program without scene inputs (`brush`) leaves the units alone.
   */
  _unbindSceneInputs(program: GLProgramInfo): void {
    if (program.tPlanarReflection !== undefined) {
      PlanarReflections.unbind(program);
    }

    if (!PostProcess.active || program.tSceneColor === undefined) {
      return;
    }

    DefaultTextures.null_texture.bind(program.tDepth!);
    DefaultTextures.null_texture.bind(program.tSceneColor!);
    ScreenSpaceReflections.unbindForwardMarch(program);
  }

  /**
   * The reflectance of a liquid of the world or of an entity, from the map's `_qs_waterreflection` and the material.
   * @returns F0 for the draw, 0 when it does not reflect.
   */
  #liquidReflectionOf(material: BaseMaterial): number {
    const worldmodel = clientRuntimeState.worldmodel;
    const enabled = rendererCvars.envProbe.value !== 0;

    return BrushModelRenderer.LiquidReflectance(material, worldmodel === null || !enabled ? 0.0 : this.#mapLiquidReflection(worldmodel), enabled);
  }

  /**
   * The map's `_qs_waterreflection` strength, parsed again only when the value changes: this runs per liquid draw.
   * @returns The strength, see {@link BrushModelRenderer.ResolveLiquidReflection}.
   */
  #mapLiquidReflection(worldmodel: BrushModel): number {
    const value = worldmodel.worldspawnInfo._qs_waterreflection;

    if (value !== this.#liquidReflectionValue) {
      this.#liquidReflectionValue = value;
      this.#liquidReflection = BrushModelRenderer.ResolveLiquidReflection(value);
    }

    return this.#liquidReflection;
  }

  /**
   * Sets the uniforms of one turbulent draw that depend on its alpha: the alpha, the depth fog of translucent liquids
   * when the map opted in with `_qs_waterfog`, and the refraction of translucent liquids when it opted in with
   * `_qs_waterrefraction` or its material asked for it. Opaque liquids rely on PVS, get no absorption and do not refract.
   * Every liquid reflects when the map opted in with `_qs_waterreflection` or its material has a `reflectivity`.
   */
  _setTurbulentDrawUniforms(program: GLProgramInfo, material: BaseMaterial, alpha: number): void {
    const translucent = PostProcess.active && alpha < 1.0;
    const waterfogEnabled = clientRuntimeState.worldmodel?.worldspawnInfo._qs_waterfog === '1';

    gl.uniform1f(program.uAlpha!, alpha);
    gl.uniform1f(program.uWaterFogDensity!, translucent && waterfogEnabled ? 0.01 : 0.0);
    gl.uniform1f(program.uRefraction!, translucent ? this.#refractionOf(material) : 0.0);
    gl.uniform1f(program.uReflection!, this.#liquidReflectionOf(material));
  }

  // ─── Shadow rendering ────────────────────────────────────────────

  override renderShadow(model: BaseModel, entity: ClientEdict, ctx: ShadowRenderContext): void {
    const clmodel = model as BrushModel;
    if (!clmodel.opaqueVAO || !clmodel.chains || clmodel.chains.length === 0) {
      return;
    }
    GL.BindVAO(clmodel.opaqueVAO as WebGLVertexArrayObject);
    const program = GL.UseProgram(ctx.isPointLight ? 'shadow-point' : 'shadow-brush')!;

    gl.uniform3fv(program.uOrigin!, entity.lerp.origin);
    gl.uniformMatrix3fv(program.uAngles!, false, entity.lerp.rotationMatrix);
    gl.uniformMatrix4fv(program.uLightSpaceMatrix!, false, ctx.lightSpaceMatrix);

    for (let i = 0; i < clmodel.chains.length; i++) {
      const chain = clmodel.chains[i];
      const flags = (clmodel.textures[chain[0]] as { flags: number }).flags;
      if (flags & (MaterialFlags.MF_SKIP | MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_TURBULENT)) {
        continue;
      }
      gl.drawArrays(gl.TRIANGLES, chain[1], chain[2]);
    }
    GL.UnbindVAO();
  }

  // ─── World rendering ──────────────────────────────────────────────

  /**
   * Render the world (entity 0) opaque surfaces using the leafs structure.
   */
  renderWorld(clmodel: BrushModel): void {
    const worldspawn = clientRuntimeState.clientEntities.getEntity(0);

    GL.BindVAO(clmodel.opaqueVAO!);
    RenderStats.c_brush_vbos++;

    const program = GL.UseProgram('brush')!;
    this.#beginBrushProgram(program, clmodel, BrushModelRenderer.#worldOrigin, GL.identity, 0.0, true);
    gl.uniform3f(program.uAmbientLight!, 1.0, 1.0, 1.0);
    gl.uniform3f(program.uShadeLight!, 0.0, 0.0, 0.0);
    gl.uniform3f(program.uDynamicShadeLight!, 0.0, 0.0, 0.0);
    gl.uniform1f(program.uAlpha!, 1.0);
    gl.uniform4f(program.uLightVec!, 0.0, 0.0, 0.0, 0.0);
    gl.uniform3f(program.uDynamicLightVec!, 0.0, 0.0, 0.0);
    const hasDeluxemap = this._setDeluxemapUniform(program, clmodel);

    const state = WorldRenderState.of(clmodel);
    const visibleLeafs = state.visibleLeafs;
    // the plane whose picture is bound, see the mirrors below
    let boundPlane: Plane | null = null;

    PlanarReflections.bind(program, null);

    for (let i = 0; i < visibleLeafs.length; i++) {
      const leaf = visibleLeafs[i];

      if (state.skychains[leaf] === 0) {
        continue;
      }

      BrushModelRenderer.#loadLeafBounds(state, leaf);

      if (Camera.CullBox(BrushModelRenderer.#leafMins, BrushModelRenderer.#leafMaxs)) {
        continue;
      }

      EnvProbes.bindLeaf(program, leaf);

      for (let j = 0; j < state.skychains[leaf]; j++) {
        const cmds = state.cmds[leaf][j];
        const material = clmodel.textures[cmds[0]] as BaseMaterial;

        if (material.flags & MaterialFlags.MF_SKIP) {
          continue;
        }

        if (material.flags & MaterialFlags.MF_TRANSPARENT) {
          continue;
        }

        RenderStats.c_brush_verts += cmds[2];
        RenderStats.c_brush_tris += cmds[2] / 3;

        // a mirror's chain lies on one plane, and reflects its picture where it has one
        const plane = cmds.length > 3 ? clmodel.chainPlanes[cmds[3]] : null;

        if (plane !== boundPlane) {
          PlanarReflections.bind(program, plane);
          boundPlane = plane;
        }

        MaterialBinder.Emit(material, worldspawn);
        MaterialBinder.Bind(material, program, hasDeluxemap);

        gl.drawArrays(gl.TRIANGLES, cmds[1], cmds[2]);
        RenderStats.c_brush_draws++;
      }
    }

    if (boundPlane !== null) {
      PlanarReflections.unbind(program);
    }

    GL.UnbindVAO();
  }

  /**
   * Sets up a program of the brush family for the translucent world batches.
   * @returns The program in use.
   */
  #beginWorldBlendedPass(clmodel: BrushModel, programName: 'brush' | 'brush-refract'): GLProgramInfo {
    GL.BindVAO(clmodel.opaqueVAO!);
    RenderStats.c_brush_vbos++;

    const program = GL.UseProgram(programName)!;
    this._worldTransparentProgram = program;
    this._worldTransparentModel = clmodel;

    this.#beginBrushProgram(program, clmodel, BrushModelRenderer.#worldOrigin, GL.identity, 0.0, true);
    gl.uniform3f(program.uAmbientLight!, 1.0, 1.0, 1.0);
    gl.uniform3f(program.uShadeLight!, 0.0, 0.0, 0.0);
    gl.uniform3f(program.uDynamicShadeLight!, 0.0, 0.0, 0.0);
    gl.uniform1f(program.uAlpha!, 1.0);
    gl.uniform4f(program.uLightVec!, 0.0, 0.0, 0.0, 0.0);
    gl.uniform3f(program.uDynamicLightVec!, 0.0, 0.0, 0.0);
    this._worldTransparentHasDeluxemap = this._setDeluxemapUniform(program, clmodel);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    return program;
  }

  /**
   * Collect the visible translucent world batches that are not liquids (fences, glass), with their distance from the
   * viewpoint for back-to-front sorting. Like the liquids, every batch is handed out once.
   * @returns Batch entries with view distances.
   */
  getWorldTransparentBatches(clmodel: BrushModel, vieworg: Float32Array | number[]): { batch: WorldSurfaceBatch; dist: number }[] {
    return this.#collectVisibleBatches(WorldRenderState.of(clmodel), WorldRenderState.of(clmodel).transparentBatches, vieworg);
  }

  /**
   * Setup GL state for drawing translucent world batches with the `brush` program.
   * Call once before one or more `renderWorldTransparentBatch` calls.
   */
  beginWorldTransparentPass(clmodel: BrushModel): void {
    this.#beginWorldBlendedPass(clmodel, 'brush');
  }

  /**
   * Setup GL state for drawing translucent world batches that refract, with the `brush-refract` program, which
   * samples the copies of the scene the transparent pass made before them.
   * Call once before one or more `renderWorldTransparentBatch` calls.
   */
  beginWorldRefractivePass(clmodel: BrushModel): void {
    const program = this.#beginWorldBlendedPass(clmodel, 'brush-refract');

    this.#bindRefractionInputs(program);
  }

  /**
   * Render a single translucent world batch.
   * Must be called between `beginWorldTransparentPass` or `beginWorldRefractivePass` and `endWorldTransparentPass`.
   */
  renderWorldTransparentBatch(clmodel: BrushModel, batch: WorldSurfaceBatch): void {
    const worldspawn = clientRuntimeState.clientEntities.getEntity(0);
    const material = clmodel.textures[batch.texture] as BaseMaterial;

    if (material.flags & MaterialFlags.MF_SKIP) {
      return;
    }

    RenderStats.c_brush_verts += batch.vertexCount;
    RenderStats.c_brush_tris += batch.vertexCount / 3;

    MaterialBinder.Emit(material, worldspawn);
    EnvProbes.bindBatch(this._worldTransparentProgram!, batch);
    PlanarReflections.bind(this._worldTransparentProgram!, batch.plane);
    this.#setGlassDrawUniforms(this._worldTransparentProgram!, material, 1.0);
    MaterialBinder.Bind(material, this._worldTransparentProgram!, this._worldTransparentHasDeluxemap);
    BrushModelRenderer.#bindGlassNormal(material, this._worldTransparentProgram!);

    gl.drawArrays(gl.TRIANGLES, batch.firstVertex, batch.vertexCount);
    RenderStats.c_brush_draws++;
  }

  /** Cleanup GL state after world transparent rendering. */
  endWorldTransparentPass(): void {
    gl.disable(gl.BLEND);
    GL.UnbindVAO();
    this._unbindSceneInputs(this._worldTransparentProgram!);
    this._worldTransparentProgram = null;
    this._worldTransparentModel = null;
    this._worldTransparentHasDeluxemap = false;
  }

  // ─── World turbulent rendering ────────────────────────────────────

  /**
   * Collect visible world turbulent draw batches with tight bounds so fog and
   * semi-transparent liquids can share the same sorted space.
   * @returns Turbulent chain entries with view distances for back-to-front sorting.
   */
  getWorldTurbulentChains(clmodel: BrushModel, vieworg: Float32Array | number[]): { batch: WorldSurfaceBatch; dist: number }[] {
    return this.#collectVisibleBatches(WorldRenderState.of(clmodel), WorldRenderState.of(clmodel).turbulentChains, vieworg);
  }

  /**
   * The surfaces in view that may reflect a picture of their plane (PlanarReflections): the world's liquids, when asked
   * and drawn, its mirrors and its glass whose material has the `mirrorDistort` key, and the same of the brush entities in
   * view, their planes moved with them. Each with its reflectance (F0, 0 for one that does not reflect), its leafs and
   * its rectangle of the screen.
   * @param worldmodel The map.
   * @param entities What the view draws; the world entity among them is skipped.
   * @param liquids Whether liquids count: not from under one.
   * @param out Receives the surfaces.
   */
  collectPlanarSurfaces(worldmodel: BrushModel, entities: Iterable<ClientEdict>, liquids: boolean, out: PlanarSurface[]): void {
    const state = WorldRenderState.of(worldmodel);
    const vieworg = Camera.refdef.vieworg;

    if (liquids && rendererCvars.drawturbulents.value !== 0) {
      for (const { batch } of this.#collectVisibleBatches(state, state.turbulentChains, vieworg)) {
        if (batch.plane !== null) {
          out.push({ plane: batch.plane, reflectance: this.reflectionOfWorldTurbulentChain(worldmodel, batch), leafs: batch.leafs, mins: batch.mins, maxs: batch.maxs, rect: BrushModelRenderer.#batchRect(batch) });
        }
      }
    }

    for (const batchesOfLeafs of [state.transparentBatches, state.mirrorBatches]) {
      for (const { batch } of this.#collectVisibleBatches(state, batchesOfLeafs, vieworg)) {
        if (batch.plane !== null) {
          const material = worldmodel.textures[batch.texture] as BaseMaterial;

          out.push({ plane: batch.plane, reflectance: BrushModelRenderer.#mirrorReflectance(material), leafs: batch.leafs, mins: batch.mins, maxs: batch.maxs, rect: BrushModelRenderer.#batchRect(batch) });
        }
      }
    }

    const world = clientRuntimeState.clientEntities.getEntity(0);

    for (const entity of entities) {
      if (entity !== world && entity.model instanceof BrushModel && entity.model.chainPlanes.length !== 0 && entity.alpha > 0.0
        && this.isEntityInView(entity.model, entity)) {
        this.#collectEntityPlanarSurfaces(worldmodel, entity.model, entity, liquids, out);
      }
    }
  }

  /**
   * Whether the view holds a surface of the world or of a brush entity that takes the screen's reflection
   * (`ScreenSpaceReflections`): an opaque one whose material has a `reflectivity`, a liquid that reflects, or glass that
   * refracts and has a `reflectivity`. It stops at the first one and errs toward yes: a surface may be hidden by another
   * one, or have a planar picture that covers it. Models do not count, they only take the reflection when it is there.
   * Asked once per frame, after the visibility is marked and the camera is set.
   * @param worldmodel The map.
   * @param entities What the view draws; the world entity among them is skipped.
   * @returns True when there is one.
   */
  takesScreenReflection(worldmodel: BrushModel, entities: Iterable<ClientEdict>): boolean {
    const state = WorldRenderState.of(worldmodel);

    if (BrushModelRenderer.#anyReflectingLeafInView(state)
      || this.#anyBatchTakesScreenReflection(worldmodel, state, state.turbulentChains)
      || this.#anyBatchTakesScreenReflection(worldmodel, state, state.transparentBatches)) {
      return true;
    }

    if (rendererCvars.drawentities.value === 0) {
      return false;
    }

    const world = clientRuntimeState.clientEntities.getEntity(0);

    for (const entity of entities) {
      if (entity !== world && entity.model instanceof BrushModel && entity.alpha > 0.0
        && this.#entityTakesScreenReflection(entity.model, entity)) {
        return true;
      }
    }

    return false;
  }

  /**
   * @returns Whether a leaf with an opaque surface that reflects is in view, by the same test `renderWorld` draws it by.
   */
  static #anyReflectingLeafInView(state: WorldRenderState): boolean {
    for (const leaf of state.reflectingLeafs) {
      if (state.visframes[leaf] !== Visibility.visframecount) {
        continue;
      }

      BrushModelRenderer.#loadLeafBounds(state, leaf);

      if (!Camera.CullBox(BrushModelRenderer.#leafMins, BrushModelRenderer.#leafMaxs)) {
        return true;
      }
    }

    return false;
  }

  /**
   * @returns Whether one of the blended batches of the visible leafs is in view and takes the screen's reflection.
   */
  #anyBatchTakesScreenReflection(worldmodel: BrushModel, state: WorldRenderState, batchesOfLeafs: WorldSurfaceBatch[][]): boolean {
    for (const leaf of state.visibleLeafs) {
      for (const batch of batchesOfLeafs[leaf]) {
        const material = worldmodel.textures[batch.texture] as BaseMaterial;

        if (this.#materialTakesScreenReflection(material, true) && !Camera.CullBox(batch.mins, batch.maxs)
          && BrushModelRenderer.#marchesAtDistance(material, this._getBoundsDistanceToView(batch.mins, batch.maxs, Camera.refdef.vieworg))) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * @returns Whether a brush entity is in view and one of its surfaces takes the screen's reflection.
   */
  #entityTakesScreenReflection(clmodel: BrushModel, entity: ClientEdict): boolean {
    for (const chain of clmodel.chains) {
      const material = clmodel.textures[chain[0]] as BaseMaterial;
      const blended = entity.alpha < 1.0 || (material.flags & (MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_TURBULENT)) !== 0;

      if (!this.#materialTakesScreenReflection(material, blended)) {
        continue;
      }

      // the same for every chain: most entities have no such material and are not measured at all
      if (!this.isEntityInView(clmodel, entity)) {
        return false;
      }

      if (!blended || BrushModelRenderer.#marchesAtDistance(material, this.getEntityViewDistance(clmodel, entity, Camera.refdef.vieworg))) {
        return true;
      }
    }

    return false;
  }

  /**
   * Whether a surface takes the screen's reflection where it is drawn near the view. An opaque one reads what the screen
   * pass found, a liquid and glass that refracts march on their own; other blended surfaces keep their probe.
   * @param material The surface's material.
   * @param blended Whether the transparent pass draws it.
   * @returns False when nothing on screen shows in it.
   */
  #materialTakesScreenReflection(material: BaseMaterial, blended: boolean): boolean {
    if ((material.flags & (MaterialFlags.MF_SKIP | MaterialFlags.MF_SKY)) !== 0) {
      return false;
    }

    if ((material.flags & MaterialFlags.MF_TURBULENT) !== 0) {
      return rendererCvars.drawturbulents.value !== 0 && this.#liquidReflectionOf(material) > 0.0;
    }

    if (!BrushModelRenderer.#reflectsSurroundings(material)) {
      return false;
    }

    return !blended || (rendererCvars.refraction.value > 0.0 && BrushModelRenderer.#isRefractingMaterial(material));
  }

  /**
   * @returns Whether a blended surface that takes the screen's reflection still does so at a distance: a liquid at any,
   * glass only where it refracts ({@link BrushModelRenderer.RefractionFade}).
   */
  static #marchesAtDistance(material: BaseMaterial, distance: number): boolean {
    return (material.flags & MaterialFlags.MF_TURBULENT) !== 0
      || BrushModelRenderer.RefractionFade(distance, rendererCvars.refractionDistance.value) > 0.0;
  }

  /**
   * @returns Whether a material that is no liquid reflects its surroundings, which it has to opt in to.
   */
  static #reflectsSurroundings(material: BaseMaterial): boolean {
    return material.reflectivity !== null && material.reflectivity > 0.0;
  }

  /**
   * The surfaces of a brush entity in view that may reflect a picture of their plane, see
   * {@link BrushModelRenderer.collectPlanarSurfaces}: one per chain that has a plane in view, the plane where the entity
   * puts it, with the part of the screen and the leafs of the faces on that plane. Not the entity's: a box of glass has
   * a plane per side, and the pane in front has to outweigh the others; and the client links no static brush entity into
   * the tree, so its own leafs are empty.
   */
  #collectEntityPlanarSurfaces(worldmodel: BrushModel, clmodel: BrushModel, entity: ClientEdict, liquids: boolean, out: PlanarSurface[]): void {
    const drawsLiquids = liquids && rendererCvars.drawturbulents.value !== 0;
    const reach = BrushModelRenderer.#reachOf(worldmodel, clmodel, entity);

    for (const chain of clmodel.chains) {
      const material = clmodel.textures[chain[0]] as BaseMaterial;

      // refracting glass without the mirrorDistort key is on a plane only to be drawn per plane
      if (chain.length <= 3 || (material.flags & MaterialFlags.MF_SKIP) !== 0 || !BrushModelRenderer.#reflectsPicture(material)) {
        continue;
      }

      const liquid = (material.flags & MaterialFlags.MF_TURBULENT) !== 0;

      if (liquid && !drawsLiquids) {
        continue;
      }

      const placed = reach.planes[chain[3]];

      // An entity in view can have planes out of it (hw_doom's func_wall *31 holds two panes 700 units apart), and a
      // box with a corner behind the eye counts as the whole screen: such a plane took the picture from the pane in view.
      if (Camera.CullBox(placed.mins, placed.maxs)) {
        continue;
      }

      const rect: ScreenRect = { x0: 0.0, y0: 0.0, x1: 0.0, y1: 0.0 };

      Camera.ScreenBounds(placed.mins, placed.maxs, rect);
      out.push({
        plane: placed.plane,
        reflectance: liquid ? this.#liquidReflectionOf(material) : BrushModelRenderer.#mirrorReflectance(material),
        leafs: placed.leafs,
        mins: placed.mins,
        maxs: placed.maxs,
        rect,
      });
    }
  }

  /**
   * Where the planes of a brush entity are in the map ({@link EntityPlaneReach}), found again only when the entity has
   * moved or turned, its model or the map's probes changed: a static `func_wall`'s once a map. The draws read it for
   * every chain on a plane, the choice of planes once a frame.
   * @param worldmodel The map.
   * @param clmodel The entity's model.
   * @param entity The brush entity.
   * @returns The reach of every plane of the model.
   */
  static #reachOf(worldmodel: BrushModel, clmodel: BrushModel, entity: ClientEdict): EntityReach {
    const origin = entity.lerp.origin;
    const rotation = entity.lerp.rotationMatrix;
    const known = BrushModelRenderer.#entityReach.get(entity);

    if (known !== undefined && known.model === clmodel && known.generation === EnvProbes.generation
      && BrushModelRenderer.#sameNumbers(known.origin, origin) && BrushModelRenderer.#sameNumbers(known.rotation, rotation)) {
      return known;
    }

    const reach: EntityReach = {
      model: clmodel,
      generation: EnvProbes.generation,
      origin: [...origin],
      rotation: [...rotation],
      planes: clmodel.chainPlaneBounds.map((bounds, index) => BrushModelRenderer.#placeEntityBox(worldmodel, bounds, clmodel.chainPlanes[index], origin, rotation)),
    };

    BrushModelRenderer.#entityReach.set(entity, reach);

    return reach;
  }

  /**
   * @returns Whether two lists of numbers are the same, entry by entry.
   */
  static #sameNumbers(known: readonly number[], current: ArrayLike<number>): boolean {
    for (let index = 0; index < known.length; index++) {
      if (known[index] !== current[index]) {
        return false;
      }
    }

    return true;
  }

  /**
   * What of the map a box of a brush entity's model covers where the entity is: its corners turned and moved as the
   * vertex stage moves the model's vertices, the leafs the box reaches into a unit beyond it, so that the leafs on both
   * sides of a surface on its face count, and the probes of those leafs.
   * @param worldmodel The map.
   * @param bounds The box, in the model's space.
   * @param plane The plane of the faces the box holds, in the model's space.
   * @param origin The entity's origin.
   * @param rotation Its rotation (`ClientEdict.lerp.rotationMatrix`).
   * @returns Where the box is.
   */
  static #placeEntityBox(worldmodel: BrushModel, bounds: ChainPlaneBounds, plane: Plane, origin: ArrayLike<number>, rotation: ArrayLike<number>): EntityPlaneReach {
    const mins = new Vector(Infinity, Infinity, Infinity);
    const maxs = new Vector(-Infinity, -Infinity, -Infinity);
    const leafs: number[] = [];

    for (let corner = 0; corner < 8; corner++) {
      const x = (corner & 1) !== 0 ? bounds.maxs[0] : bounds.mins[0];
      const y = (corner & 2) !== 0 ? bounds.maxs[1] : bounds.mins[1];
      const z = (corner & 4) !== 0 ? bounds.maxs[2] : bounds.mins[2];

      for (let axis = 0; axis < 3; axis++) {
        const value = rotation[axis] * x + rotation[axis + 3] * y + rotation[axis + 6] * z + origin[axis];

        mins[axis] = Math.min(mins[axis], value);
        maxs[axis] = Math.max(maxs[axis], value);
      }
    }

    worldmodel.collectLeafsOfBox(mins.copy().subtract(BrushModelRenderer.#unitBox), maxs.copy().add(BrushModelRenderer.#unitBox), leafs);

    const placed = new Plane(new Vector(), 0.0);

    BrushModelRenderer.EntityPlane(plane, origin, rotation, placed);

    const { list, fallback } = EnvProbes.probesOfLeafs(leafs);

    return { mins, maxs, plane: placed, leafs, probes: list, fallback };
  }

  /**
   * How much a surface whose material has the `mirrorDistort` key reflects the picture of its plane.
   * @returns Its F0, 0 without the key or a reflectivity.
   */
  static #mirrorReflectance(material: BaseMaterial): number {
    return material.mirrorDistort !== null && (material.flags & MaterialFlags.MF_SKIP) === 0 ? material.reflectivity ?? 0.0 : 0.0;
  }

  /**
   * The rectangle of the screen a batch of the world covers.
   * @returns A new rectangle.
   */
  static #batchRect(batch: WorldSurfaceBatch): ScreenRect {
    const rect: ScreenRect = { x0: 0.0, y0: 0.0, x1: 0.0, y1: 0.0 };

    Camera.ScreenBounds(batch.mins, batch.maxs, rect);

    return rect;
  }

  /**
   * Collects the batches of the visible leafs that are in the view, once each: a batch on the boundary of leafs is
   * referred to by each of them.
   * @returns Batch entries with view distances.
   */
  #collectVisibleBatches(state: WorldRenderState, batchesOfLeafs: WorldSurfaceBatch[][], vieworg: Float32Array | number[]): { batch: WorldSurfaceBatch; dist: number }[] {
    const items: { batch: WorldSurfaceBatch; dist: number }[] = [];
    const seen = BrushModelRenderer.#seenBatches;

    seen.clear();

    const visibleLeafs = state.visibleLeafs;

    for (let i = 0; i < visibleLeafs.length; i++) {
      const leaf = visibleLeafs[i];
      const batches = batchesOfLeafs[leaf];

      if (batches.length === 0) {
        continue;
      }

      BrushModelRenderer.#loadLeafBounds(state, leaf);

      if (Camera.CullBox(BrushModelRenderer.#leafMins, BrushModelRenderer.#leafMaxs)) {
        continue;
      }

      for (let j = 0; j < batches.length; j++) {
        const batch = batches[j];

        if (seen.has(batch)) {
          continue;
        }
        seen.add(batch);

        if (Camera.CullBox(batch.mins, batch.maxs)) {
          continue;
        }

        items.push({ batch, dist: this._getBoundsDistanceToView(batch.mins, batch.maxs, vieworg) });
      }
    }

    // do not keep the batches of a map alive after it is gone
    seen.clear();

    return items;
  }

  /**
   * Setup GL state for world turbulent rendering.
   * Call once before one or more `renderWorldTurbulentChain` calls.
   */
  beginWorldTurbulentPass(clmodel: BrushModel): void {
    GL.BindVAO(clmodel.turbulentVAO!);
    RenderStats.c_brush_vbos++;

    const program = GL.UseProgram('turbulent')!;
    this.#beginBrushProgram(program, clmodel, BrushModelRenderer.#worldOrigin, GL.identity, 0.0, true);
    gl.uniform1f(program.uTime!, Host.realtime);
    this._bindTurbulentSceneInputs(program);

    this._worldTurbulentProgram = program;
    this._worldTurbulentModel = clmodel;
  }

  /**
   * Render a single pre-sorted world turbulent draw batch.
   * Must be called between `beginWorldTurbulentPass` and `endWorldTurbulentPass`.
   */
  renderWorldTurbulentChain(clmodel: BrushModel, chain: WorldSurfaceBatch): void {
    EnvProbes.bindBatch(this._worldTurbulentProgram!, chain);
    PlanarReflections.bind(this._worldTurbulentProgram!, chain.plane);
    this._renderWorldTurbulentBatch(clmodel, chain.texture, chain.firstVertex, chain.vertexCount);
  }

  /** Cleanup GL state after world turbulent rendering. */
  endWorldTurbulentPass(): void {
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    GL.UnbindVAO();
    this._unbindSceneInputs(this._worldTurbulentProgram!);
    this._worldTurbulentProgram = null;
    this._worldTurbulentModel = null;
  }

  /**
   * Render turbulent surfaces into the boundary depth texture only.
   * Called as a pre-pass (before the main scene render) when the camera is
   * submerged in a liquid. The captured depths tell the UnderwaterFogEffect
   * where the water surface is per pixel, so fog stops at the boundary.
   */
  renderWorldTurbulentsBoundaryDepth(clmodel: BrushModel): void {
    const program = GL.UseProgram('turbulent-depth')!;
    GL.BindVAO(clmodel.turbulentVAO!);
    RenderStats.c_brush_vbos++;

    // World model is always at the origin with identity rotation.
    gl.uniform3f(program.uOrigin!, 0.0, 0.0, 0.0);
    gl.uniformMatrix3fv(program.uAngles!, false, GL.identity);

    // the batches of the visible leafs in the view, each once although several leafs refer to it
    const state = WorldRenderState.of(clmodel);
    const items = this.#collectVisibleBatches(state, state.turbulentChains, Camera.refdef.vieworg);

    for (let i = 0; i < items.length; i++) {
      const batch = items[i].batch;
      gl.drawArrays(gl.TRIANGLES, batch.firstVertex, batch.vertexCount);
      RenderStats.c_brush_verts += batch.vertexCount;
    }

    GL.UnbindVAO();
  }

  // ─── Fog volume rendering ─────────────────────────────────────────

  /**
   * Render all fog volumes defined in the world model.
   * Handles both inline brush model fog volumes (*N) and world-level
   * water/slime/lava fog volumes (modelIndex === 0).
   */
  renderFogVolumes(worldmodel: BrushModel): void {
    if (!this.beginFogVolumePass(worldmodel)) {
      return;
    }
    for (const fogVolume of worldmodel.fogVolumes) {
      this.renderSingleFogVolume(worldmodel, fogVolume);
    }
    this.endFogVolumePass();
  }

  /**
   * Collect fog volumes with distance from the given viewpoint for back-to-front sorting.
   * @returns Fog volume entries with view distances for back-to-front sorting.
   */
  getFogVolumeItems(worldmodel: BrushModel, vieworg: Float32Array | number[]): { fogVolume: FogVolumeInfo; dist: number }[] {
    if (!worldmodel.fogVolumes || worldmodel.fogVolumes.length === 0) {
      return [];
    }
    const items: { fogVolume: FogVolumeInfo; dist: number }[] = [];
    for (const fogVolume of worldmodel.fogVolumes) {
      const dist = this._getBoundsDistanceToView(fogVolume.mins, fogVolume.maxs, vieworg);
      items.push({ fogVolume, dist });
    }
    return items;
  }

  /**
   * Setup GL state for fog volume rendering.
   * @returns True if fog volume pass was started, false if skipped.
   */
  beginFogVolumePass(worldmodel: BrushModel): boolean {
    if (!worldmodel.fogVolumes || worldmodel.fogVolumes.length === 0) {
      return false;
    }

    const depthCopy = PostProcess.sceneDepthCopy();
    const program = GL.UseProgram('fog-volume')!;

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.cullFace(gl.BACK);
    gl.enable(gl.CULL_FACE);

    depthCopy.bind(program.tDepth!);
    gl.uniform2f(program.uScreenSize!, PostProcess.width, PostProcess.height);

    this._fogVolumeProgram = program;
    this._fogVolumeDepth = depthCopy;
    return true;
  }

  /**
   * Render a single fog volume.
   * Must be called between `beginFogVolumePass` and `endFogVolumePass`.
   */
  renderSingleFogVolume(worldmodel: BrushModel, fogVolume: FogVolumeInfo): void {
    const program = this._fogVolumeProgram!;

    gl.uniform3f(
      program.uFogVolumeColor!,
      fogVolume.color[0] / 255.0,
      fogVolume.color[1] / 255.0,
      fogVolume.color[2] / 255.0,
    );
    gl.uniform1f(program.uFogVolumeDensity!, fogVolume.density);
    gl.uniform1f(program.uFogVolumeMaxOpacity!, fogVolume.maxOpacity);

    // Bind the light probe 3D texture for this fog volume.
    // _getFogLightProbe / _getFogLightProbeWhite may upload via .bind(0), which
    // clobbers texture unit 0 (tDepth). Re-bind depth after.
    const probe = this._getFogLightProbe(fogVolume);
    (probe ? probe.texture : this._getFogLightProbeWhite()).bind(program.tLightProbe!);
    this._fogVolumeDepth!.bind(program.tDepth!);

    this._uploadFogDlights(fogVolume);

    gl.uniform3f(program.uFogVolumeMins!, fogVolume.mins[0], fogVolume.mins[1], fogVolume.mins[2]);
    gl.uniform3f(program.uFogVolumeMaxs!, fogVolume.maxs[0], fogVolume.maxs[1], fogVolume.maxs[2]);

    if (fogVolume.modelIndex === 0) {
      const sizeX = fogVolume.maxs[0] - fogVolume.mins[0];
      const sizeY = fogVolume.maxs[1] - fogVolume.mins[1];
      const sizeZ = fogVolume.maxs[2] - fogVolume.mins[2];

      gl.uniformMatrix3fv(program.uAngles!, false, new Float32Array([
        sizeX, 0, 0,
        0, sizeY, 0,
        0, 0, sizeZ,
      ]));
      gl.uniform3f(program.uOrigin!, fogVolume.mins[0], fogVolume.mins[1], fogVolume.mins[2]);

      this._getFogCubeVBO();

      // Bind the fog cube VAO directly instead of through GL.BindVAO/UnbindVAO
      // to avoid attribute/program state being cleared between volumes.
      gl.bindVertexArray(this.#fogCubeVAO);
      RenderStats.c_brush_vbos++;

      gl.drawArrays(gl.TRIANGLES, 0, 36);
      gl.bindVertexArray(null);
      RenderStats.c_brush_draws++;
    } else {
      const submodel = worldmodel.submodels[fogVolume.modelIndex - 1];

      if (!submodel || !submodel.cmds) {
        return;
      }

      gl.uniform3f(program.uOrigin!, 0.0, 0.0, 0.0);
      gl.uniformMatrix3fv(program.uAngles!, false, GL.identity);

      gl.bindBuffer(gl.ARRAY_BUFFER, submodel.cmds as WebGLBuffer);
      RenderStats.c_brush_vbos++;
      gl.vertexAttribPointer(program.aPosition!.location as number, 3, gl.FLOAT, false, 80, 0);

      if (submodel.chains) {
        for (const chain of submodel.chains) {
          gl.drawArrays(gl.TRIANGLES, chain[1], chain[2]);
          RenderStats.c_brush_draws++;
        }
      }
    }
  }

  /** Cleanup GL state after fog volume rendering. */
  endFogVolumePass(): void {
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.cullFace(gl.FRONT);
    gl.enable(gl.CULL_FACE);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE);
    gl.disable(gl.BLEND);

    this._fogVolumeProgram = null;
    this._fogVolumeDepth = null;
  }


  cleanupRenderState(_pass = 0): void {
    // Brush models clean up their own state per-entity
  }

  // ─── Model preparation ────────────────────────────────────────────

  /**
   * Prepare brush model for rendering (build display lists, upload to GPU).
   * Handles both world models (using leafs) and entity models (using chains).
   * @param isWorldModel True if this is the actual world map (model index 1)
   */
  prepareModel(model: BrushModel, isWorldModel = false): void {
    const m = model;

    if (m.cmds && typeof m.cmds === 'object' && m.cmds !== null) {
      gl.deleteBuffer(m.cmds as WebGLBuffer);
      m.cmds = null;
    }

    if (model.name[0] !== '*') {
      for (const face of model.faces) {
        this._buildSurfaceDisplayList(model, face);
      }
    }

    if (isWorldModel) {
      this._buildWorldModelDisplayLists(m);
    } else {
      this._buildBrushModelDisplayLists(m);
    }
  }

  /**
   * Free GPU resources for this brush model.
   */
  cleanupModel(model: BrushModel): void {
    if (gl) {
      if (model.opaqueVAO) {
        gl.deleteVertexArray(model.opaqueVAO!);
        model.opaqueVAO = null;
      }

      if (model.turbulentVAO) {
        gl.deleteVertexArray(model.turbulentVAO!);
        model.turbulentVAO = null;
      }

      if (model.cmds) {
        gl.deleteBuffer(model.cmds!);
        model.cmds = null;
      }
    }

    if (model.fogVolumes && model.fogVolumes.length > 0) {
      this._freeFogLightProbes();
    }
  }

  // ─── Private helpers ──────────────────────────────────────────────

  /**
   * Distance from the viewpoint to the nearest point of the bounds of a brush entity, the same measure the world
   * leafs, turbulent chains and fog volumes sort by, so they rank against each other in the transparent pass.
   * @returns Distance in world units.
   */
  getEntityViewDistance(clmodel: BrushModel, entity: ClientEdict, vieworg: Float32Array | number[]): number {
    BrushModelRenderer.#loadEntityBounds(clmodel, entity.worldOrigin);

    return this._getBoundsDistanceToView(BrushModelRenderer.#entityMins, BrushModelRenderer.#entityMaxs, vieworg);
  }

  /**
   * Loads the bounds of a brush entity into `#entityMins` and `#entityMaxs`. An inline submodel keeps its vertices at
   * world coordinates, so a door or a window that has not moved has the origin 0 0 0 wherever it is in the map: its
   * bounds are the model bounds moved by the origin. A model that is not a submodel is bounded by its radius around
   * the origin.
   * @param origin Where the entity is.
   */
  static #loadEntityBounds(clmodel: BrushModel, origin: Vector): void {
    const mins = BrushModelRenderer.#entityMins;
    const maxs = BrushModelRenderer.#entityMaxs;

    if (clmodel.submodel) {
      for (let axis = 0; axis < 3; axis++) {
        mins[axis] = origin[axis] + clmodel.mins[axis];
        maxs[axis] = origin[axis] + clmodel.maxs[axis];
      }
    } else {
      for (let axis = 0; axis < 3; axis++) {
        mins[axis] = origin[axis] - clmodel.radius;
        maxs[axis] = origin[axis] + clmodel.radius;
      }
    }
  }

  /**
   * Distance from the viewpoint to the nearest point of an axis-aligned bounding box.
   * @private
   * @returns Distance to the nearest AABB corner in world units.
   */
  _getBoundsDistanceToView(
    mins: Vector | number[] | Float32Array,
    maxs: Vector | number[] | Float32Array,
    vieworg: Float32Array | number[],
  ): number {
    const nearestX = Math.max(mins[0], Math.min(vieworg[0], maxs[0]));
    const nearestY = Math.max(mins[1], Math.min(vieworg[1], maxs[1]));
    const nearestZ = Math.max(mins[2], Math.min(vieworg[2], maxs[2]));
    const dx = nearestX - vieworg[0];
    const dy = nearestY - vieworg[1];
    const dz = nearestZ - vieworg[2];

    return Math.hypot(dx, dy, dz);
  }

  /** @private */
  _renderWorldTurbulentBatch(clmodel: BrushModel, textureIndex: number, firstVertex: number, vertexCount: number): void {
    const worldspawn = clientRuntimeState.clientEntities.getEntity(0);
    const program = this._worldTurbulentProgram!;
    const material = clmodel.textures[textureIndex] as BaseMaterial;

    MaterialBinder.Emit(material, worldspawn);
    const alpha = this._getTurbulentMaterialAlpha(material, worldspawn);
    this._setTurbulentSurfaceState(alpha);
    this._setTurbulentDrawUniforms(program, material, alpha);

    RenderStats.c_brush_verts += vertexCount;
    RenderStats.c_brush_tris += vertexCount / 3;
    MaterialBinder.Bind(material, program);
    gl.drawArrays(gl.TRIANGLES, firstVertex, vertexCount);
    RenderStats.c_brush_draws++;
  }

  /**
   * Combined clamped alpha for a turbulent material surface.
   * @private
   * @returns Clamped product of material and entity alpha in the 0..1 range.
   */
  _getTurbulentMaterialAlpha(material: BaseMaterial, entity: ClientEdict): number {
    const entityAlpha = entity?.alpha ?? 1.0;
    return Math.max(0.0, Math.min(material.currentAlpha * entityAlpha, 1.0));
  }

  /**
   * Opaque liquids must write depth so they occlude later fog/transparent passes, which then need a new copy of it.
   * @private
   */
  _setTurbulentSurfaceState(alpha: number): void {
    if (alpha >= 1.0) {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      PostProcess.invalidateSceneDepthCopy();
      return;
    }

    gl.enable(gl.BLEND);
    gl.depthMask(false);
  }

  /**
   * What every brush pass gives its program first: where the model is and how it is turned, the two animation blends,
   * the bloom scales, the lightmaps and the lightstyles.
   * @param origin Where the model's origin is, world space.
   * @param angles The model's rotation, a 3 × 3 matrix.
   * @param emissiveScale How much its glow counts toward bloom (`getEntityBloomEmissiveScale`), 0 for the world.
   * @param isWorld Whether it is the world (entity 0).
   */
  #beginBrushProgram(program: GLProgramInfo, clmodel: BrushModel, origin: Float32List, angles: Float32List, emissiveScale: number, isWorld: boolean): void {
    gl.uniform3fv(program.uOrigin!, origin);
    gl.uniformMatrix3fv(program.uAngles!, false, angles);
    gl.uniform1f(program.uInterpolation!, Interpolation.Texture());
    gl.uniform1f(program.uLightstyleInterpolation!, Interpolation.Lightstyle());
    gl.uniform1f(program.uBloomEmissiveScale!, emissiveScale);
    gl.uniform1f(program.uBloomDlightScale!, brushBloomDlightScale());
    gl.uniform1f(program.uBloomSpecularScale!, brushBloomSpecularScale());

    this._setupBrushShaderCommon(program, clmodel, isWorld);
    LightStyles.lightstyle_texture_a.bind(program.tLightStyleA!);
    LightStyles.lightstyle_texture_b.bind(program.tLightStyleB!);
  }

  /** @private */
  _setupBrushShaderCommon(program: GLProgramInfo, clmodel: BrushModel, isWorld: boolean): void {
    if ((rendererCvars.fullbright.value !== 0) || (clmodel.lightdata === null && clmodel.lightdata_rgb === null)) {
      DefaultTextures.fullbright_texture.bind(program.tLightmap!);
    } else {
      Lightmaps.lightmap_texture.bind(program.tLightmap!);
    }

    // a reflection probe is baked without dynamic lights, see EnvProbeBaker.baking, and none reach a model on the screen
    if (rendererCvars.flashblend.value === 0 && (isWorld || clmodel.submodel) && !EnvProbeBaker.baking && !ModelPreview.drawing) {
      Lightmaps.dlightmap_rgba_texture.bind(program.tDlight!);
    } else {
      DefaultTextures.null_texture.bind(program.tDlight!);
    }

    const topDownShadow = ShadowMap.getActiveTopDownTexture();
    if (program.tShadowMap !== undefined && topDownShadow) {
      topDownShadow.bind(program.tShadowMap);
    }
    const topDownBlockers = ShadowMap.getActiveTopDownBlockerTexture();
    if (program.tShadowBlockerMap !== undefined && topDownBlockers) {
      topDownBlockers.bind(program.tShadowBlockerMap);
    }
    const pointShadows = ShadowMap.getActivePointTextures();

    if (program.tPointShadowMap0 !== undefined && pointShadows[0]) {
      pointShadows[0].bind(program.tPointShadowMap0);
    }
    if (program.tPointShadowMap1 !== undefined && pointShadows[1]) {
      pointShadows[1].bind(program.tPointShadowMap1);
    }
    if (program.tPointShadowMap2 !== undefined && pointShadows[2]) {
      pointShadows[2].bind(program.tPointShadowMap2);
    }
  }

  /** @private */
  _renderOpaqueSurfaces(clmodel: BrushModel, e: ClientEdict, viewMatrix: number[]): void {
    const program = GL.UseProgram('brush')!;
    this._applyEntityLighting(program, clmodel, e);
    this.#beginBrushProgram(program, clmodel, e.lerp.origin, viewMatrix, getEntityBloomEmissiveScale(e.effects), false);
    gl.uniform1f(program.uAlpha!, 1.0);
    const hasDeluxemap = this._setDeluxemapUniform(program, clmodel);

    if (!clmodel.chains || clmodel.chains.length === 0) {
      return;
    }

    BrushModelRenderer.#bindEntityChainPlane(program, clmodel, null, e);

    for (let i = 0; i < clmodel.chains.length; i++) {
      const chain = clmodel.chains[i];
      const material = clmodel.textures[chain[0]] as BaseMaterial;

      if ((material.flags & (MaterialFlags.MF_TURBULENT | MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_SKIP)) !== 0) {
        continue;
      }

      RenderStats.c_brush_verts += chain[2];
      RenderStats.c_brush_tris += chain[2] / 3;

      BrushModelRenderer.#bindEntityChainPlane(program, clmodel, chain, e);
      MaterialBinder.Emit(material, e);
      MaterialBinder.Bind(material, program, hasDeluxemap);

      gl.drawArrays(gl.TRIANGLES, chain[1], chain[2]);
      RenderStats.c_brush_draws++;
    }

    // the last chain's plane may have left its picture bound
    PlanarReflections.unbind(program);
  }

  /**
   * Gives the draw of a brush entity's chain what it reflects, when that differs from what is bound: for a chain on a
   * plane, the probes of the leafs the plane's faces lie in (so a pane whose plane has no picture this frame falls back
   * to them, wherever the entity's middle is) and, where its material reflects one ({@link BrushModelRenderer.#reflectsPicture}),
   * the picture of the plane moved with the entity; for the rest, no picture and the probes of the entity's middle
   * (`EnvProbes.leafOfBrushEntity`).
   * @param chain The chain, `null` to start a run of draws: binds what a chain on no plane takes, whatever was bound.
   */
  static #bindEntityChainPlane(program: GLProgramInfo, clmodel: BrushModel, chain: number[] | null, entity: ClientEdict): void {
    const worldmodel = clientRuntimeState.worldmodel;
    const onPlane = chain !== null && chain.length > 3 && worldmodel !== null;
    const plane = onPlane ? chain[3] : -1;
    const picture = onPlane && BrushModelRenderer.#reflectsPicture(clmodel.textures[chain[0]] as BaseMaterial);
    const bound = BrushModelRenderer.#chainBinding;

    if (chain !== null && plane === bound.plane && picture === bound.picture) {
      return;
    }

    bound.plane = plane;
    bound.picture = picture;

    if (!onPlane) {
      PlanarReflections.bind(program, null);
      EnvProbes.bindLeaf(program, EnvProbes.leafOfBrushEntity(clmodel, entity));
      return;
    }

    const placed = BrushModelRenderer.#reachOf(worldmodel, clmodel, entity).planes[chain[3]];

    PlanarReflections.bind(program, picture ? placed.plane : null);
    EnvProbes.bind(program, placed.probes, placed.fallback);
  }

  /**
   * A plane of a brush entity's model where the entity puts it: turned by its rotation and moved by its origin, as the
   * brush vertex stage moves the vertices (`uAngles * position + uOrigin`).
   * @param plane The plane in the model's space.
   * @param origin The entity's origin.
   * @param rotation Its rotation, the 3 × 3 matrix the vertex stage takes (`ClientEdict.lerp.rotationMatrix`).
   * @param out Receives the plane in world space; its type and sign bits are not set.
   */
  static EntityPlane(plane: Plane, origin: ArrayLike<number>, rotation: ArrayLike<number>, out: Plane): void {
    const [x, y, z] = plane.normal;
    const normal = out.normal;

    normal[0] = rotation[0] * x + rotation[3] * y + rotation[6] * z;
    normal[1] = rotation[1] * x + rotation[4] * y + rotation[7] * z;
    normal[2] = rotation[2] * x + rotation[5] * y + rotation[8] * z;
    out.dist = plane.dist + normal[0] * origin[0] + normal[1] * origin[1] + normal[2] * origin[2];
  }

  /**
   * Draws the translucent surfaces of a brush entity that are not liquids: the entity's own, or the glass of one of
   * its planes, which the transparent pass draws as an item of its own ({@link EntityGlassPlane}).
   * @param refractive True to draw with `brush-refract` (glass that refracts in this pass), false with `brush`; only the
   * glass of a plane refracts, the entity's own surfaces pass false.
   * @param plane -1 for the entity's own surfaces, those that are not glass on a plane; else the index of a plane in the
   * model's `chainPlanes`, whose glass is drawn, all of it with `refractive`'s program.
   */
  _renderTransparentSurfaces(clmodel: BrushModel, e: ClientEdict, viewMatrix: number[], refractive: boolean, plane: number): void {
    const program = GL.UseProgram(refractive ? 'brush-refract' : 'brush')!;
    this._applyEntityLighting(program, clmodel, e);
    this.#beginBrushProgram(program, clmodel, e.lerp.origin, viewMatrix, getEntityBloomEmissiveScale(e.effects), false);
    gl.uniform1f(program.uAlpha!, e.alpha);
    const hasDeluxemap = this._setDeluxemapUniform(program, clmodel);

    if (refractive) {
      this.#bindRefractionInputs(program);
    }

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    if (!clmodel.chains || clmodel.chains.length === 0) {
      this._unbindSceneInputs(program);
      gl.disable(gl.BLEND);
      return;
    }

    BrushModelRenderer.#bindEntityChainPlane(program, clmodel, null, e);

    for (let i = 0; i < clmodel.chains.length; i++) {
      const chain = clmodel.chains[i];
      const material = clmodel.textures[chain[0]] as BaseMaterial;

      if (material.flags & MaterialFlags.MF_SKIP) {
        continue;
      }

      // glass on a plane is drawn by the item of its plane, the entity's own item draws the rest
      const planeGlass = BrushModelRenderer.#isPlaneGlass(clmodel, chain, e);

      if (plane < 0 && planeGlass) {
        continue;
      }

      if (plane >= 0 && (!planeGlass || chain[3] !== plane)) {
        continue;
      }

      // liquids index the turbulent vertex array, render() draws them with their own program
      if ((material.flags & MaterialFlags.MF_TURBULENT) !== 0) {
        continue;
      }

      if (e.alpha === 1.0 && !(material.flags & MaterialFlags.MF_TRANSPARENT)) {
        continue;
      }

      RenderStats.c_brush_verts += chain[2];
      RenderStats.c_brush_tris += chain[2] / 3;

      BrushModelRenderer.#bindEntityChainPlane(program, clmodel, chain, e);
      MaterialBinder.Emit(material, e);
      this.#setGlassDrawUniforms(program, material, e.alpha);
      MaterialBinder.Bind(material, program, hasDeluxemap);
      BrushModelRenderer.#bindGlassNormal(material, program);

      gl.drawArrays(gl.TRIANGLES, chain[1], chain[2]);
      RenderStats.c_brush_draws++;
    }

    this._unbindSceneInputs(program);
    gl.disable(gl.BLEND);
  }

  /** @private */
  _renderTurbulentSurfaces(clmodel: BrushModel, e: ClientEdict, viewMatrix: number[]): void {
    const program = GL.UseProgram('turbulent')!;
    this.#beginBrushProgram(program, clmodel, e.lerp.origin, viewMatrix, getEntityBloomEmissiveScale(e.effects), false);
    gl.uniform1f(program.uTime!, Host.realtime % (Math.PI * 2.0));
    this._bindTurbulentSceneInputs(program);

    if (!clmodel.chains || clmodel.chains.length === 0) {
      this._unbindSceneInputs(program);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      return;
    }

    BrushModelRenderer.#bindEntityChainPlane(program, clmodel, null, e);

    for (let i = 0; i < clmodel.chains.length; i++) {
      const chain = clmodel.chains[i];
      const material = clmodel.textures[chain[0]] as BaseMaterial;

      if (material.flags & MaterialFlags.MF_SKIP) {
        continue;
      }

      if (!(material.flags & MaterialFlags.MF_TURBULENT)) {
        continue;
      }

      MaterialBinder.Emit(material, e);
      const alpha = this._getTurbulentMaterialAlpha(material, e);
      BrushModelRenderer.#bindEntityChainPlane(program, clmodel, chain, e);
      this._setTurbulentSurfaceState(alpha);
      this._setTurbulentDrawUniforms(program, material, alpha);
      MaterialBinder.Bind(material, program);

      RenderStats.c_brush_verts += chain[2];
      RenderStats.c_brush_tris += chain[2] / 3;
      gl.drawArrays(gl.TRIANGLES, chain[1], chain[2]);
      RenderStats.c_brush_draws++;
    }

    this._unbindSceneInputs(program);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  /** @private */
  _applyEntityLighting(program: GLProgramInfo, clmodel: BrushModel, entity: ClientEdict): void {
    const lightingState = BrushModelRenderer.resolveEntityLightingState(
      clmodel,
      entity,
      // eslint-disable-next-line @typescript-eslint/unbound-method
      EntityLighting.CalculateLightValues,
      clientRuntimeState.worldmodel as BrushModel | null,
    );

    gl.uniform3fv(program.uAmbientLight!, lightingState.ambientlight);
    gl.uniform3fv(program.uShadeLight!, lightingState.shadelight);
    gl.uniform4f(
      program.uLightVec!,
      lightingState.lightPosition[0],
      lightingState.lightPosition[1],
      lightingState.lightPosition[2],
      0.0,
    );
    gl.uniform3fv(program.uDynamicShadeLight!, lightingState.dynamicShadeLight);
    gl.uniform3fv(program.uDynamicLightVec!, lightingState.dynamicLightPosition);
  }

  /**
   * Tells a program of the brush family whether the lightmap array it reads has a deluxemap for the model.
   * @private
   * @returns Whether `clmodel` carries deluxemap data, so callers can pass it
   * on to {@link MaterialBinder.Bind} and enable per-pixel dot lighting for
   * plain (non-PBR) surfaces too.
   */
  _setDeluxemapUniform(program: GLProgramInfo, clmodel: BrushModel): boolean {
    const hasDeluxemap = BrushModelRenderer.usesDeluxemap(clmodel, clientRuntimeState.worldmodel as BrushModel | null);

    gl.uniform1i(program.uHaveDeluxemap!, hasDeluxemap ? 1 : 0);

    return hasDeluxemap;
  }

  /**
   * Create a VAO for brush geometry at the given byte offset in the VBO.
   * @private
   * @returns The created vertex array object.
   */
  _createBrushVAO(vbo: WebGLBuffer, offset: number): WebGLVertexArrayObject {
    return GL.CreateVAO(vbo, [
      { location: 0, components: 3, type: gl.FLOAT, normalized: false, stride: BRUSH_VERTEX_STRIDE, offset },
      { location: 1, components: 4, type: gl.FLOAT, normalized: false, stride: BRUSH_VERTEX_STRIDE, offset: offset + 12 },
      { location: 2, components: 4, type: gl.FLOAT, normalized: false, stride: BRUSH_VERTEX_STRIDE, offset: offset + 28 },
      { location: 3, components: 3, type: gl.FLOAT, normalized: false, stride: BRUSH_VERTEX_STRIDE, offset: offset + 44 },
      { location: 4, components: 3, type: gl.FLOAT, normalized: false, stride: BRUSH_VERTEX_STRIDE, offset: offset + 56 },
      { location: 5, components: 3, type: gl.FLOAT, normalized: false, stride: BRUSH_VERTEX_STRIDE, offset: offset + 68 },
    ]);
  }

  // ─── Fog light probes ─────────────────────────────────────────────

  /**
   * Get or create the 1×1×1 white fallback fog light probe texture.
   * @private
   * @returns A white 3-D texture used when no probe data is available.
   */
  _getFogLightProbeWhite(): GLVolumeTexture {
    if (this.#fogLightProbeWhite) {
      return this.#fogLightProbeWhite;
    }

    this.#fogLightProbeWhite = new GLVolumeTexture();
    this.#fogLightProbeWhite.bind(0);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    return this.#fogLightProbeWhite;
  }

  /** @private */
  _sampleFogLightProbe(fogVolume: FogVolumeInfo, data: Uint8Array, resX: number, resY: number, resZ: number): void {
    const sizeX = fogVolume.maxs[0] - fogVolume.mins[0];
    const sizeY = fogVolume.maxs[1] - fogVolume.mins[1];
    const sizeZ = fogVolume.maxs[2] - fogVolume.mins[2];
    const sliceSize = resX * resY;

    for (let iz = 0; iz < resZ; iz++) {
      for (let iy = 0; iy < resY; iy++) {
        for (let ix = 0; ix < resX; ix++) {
          const u = (ix + 0.5) / resX;
          const v = (iy + 0.5) / resY;
          const w = (iz + 0.5) / resZ;
          const worldPos = new Vector(
            fogVolume.mins[0] + u * sizeX,
            fogVolume.mins[1] + v * sizeY,
            fogVolume.mins[2] + w * sizeZ,
          );

          const [color] = LightSampler.LightPoint(worldPos);

          const idx = (iz * sliceSize + iy * resX + ix) * 4;
          const maxComp = Math.max(color[0], color[1], color[2]);

          if (maxComp > 1.0) {
            data[idx] = Math.min(255, Math.round((color[0] / maxComp) * 255));
            data[idx + 1] = Math.min(255, Math.round((color[1] / maxComp) * 255));
            data[idx + 2] = Math.min(255, Math.round((color[2] / maxComp) * 255));
          } else {
            data[idx] = 255;
            data[idx + 1] = 255;
            data[idx + 2] = 255;
          }
          data[idx + 3] = 255;
        }
      }
    }
  }

  /**
   * Build or refresh the 3-D light probe texture for a fog volume.
   * @private
   * @returns The created or updated probe data stored in the fog light probe map.
   */
  _createOrUpdateFogLightProbe(fogVolume: FogVolumeInfo): FogLightProbeData {
    const existing = this.#fogLightProbes.get(fogVolume);

    if (existing) {
      this._sampleFogLightProbe(fogVolume, existing.data, existing.resX, existing.resY, existing.resZ);
      existing.texture.bind(0);
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, existing.resX, existing.resY, existing.resZ, gl.RGBA, gl.UNSIGNED_BYTE, existing.data);
      return existing;
    }

    const res = BrushModelRenderer.FOG_LIGHT_PROBE_RES;
    const resX = res;
    const resY = res;
    const resZ = res;
    const data = new Uint8Array(resX * resY * resZ * 4);

    this._sampleFogLightProbe(fogVolume, data, resX, resY, resZ);

    const texture = new GLVolumeTexture();
    texture.bind(0);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, resX, resY, resZ, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);

    const probe: FogLightProbeData = { texture, resX, resY, resZ, data };
    this.#fogLightProbes.set(fogVolume, probe);
    return probe;
  }

  /**
   * Get the current fog light probe for a volume, rebuilding it when stale.
   * @private
   * @returns The probe data, or null when world lighting is unavailable.
   */
  _getFogLightProbe(fogVolume: FogVolumeInfo): FogLightProbeData | null {
    const worldmodel = clientRuntimeState.worldmodel as BrushModel | null;
    if (!worldmodel || (worldmodel.lightdata === null && worldmodel.lightdata_rgb === null)) {
      return null;
    }

    const styleFrame = Math.floor(clientRuntimeState.time * 10.0);
    const needsUpdate = styleFrame !== this.#fogProbeStyleFrame;

    if (needsUpdate) {
      this.#fogProbeStyleFrame = styleFrame;
    }

    if (!this.#fogLightProbes.has(fogVolume) || needsUpdate) {
      return this._createOrUpdateFogLightProbe(fogVolume);
    }

    return this.#fogLightProbes.get(fogVolume) ?? null;
  }

  /** @private */
  _freeFogLightProbes(): void {
    if (gl) {
      for (const { texture } of this.#fogLightProbes.values()) {
        texture.free();
      }
    }
    this.#fogLightProbes.clear();
  }

  /**
   * Collect active dynamic lights that overlap a fog volume's AABB.
   * @returns Up to MAX_FOG_DLIGHTS lights sorted by contribution (closest first).
   * @private
   */
  _collectFogDlights(fogVolume: FogVolumeInfo): FogDlightEntry[] {
    const results: FogDlightEntry[] = [];
    const dlights = clientRuntimeState.clientEntities.dlights;

    for (let i = 0; i < Def.limits.dlights; i++) {
      const dl = dlights[i];

      if (dl.isFree()) {
        continue;
      }

      const cx = Math.max(fogVolume.mins[0], Math.min(dl.origin[0], fogVolume.maxs[0]));
      const cy = Math.max(fogVolume.mins[1], Math.min(dl.origin[1], fogVolume.maxs[1]));
      const cz = Math.max(fogVolume.mins[2], Math.min(dl.origin[2], fogVolume.maxs[2]));
      const dx = dl.origin[0] - cx;
      const dy = dl.origin[1] - cy;
      const dz = dl.origin[2] - cz;
      const distSq = dx * dx + dy * dy + dz * dz;

      if (distSq < dl.radius * dl.radius) {
        results.push({
          origin: dl.origin,
          radius: dl.radius,
          color: dl.color,
          distSq,
        });
      }
    }

    results.sort((a, b) => a.distSq - b.distSq);
    return results.slice(0, BrushModelRenderer.MAX_FOG_DLIGHTS);
  }

  /** @private */
  _uploadFogDlights(fogVolume: FogVolumeInfo): void {
    const program = this._fogVolumeProgram!;
    const dlights = this._collectFogDlights(fogVolume);

    gl.uniform1i(program.uDlightCount!, dlights.length);

    for (let i = 0; i < dlights.length; i++) {
      const dl = dlights[i];
      gl.uniform4f(
        program[`uDlightPos[${i}]`] as WebGLUniformLocation,
        dl.origin[0], dl.origin[1], dl.origin[2], dl.radius,
      );
      gl.uniform4f(
        program[`uDlightColor[${i}]`] as WebGLUniformLocation,
        dl.color[0], dl.color[1], dl.color[2], 0.0,
      );
    }
  }

  /**
   * Get or create the shared unit cube VBO used for world-level fog volumes.
   * @private
   * @returns The shared unit cube VBO for fog volume rendering.
   */
  _getFogCubeVBO(): WebGLBuffer {
    if (this.#fogCubeVBO) {
      return this.#fogCubeVBO;
    }

    // Unit cube [0,1]^3 — 12 triangles, 36 vertices, CW winding from outside
    const verts = new Float32Array([
      // Front face (z=1)
      0, 0, 1, 1, 1, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 1, 1, 1,
      // Back face (z=0)
      1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
      // Top face (y=1)
      0, 1, 0, 1, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 1,
      // Bottom face (y=0)
      0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 1, 0, 0,
      // Right face (x=1)
      1, 0, 1, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 1, 1, 1, 1, 0,
      // Left face (x=0)
      0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1,
    ]);

    this.#fogCubeVBO = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#fogCubeVBO);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

    this.#fogCubeVAO = GL.CreateVAO(this.#fogCubeVBO, [
      { location: ATTRIB_LOCATIONS.aPosition, components: 3, type: gl.FLOAT, normalized: false, stride: 12, offset: 0 },
    ]);

    return this.#fogCubeVBO;
  }

  // ─── Display list builders ────────────────────────────────────────

  /**
   * Build display lists for regular brush entities (doors, platforms, etc).
   * @private
   */
  _buildBrushModelDisplayLists(m: BrushModel): void {
    const cmds: number[] = [];
    const styles = [0.0, 0.0, 0.0, 0.0];
    const turbulentFallbackCache = new Map<string, number[]>();
    const turbulentFallbackAvgMap = this._buildTurbulentFallbackLightMap(m, turbulentFallbackCache);
    const precomputedVertices = new Set<number>();
    const facingPlanes = new Map<Plane, Plane[]>();
    const planeIndices = new Map<Plane, number>();
    let verts = 0;
    let cutoff = 0;
    m.chains.length = 0;
    m.chainPlanes.length = 0;
    m.chainPlaneBounds.length = 0;

    // Build opaque surfaces (non-sky, non-turbulent). A material with the mirrorDistort key gets a chain per plane, so a draw
    // binds the picture of its plane (PlanarReflections), and so does one that refracts: its glass is drawn per plane in
    // the transparent pass, back to front, so a pane behind another is in the copy of the scene the nearer one refracts.
    for (let i = 0; i < m.textures.length; i++) {
      const texture = m.textures[i] as BaseMaterial;
      if ((texture.flags & (MaterialFlags.MF_SKY | MaterialFlags.MF_TURBULENT | MaterialFlags.MF_SKIP)) !== 0) {
        continue;
      }
      const faces = BrushModelRenderer.#facesOfTexture(m, i);
      const perPlane = texture.mirrorDistort !== null || BrushModelRenderer.#isRefractingMaterial(texture);
      for (const group of BrushModelRenderer.#groupFacesByPlane(faces, perPlane ? facingPlanes : null)) {
        const chain = [i, verts, 0];
        for (const surf of group.faces) {
          chain[2] += BrushModelRenderer.#pushOpaqueVertices(cmds, surf, styles, precomputedVertices);
        }
        this.#addChain(m, chain, group, planeIndices);
        verts += chain[2];
      }
    }
    cutoff = cmds.length;
    m.waterchain = verts * 80;
    verts = 0;

    // Build turbulent surfaces (water, lava, slime), a chain per plane: a liquid may reflect a picture of its plane
    for (let i = 0; i < m.textures.length; i++) {
      const texture = m.textures[i] as BaseMaterial;
      if (!(texture.flags & MaterialFlags.MF_TURBULENT)) {
        continue;
      }
      for (const group of BrushModelRenderer.#groupFacesByPlane(BrushModelRenderer.#facesOfTexture(m, i), facingPlanes)) {
        const chain = [i, verts, 0];
        for (const surf of group.faces) {
          chain[2] += this.#pushTurbulentVertices(cmds, m, surf, styles, turbulentFallbackAvgMap);
        }
        this.#addChain(m, chain, group, planeIndices);
        verts += chain[2];
      }
    }

    Mesh.CalculateTangentBitangents(cmds, cutoff, precomputedVertices);

    m.cmds = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, m.cmds as WebGLBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(cmds), gl.STATIC_DRAW);

    m.opaqueVAO = this._createBrushVAO(m.cmds as WebGLBuffer, 0);
    m.turbulentVAO = this._createBrushVAO(m.cmds as WebGLBuffer, m.waterchain);
  }

  /**
   * Expand arbitrary bounds to contain all vertices of a surface.
   * @private
   */
  _expandBounds(mins: Vector, maxs: Vector, verts: number[][]): void {
    for (let v = 0; v < verts.length; v++) {
      const vert = verts[v];
      if (vert[0] < mins[0]) {
        mins[0] = vert[0];
      }
      if (vert[1] < mins[1]) {
        mins[1] = vert[1];
      }
      if (vert[2] < mins[2]) {
        mins[2] = vert[2];
      }
      if (vert[0] > maxs[0]) {
        maxs[0] = vert[0];
      }
      if (vert[1] > maxs[1]) {
        maxs[1] = vert[1];
      }
      if (vert[2] > maxs[2]) {
        maxs[2] = vert[2];
      }
    }
  }

  /**
   * Puts the bounds of a leaf, as the display lists grew them, into the scratch vectors the loops cull and measure with.
   */
  static #loadLeafBounds(state: WorldRenderState, leaf: number): void {
    const bounds = state.leafBounds;
    const base = leaf * 6;

    BrushModelRenderer.#leafMins.setTo(bounds[base], bounds[base + 1], bounds[base + 2]);
    BrushModelRenderer.#leafMaxs.setTo(bounds[base + 3], bounds[base + 4], bounds[base + 5]);
  }

  /**
   * Expand a leaf's bounding box to contain all vertices of a surface.
   * @private
   */
  _expandLeafBoundsForSurface(state: WorldRenderState, leaf: number, verts: number[][]): void {
    const bounds = state.leafBounds;
    const base = leaf * 6;

    for (const vert of verts) {
      for (let axis = 0; axis < 3; axis++) {
        bounds[base + axis] = Math.min(bounds[base + axis], vert[axis]);
        bounds[base + 3 + axis] = Math.max(bounds[base + 3 + axis], vert[axis]);
      }
    }
  }

  /**
   * Build display lists for the world model using the leafs structure.
   * @private
   */
  _buildWorldModelDisplayLists(m: BrushModel): void {
    if (m.cmds !== null) {
      return;
    }

    const state = WorldRenderState.of(m);
    const leafs = m.leafTable;

    state.reset();
    m._resetScopedFaces();

    const cmds: number[] = [];
    const styles = [0.0, 0.0, 0.0, 0.0];
    const turbulentFallbackCache = new Map<string, number[]>();
    const turbulentFallbackAvgMap = this._buildTurbulentFallbackLightMap(m, turbulentFallbackCache);
    const precomputedVertices = new Set<number>();
    let verts = 0;
    let cutoff = 0;

    // The planes of mirrors, glass with the mirrorDistort key and liquids: one object per side of a BSP plane, shared by all
    // of them, so the batches and chains on one plane name the same object
    const facingPlanes = new Map<Plane, Plane[]>();
    const planeIndices = new Map<Plane, number>();
    m.chainPlanes.length = 0;
    m.chainPlaneBounds.length = 0;

    // Build opaque surfaces (non-sky, non-turbulent, non-translucent) organized by leaf. A material with the mirrorDistort key
    // (a mirror) gets a chain per plane, so a draw binds the picture of its plane (PlanarReflections), and a batch with
    // its bounds in mirrorBatches, for the planes in view to be found.
    for (let i = 0; i < m.textures.length; i++) {
      const texture = m.textures[i] as BaseMaterial;
      if (texture.flags & (MaterialFlags.MF_SKY | MaterialFlags.MF_TURBULENT | MaterialFlags.MF_TRANSPARENT)) {
        continue;
      }
      const planes = texture.mirrorDistort !== null ? facingPlanes : null;
      for (let j = 0; j < leafs.count; j++) {
        const faces: Face[] = [];
        for (let k = 0; k < leafs.numMarkSurfaces[j]; k++) {
          const surf = m.faces[m.marksurfaces[leafs.firstMarkSurfaces[j] + k]];
          if (surf.texture === i) {
            faces.push(surf);
          }
        }
        for (const group of BrushModelRenderer.#groupFacesByPlane(faces, planes)) {
          const chain = [i, verts, 0];
          const chainMins = new Vector(Infinity, Infinity, Infinity);
          const chainMaxs = new Vector(-Infinity, -Infinity, -Infinity);
          for (const surf of group.faces) {
            console.assert(surf.verts !== null && Array.isArray(surf.verts));
            this._expandLeafBoundsForSurface(state, j, surf.verts!);
            this._expandBounds(chainMins, chainMaxs, surf.verts!);
            chain[2] += BrushModelRenderer.#pushOpaqueVertices(cmds, surf, styles, precomputedVertices);
          }
          if (chain[2] === 0) {
            continue;
          }
          if (group.plane !== null) {
            chain.push(BrushModelRenderer.#chainPlaneIndex(m, group.plane, planeIndices, chainMins, chainMaxs));
            state.mirrorBatches[j].push({ texture: i, firstVertex: chain[1], vertexCount: chain[2], mins: chainMins, maxs: chainMaxs, plane: group.plane, leafs: [j] });
          }
          state.cmds[j].push(chain);
          state.skychains[j]++;
          state.waterchains[j]++;
          verts += chain[2];
        }
      }
    }

    BrushModelRenderer.#listReflectingLeafs(m, state);

    // Build translucent surfaces (fences, glass): packed once and shared by the leafs that list them, for the reason
    // the liquids below are, and kept out of the per-leaf chains the opaque and shadow passes walk.
    const translucentFaceLeafs = BrushModelRenderer.#collectFaceLeafs(m, MaterialFlags.MF_TRANSPARENT, MaterialFlags.MF_SKY | MaterialFlags.MF_TURBULENT);
    for (let i = 0; i < m.textures.length; i++) {
      const texture = m.textures[i] as BaseMaterial;
      if ((texture.flags & MaterialFlags.MF_TRANSPARENT) === 0 || (texture.flags & (MaterialFlags.MF_SKY | MaterialFlags.MF_TURBULENT)) !== 0) {
        continue;
      }
      // glass with the mirrorDistort key in batches of one plane, for the picture of its plane
      for (const group of BrushModelRenderer.#groupFacesByLeafs(m, i, translucentFaceLeafs, texture.mirrorDistort !== null ? facingPlanes : null)) {
        const firstVertex = verts;
        const batchMins = new Vector(Infinity, Infinity, Infinity);
        const batchMaxs = new Vector(-Infinity, -Infinity, -Infinity);
        for (const faceIndex of group.faces) {
          const surf = m.faces[faceIndex];
          console.assert(surf.verts !== null && Array.isArray(surf.verts));
          for (const leaf of group.leafs) {
            this._expandLeafBoundsForSurface(state, leaf, surf.verts!);
          }
          this._expandBounds(batchMins, batchMaxs, surf.verts!);
          verts += BrushModelRenderer.#pushOpaqueVertices(cmds, surf, styles, precomputedVertices);
        }
        if (verts !== firstVertex) {
          const batch: WorldSurfaceBatch = { texture: i, firstVertex, vertexCount: verts - firstVertex, mins: batchMins, maxs: batchMaxs, plane: group.plane, leafs: group.leafs };
          for (const leaf of group.leafs) {
            state.transparentBatches[leaf].push(batch);
          }
        }
      }
    }

    cutoff = cmds.length;
    m.skychain = verts * 80;
    verts = 0;

    // Build sky surfaces
    for (let i = 0; i < m.textures.length; i++) {
      const texture = m.textures[i] as BaseMaterial;
      if (!(texture.flags & MaterialFlags.MF_SKY)) {
        continue;
      }
      for (let j = 0; j < leafs.count; j++) {
        const chain = [verts, 0];
        for (let k = 0; k < leafs.numMarkSurfaces[j]; k++) {
          const surf = m.faces[m.marksurfaces[leafs.firstMarkSurfaces[j] + k]];
          if (surf.texture !== i) {
            continue;
          }
          console.assert(surf.verts !== null && Array.isArray(surf.verts));
          this._expandLeafBoundsForSurface(state, j, surf.verts!);
          chain[1] += surf.verts!.length;
          for (let l = 0; l < surf.verts!.length; l++) {
            const vert = surf.verts![l];
            cmds.push(vert[0], vert[1], vert[2]);
          }
        }
        if (chain[1] !== 0) {
          state.cmds[j].push(chain);
          state.waterchains[j]++;
          verts += chain[1];
        }
      }
    }
    m.waterchain = m.skychain + verts * 12;
    verts = 0;

    // Build turbulent surfaces (water, lava, slime). Quake lists a face in every leaf it borders, and a blended liquid
    // drawn once per listing leaf is blended over itself. So a face is packed once, in a batch with the faces of its
    // texture that the same leafs list, and each of those leafs refers to that batch: getWorldTurbulentChains draws it
    // once however many of them are visible. It cannot belong to one leaf only, the leaf on the other side may be the
    // only one the view sees (a map compiled without transparent water). A batch also holds the faces of one side of
    // one plane only, so a liquid can be mirrored about it (PlanarReflections): its top and its underside are two batches.
    const liquidFaceLeafs = BrushModelRenderer.#collectFaceLeafs(m, MaterialFlags.MF_TURBULENT, MaterialFlags.MF_NONE);
    for (let i = 0; i < m.textures.length; i++) {
      const texture = m.textures[i] as BaseMaterial;
      if (!(texture.flags & MaterialFlags.MF_TURBULENT)) {
        continue;
      }
      for (const batch of BrushModelRenderer.#groupFacesByLeafs(m, i, liquidFaceLeafs, facingPlanes)) {
        const chain = [i, verts, 0];
        const chainMins = new Vector(Infinity, Infinity, Infinity);
        const chainMaxs = new Vector(-Infinity, -Infinity, -Infinity);
        for (const faceIndex of batch.faces) {
          const surf = m.faces[faceIndex];
          console.assert(surf.verts !== null && Array.isArray(surf.verts));
          for (const leaf of batch.leafs) {
            this._expandLeafBoundsForSurface(state, leaf, surf.verts!);
          }
          this._expandBounds(chainMins, chainMaxs, surf.verts!);
          chain[2] += this.#pushTurbulentVertices(cmds, m, surf, styles, turbulentFallbackAvgMap);
        }
        if (chain[2] !== 0) {
          const info: WorldSurfaceBatch = {
            texture: i,
            firstVertex: chain[1],
            vertexCount: chain[2],
            mins: chainMins,
            maxs: chainMaxs,
            plane: batch.plane,
            leafs: batch.leafs,
          };
          for (const leaf of batch.leafs) {
            state.cmds[leaf].push(chain);
            state.turbulentChains[leaf].push(info);
          }
          verts += chain[2];
        }
      }
    }

    Mesh.CalculateTangentBitangents(cmds, cutoff, precomputedVertices);

    m.cmds = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, m.cmds as WebGLBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(cmds), gl.STATIC_DRAW);

    m.opaqueVAO = this._createBrushVAO(m.cmds as WebGLBuffer, 0);
    m.turbulentVAO = this._createBrushVAO(m.cmds as WebGLBuffer, m.waterchain);
  }

  /**
   * Fills {@link WorldRenderState.reflectingLeafs} from the opaque draw chains, which have to be there already.
   * @param model The map.
   * @param state Its render state.
   */
  static #listReflectingLeafs(model: BrushModel, state: WorldRenderState): void {
    const reflects = (chain: number[]): boolean => {
      const material = model.textures[chain[0]] as BaseMaterial;

      return (material.flags & MaterialFlags.MF_SKIP) === 0 && BrushModelRenderer.#reflectsSurroundings(material);
    };

    for (let leaf = 0; leaf < state.cmds.length; leaf++) {
      if (state.cmds[leaf].some(reflects)) {
        state.reflectingLeafs.push(leaf);
      }
    }
  }

  /**
   * Which leafs list each face of the world whose material has a flag.
   * @param flag The flag the material must have.
   * @param exclude Flags the material must not have.
   * @returns The leafs of every such face, by face index, in leaf order and without repeats.
   */
  static #collectFaceLeafs(model: BrushModel, flag: MaterialFlags, exclude: MaterialFlags): Map<number, number[]> {
    const leafs = model.leafTable;
    const faceLeafs = new Map<number, number[]>();

    for (let leaf = 0; leaf < leafs.count; leaf++) {
      for (let k = 0; k < leafs.numMarkSurfaces[leaf]; k++) {
        const faceIndex = model.marksurfaces[leafs.firstMarkSurfaces[leaf] + k];
        const texture = model.textures[model.faces[faceIndex].texture] as BaseMaterial;

        if ((texture.flags & flag) === 0 || (texture.flags & exclude) !== 0) {
          continue;
        }

        const listing = faceLeafs.get(faceIndex);

        if (listing === undefined) {
          faceLeafs.set(faceIndex, [leaf]);
        } else if (listing[listing.length - 1] !== leaf) {
          listing.push(leaf);
        }
      }
    }

    return faceLeafs;
  }

  /**
   * Writes the vertices of an opaque-layout surface (position, texture and lightmap coordinates, lightstyles, normal,
   * tangent and bitangent when the BSP has them).
   * @returns The number of vertices written.
   */
  static #pushOpaqueVertices(cmds: number[], surf: Face, styles: number[], precomputedVertices: Set<number>): number {
    styles[0] = styles[1] = styles[2] = styles[3] = 0.0;
    for (let l = 0; l < surf.styles.length; l++) {
      styles[l] = surf.styles[l] * 0.015625 + 0.0078125;
    }
    for (let l = 0; l < surf.verts!.length; l++) {
      const vert = surf.verts![l];
      const vertexIndex = cmds.length / Mesh.VERTEX_STRIDE;
      cmds.push(vert[0], vert[1], vert[2]);
      cmds.push(vert[3], vert[4], vert[5], vert[6]);
      cmds.push(styles[0], styles[1], styles[2], styles[3]);
      if (vert.length > 9) {
        cmds.push(vert[7], vert[8], vert[9]);
      } else {
        cmds.push(surf.normal[0], surf.normal[1], surf.normal[2]);
      }
      if (vert.length > 15) {
        cmds.push(vert[10], vert[11], vert[12], vert[13], vert[14], vert[15]);
        precomputedVertices.add(vertexIndex);
      } else {
        cmds.push(0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
      }
    }

    return surf.verts!.length;
  }

  /**
   * Writes the vertices of a liquid surface: position, texture and dlight coordinates, lightstyles, the light of the
   * surface around it when it has no lightmap of its own, the dlight coordinates and the lightmap flag in the tangent
   * slot and the face normal, for its reflection, in the bitangent slot.
   * @param fallbackLight The averaged light by quantized position, from `_buildTurbulentFallbackLightMap`.
   * @returns The number of vertices written.
   */
  #pushTurbulentVertices(cmds: number[], model: BrushModel, surf: Face, styles: number[], fallbackLight: Map<string, number[]>): number {
    styles[0] = styles[1] = styles[2] = styles[3] = 0.0;
    for (let l = 0; l < surf.styles.length; l++) {
      styles[l] = surf.styles[l] * 0.015625 + 0.0078125;
    }
    const hasLightmap = this._surfaceHasTurbulentLightmap(model, surf);
    for (let l = 0; l < surf.verts!.length; l++) {
      const vert = surf.verts![l];
      const posKey = `${Math.round(vert[0] * TURBULENT_FALLBACK_POS_QUANT)}|${Math.round(vert[1] * TURBULENT_FALLBACK_POS_QUANT)}|${Math.round(vert[2] * TURBULENT_FALLBACK_POS_QUANT)}`;
      const light = hasLightmap ? [0.0, 0.0, 0.0] : (fallbackLight.get(posKey) ?? [0.0, 0.0, 0.0]);
      const dlightTexCoordS = vert[5];
      const dlightTexCoordT = vert[6];
      cmds.push(vert[0], vert[1], vert[2]);
      cmds.push(vert[3], vert[4], dlightTexCoordS, dlightTexCoordT);
      cmds.push(styles[0], styles[1], styles[2], styles[3]);
      cmds.push(light[0], light[1], light[2]);
      // tangent slot: dlight coordinates and the lightmap flag; bitangent slot: the face normal, for liquid reflections
      cmds.push(dlightTexCoordS, dlightTexCoordT, hasLightmap ? 1.0 : 0.0, surf.normal[0], surf.normal[1], surf.normal[2]);
    }

    return surf.verts!.length;
  }

  /**
   * The faces of a brush entity that have a texture and vertices, in face order.
   * @returns The faces.
   */
  static #facesOfTexture(model: BrushModel, textureIndex: number): Face[] {
    const faces: Face[] = [];

    for (const surf of model.iterateFaces()) {
      if (surf.texture === textureIndex && surf.verts !== null && surf.verts.length !== 0) {
        faces.push(surf);
      }
    }

    return faces;
  }

  /**
   * Splits faces by the plane they lie on, facing the way they face, when asked.
   * @param planes `null` for one group of all faces; else the planes made so far, see
   * {@link BrushModelRenderer.#facingPlane}.
   * @returns The groups, in the order their first face comes, each with its plane (`null` without planes).
   */
  static #groupFacesByPlane(faces: readonly Face[], planes: Map<Plane, Plane[]> | null): FacesOnPlane[] {
    if (planes === null) {
      return [{ plane: null, faces: [...faces] }];
    }

    const groups = new Map<Plane | null, Face[]>();

    for (const face of faces) {
      const plane = BrushModelRenderer.#facingPlane(face, planes);
      const group = groups.get(plane);

      if (group === undefined) {
        groups.set(plane, [face]);
      } else {
        group.push(face);
      }
    }

    return [...groups].map(([plane, grouped]) => ({ plane, faces: grouped }));
  }

  /**
   * Adds a chain of a brush entity that has vertices, with the index of its plane when it has one.
   * @param model The brush entity's model, whose `chains`, `chainPlanes` and `chainPlaneBounds` grow.
   * @param chain `[texture, first vertex, count]`.
   * @param group The faces of the chain, with their plane or `null`.
   * @param planeIndices The index of every plane in the model's `chainPlanes` so far.
   */
  #addChain(model: BrushModel, chain: number[], group: FacesOnPlane, planeIndices: Map<Plane, number>): void {
    if (chain[2] === 0) {
      return;
    }

    if (group.plane !== null) {
      const mins = new Vector(Infinity, Infinity, Infinity);
      const maxs = new Vector(-Infinity, -Infinity, -Infinity);

      for (const face of group.faces) {
        this._expandBounds(mins, maxs, face.verts!);
      }

      chain.push(BrushModelRenderer.#chainPlaneIndex(model, group.plane, planeIndices, mins, maxs));
    }

    model.chains.push(chain);
  }

  /**
   * The index of a plane in the model's `chainPlanes`, added there when it is new, its box in `chainPlaneBounds`
   * grown by a chain's.
   * @param planeIndices The index of every plane added so far.
   * @param mins The chain's box, low corner.
   * @param maxs The chain's box, high corner.
   * @returns The index.
   */
  static #chainPlaneIndex(model: BrushModel, plane: Plane, planeIndices: Map<Plane, number>, mins: Vector, maxs: Vector): number {
    let index = planeIndices.get(plane);

    if (index === undefined) {
      index = model.chainPlanes.length;
      model.chainPlanes.push(plane);
      model.chainPlaneBounds.push({ mins: new Vector(Infinity, Infinity, Infinity), maxs: new Vector(-Infinity, -Infinity, -Infinity) });
      planeIndices.set(plane, index);
    }

    const bounds = model.chainPlaneBounds[index];

    for (let axis = 0; axis < 3; axis++) {
      bounds.mins[axis] = Math.min(bounds.mins[axis], mins[axis]);
      bounds.maxs[axis] = Math.max(bounds.maxs[axis], maxs[axis]);
    }

    return index;
  }

  /**
   * Groups the faces of one texture by the leafs that list them, and by plane when asked: the faces of a group are
   * visible together, so they are drawn as one batch.
   * @param planes `null` to leave planes out; else the faces of a group share a plane and its side, and the map holds
   * the plane facing each side of every BSP plane met so far (front first), so groups on one plane share the object.
   * @returns The groups, in the order their first face is listed, with their plane (`null` without planes, or for a face
   * that has none).
   */
  static #groupFacesByLeafs(model: BrushModel, textureIndex: number, faceLeafs: Map<number, number[]>, planes: Map<Plane, Plane[]> | null): { leafs: number[]; faces: number[]; plane: Plane | null }[] {
    const groups = new Map<string, { leafs: number[]; faces: number[]; plane: Plane | null }>();
    const planeIds = new Map<Plane, number>();

    for (const [faceIndex, leafs] of faceLeafs) {
      const face = model.faces[faceIndex];

      if (face.texture !== textureIndex) {
        continue;
      }

      const plane = planes !== null ? BrushModelRenderer.#facingPlane(face, planes) : null;
      let planeId = -1;

      if (plane !== null) {
        planeId = planeIds.get(plane) ?? planeIds.size;
        planeIds.set(plane, planeId);
      }

      const key = `${planeId}:${leafs.join(',')}`;
      const group = groups.get(key);

      if (group === undefined) {
        groups.set(key, { leafs, faces: [faceIndex], plane });
      } else {
        group.faces.push(faceIndex);
      }
    }

    return [...groups.values()];
  }

  /**
   * The plane a face lies on, facing the way the face does: the BSP plane or its back.
   * @param planes The planes made so far, by BSP plane, see {@link BrushModelRenderer.#groupFacesByLeafs}.
   * Every BSP loader gives each face its plane.
   * @returns The plane, the same object for every face on that side of that BSP plane.
   */
  static #facingPlane(face: Face, planes: Map<Plane, Plane[]>): Plane {
    console.assert(face.plane !== null, 'face without a plane');
    const facePlane = face.plane!;
    let sides = planes.get(facePlane);

    if (sides === undefined) {
      const { normal, dist } = facePlane;

      sides = [new Plane(normal.copy(), dist), new Plane(new Vector(-normal[0], -normal[1], -normal[2]), -dist)];
      planes.set(facePlane, sides);
    }

    return sides[face.planeBack ? 1 : 0];
  }

  /** @private */
  _buildSurfaceDisplayList(model: BrushModel, face: Face): void {
    face.verts = [];
    if (face.numedges < 3) {
      return;
    }
    const texinfo = model.texinfo[face.texinfo];
    const texture = model.textures[texinfo.texture as number] as BaseMaterial;
    for (let i = 0; i < face.numedges; i++) {
      const index = model.surfedges[face.firstedge + i];
      let vec: Vector;
      if (index > 0) {
        vec = model.vertexes[model.edges[index][0]];
      } else {
        vec = model.vertexes[model.edges[-index][1]];
      }
      const vert: number[] = [vec[0], vec[1], vec[2]];
      if (!face.sky) {
        const s = vec.dot(new Vector(texinfo.vecs[0][0], texinfo.vecs[0][1], texinfo.vecs[0][2])) + texinfo.vecs[0][3];
        const t = vec.dot(new Vector(texinfo.vecs[1][0], texinfo.vecs[1][1], texinfo.vecs[1][2])) + texinfo.vecs[1][3];
        vert[3] = s / texture.width;
        vert[4] = t / texture.height;
        const lmshift = face.lmshift ?? 0;
        vert[5] = (s - face.texturemins[0] + (face.light_s << lmshift) + (1 << (lmshift - 1))) / (LIGHTMAP_BLOCK_SIZE * (1 << lmshift));
        vert[6] = (t - face.texturemins[1] + (face.light_t << lmshift) + (1 << (lmshift - 1))) / (LIGHTMAP_BLOCK_SIZE * (1 << lmshift));
      }
      // Carry precomputed BSPX FACENORMALS data (indices 7-9 normal, 10-12 tangent, 13-15
      // bitangent) so the display-list builders can use it instead of the flat face normal and
      // recomputed UV-derivative tangent/bitangent.
      if (face.vertexNormals) {
        const normal = face.vertexNormals[i];
        vert[7] = normal[0];
        vert[8] = normal[1];
        vert[9] = normal[2];
        if (face.vertexTangents && face.vertexBitangents) {
          const tangent = face.vertexTangents[i];
          const bitangent = face.vertexBitangents[i];
          vert[10] = tangent[0];
          vert[11] = tangent[1];
          vert[12] = tangent[2];
          vert[13] = bitangent[0];
          vert[14] = bitangent[1];
          vert[15] = bitangent[2];
        }
      }
      if (i >= 3) {
        face.verts.push(face.verts[0]);
        face.verts.push(face.verts[face.verts.length - 2]);
      }
      face.verts.push(vert);
    }
  }

  /**
   * Whether a surface has baked lightmap data available for turbulent sampling.
   * @private
   * @returns True when the surface carries valid lightmap data.
   */
  _surfaceHasTurbulentLightmap(model: BrushModel, face: Face): boolean {
    if (face.styles.length === 0 || face.lightofs < 0) {
      return false;
    }

    if (model.version === 38 && face.lightofs === 0) {
      return false;
    }

    return true;
  }

  /**
   * Build a cache key encoding the face and world-space sample position.
   * @private
   * @returns A string key for the turbulent fallback light cache.
   */
  _getTurbulentFallbackCacheKey(face: Face, worldPos: Vector): string {
    return [
      face.texture,
      Math.round(face.normal[0] * 1024.0),
      Math.round(face.normal[1] * 1024.0),
      Math.round(face.normal[2] * 1024.0),
      Math.round(worldPos[0] * 16.0),
      Math.round(worldPos[1] * 16.0),
      Math.round(worldPos[2] * 16.0),
    ].join('|');
  }

  /**
   * Pre-compute a position-keyed map of averaged turbulent fallback lights.
   * Vertices at the same world position are averaged across all faces sharing that position,
   * eliminating seams at BSP face boundaries caused by per-face light discontinuities.
   *
   * A per-model ambient floor is derived from the mean of every vertex that did find nearby lit
   * geometry, then applied as a per-channel minimum to every entry. This keeps vertices whose
   * probes found nothing (e.g. the middle of a large lake, where every nearby probe just re-hits
   * more lightmap-less water) from collapsing to black, while leaving already-lit vertices alone.
   * @private
   * @returns Map from quantized position key to averaged RGB fallback light.
   */
  _buildTurbulentFallbackLightMap(m: BrushModel, cache: Map<string, number[]>): Map<string, number[]> {
    const accumMap = new Map<string, {r: number; g: number; b: number; n: number}>();
    const modelAverage = {r: 0, g: 0, b: 0, n: 0};

    for (const surf of m.iterateFaces()) {
      const texture = m.textures[surf.texture] as BaseMaterial;
      if (!(texture.flags & MaterialFlags.MF_TURBULENT)) {
        continue;
      }
      if (!surf.verts || surf.verts.length === 0) {
        continue;
      }
      if (this._surfaceHasTurbulentLightmap(m, surf)) {
        continue;
      }
      for (let k = 0; k < surf.verts.length; k++) {
        const vert = surf.verts[k];
        const posKey = `${Math.round(vert[0] * TURBULENT_FALLBACK_POS_QUANT)}|${Math.round(vert[1] * TURBULENT_FALLBACK_POS_QUANT)}|${Math.round(vert[2] * TURBULENT_FALLBACK_POS_QUANT)}`;
        const light = this._getTurbulentFallbackLight(m, surf, new Vector(vert[0], vert[1], vert[2]), cache);
        const existing = accumMap.get(posKey);
        if (existing !== undefined) {
          existing.r += light[0];
          existing.g += light[1];
          existing.b += light[2];
          existing.n++;
        } else {
          accumMap.set(posKey, {r: light[0], g: light[1], b: light[2], n: 1});
        }
        if (light[0] > 0.0 || light[1] > 0.0 || light[2] > 0.0) {
          modelAverage.r += light[0];
          modelAverage.g += light[1];
          modelAverage.b += light[2];
          modelAverage.n++;
        }
      }
    }

    const floor = modelAverage.n > 0
      ? [
        modelAverage.r / modelAverage.n * TURBULENT_FALLBACK_FLOOR_FRACTION,
        modelAverage.g / modelAverage.n * TURBULENT_FALLBACK_FLOOR_FRACTION,
        modelAverage.b / modelAverage.n * TURBULENT_FALLBACK_FLOOR_FRACTION,
      ]
      : [TURBULENT_FALLBACK_DEFAULT_FLOOR, TURBULENT_FALLBACK_DEFAULT_FLOOR, TURBULENT_FALLBACK_DEFAULT_FLOOR];

    const avgMap = new Map<string, number[]>();
    for (const [key, accum] of accumMap) {
      avgMap.set(key, [
        Math.max(accum.r / accum.n, floor[0]),
        Math.max(accum.g / accum.n, floor[1]),
        Math.max(accum.b / accum.n, floor[2]),
      ]);
    }
    return avgMap;
  }

  /**
   * Sample turbulent fallback light at an arbitrary world-space position.
   * @private
   * @returns RGB fallback light values at the given position.
   */
  _getTurbulentFallbackLight(model: BrushModel, face: Face, worldPos: Vector, cache: Map<string, number[]> | null = null): number[] {
    if (model.submodel || clientRuntimeState.worldmodel === null) {
      return [1.0, 1.0, 1.0];
    }

    if (cache !== null) {
      const cacheKey = this._getTurbulentFallbackCacheKey(face, worldPos);
      const cachedLight = cache.get(cacheKey);

      if (cachedLight) {
        return cachedLight;
      }

      // eslint-disable-next-line @typescript-eslint/unbound-method
      const fallbackLight = BrushModelRenderer.sampleTurbulentFallbackLight(model, face, worldPos, LightSampler.LightPoint);
      cache.set(cacheKey, fallbackLight);
      return fallbackLight;
    }

      // eslint-disable-next-line @typescript-eslint/unbound-method
    return BrushModelRenderer.sampleTurbulentFallbackLight(model, face, worldPos, LightSampler.LightPoint);
  }
}
