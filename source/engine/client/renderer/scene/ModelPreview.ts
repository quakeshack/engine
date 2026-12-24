import Vector, { Quaternion } from '../../../../shared/Vector.ts';
import { eventBus } from '../../../common/EventBus.ts';
import type { BaseModel, ModelBounds } from '../../../common/model/BaseModel.ts';
import { ClientEdict } from '../../ClientEntities.ts';
import FrameProfiler from '../../FrameProfiler.ts';
import GL from '../../GL.ts';
import VID from '../../VID.ts';
import type { EntityLightValues } from '../lighting/EntityLighting.ts';
import { modelRendererRegistry } from '../models/ModelRendererRegistry.ts';
import type { ModelRenderer } from '../models/ModelRenderer.ts';
import rendererCvars from '../resources/RendererCvars.ts';
import Camera, { type RefdefState } from './Camera.ts';
import FrameUniforms from './FrameUniforms.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

/** How {@link ModelPreview.Draw} draws a model. */
export interface DrawModelOptions {
  /** Which skin to show, 0 by default. */
  readonly skin?: number;
  /** Which frame of its animation to show, 0 by default. */
  readonly frame?: number;
  /**
   * How the model is turned, in degrees, as on a turntable: yaw turns it about its own vertical axis (0, the default,
   * faces the viewer, 90 faces the right of the screen), then pitch tips the turntable toward the viewer (20 shows it from
   * slightly above), then roll turns the picture counterclockwise. In the order pitch, yaw, roll.
   */
  readonly angles?: Readonly<ArrayLike<number>>;
  /** Scales the finished colors, also of what glows: 1 (the default) as they are, 0 black. */
  readonly brightness?: number;
}

/** The camera before a preview takes it over. */
interface SavedCamera {
  readonly vieworg: Vector;
  readonly viewangles: Vector;
  readonly fovX: number;
  readonly fovY: number;
  readonly perspective0: number;
  readonly perspective5: number;
}

/** The field of view of the previews, over the longer side of the rectangle. Narrow, so that a model is hardly distorted. */
const PREVIEW_FOV = 20;

/** Half the width of what the previews' camera sees, at distance 1. */
const PREVIEW_TANGENT = Math.tan(PREVIEW_FOV * Math.PI / 360.0);

/** The field of view the renderers cull with: every preview is in view, so the frustum only has to be out of the way. */
const PREVIEW_CULL_FOV = 150;

/** The view angles of the previews' camera: it stands at the origin and looks along -x, so yaw 0 faces it. */
const PREVIEW_YAW = 180;

const NO_ROTATION: Readonly<ArrayLike<number>> = [0, 0, 0];

/**
 * Where the light comes from: above, to the left and in front of the model. The shaders take the direction from this
 * point (the surface below an entity, in the world) to the model, so it lies on the other side, far away.
 */
const LIGHT_ORIGIN = new Vector(-2700.0, 1870.0, -3120.0);

/** The light of the previews, in the units of `EntityLighting.CalculateLightValues`. */
const LIGHT_VALUES: EntityLightValues = [new Vector(0.55, 0.55, 0.55), new Vector(1.0, 1.0, 1.0), LIGHT_ORIGIN, new Vector(), new Vector()];

/**
 * Draws models on the screen, outside of any world: an item in a menu, a figure on the HUD
 * (`ClientEngineAPI.DrawModel`). The models are drawn by their own renderers, straight into the screen, whose depth is
 * cleared under them first. While {@link ModelPreview.drawing} is on, the light and the reflection probes of the map
 * stay out of it.
 *
 * All previews look through the same camera: a model is moved to the distance at which it fits, and its rectangle is
 * a cutout of a square viewport. So the frame uniforms, which go to every program, are written once for all previews
 * of a frame, whatever shape the rectangles have. They are not written back: the scene writes its own in every frame
 * before it draws, and nothing that is drawn after the scene reads them.
 */
export default class ModelPreview {
  /** Whether the model that is being drawn is a preview, see {@link ModelPreview.drawing}. */
  static #drawing = false;

  /** Whether the programs have the uniforms of the previews in this frame. */
  static #uploaded = false;

  /**
   * The entities the previews of a frame are drawn with, one each: what is worked out per entity and frame (a skeletal
   * pose) would otherwise be the first preview's for all of them. They are in no entity list.
   */
  static readonly #entities: ClientEdict[] = [];

  /** How many previews this frame has drawn. */
  static #count = 0;

  private constructor() {
    // Static-only helper class.
  }

