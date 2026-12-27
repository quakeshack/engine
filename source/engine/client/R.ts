import { eventBus } from '../common/EventBus.ts';
import Chase from './Chase.ts';
import VID from './VID.ts';
import GL from './GL.ts';
import { content } from '../../shared/Defs.ts';
import { modelRendererRegistry } from './renderer/models/ModelRendererRegistry.ts';
import type { ModelRenderer } from './renderer/models/ModelRenderer.ts';
import { BrushModelRenderer } from './renderer/models/BrushModelRenderer.ts';
import { AliasModelRenderer } from './renderer/models/AliasModelRenderer.ts';
import { SpriteModelRenderer } from './renderer/models/SpriteModelRenderer.ts';
import { MeshModelRenderer } from './renderer/models/MeshModelRenderer.ts';
import { SkeletalModelRenderer } from './renderer/models/SkeletalModelRenderer.ts';
import { BrushModel } from '../common/model/BSP.ts';
import { MeshModel } from '../common/model/MeshModel.ts';
import type { BaseModel } from '../common/model/BaseModel.ts';
import { SpriteModel } from '../common/model/SpriteModel.ts';
import { IQMModel } from '../common/model/IQMModel.ts';
import PostProcess from './renderer/postprocess/PostProcess.ts';
import ScreenSpaceReflections from './renderer/postprocess/ScreenSpaceReflections.ts';
import BloomEffect from './renderer/postprocess/BloomEffect.ts';
import ColorGradeEffect from './renderer/postprocess/ColorGradeEffect.ts';
import BlurEffect from './renderer/postprocess/BlurEffect.ts';
import ColorShiftEffect from './renderer/postprocess/ColorShiftEffect.ts';
import WarpEffect from './renderer/postprocess/WarpEffect.ts';
import UnderwaterFogEffect from './renderer/postprocess/UnderwaterFogEffect.ts';
import ShadowMap from './renderer/lighting/ShadowMap.ts';
import type { ClientEdict } from './ClientEntities.ts';
import DefaultTextures from './renderer/resources/DefaultTextures.ts';
import ShaderPrograms from './renderer/programs/ShaderPrograms.ts';
import Fog from './renderer/scene/Fog.ts';
import FrameBenchmark from './FrameBenchmark.ts';
import FrameProfiler, { SpeedsMode } from './FrameProfiler.ts';
import RenderStats from './renderer/scene/RenderStats.ts';
import SkyBox from './renderer/scene/SkyBox.ts';
import TransparentPass from './renderer/scene/TransparentPass.ts';
import PlanarReflections from './renderer/scene/PlanarReflections.ts';
import LightStyles from './renderer/lighting/LightStyles.ts';
import Lightmaps from './renderer/lighting/Lightmaps.ts';
import DynamicLights from './renderer/lighting/DynamicLights.ts';
import EnvProbes from './renderer/lighting/EnvProbes.ts';
import EnvProbeBaker from './renderer/lighting/EnvProbeBaker.ts';
import rendererCvars from './renderer/resources/RendererCvars.ts';
import Camera from './renderer/scene/Camera.ts';
import Frame from './renderer/frame/Frame.ts';
import FrameUniforms from './renderer/scene/FrameUniforms.ts';
import Visibility from './renderer/scene/Visibility.ts';
import Particles from './renderer/effects/Particles.ts';
import Decals from './renderer/effects/Decals.ts';
import { clientRuntimeState } from './ClientState.ts';
import viewCvars from './view/ViewCvars.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

/**
 * The alpha a probe bake marks a texel with that only the sky or nothing covers: no opaque program writes a negative
 * alpha, and `envprobe-compose.frag` gives such a texel the infinite distance. An HDR bake keeps it; an LDR one clamps
 * it to 0, and keeps no distances anyway.
 */
const PROBE_FAR_MARK = new Float32Array([0.0, 0.0, 0.0, -1.0]);

/**
 * The renderer of the page: creates and tears down the renderer's subsystems and runs the frame's passes in
 * order. What a pass draws, and the state it needs, lives in the classes under `renderer/`.
 */
class R {
  /**
   * Draws the opaque entities of the view, batched by the model renderer that handles their model. Blended entities
   * are left to `TransparentPass`.
   */
  static DrawEntitiesOnList() {
    R.DrawEntities(clientRuntimeState.clientEntities.iterateVisibleEntities());
  }

