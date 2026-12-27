import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';

import R from '../../source/engine/client/R.ts';
import GL from '../../source/engine/client/GL.ts';
import Cvar from '../../source/engine/common/Cvar.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { publishGlReady } from '../support/glEvents.ts';
import Frame from '../../source/engine/client/renderer/frame/Frame.ts';
import PostProcess from '../../source/engine/client/renderer/postprocess/PostProcess.ts';
import ScreenSpaceReflections from '../../source/engine/client/renderer/postprocess/ScreenSpaceReflections.ts';
import Particles from '../../source/engine/client/renderer/effects/Particles.ts';
import Decals from '../../source/engine/client/renderer/effects/Decals.ts';
import ShadowMap from '../../source/engine/client/renderer/lighting/ShadowMap.ts';
import DynamicLights from '../../source/engine/client/renderer/lighting/DynamicLights.ts';
import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import FrameUniforms from '../../source/engine/client/renderer/scene/FrameUniforms.ts';
import SkyBox from '../../source/engine/client/renderer/scene/SkyBox.ts';
import Visibility from '../../source/engine/client/renderer/scene/Visibility.ts';
import { createCvarStub } from '../support/cvarStub.ts';
import Lightmaps from '../../source/engine/client/renderer/lighting/Lightmaps.ts';
import LightStyles from '../../source/engine/client/renderer/lighting/LightStyles.ts';
import ShaderPrograms from '../../source/engine/client/renderer/programs/ShaderPrograms.ts';
import DefaultTextures from '../../source/engine/client/renderer/resources/DefaultTextures.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import { modelRendererRegistry } from '../../source/engine/client/renderer/models/ModelRendererRegistry.ts';
import type PostProcessEffect from '../../source/engine/client/renderer/postprocess/PostProcessEffect.ts';

/**
 * A stand-in for a WebGL context that creates objects for anything asked of it.
 * @returns The stand-in.
 */
function createFakeContext(): WebGL2RenderingContext {
  return new Proxy({}, {
    get: (_target, property) => (typeof property === 'string' && /^[A-Z_0-9]+$/.test(property) ? 0 : () => ({})),
  }) as unknown as WebGL2RenderingContext;
}

void describe('R.Init', () => {
  const previousContext = GL.gl;
  const previousVars = new Set(Object.keys(Cvar._vars));

  afterEach(() => {
    mock.restoreAll();
    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
    modelRendererRegistry.clear();

    for (const name of Object.keys(Cvar._vars)) {
      if (!previousVars.has(name)) {
        delete Cvar._vars[name];
      }
    }
  });

  /**
   * Runs `R.Init()` with everything that needs a real GL context replaced, and records what it did in order.
   * @returns The ordered steps and the names of the cvars it created, in creation order.
   */
  async function runInit(): Promise<{ steps: string[]; cvars: string[] }> {
    const steps: string[] = [];

    GL.gl = createFakeContext();
    mock.method(GL, 'CreateVAO', () => ({}) as WebGLVertexArrayObject);
    publishGlReady();

    mock.method(Frame, 'Init', () => { steps.push('frame'); });
    mock.method(DefaultTextures, 'Init', () => { steps.push('default textures'); });
    mock.method(Lightmaps, 'Init', () => { steps.push('lightmaps'); });
    mock.method(LightStyles, 'Init', () => { steps.push('lightstyles'); });
    mock.method(Particles, 'Init', () => { steps.push('particles'); });
    mock.method(Decals, 'Init', () => { steps.push('decals'); });
    mock.method(ShaderPrograms, 'Init', () => {
      steps.push('shaders');

      return Promise.resolve();
    });
    mock.method(PostProcess, 'init', () => { steps.push('postprocess'); });
    mock.method(PostProcess, 'addEffect', (effect: PostProcessEffect) => { steps.push(`effect ${effect.name}`); });
    mock.method(ShadowMap, 'init', () => { steps.push('shadowmap'); });
    mock.method(R, 'ClearAll', () => { steps.push('clear'); });
    mock.method(modelRendererRegistry, 'register', (renderer: object) => { steps.push(`renderer ${renderer.constructor.name}`); });

    await R.Init();

    return {
      steps,
      cvars: Object.keys(Cvar._vars).filter((name) => !previousVars.has(name)),
    };
  }

  // FrameUniforms no longer clamps gamma before it uploads it: the variable keeps its range itself
  void test('keeps gamma from 0.5 to 1, whoever sets it', async () => {
    await runInit();

    Cvar.Set('gamma', 2);
    assert.equal(rendererCvars.gamma.value, 1);

    Cvar.Set('gamma', 0.1);
    assert.equal(rendererCvars.gamma.value, 0.5);
  });

  void test('creates the console variables in a fixed order, which `cvarlist` shows', async () => {
    const { cvars } = await runInit();

    assert.deepEqual(cvars, [
      'r_waterwarp',
      'r_fullbright',
      'r_drawentities',
      'r_drawviewmodel',
      'r_drawturbulents',
      'r_novis',
      'r_speeds',
      'r_sprite_memory',
      'gl_polyblend',
      'gl_cshiftpercent',
      'gamma',
      'gl_flashblend',
      'gl_nocolors',
      'r_bloom',
      'r_bloom_strength',
      'r_bloom_sky_strength',
      'r_bloom_dlight_strength',
      'r_bloom_specular_strength',
      'r_bloom_downsample',
      'r_bloom_debug',
      'r_interpolation',
      'r_fog_color',
      'r_fog_start',
      'r_fog_end',
      'r_fog_density',
      'r_fog_mode',
      'r_underwater_fog_density',
      'r_refraction',
      'r_refraction_distance',
      'r_ssr',
      'r_ssr_rows',
      'r_ssr_debug',
      'r_planar_reflections',
      'r_refractreflect_scale',
      'r_planar_reflections_debug',
      'r_planar_reflections_distance',
      'r_envprobe',
      'r_envprobe_max',
      'r_envprobe_spacing',
      'r_envprobe_size',
      'r_envprobe_strength',
      'r_envprobe_emissive',
      'r_envprobe_entities',
      'r_envprobe_faces',
      'r_envprobe_variants',
      'r_envprobe_blend_distance',
      'r_envprobe_occlusion',
      'r_envprobe_ambient',
      'r_envprobe_probelight',
      'r_envprobe_parallax',
      'r_envprobe_debug',
    ]);
  });

  void test('sets up resources, then model renderers, then the effect stack, then the shadow map', async () => {
    const { steps } = await runInit();

    assert.deepEqual(steps, [
      'frame',
      'default textures',
      'lightmaps',
      'lightstyles',
      'particles',
      'decals',
      'shaders',
      'renderer BrushModelRenderer',
      'renderer AliasModelRenderer',
      'renderer SpriteModelRenderer',
      'renderer MeshModelRenderer',
      'renderer SkeletalModelRenderer',
      'postprocess',
      // the order effects are registered in is the order they resolve in
      'effect bloom',
      'effect underwater-fog',
      'effect warp',
      'effect color-grade',
      'effect blur',
      'effect color-shift',
      'shadowmap',
      'clear',
    ]);
  });

  void test('exposes the created console variables where the renderer reads them', async () => {
    await runInit();

    assert.equal(rendererCvars.bloom.name, 'r_bloom');
    assert.equal(rendererCvars.fog_mode.string, '-1');
    assert.equal(rendererCvars.drawentities.value, 1);
  });
});