  /**
   * True while a preview is drawn: the model is in no world, so nothing of the map (light, probes) applies to it.
   * @returns Whether a preview is being drawn.
   */
  static get drawing(): boolean {
    return ModelPreview.#drawing;
  }

  /**
   * The light every preview is drawn with.
   * @returns The light values, not to be changed.
   */
  static get lightValues(): EntityLightValues {
    return LIGHT_VALUES;
  }

  /**
   * Starts a frame: its first preview writes the uniforms again. Entities the last frame had no use for are dropped,
   * and with them the models they show.
   */
  static beginFrame(): void {
    ModelPreview.#entities.length = ModelPreview.#count;
    ModelPreview.#count = 0;
    ModelPreview.#uploaded = false;
  }

  /**
   * Draws a model into a rectangle of the screen, over what is there, in the 2D pass. Draws nothing for a model without
   * a renderer or an empty rectangle.
   * @param x The left edge, in screen pixels like all 2D drawing.
   * @param y The top edge.
   * @param width The width of the rectangle.
   * @param height The height of the rectangle.
   * @param model The model.
   * @param options See {@link DrawModelOptions}.
   */
  static Draw(x: number, y: number, width: number, height: number, model: BaseModel, options: DrawModelOptions = {}): void {
    const renderer = modelRendererRegistry.getRendererForModel(model);

    if (renderer === null || width <= 0 || height <= 0) {
      return;
    }

    const entity = ModelPreview.#place(model, options, width, height);

    if (!renderer.rendersOpaquePass(model, entity)) {
      return;
    }

    // what was drawn before belongs under the model
    GL.StreamFlush();

    FrameProfiler.begin('model previews');

    const saved = ModelPreview.#takeCamera();

    ModelPreview.#drawing = true;

    try {
      ModelPreview.#beginDraw(x, y, width, height, options.brightness ?? 1.0);
      ModelPreview.#render(renderer, model, entity);
    } finally {
      ModelPreview.#drawing = false;
      ModelPreview.#endDraw();
      ModelPreview.#restoreCamera(saved);
      FrameProfiler.end();
    }
  }

  /**
   * How far from the camera the middle of a model has to be to fit its rectangle at every yaw: so far that the cylinder
   * the turning model stays in touches the edges.
   * @param bounds The box around the model.
   * @param tilt The rotation of the turntable (`w, x, y, z`), without the yaw.
   * @param tangentX Half the width of the rectangle at distance 1.
   * @param tangentY Half its height at distance 1.
   * @returns The distance.
   */
  static #fitDistance({ mins, maxs }: ModelBounds, tilt: ArrayLike<number>, tangentX: number, tangentY: number): number {
    const radius = Math.hypot(maxs[0] - mins[0], maxs[1] - mins[1]) * 0.5;
    const halfHeight = (maxs[2] - mins[2]) * 0.5;
    const axes: number[] = [];

    Quaternion.toModelRotationMatrixInto(axes, 0, tilt, 0);

    // A point is inside the edge when lateral / tangent + toward <= distance. The left side is a direction, so its
    // largest value is how far the cylinder reaches that way. The screen's right is y, its up z, the viewer x.
    let distance = 0.0;

    for (const [axis, tangent] of [[1, tangentX], [1, -tangentX], [2, tangentY], [2, -tangentY]]) {
      const reachX = axes[axis] / tangent + axes[0];
      const reachY = axes[3 + axis] / tangent + axes[3];
      const reachZ = axes[6 + axis] / tangent + axes[6];

      distance = Math.max(distance, Math.abs(reachZ) * halfHeight + Math.hypot(reachX, reachY) * radius);
    }