  /**
   * Draws the opaque pass of a set of entities, batched by the model renderer that handles their model, into whatever
   * target is bound with the camera as it is set.
   * @param entities The entities to draw, entities without a model or fully transparent are skipped.
   */
  static DrawEntities(entities: Iterable<ClientEdict>): void {
    if (rendererCvars.drawentities.value === 0) {
      return;
    }

    // Group entities by renderer for batched rendering without numeric type dispatch.
    const entitiesByRenderer = new Map<ModelRenderer, ClientEdict[]>();

    for (const entity of entities) {
      if (entity.model === null || entity.alpha === 0.0) {
        continue;
      }

      const renderer = modelRendererRegistry.getRendererForModel(entity.model);
      if (renderer === null) {
        continue;
      }

      if (!entitiesByRenderer.has(renderer)) {
        entitiesByRenderer.set(renderer, []);
      }
      entitiesByRenderer.get(renderer)!.push(entity);
    }

    // Pass 0: Opaque models.
    for (const [renderer, entities] of entitiesByRenderer) {
      FrameProfiler.begin(renderer.profileName);
      renderer.setupRenderState(0);
      renderer.prepareEntities(entities);
      for (const entity of entities) {
        const model = entity.model!;
        console.assert(model !== null, 'entity model required for opaque pass');

        if (!renderer.rendersOpaquePass(model, entity)) {
          continue;
        }

        // the view's entities: a mirrored view and the small view of the screen-space reflections draw them again
        if (PlanarReflections.rendering || ScreenSpaceReflections.rendering) {
          renderer.render(model, entity, 0);
          continue;
        }

        // a culled entity issues no draw call
        const drawsBefore = RenderStats.c_model_draws + RenderStats.c_brush_draws;
        renderer.render(model, entity, 0);
        RenderStats.c_visible_entities++;

        if (RenderStats.c_model_draws + RenderStats.c_brush_draws > drawsBefore) {
          RenderStats.c_entities++;
        }
      }
      renderer.cleanupRenderState(0);
      FrameProfiler.end();
    }
    GL.StreamFlush();
  }

  /**
   * @returns The entity the first-person weapon is drawn with, `null` when nothing is to be drawn: the player or the game
   * switched it off, the camera is in chase view, or the game has no model for it.
   */
  static #drawableViewModel(): ClientEdict | null {
    if (rendererCvars.drawviewmodel.value === 0 || Chase.active.value !== 0 || rendererCvars.drawentities.value === 0) {
      return null;
    }

    const viewmodel = clientRuntimeState.gameAPI?.viewmodel ?? null;

    // the game says whether to draw the view model, and with what
    if (viewmodel === null || !viewmodel.visible || !viewmodel.model) {
      return null;
    }

    const viewmodelEntity = clientRuntimeState.viewmodelEntity;

