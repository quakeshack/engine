import { eventBus } from '../../../common/EventBus.ts';
import GL from '../../GL.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

/**
 * The table of shader programs the renderer draws with: each entry names the program, the uniforms and attributes
 * it declares and the samplers it reads, and `GL.CreateProgram` compiles and links it from the shader library.
 */
class ShaderPrograms {
  /**
   * Compiles and links every program and announces them with `renderer.shaders.initialized`.
   */
  static async Init(): Promise<void> {
    // rendering alias models
    await Promise.all([
      Promise.resolve(GL.CreateProgram('alias',
        ['uOrigin', 'uAngles', 'uViewOrigin', 'uViewAngles', 'uPerspective', 'uLightVec', 'uDynamicLightVec', 'uGamma', 'uAmbientLight', 'uShadeLight', 'uDynamicShadeLight', 'uInterpolation', 'uAlpha', 'uFogColor', 'uFogParams', 'uLightSpaceMatrix', 'uShadowEnabled', 'uShadowDarkness', 'uShadowMaxDepthNDC', 'uShadowBlockerBiasNDC', 'uShadowLightDir', 'uPointLightPos0', 'uPointLightRadius0', 'uPointLightPos1', 'uPointLightRadius1', 'uPointLightPos2', 'uPointLightRadius2', 'uPointShadowEnabled', 'uPointShadowBias', 'uPointShadowNormalBias', 'uBloomEmissiveScale', 'uProbeList[0]', 'uProbeFallback', 'uEnvProbeStrength', 'uEnvProbeDebug', 'uEnvProbeOcclusion', 'uEnvProbeBlendDistance', 'uEnvProbeParallax', 'uEnvProbeEntities', 'uEnvProbeAmbient', 'uEntityProbeWeights', 'uStaticHighlight', 'uTracedReflectionScale', 'uTracedReflectionDebug'],
        [
          ['aPositionA', gl.FLOAT, 3],
          ['aPositionB', gl.FLOAT, 3],
          ['aNormal', gl.FLOAT, 3],
          ['aTexCoord', gl.FLOAT, 2],
        ],
        ['tTexture', 'tLuminance', 'tShadowMap', 'tPointShadowMap0', 'tPointShadowMap1', 'tPointShadowMap2', 'tShadowBlockerMap', null, null, 'tTracedReflection', null, null, null, null, null, 'tEnvProbes', 'tEnvProbeData'])),

      // rendering mesh models (OBJ, IQM, GLTF)
      Promise.resolve(GL.CreateProgram('mesh',
        ['uOrigin', 'uAngles', 'uViewOrigin', 'uViewAngles', 'uPerspective', 'uLightVec', 'uDynamicLightVec', 'uGamma', 'uAmbientLight', 'uShadeLight', 'uDynamicShadeLight', 'uAlpha', 'uFogColor', 'uFogParams', 'uLightSpaceMatrix', 'uShadowEnabled', 'uShadowDarkness', 'uShadowMaxDepthNDC', 'uShadowBlockerBiasNDC', 'uShadowLightDir', 'uPointLightPos0', 'uPointLightRadius0', 'uPointLightPos1', 'uPointLightRadius1', 'uPointLightPos2', 'uPointLightRadius2', 'uPointShadowEnabled', 'uPointShadowBias', 'uPointShadowNormalBias', 'uBloomEmissiveScale', 'uProbeList[0]', 'uProbeFallback', 'uEnvProbeStrength', 'uEnvProbeDebug', 'uEnvProbeOcclusion', 'uEnvProbeBlendDistance', 'uEnvProbeParallax', 'uEnvProbeEntities', 'uEnvProbeAmbient', 'uEntityProbeWeights', 'uStaticHighlight', 'uTracedReflectionScale', 'uTracedReflectionDebug'],
        [
          ['aPosition', gl.FLOAT, 3],
          ['aTexCoord', gl.FLOAT, 2],
          ['aNormal', gl.FLOAT, 3],
        ],
        ['tTexture', 'tShadowMap', 'tPointShadowMap0', 'tPointShadowMap1', 'tPointShadowMap2', 'tShadowBlockerMap', null, null, null, 'tTracedReflection', null, null, null, null, null, 'tEnvProbes', 'tEnvProbeData'])),

      // rendering skeletal models (IQM): skinned in the vertex shader (skeletal-pose.glsl), lit like mesh models, with a glow layer and player color masks
      Promise.resolve(GL.CreateProgram('skeletal',
        ['uPose', 'uOrigin', 'uAngles', 'uViewOrigin', 'uViewAngles', 'uPerspective', 'uLightVec', 'uDynamicLightVec', 'uGamma', 'uAmbientLight', 'uShadeLight', 'uDynamicShadeLight', 'uAlpha', 'uShirtColor', 'uPantsColor', 'uFogColor', 'uFogParams', 'uLightSpaceMatrix', 'uShadowEnabled', 'uShadowDarkness', 'uShadowMaxDepthNDC', 'uShadowBlockerBiasNDC', 'uShadowLightDir', 'uPointLightPos0', 'uPointLightRadius0', 'uPointLightPos1', 'uPointLightRadius1', 'uPointLightPos2', 'uPointLightRadius2', 'uPointShadowEnabled', 'uPointShadowBias', 'uPointShadowNormalBias', 'uBloomEmissiveScale', 'uProbeList[0]', 'uProbeFallback', 'uEnvProbeStrength', 'uEnvProbeDebug', 'uEnvProbeOcclusion', 'uEnvProbeBlendDistance', 'uEnvProbeParallax', 'uEnvProbeEntities', 'uEnvProbeAmbient', 'uEntityProbeWeights', 'uStaticHighlight', 'uTracedReflectionScale', 'uTracedReflectionDebug'],
        [
          ['aPosition', gl.FLOAT, 3],
          ['aTexCoord', gl.FLOAT, 2],
          ['aNormal', gl.FLOAT, 3],
          ['aJoints', gl.FLOAT, 4],
          ['aJointWeights', gl.FLOAT, 4],
        ],
        // The shadow samplers sit on the units `brush` gives its own (10 to 14), not right behind the material layers.
        // A shadow texture has a compare mode a plain sampler2D rejects, and `brush` binds its tSpecular (7) and tNormal (8)
        // only for a world with a deluxemap, so a shadow texture left on one of them fails the world's draw in the next frame.
        ['tTexture', 'tGlow', 'tShirt', 'tPants', null, null, null, null, null, 'tTracedReflection', 'tShadowMap', 'tPointShadowMap0', 'tPointShadowMap1', 'tPointShadowMap2', 'tShadowBlockerMap', 'tEnvProbes', 'tEnvProbeData', 'tPoses'])),

      // rendering brush models (water is down below)
      Promise.resolve(GL.CreateProgram('brush',
        ['uOrigin', 'uAngles', 'uViewOrigin', 'uViewAngles', 'uPerspective', 'uLightVec', 'uDynamicLightVec', 'uGamma', 'uAmbientLight', 'uShadeLight', 'uDynamicShadeLight', 'uInterpolation', 'uLightstyleInterpolation', 'uAlpha', 'uFogColor', 'uFogParams', 'uPerformDotLighting', 'uHaveDeluxemap', 'uLightSpaceMatrix', 'uShadowEnabled', 'uShadowDarkness', 'uShadowMapSize', 'uShadowMaxDepthNDC', 'uShadowBlockerBiasNDC', 'uShadowLightDir', 'uPointLightPos0', 'uPointLightRadius0', 'uPointLightColor0', 'uPointLightPos1', 'uPointLightRadius1', 'uPointLightColor1', 'uPointLightPos2', 'uPointLightRadius2', 'uPointLightColor2', 'uPointShadowEnabled', 'uPointShadowBias', 'uPointShadowNormalBias', 'uBloomEmissiveScale', 'uBloomDlightScale', 'uBloomSpecularScale', 'uRoughness', 'uReflectivity', 'uProbeLight', 'uReflectMask', 'uStaticHighlight', 'uSpecularFactor', 'uProbeList[0]', 'uProbeFallback', 'uEnvProbeStrength', 'uEnvProbeDebug', 'uEnvProbeOcclusion', 'uEnvProbeBlendDistance', 'uEnvProbeParallax', 'uReflectDistort', 'uPlanarReflection', 'uPlanarReflectionDebug', 'uPlanarReflectionFade', 'uTracedReflectionScale', 'uTracedReflectionDebug'],
          [
            ['aPosition', gl.FLOAT, 3],
            ['aTexCoord', gl.FLOAT, 4],
            ['aLightStyle', gl.FLOAT, 4],
            ['aNormal', gl.FLOAT, 3],
            ['aTangent', gl.FLOAT, 3],
            ['aBitangent', gl.FLOAT, 3],
          ],
          ['tTextureA', 'tTextureB', 'tLightmap', 'tDlight', 'tLightStyleA', 'tLightStyleB', 'tLuminance', 'tSpecular', 'tNormal', 'tTracedReflection', 'tShadowMap', 'tPointShadowMap0', 'tPointShadowMap1', 'tPointShadowMap2', 'tShadowBlockerMap', 'tEnvProbes', 'tEnvProbeData', null, null, 'tPlanarReflection'])),

      // Translucent brush surfaces that refract what is behind them (MF_REFRACT); no shadow maps, see brush-refract.frag.
      // A sampler gets the unit of its index. tShadowMap is not sampled here and only keeps unit 10 as `brush` has it:
      // WebGL rejects a draw whose 2D shadow sampler finds a texture without compare mode, and the scene copies bound
      // to 11 to 13 meet only the cube shadow samplers of the other programs there, which read another target.
      Promise.resolve(GL.CreateProgram('brush-refract',
        ['uOrigin', 'uAngles', 'uViewOrigin', 'uViewAngles', 'uPerspective', 'uLightVec', 'uDynamicLightVec', 'uGamma', 'uAmbientLight', 'uShadeLight', 'uDynamicShadeLight', 'uInterpolation', 'uLightstyleInterpolation', 'uAlpha', 'uFogColor', 'uFogParams', 'uPerformDotLighting', 'uHaveDeluxemap', 'uLightSpaceMatrix', 'uShadowEnabled', 'uShadowDarkness', 'uShadowMapSize', 'uShadowMaxDepthNDC', 'uShadowLightDir', 'uPointLightPos0', 'uPointLightRadius0', 'uPointLightColor0', 'uPointLightPos1', 'uPointLightRadius1', 'uPointLightColor1', 'uPointLightPos2', 'uPointLightRadius2', 'uPointLightColor2', 'uPointShadowEnabled', 'uPointShadowBias', 'uPointShadowNormalBias', 'uBloomEmissiveScale', 'uBloomDlightScale', 'uBloomSpecularScale', 'uRoughness', 'uReflectivity', 'uProbeLight', 'uReflectMask', 'uStaticHighlight', 'uSpecularFactor', 'uProbeList[0]', 'uProbeFallback', 'uEnvProbeStrength', 'uEnvProbeDebug', 'uEnvProbeOcclusion', 'uEnvProbeBlendDistance', 'uEnvProbeParallax', 'uRefraction', 'uRefractionFade', 'uScreenSize', 'uHiZLevels', 'uScreenReflectionMaxLod', 'uSSR', 'uReflectDistort', 'uPlanarReflection', 'uPlanarReflectionDebug', 'uPlanarReflectionFade'],
          [
            ['aPosition', gl.FLOAT, 3],
            ['aTexCoord', gl.FLOAT, 4],
            ['aLightStyle', gl.FLOAT, 4],
            ['aNormal', gl.FLOAT, 3],
            ['aTangent', gl.FLOAT, 3],
            ['aBitangent', gl.FLOAT, 3],
          ],
          ['tTextureA', 'tTextureB', 'tLightmap', 'tDlight', 'tLightStyleA', 'tLightStyleB', 'tLuminance', 'tSpecular', 'tNormal', null, 'tShadowMap', 'tDepth', 'tSceneColor', null, null, 'tEnvProbes', 'tEnvProbeData', 'tScreenReflection', 'tHiZ', 'tPlanarReflection'])),

      // the two passes that turn a baked reflection probe face into the prefiltered cube map, see EnvProbeBaker
      Promise.resolve(GL.CreateProgram('envprobe-compose', ['uEmissiveScale', 'uPerspective'], [], ['tColor', 'tEmissive', 'tDepth'])),
      // joins a mirrored view of the scene into the picture a liquid reflects, see PlanarReflections
      Promise.resolve(GL.CreateProgram('planar-compose', ['uEmissiveScale', 'uMirrorPerspective'], [], ['tColor', 'tEmissive', 'tDepth'])),
      // the picture's levels for the blur, each from the one below, see PlanarReflections
      Promise.resolve(GL.CreateProgram('planar-downsample', ['uSourceLevel', 'uKaris'], [], ['tSource'])),
      // screen-space reflections, the passes of ScreenSpaceReflections in their order
      Promise.resolve(GL.CreateProgram('ssr-hiz', ['uHalve'], [], ['tSource'])),
      Promise.resolve(GL.CreateProgram('ssr-march',
        ['uViewOrigin', 'uViewAngles', 'uPerspective', 'uGamma', 'uFogColor', 'uEmissiveScale', 'uHiZLevels', 'uFrame'],
        [],
        ['tDepth', 'tHiZ', 'tColor', 'tEmissive', 'tReflection', 'tSurface'])),
      Promise.resolve(GL.CreateProgram('ssr-resolve',
        ['uViewOrigin', 'uViewAngles', 'uPerspective', 'uHistoryWeight', 'uPreviousViewOrigin', 'uPreviousViewAngles', 'uPreviousPerspective'],
        [],
        ['tHit', 'tRay', 'tHistory'])),
      // the picture liquids and glass reflect, made when the transparent pass asks for it, and its levels, made as the
      // planar picture's are (downsample-13tap.glsl)
      Promise.resolve(GL.CreateProgram('ssr-source',
        ['uPerspective', 'uGamma', 'uFogColor', 'uEmissiveScale', 'uTracedReflectionScale', 'uTracedReflectionDebug'],
        [],
        ['tColor', 'tEmissive', 'tDepth', 'tReflection', 'tSurface', 'tTracedReflection'])),
      Promise.resolve(GL.CreateProgram('ssr-downsample', ['uSourceLevel', 'uKaris'], [], ['tSource'])),
      Promise.resolve(GL.CreateProgram('envprobe-filter', ['uRoughness', 'uSourceSize'], [], ['tSource'])),
      // the light around a probe from six sides, see EnvProbeAmbient
      Promise.resolve(GL.CreateProgram('envprobe-ambient', ['uSourceLod'], [], ['tSource'])),

      // rendering dynamic lights
      Promise.resolve(GL.CreateProgram('dlight',
          ['uOrigin', 'uViewOrigin', 'uViewAngles', 'uPerspective', 'uRadius', 'uGamma'],
          [['aPosition', gl.FLOAT, 3]],
          [])),

      // rendering the player model (similar to alias model but with custom colors)
      Promise.resolve(GL.CreateProgram('player',
        ['uOrigin', 'uAngles', 'uViewOrigin', 'uViewAngles', 'uPerspective', 'uLightVec', 'uDynamicLightVec', 'uGamma', 'uAmbientLight', 'uShadeLight', 'uDynamicShadeLight', 'uInterpolation', 'uAlpha', 'uTop', 'uBottom', 'uFogColor', 'uFogParams', 'uLightSpaceMatrix', 'uShadowEnabled', 'uShadowDarkness', 'uShadowMaxDepthNDC', 'uShadowBlockerBiasNDC', 'uShadowLightDir', 'uPointLightPos0', 'uPointLightRadius0', 'uPointLightPos1', 'uPointLightRadius1', 'uPointLightPos2', 'uPointLightRadius2', 'uPointShadowEnabled', 'uPointShadowBias', 'uPointShadowNormalBias', 'uBloomEmissiveScale', 'uProbeList[0]', 'uProbeFallback', 'uEnvProbeStrength', 'uEnvProbeDebug', 'uEnvProbeOcclusion', 'uEnvProbeBlendDistance', 'uEnvProbeParallax', 'uEnvProbeEntities', 'uEnvProbeAmbient', 'uEntityProbeWeights', 'uStaticHighlight', 'uTracedReflectionScale', 'uTracedReflectionDebug'],
          [
            ['aPositionA', gl.FLOAT, 3],
            ['aPositionB', gl.FLOAT, 3],
            ['aNormal', gl.FLOAT, 3],
            ['aTexCoord', gl.FLOAT, 2],
          ],
          // tPlayer comes last, which gives the shadow samplers the units of the alias program. The blocker used to sit on
          // unit 7, brush's tSpecular, and a colored player turned the world black (see the skeletal program below).
          ['tTexture', 'tLuminance', 'tShadowMap', 'tPointShadowMap0', 'tPointShadowMap1', 'tPointShadowMap2', 'tShadowBlockerMap', 'tPlayer', null, 'tTracedReflection', null, null, null, null, null, 'tEnvProbes', 'tEnvProbeData'])),

      // for rendering sprites (usually effects)
      Promise.resolve(GL.CreateProgram('sprite',
        ['uViewOrigin', 'uViewAngles', 'uPerspective', 'uGamma', 'uFogColor', 'uFogParams', 'uInterpolation', 'uAlpha', 'uBlendMode', 'uLight', 'uBloomEmissiveScale'],
          [['aPosition', gl.FLOAT, 3], ['aTexCoord', gl.FLOAT, 3], ['aBlend', gl.FLOAT, 2]],
          ['tTexture'])),

      // for rendering decals
      Promise.resolve(GL.CreateProgram('decal',
        ['uViewOrigin', 'uViewAngles', 'uPerspective', 'uGamma', 'uFogColor', 'uFogParams'],
          [['aPosition', gl.FLOAT, 3], ['aTexCoord', gl.FLOAT, 2], ['aColor', gl.UNSIGNED_BYTE, 3, true]],
          ['tTexture'])),

      // for rendering particles (colored round dots)
      Promise.resolve(GL.CreateProgram('particle',
        ['uViewOrigin', 'uViewAngles', 'uPerspective', 'uGamma', 'uFogColor', 'uFogParams'],
          [['aOrigin', gl.FLOAT, 3], ['aCoord', gl.FLOAT, 2], ['aScale', gl.FLOAT, 1], ['aColor', gl.UNSIGNED_BYTE, 3, true]],
          [])),

      // rendering water brushes
      Promise.resolve(GL.CreateProgram('turbulent',
        ['uOrigin', 'uAngles', 'uViewOrigin', 'uViewAngles', 'uPerspective', 'uGamma', 'uTime', 'uInterpolation', 'uLightstyleInterpolation', 'uFogColor', 'uFogParams', 'uPerformDotLighting', 'uAlpha', 'uBloomEmissiveScale', 'uBloomDlightScale', 'uScreenSize', 'uWaterFogDensity', 'uCameraInside', 'uRefraction', 'uBloomSpecularScale', 'uReflection', 'uProbeList[0]', 'uProbeFallback', 'uEnvProbeStrength', 'uEnvProbeDebug', 'uEnvProbeOcclusion', 'uEnvProbeBlendDistance', 'uEnvProbeParallax', 'uHiZLevels', 'uScreenReflectionMaxLod', 'uSSR', 'uPlanarReflection', 'uPlanarReflectionDebug', 'uPlanarReflectionFade'],
          [
            ['aPosition', gl.FLOAT, 3],
            ['aTexCoord', gl.FLOAT, 4],
            ['aLightStyle', gl.FLOAT, 4],
            ['aNormal', gl.FLOAT, 3],
            ['aTangent', gl.FLOAT, 3],
            ['aBitangent', gl.FLOAT, 3],
          ],
          ['tTexture', 'tLuminance', 'tLightmap', 'tDlight', 'tLightStyleA', 'tLightStyleB', null, 'tDepth', 'tSceneColor', null, null, null, null, null, null, 'tEnvProbes', 'tEnvProbeData', 'tScreenReflection', 'tHiZ', 'tPlanarReflection'])),

      // depth-only pre-pass for turbulent surface boundary (underwater fog)
      Promise.resolve(GL.CreateProgram('turbulent-depth',
        ['uOrigin', 'uAngles', 'uViewOrigin', 'uViewAngles', 'uPerspective'],
        [['aPosition', gl.FLOAT, 3]],
        [])),

      // underwater fog post-process effect
      Promise.resolve(GL.CreateProgram('underwater-fog',
        ['uOrtho', 'uFogColor', 'uFogDensity', 'uPerspective'],
        [['aPosition', gl.FLOAT, 2], ['aTexCoord', gl.FLOAT, 2]],
        ['tScene', 'tDepth', 'tBoundaryDepth'])),

      // warp overlay effect
      Promise.resolve(GL.CreateProgram('warp',
          ['uOrtho', 'uTime'],
          [['aPosition', gl.FLOAT, 2], ['aTexCoord', gl.FLOAT, 2]],
          ['tTexture'])),

      Promise.resolve(GL.CreateProgram('color-grade',
        ['uOrtho', 'uTime', 'uSaturation', 'uContrast', 'uExposure', 'uTintColor', 'uTintStrength', 'uPulseStrength', 'uPulsePeriod'],
        [['aPosition', gl.FLOAT, 2], ['aTexCoord', gl.FLOAT, 2]],
        ['tTexture'])),

      Promise.resolve(GL.CreateProgram('blur',
        ['uOrtho', 'uDirection', 'uRadius'],
        [['aPosition', gl.FLOAT, 2], ['aTexCoord', gl.FLOAT, 2]],
        ['tTexture'])),

      Promise.resolve(GL.CreateProgram('bloom-extract',
        ['uOrtho', 'uTexelOffset'],
        [['aPosition', gl.FLOAT, 2], ['aTexCoord', gl.FLOAT, 2]],
        ['tTexture'])),

      Promise.resolve(GL.CreateProgram('bloom-blur',
        ['uOrtho', 'uTexelOffset'],
        [['aPosition', gl.FLOAT, 2], ['aTexCoord', gl.FLOAT, 2]],
        ['tTexture'])),

      Promise.resolve(GL.CreateProgram('bloom-metric',
        ['uOrtho', 'uCoverageThreshold'],
        [['aPosition', gl.FLOAT, 2], ['aTexCoord', gl.FLOAT, 2]],
        ['tTexture'])),

      Promise.resolve(GL.CreateProgram('bloom-adapt',
        ['uOrtho', 'uFrameTime', 'uSettleRate', 'uRecoverRate', 'uFirstFrame', 'uMinMultiplier', 'uBrightnessStart', 'uBrightnessEnd', 'uCoverageStart', 'uCoverageEnd'],
        [['aPosition', gl.FLOAT, 2], ['aTexCoord', gl.FLOAT, 2]],
        ['tMetric', 'tPrevious'])),

      Promise.resolve(GL.CreateProgram('bloom-composite',
        ['uOrtho', 'uStrength', 'uBloomTexelOffset'],
        [['aPosition', gl.FLOAT, 2], ['aTexCoord', gl.FLOAT, 2]],
        ['tScene', 'tBloom', 'tAdaptation'])),

      Promise.resolve(GL.CreateProgram('sky',
        ['uViewAngles', 'uPerspective', 'uScale', 'uGamma', 'uTime', 'uFogColor', 'uFogParams', 'uBloomEmissiveScale'],
        [['aPosition', gl.FLOAT, 3]],
        ['tSolid', 'tAlpha'])),

      Promise.resolve(GL.CreateProgram('sky-chain',
        ['uViewOrigin', 'uViewAngles', 'uPerspective'],
        [['aPosition', gl.FLOAT, 3]],
        [])),

      // the boxes of the planes that may reflect a picture, drawn in occlusion queries (PlanarOcclusion)
      Promise.resolve(GL.CreateProgram('occlusion-box',
        ['uViewOrigin', 'uViewAngles', 'uPerspective', 'uBoxMins', 'uBoxMaxs'],
        [['aPosition', gl.FLOAT, 3]],
        [])),

      // rendering volumetric fog brush volumes
      Promise.resolve(GL.CreateProgram('fog-volume',
        ['uOrigin', 'uAngles', 'uViewOrigin', 'uViewAngles', 'uPerspective', 'uGamma',
         'uFogVolumeColor', 'uFogVolumeDensity', 'uFogVolumeMaxOpacity',
         'uFogVolumeMins', 'uFogVolumeMaxs', 'uScreenSize',
         'uDlightCount',
         'uDlightPos[0]', 'uDlightPos[1]', 'uDlightPos[2]', 'uDlightPos[3]',
         'uDlightPos[4]', 'uDlightPos[5]', 'uDlightPos[6]', 'uDlightPos[7]',
         'uDlightColor[0]', 'uDlightColor[1]', 'uDlightColor[2]', 'uDlightColor[3]',
         'uDlightColor[4]', 'uDlightColor[5]', 'uDlightColor[6]', 'uDlightColor[7]'],
        [['aPosition', gl.FLOAT, 3]],
        ['tDepth', 'tLightProbe'])),

      // shadow depth pass for the top-down directional shadow
      Promise.resolve(GL.CreateProgram('shadow-brush',
        ['uOrigin', 'uAngles', 'uLightSpaceMatrix'],
        [['aPosition', gl.FLOAT, 3]],
        [])),

      // the world surfaces right below the top-down shadow's casters, which end the shadow (ShadowMap.renderTopDownBlockers)
      Promise.resolve(GL.CreateProgram('shadow-blocker',
        ['uOrigin', 'uAngles', 'uLightSpaceMatrix', 'uCasterEpsilon'],
        [['aPosition', gl.FLOAT, 3]],
        ['tShadowMap'])),

      // shadow depth pass for point light cube shadow mapping
      Promise.resolve(GL.CreateProgram('shadow-point',
        ['uOrigin', 'uAngles', 'uLightSpaceMatrix'],
        [['aPosition', gl.FLOAT, 3]],
        [])),

      // shadow depth pass for skeletal models (both passes), all casters of a model in one instanced draw
      Promise.resolve(GL.CreateProgram('shadow-skeletal',
        ['uLightSpaceMatrix'],
        [['aPosition', gl.FLOAT, 3], ['aJoints', gl.FLOAT, 4], ['aJointWeights', gl.FLOAT, 4], ['aPose', gl.FLOAT, 1]],
        ['tPoses'])),

      // shadow depth pass for alias models (frame interpolation)
      Promise.resolve(GL.CreateProgram('shadow-alias',
        ['uOrigin', 'uAngles', 'uLightSpaceMatrix', 'uInterpolation'],
        [['aPositionA', gl.FLOAT, 3], ['aPositionB', gl.FLOAT, 3]],
        [])),

      // point shadow depth pass for alias models (frame interpolation)
      Promise.resolve(GL.CreateProgram('shadow-alias-point',
        ['uOrigin', 'uAngles', 'uLightSpaceMatrix', 'uInterpolation'],
        [['aPositionA', gl.FLOAT, 3], ['aPositionB', gl.FLOAT, 3]],
        [])),

      // shadow depth pass for sprites (both passes), the vertex of 'sprite'; light passes through transparent pixels
      Promise.resolve(GL.CreateProgram('shadow-sprite',
        ['uLightSpaceMatrix', 'uCasterFade', 'uBlendMode'],
        [['aPosition', gl.FLOAT, 3], ['aTexCoord', gl.FLOAT, 3], ['aBlend', gl.FLOAT, 2]],
        ['tTexture'])),
    ]);

    eventBus.publish('renderer.shaders.initialized');
  }
}

export default ShaderPrograms;