    return distance;
  }

  /**
   * Turns the next free entity as the options ask and puts it in front of the camera, its middle on the line of sight.
   * @returns The entity.
   */
  static #place(model: BaseModel, options: DrawModelOptions, width: number, height: number): ClientEdict {
    const entity = ModelPreview.#entities[ModelPreview.#count] ??= new ClientEdict(-1);
    const [pitch, yaw, roll] = Array.from(options.angles ?? NO_ROTATION);
    const longerSide = Math.max(width, height);
    const bounds = model.getVisualBounds();

    ModelPreview.#count++;

    entity.model = model;
    entity.skinnum = options.skin ?? 0;
    entity.frame = options.frame ?? 0;

    // model angles tip the nose up for a positive pitch, and the nose of yaw 0 points at the viewer
    const tilt = ModelPreview.#rotation(0, 0, roll).multiply(ModelPreview.#rotation(-pitch, 0, 0));
    const distance = ModelPreview.#fitDistance(bounds, tilt, PREVIEW_TANGENT * width / longerSide, PREVIEW_TANGENT * height / longerSide);

    Quaternion.toModelAnglesInto(entity.angles, 0, tilt.multiply(ModelPreview.#rotation(0, yaw, 0)), 0);

    const axes = entity.angles.toRotationMatrix();
    const middleX = (bounds.mins[0] + bounds.maxs[0]) * 0.5;
    const middleY = (bounds.mins[1] + bounds.maxs[1]) * 0.5;
    const middleZ = (bounds.mins[2] + bounds.maxs[2]) * 0.5;

    entity.origin.setTo(
      -distance - (axes[0] * middleX + axes[3] * middleY + axes[6] * middleZ),
      -(axes[1] * middleX + axes[4] * middleY + axes[7] * middleZ),
      -(axes[2] * middleX + axes[5] * middleY + axes[8] * middleZ),
    );

    return entity;
  }

  /**
   * @returns The rotation of model angles.
   */
  static #rotation(pitch: number, yaw: number, roll: number): Quaternion {
    const rotation = new Quaternion();

    Quaternion.fromModelAnglesInto(rotation, 0, [pitch, yaw, roll]);

    return rotation;
  }

  /**
   * Points the camera at the previews.
   * @returns What it was, for {@link ModelPreview.#restoreCamera}.
   */
  static #takeCamera(): SavedCamera {
    const refdef: RefdefState = Camera.refdef;
    const saved: SavedCamera = {
      vieworg: refdef.vieworg.copy(),
      viewangles: refdef.viewangles.copy(),
      fovX: refdef.fov_x,
      fovY: refdef.fov_y,
      perspective0: Camera.perspective[0],
      perspective5: Camera.perspective[5],
    };

    refdef.vieworg.setTo(0, 0, 0);
    refdef.viewangles.setTo(0, PREVIEW_YAW, 0);
    refdef.fov_x = PREVIEW_CULL_FOV;
    refdef.fov_y = PREVIEW_CULL_FOV;
    Camera.UpdateProjection(PREVIEW_FOV, 1.0);
    Camera.UpdateView();
    Camera.SetFrustum();

    return saved;
  }

  /**
   * Gives the camera back to the view, which the game may still ask (`WorldToScreen`).
   */
  static #restoreCamera(saved: SavedCamera): void {
    const refdef: RefdefState = Camera.refdef;

    refdef.vieworg.set(saved.vieworg);
    refdef.viewangles.set(saved.viewangles);
    refdef.fov_x = saved.fovX;
    refdef.fov_y = saved.fovY;
    Camera.perspective[0] = saved.perspective0;
    Camera.perspective[5] = saved.perspective5;
    Camera.UpdateView();
    Camera.SetFrustum();
  }

  /**
   * Switches from the 2D pass to drawing a model: the uniforms once a frame, the rectangle, an empty depth under it.
   */
  static #beginDraw(x: number, y: number, width: number, height: number, brightness: number): void {
    if (!ModelPreview.#uploaded) {
      FrameUniforms.Upload({ gamma: rendererCvars.gamma.value, fog: false, shadows: false, pointLights: false, staticHighlight: true });
      ModelPreview.#uploaded = true;
    }

    const left = Math.round(x * VID.pixelRatio);
    const right = Math.round((x + width) * VID.pixelRatio);
    const bottom = Math.round((VID.height - y - height) * VID.pixelRatio);
    const top = Math.round((VID.height - y) * VID.pixelRatio);
    const side = Math.max(right - left, top - bottom);

    gl.viewport(Math.floor((left + right - side) / 2), Math.floor((bottom + top - side) / 2), side, side);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(left, bottom, right - left, top - bottom);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.CULL_FACE);

    // the picture times the brightness: scaling the light instead would leave what glows as bright as before
    gl.blendColor(brightness, brightness, brightness, 1.0);
    gl.blendFuncSeparate(gl.CONSTANT_COLOR, gl.ZERO, gl.ONE, gl.ZERO);
  }

  /**
   * Draws the opaque pass of the model. The blending stays on, see {@link ModelPreview.#beginDraw}: the opaque pass of
   * the renderers leaves it as it is.
   */
  static #render(renderer: ModelRenderer, model: BaseModel, entity: ClientEdict): void {
    renderer.setupRenderState(0);
    renderer.render(model, entity, 0);
    renderer.cleanupRenderState(0);
    GL.StreamFlush();
  }

  /** Goes back to the state of the 2D pass (`GL.Set2D`). */
  static #endDraw(): void {
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.viewport(0, 0, Math.floor(VID.width * VID.pixelRatio), Math.floor(VID.height * VID.pixelRatio));
    GL.BlendStraightAlpha();
  }
}