    return viewmodelEntity !== null && viewmodelEntity.model !== null ? viewmodelEntity : null;
  }

  /**
   * Switches to what the view model is drawn with: a depth range of its own and a narrower field of view than the world, for
   * every program whatever model it draws.
   * @returns The aspect ratio, for `#endViewModelPass`.
   */
  static #beginViewModelPass(): number {
    gl.depthRange(0.0, 0.3);

    const aspect = Camera.refdef.vrect.width / Camera.refdef.vrect.height;

    Camera.UpdateProjection(viewCvars.fov.value * 0.82, aspect);
    FrameUniforms.UploadPerspective();

    return aspect;
  }

  /**
   * Gives the frame its depth range and projection back.
   * @param aspect What `#beginViewModelPass` returned.
   */
  static #endViewModelPass(aspect: number): void {
    Camera.UpdateProjection(Camera.refdef.fov_y, aspect);
    FrameUniforms.UploadPerspective();

    gl.depthRange(0.0, 1.0);
  }

  /**
   * Draws the weapon model in front of the world, in a depth range of its own and with its own field of view, with what hangs
   * on it that is solid. It runs before the world, which then fails the depth test wherever the weapon is. What is blended
   * (a muzzle flash sprite) has to be drawn after the world: `DrawViewModelBlended`.
   */
  static DrawViewModel() {
    const viewmodelEntity = R.#drawableViewModel();

    if (viewmodelEntity === null) {
      return;
    }

    const renderer = modelRendererRegistry.getRendererForModel(viewmodelEntity.model!);
    console.assert(renderer !== null, `renderer required for ${viewmodelEntity.model!.constructor.name}`);

    const aspect = R.#beginViewModelPass();

    if (renderer !== null) {
      renderer.setupRenderState(0);
      renderer.render(viewmodelEntity.model!, viewmodelEntity, 0);
      renderer.cleanupRenderState(0);
      R.#drawViewModelAttachments(false);
    }

    R.#endViewModelPass(aspect);
  }

  /**
   * Draws what hangs on the view model and is blended, over the finished scene: the blended pass of the weapon. It sits in the
   * weapon's depth range, so it is in front of the world and behind the parts of the weapon that cover it, and it writes no depth.
   * Drawn before the world, the world would cover it wherever the weapon is not.
   */
  static DrawViewModelBlended() {
    if (R.#drawableViewModel() === null || clientRuntimeState.clientEntities.resolveViewmodelAttachments().length === 0) {
      return;
    }

    const aspect = R.#beginViewModelPass();

    gl.enable(gl.CULL_FACE);
    R.#drawViewModelAttachments(true);
    gl.disable(gl.CULL_FACE);

    R.#endViewModelPass(aspect);
  }

  /**
   * Draws what hangs on the view model (a muzzle flash on its `tag_flash`) with the view model's projection and depth
   * range, which are set already, in the order they were staged (there are few, so they are not sorted by distance).
   * @param blended `false` for the solid entities, `true` for the ones that are blended and the sprites.
   */
  static #drawViewModelAttachments(blended: boolean): void {
    const attachments = clientRuntimeState.clientEntities.resolveViewmodelAttachments();
    const spriteRenderer = modelRendererRegistry.getRendererForModelClass(SpriteModel);
    let blendSet = false;

    for (const entity of attachments) {
      const model = entity.model;

      if (model === null || entity.alpha === 0.0) {
        continue;
      }

      const renderer = modelRendererRegistry.getRendererForModel(model);

      if (renderer === null) {
        continue;
      }

      const isSprite = renderer === spriteRenderer;

      if ((isSprite || !renderer.rendersOpaquePass(model, entity)) !== blended) {
        continue;
      }

      if (!blended) {
        renderer.setupRenderState(0);
        renderer.render(model, entity, 0);
        renderer.cleanupRenderState(0);
        continue;
      }

      if (!isSprite && !renderer.rendersTransparentPass(model, entity)) {
        continue;
      }

      if (!blendSet) {
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        blendSet = true;
      }

      if (isSprite) {
        // sprite textures and the sprite shader's output are premultiplied
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        renderer.setupRenderState(1);
        renderer.render(model, entity, 1);
        renderer.cleanupRenderState(1);
      } else {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        renderer.setupRenderState(2);
        renderer.render(model, entity, 2);
        renderer.cleanupRenderState(2);
      }

      // sprites are streamed: they are drawn at the flush, which has to happen before the projection changes back
      GL.StreamFlush();
    }

    if (blendSet) {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }
  }

  /**
   * Binds the target of the frame (the capture FBO when an effect needs the scene, the screen otherwise) and sets its
   * viewport.
   */
  static SetupGL() {
    const vrect = Camera.refdef.vrect;
    const pixelRatio = VID.pixelRatio;
    const w = R.#sceneWidth();
    const h = R.#sceneHeight();

    if (PostProcess.needsSceneCapture()) {
      // Render the scene to the shared post-process capture FBO whenever a
      // screen-space effect needs to sample it. Depth-aware passes like fog
      // use the same capture path and sample the depth texture mid-frame.
      PostProcess.resize(w, h);
      PostProcess.begin();
      gl.viewport(0, 0, w, h);
    } else {
      gl.viewport((vrect.x * pixelRatio) >> 0, ((VID.height - vrect.height - vrect.y) * pixelRatio) >> 0, w, h);
    }
    gl.enable(gl.DEPTH_TEST);
  }

  /**
   * @returns The width of the 3D view in pixels, what the scene is drawn at.
   */
  static #sceneWidth(): number {
    return (Camera.refdef.vrect.width * VID.pixelRatio) >> 0;
  }

  /**
   * @returns The height of the 3D view in pixels.
   */
  static #sceneHeight(): number {
    return (Camera.refdef.vrect.height * VID.pixelRatio) >> 0;
  }

  /**
   * Sets up what the frame's passes read: lightstyles, the effects that depend on where the camera is, the fog
   * tint, and whether the scene needs to be captured. `ScreenFrame.Prepare` runs it after `Camera.UpdateView()`
   * and `Visibility.UpdateViewLeaf()`, because it reads the view leaf.
   */
  static PreRenderScene() {
    LightStyles.Animate();
    const worldmodel = clientRuntimeState.worldmodel!;
    console.assert(worldmodel !== null, 'worldmodel required');
    const viewleaf = Visibility.viewleaf!;
    console.assert(viewleaf !== null, 'view leaf required, Visibility.UpdateViewLeaf() runs before this');

    // Underwater warp is a post-process effect, active while the camera is inside a liquid.
    const warpEffect = PostProcess.getEffect('warp');
    if (warpEffect) {
      warpEffect.active = (rendererCvars.waterwarp.value !== 0) && (Visibility.viewContents <= content.CONTENT_WATER);
    }

    const bloomEnabled = rendererCvars.bloom.value !== 0;
    const bloomEffect = PostProcess.getEffect('bloom');
    if (!bloomEnabled) {
      BloomEffect.invalidateHistory();
    }
    if (bloomEffect) {
      bloomEffect.active = bloomEnabled;
    }

    // Configure underwater fog when the camera is inside a liquid.
    // Opt-in per map: worldspawn key _qs_waterfog must be "1" to enable.
    const waterfogEnabled = worldmodel.worldspawnInfo._qs_waterfog === '1';
    const isUnderwater = Visibility.viewContents <= content.CONTENT_WATER;
    const underwaterFogEffect = PostProcess.getEffect('underwater-fog');
    if (underwaterFogEffect) {
      underwaterFogEffect.active = waterfogEnabled && isUnderwater && rendererCvars.drawturbulents.value !== 0;
    }
    if (isUnderwater) {
      Fog.SelectUnderwaterTint(worldmodel, viewleaf, Camera.refdef.vieworg);
    }

    // Enable post-process FBO (and thus depth texture) whenever turbulents, fog
    // volumes, underwater fog or refracting materials are active so shaders can sample scene depth and color.
    PostProcess.requestSceneCapture(rendererCvars.drawturbulents.value !== 0 || worldmodel.fogVolumes.length > 0
      || (waterfogEnabled && isUnderwater && rendererCvars.drawturbulents.value !== 0)
      || (rendererCvars.refraction.value > 0 && BrushModelRenderer.HasRefractingMaterials(worldmodel))
      || ScreenSpaceReflections.wanted);
  }

  /**
   * Draws the opaque world surfaces, then the opaque entities.
   */
  static RenderOpaque() {
    // Render world and entities using the renderer registry
    const worldEntity = clientRuntimeState.clientEntities.getEntity(0);
    if (worldEntity && worldEntity.model) {
      const brushRenderer = modelRendererRegistry.getRendererForModelClass(BrushModel);
      console.assert(brushRenderer !== null, 'brush renderer required');
      // Pass 0: World opaque surfaces
      FrameProfiler.begin('world');
      brushRenderer!.render(worldEntity.model, worldEntity, 0);
      FrameProfiler.end();
    }

    // Draw all other entities (pass 0 opaque only).
    FrameProfiler.begin('entities');
    R.DrawEntitiesOnList();
    FrameProfiler.end();
  }

  /**
   * Draws what is blended over the opaque scene: the coronas, then the single sorted pass of everything transparent.
   */
  static RenderBlended() {
    const worldEntity = clientRuntimeState.clientEntities.getEntity(0);

    gl.disable(gl.CULL_FACE);
    FrameProfiler.begin('coronas');
    DynamicLights.RenderCoronas();
    FrameProfiler.end();

    FrameProfiler.begin('transparent');
    if (worldEntity && worldEntity.model) {
      gl.enable(gl.CULL_FACE);
      TransparentPass.Render(worldEntity);
      gl.disable(gl.CULL_FACE);
    } else {
      Decals.Draw();
      Particles.Draw();
    }
    FrameProfiler.end();
  }

  /**
   * Renders the depth maps the scene is lit with: the top-down directional shadow and the cube maps of the
   * strongest point lights.
   */
  static #renderShadowMaps(): void {
    console.assert(ShadowMap.enabled !== null, 'shadow toggle required');

    // Top-down shadow pass — a single fixed-direction directional shadow,
    // centered on the camera, cast by entities only. The world surfaces right
    // below the casters go into a second map that ends the shadow there.
    if (ShadowMap.enabled!.value) {
      FrameProfiler.begin('top-down');
      const casterCount = ShadowMap.renderTopDownShadow(Camera.refdef.vieworg);
      FrameProfiler.end();

      if (casterCount > 0) {
        FrameProfiler.begin('top-down blockers');
        ShadowMap.renderTopDownBlockers();
        FrameProfiler.end();
      }
    }

    // Point light shadow pass — render world BSP into a cube depth map per
    // active point-light slot, from the strongest nearby dlights' positions.
    RenderStats.c_point_shadows = ShadowMap.selectPointLights(Camera.refdef.vieworg);
    if (RenderStats.c_point_shadows > 0) {
      FrameProfiler.begin('point lights');
      ShadowMap.renderPointLightShadow();
      FrameProfiler.end();
    }
  }

  /**
   * Turbulent boundary depth pre-pass — captures turbulent surface depths so the underwater fog effect knows
   * where the water boundary is per pixel.
   */
  static #renderTurbulentBoundaryDepth(): void {
    if (!PostProcess.getEffect('underwater-fog')?.active || !PostProcess.active) {
      return;
    }

    const worldEntity = clientRuntimeState.clientEntities.getEntity(0);
    const worldmodel = worldEntity?.model instanceof BrushModel ? worldEntity.model : null;
    const brushRenderer = worldmodel !== null
      ? modelRendererRegistry.getRendererForModelClass(BrushModel) as BrushModelRenderer | null
      : null;

    if (brushRenderer === null || worldmodel === null) {
      return;
    }

    PostProcess.beginTurbulentBoundaryPass();
    brushRenderer.renderWorldTurbulentsBoundaryDepth(worldmodel);
    PostProcess.endTurbulentBoundaryPass();
  }

  /**
   * Renders the 3D scene of the frame into the current target, in pass order: visibility, shadow maps, the dynamic
   * lightmap, the planar reflections, the frame's uniforms, the small view the screen-space reflections are traced in,
   * the frame's target, the turbulent boundary depth, sky, then the opaque pass (view model, world, entities), the
   * screen-space reflections written over it, what is blended, and last what hangs on the view model and is blended.
   */
  static RenderScene() {
    Camera.SetFrustum();
    EnvProbes.resetBinds();

    // The top-down shadow's blocker pass draws the leafs revealed from this frame's view leaf.
    FrameProfiler.begin('mark leafs');
    Visibility.MarkLeafs();
    FrameProfiler.end();

    FrameProfiler.begin('shadow maps');
    R.#renderShadowMaps();
    FrameProfiler.end();

    // The dynamic lightmap leaves out the lights that got a point shadow this frame (their light is computed and
    // shadowed per fragment), so it is built after selectPointLights; before it, a light that was just selected
    // would be added twice, one of them unshadowed, and one that just dropped out not at all.
    FrameProfiler.begin('dynamic lightmap');
    DynamicLights.Push();
    FrameProfiler.end();

    // the mirrored views draw with the shadow maps and the dynamic lightmap of the frame, and with uniforms of their own,
    // so before the frame's are written
    FrameProfiler.begin('planar reflections');
    PlanarReflections.Render(R.#sceneWidth(), R.#sceneHeight());
    FrameProfiler.end();

    // The point-light state that FrameUniforms uploads is only final once selectPointLights has run, so the
    // uniforms are written here and not in PreRenderScene.
    FrameProfiler.begin('frame uniforms');
    FrameUniforms.Upload();
    FrameProfiler.end();

    // what is on screen where a reflected ray meets it, traced in a small view with the camera and uniforms of the frame
    FrameProfiler.begin('screen-space reflections');
    ScreenSpaceReflections.Render(R.#sceneWidth(), R.#sceneHeight());
    FrameProfiler.end();

    FrameProfiler.begin('setup');
    R.SetupGL();
    FrameProfiler.end();

    FrameProfiler.begin('turbulent boundary');
    R.#renderTurbulentBoundaryDepth();
    FrameProfiler.end();

    gl.enable(gl.CULL_FACE);

    FrameProfiler.begin('sky');
    SkyBox.Draw();
    FrameProfiler.end();

    FrameProfiler.begin('view model');
    R.DrawViewModel();
    FrameProfiler.end();

    R.RenderOpaque();

    // a copy of the depth from here on holds the opaque scene; what writes depth after it says so itself
    PostProcess.invalidateSceneDepthCopy();

    // which planes the opaque scene hides, for the next frames' planar pictures: against its depth, before anything
    // blended (the liquid or the glass itself) is drawn
    FrameProfiler.begin('planar occlusion');
    PlanarReflections.TestOcclusion();
    FrameProfiler.end();

    // what reflects shows what is on screen instead of its probe, before anything blended is drawn over it
    FrameProfiler.begin('reflection write-back');
    ScreenSpaceReflections.WriteBack();
    FrameProfiler.end();

    R.RenderBlended();

    FrameProfiler.begin('view model blended');
    R.DrawViewModelBlended();
    FrameProfiler.end();
  }

  /**
   * Draws what a reflection probe sees from the camera it is given: the sky, the opaque world and the opaque entities
   * that are part of the map (see `EnvProbeBaker`). No liquids, translucent surfaces, sprites, particles, coronas or
   * view model. The caller has set the camera, the visibility, the target (its first color attachment holds the color)
   * and the frame uniforms. The texels that show only the sky or nothing keep {@link PROBE_FAR_MARK} in the alpha of the
   * color: the bake gives them the infinite distance (`envprobe-compose.frag`).
   * @param entities The entities to draw.
   */
  static RenderProbeScene(entities: Iterable<ClientEdict>): void {
    gl.enable(gl.CULL_FACE);

    // As the frame draws it: the sky's surfaces write their depth, which the dome needs to show and which hides the
    // world behind them. Then every texel is marked as far in alpha alone (a clear obeys the color mask), so what the
    // world and the entities do not draw over keeps the mark: the sky, at any depth, and the void.
    SkyBox.Draw();
    gl.colorMask(false, false, false, true);
    gl.clearBufferfv(gl.COLOR, 0, PROBE_FAR_MARK);
    gl.colorMask(true, true, true, true);

    R.#drawOpaqueWorldAndEntities(entities);
  }

  /**
   * Draws what a mirror shows of the scene (see `PlanarReflections`): what a probe sees, the sky, the opaque world and
   * the opaque entities, with the sky drawn as the frame draws it, and then the sprites among the entities, blended
   * (`TransparentPass.RenderSprites`). The caller has mirrored the camera, marked the leafs, bound the target and
   * written the frame uniforms.
   * @param entities The entities to draw.
   */
  static RenderMirroredScene(entities: Iterable<ClientEdict>): void {
    gl.enable(gl.CULL_FACE);
    SkyBox.Draw();
    R.#drawOpaqueWorldAndEntities(entities);
    TransparentPass.RenderSprites(entities);
  }

  /**
   * Draws what a reflection shows of the frame's own view (see `ScreenSpaceReflections`): the sky, the opaque world and
   * the opaque entities, without the view model, which is drawn with a projection of its own. The caller has bound and
   * cleared the target; the camera, the visibility and the uniforms are the frame's.
   */
  static RenderReflectedView(): void {
    gl.enable(gl.CULL_FACE);
    SkyBox.Draw();
    R.RenderOpaque();
  }

  /**
   * Draws the opaque world and then the opaque pass of a set of entities, with what is set up.
   * @param entities The entities to draw.
   */
  static #drawOpaqueWorldAndEntities(entities: Iterable<ClientEdict>): void {
    const worldEntity = clientRuntimeState.clientEntities.getEntity(0);

    if (worldEntity && worldEntity.model) {
      modelRendererRegistry.getRendererForModelClass(BrushModel)!.render(worldEntity.model, worldEntity, 0);
    }

    R.DrawEntities(entities);
  }

  /**
   * Renders one frame of the 3D view, with the `r_speeds` bookkeeping around it.
   */
  static RenderView() {
    // before anything of the frame is set up: the bake sets the camera and the target of its own and puts them back
    FrameProfiler.begin('env probes');
    EnvProbeBaker.Step();
    FrameProfiler.end();

    FrameProfiler.begin('scene');
    RenderStats.Reset();
    gl.clear(gl.COLOR_BUFFER_BIT + gl.DEPTH_BUFFER_BIT);
    R.RenderScene();
    if ((rendererCvars.speeds.value as SpeedsMode) >= SpeedsMode.SECTIONS) {
      RenderStats.Summarize();
    }
    FrameProfiler.end();
  }

  /**
   * Creates the console variables, then the resources and subsystems in the order they depend on each other.
   */
  static async Init() {
    rendererCvars.register();
    Frame.Init();
    FrameProfiler.Init();
    FrameBenchmark.Init();

    DefaultTextures.Init();
    Lightmaps.Init();
    LightStyles.Init();
    Particles.Init();
    Decals.Init();
    await ShaderPrograms.Init();

    // Register model renderers
    modelRendererRegistry.register(new BrushModelRenderer());
    modelRendererRegistry.register(new AliasModelRenderer());
    modelRendererRegistry.register(new SpriteModelRenderer());
    modelRendererRegistry.register(new MeshModelRenderer());
    modelRendererRegistry.register(new SkeletalModelRenderer(IQMModel));

    // Initialize post-process infrastructure (scene FBO with depth texture)
    // and register screen-space effects that resolve from that capture.
    PostProcess.init();
    PostProcess.addEffect(new BloomEffect());
    PostProcess.addEffect(new UnderwaterFogEffect());
    PostProcess.addEffect(new WarpEffect());
    PostProcess.addEffect(new ColorGradeEffect());
    PostProcess.addEffect(new BlurEffect());
    PostProcess.addEffect(new ColorShiftEffect());

    // Initialize shadow mapping (depth-only FBO + sun light)
    ShadowMap.init();

    DynamicLights.Init();
    EnvProbes.Init();

    R.ClearAll();
  }

  /**
   * Prepares the renderer for the map that was just loaded.
   */
  static NewMap() {
    R.PrepareModels();
    Lightmaps.ResetDynamic();

    // Reset the viewleafs so that the renderer will recalculate them on the next frame.
    Visibility.Reset();

    Fog.NewMap();
    ScreenSpaceReflections.invalidate();
    PlanarReflections.invalidate();
    SkyBox.Make();
    EnvProbes.NewMap(clientRuntimeState.worldmodel!); // after PrepareModels: batches are assigned from the display lists
  }

  /**
   * Releases what belongs to the current map, on a disconnect and before the next map.
   */
  static ClearAll() {
    LightStyles.Clear();

    Visibility.Reset();

    Lightmaps.Clear();

    Particles.Clear();
    Decals.Clear();
    SkyBox.Clear();
    EnvProbeBaker.Clear();
    EnvProbes.Clear();
    ScreenSpaceReflections.invalidate();
    PlanarReflections.invalidate();
  }

  /**
   * Prepares every model of the map for drawing: gives faces their place in the lightmap atlas, lets the model
   * renderers build their buffers, and uploads the atlas. The world is model 1, the rest are entity models.
   */
  static PrepareModels(): void {
    Lightmaps.Begin();

    const brushRenderer = modelRendererRegistry.getRendererForModelClass(BrushModel);
    const meshRenderer = modelRendererRegistry.getRendererForModelClass(MeshModel);
    console.assert(brushRenderer !== null, 'brush renderer required');
    console.assert(meshRenderer !== null, 'mesh renderer required');

    for (let i = 1; i < clientRuntimeState.model_precache.length; i++) {
      const currentmodel = clientRuntimeState.model_precache[i];

      // Handle brush models (BSP maps)
      if (currentmodel instanceof BrushModel) {
        Lightmaps.AddModel(currentmodel);
        // Use the brush renderer to prepare the model
        // Only model index 1 is the world model, all others are entity models
        brushRenderer!.prepareModel(currentmodel, i === 1);
      }

      // Handle mesh models (OBJ, IQM, etc.)
      if (currentmodel instanceof MeshModel) {
        meshRenderer!.prepareModel(currentmodel);
      }
    }

    Lightmaps.Upload();
  }

  /**
   * Prepares a model the server precached while the map runs, as {@link R.PrepareModels} does for the models of the
   * map. A brush model cannot be: its faces need room in the lightmap atlas, which is built once per map.
   * @returns Whether the model can be drawn.
   */
  static PrepareModel(model: BaseModel): boolean {
    if (model instanceof BrushModel) {
      return false;
    }

    if (model instanceof MeshModel) {
      const meshRenderer = modelRendererRegistry.getRendererForModelClass(MeshModel);
      console.assert(meshRenderer !== null, 'mesh renderer required');
      meshRenderer!.prepareModel(model);
    }

    return true;
  }
}

export default R;

eventBus.subscribe('client.disconnected', () => {
  R.ClearAll();
});