void describe('R.RenderScene', () => {
  const previousContext = GL.gl;
  const previousShadows = ShadowMap.enabled;

  afterEach(() => {
    mock.restoreAll();
    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
    ShadowMap.enabled = previousShadows;
  });

  // the dynamic lightmap leaves out the lights that got a point shadow, so they are picked first; the small view is drawn
  // with the uniforms of the frame, or it lags behind the view, and before the scene's target is bound; the reflections
  // go over the opaque scene and under what is blended, which shares the copy of the depth they take after the opaque pass
  void test('runs the steps that depend on each other in order', () => {
    const steps: string[] = [];

    GL.gl = createFakeContext();
    publishGlReady();
    ShadowMap.enabled = createCvarStub(0);

    mock.method(Camera, 'SetFrustum', () => {});
    mock.method(ShadowMap, 'selectPointLights', () => {
      steps.push('select point lights');

      return 0;
    });
    mock.method(DynamicLights, 'Push', () => { steps.push('dynamic lightmap'); });
    mock.method(FrameUniforms, 'Upload', () => { steps.push('uniforms'); });
    mock.method(ScreenSpaceReflections, 'Render', () => { steps.push('small view'); });
    mock.method(R, 'SetupGL', () => { steps.push('scene target'); });
    mock.method(Visibility, 'MarkLeafs', () => {});
    mock.method(PostProcess, 'getEffect', () => null);
    mock.method(SkyBox, 'Draw', () => {});
    mock.method(R, 'DrawViewModel', () => { steps.push('view model'); });
    mock.method(R, 'DrawViewModelBlended', () => {});
    mock.method(R, 'RenderOpaque', () => { steps.push('opaque'); });
    mock.method(PostProcess, 'invalidateSceneDepthCopy', () => { steps.push('depth copy stale'); });
    mock.method(ScreenSpaceReflections, 'BeginOpaquePass', () => { steps.push('reflections on'); });
    mock.method(ScreenSpaceReflections, 'EndOpaquePass', () => { steps.push('reflections off'); });
    mock.method(R, 'RenderBlended', () => { steps.push('blended'); });

    R.RenderScene();

    assert.deepEqual(steps, ['select point lights', 'dynamic lightmap', 'uniforms', 'small view', 'scene target', 'view model', 'reflections on', 'opaque', 'reflections off', 'depth copy stale', 'blended']);
  });
});
