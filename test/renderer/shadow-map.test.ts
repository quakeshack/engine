/* eslint-disable @typescript-eslint/unbound-method -- these tests swap static methods of the renderer and put the original back, never calling it detached */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import { createCvarStub } from '../support/cvarStub.ts';
import { publishGlReady } from '../support/glEvents.ts';

import GL from '../../source/engine/client/GL.ts';
import ShadowMap from '../../source/engine/client/renderer/lighting/ShadowMap.ts';
import { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import { modelRendererRegistry } from '../../source/engine/client/renderer/models/ModelRendererRegistry.ts';
import { ModelRenderer } from '../../source/engine/client/renderer/models/ModelRenderer.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import type Cvar from '../../source/engine/common/Cvar.ts';
import { AliasModel } from '../../source/engine/common/model/AliasModel.ts';
import type { BaseModel } from '../../source/engine/common/model/BaseModel.ts';
import { BrushModel } from '../../source/engine/common/model/BSP.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import Vector from '../../source/shared/Vector.ts';
import { assertNear } from '../support/assertions.ts';
import { installEngineMocks } from '../support/withEngineMocks.ts';
import { createFakeRenderTarget } from '../support/renderTargets.ts';
import { createRenderedWorld } from '../support/bspTree.ts';
import { MaterialFlags } from '../../source/engine/client/renderer/models/Materials.ts';

// the passes of the frame check the real RenderTarget.bound, which the fake targets of these tests never are
beforeEach(() => {
  mock.method(console, 'assert', () => {});
});

afterEach(() => {
  mock.restoreAll();
});

/**
 * A world for the point light passes that draws nothing: one empty leaf under a root node whose plane is far away.
 * @returns The model.
 */
function createEmptyLitWorld(): BrushModel {
  return createRenderedWorld([{}], {
    opaqueVAO: {},
    planes: [{ normal: new Vector(1, 0, 0), dist: 1e8 }],
  }, [{ planeNum: 0, children: [~0, ~0] }]);
}

void describe('ShadowMap.renderPointLightShadow', () => {
  void test('limits entity casters to the active point light radius', () => {
    const previousGL = GL.gl;
    const previousBindVAO = GL.BindVAO;
    const previousUnbindVAO = GL.UnbindVAO;
    const previousUseProgram = GL.UseProgram;
    const previousPointDepthCubes = ShadowMap.pointDepthCubes;
    const previousPointLightOrigins = ShadowMap.pointLightOrigins;
    const previousPointLightRadii = ShadowMap.pointLightRadii;
    const previousPointLightActiveCount = ShadowMap.pointLightActiveCount;
    const previousPointLightOwners = Int32Array.from(ShadowMap.pointLightOwners);

    const collectCalls: unknown[][] = [];
    const renderCalls: unknown[][] = [];
    const pointLightOrigin = new Vector(128, -64, 32);
    const pointLightRadius = 192;
    const mockGl = {
      FRAMEBUFFER: 0,
      DEPTH_ATTACHMENT: 1,
      TEXTURE_CUBE_MAP_POSITIVE_X: 2,
      DEPTH_BUFFER_BIT: 3,
      DEPTH_TEST: 4,
      CULL_FACE: 5,
      bindFramebuffer() {},
      viewport() {},
      enable() {},
      colorMask() {},
      disable() {},
      uniform3f() {},
      uniformMatrix3fv() {},
      uniform3fv() {},
      uniform1f() {},
      framebufferTexture2D() {},
      clear() {},
      uniformMatrix4fv() {},
      drawArrays() {},
      cullFace() {},
    };
    const program = {
      uOrigin: null,
      uAngles: null,
      uLightSpaceMatrix: null,
    };

    const restoreEngineMocks = installEngineMocks({
      CL: {
        state: {
          worldmodel: createEmptyLitWorld(),
        },
      },
    });

    // The shadow pass calls only the context functions the mock has.
    GL.gl = mockGl as unknown as WebGL2RenderingContext;
    publishGlReady();

    GL.BindVAO = () => {};
    GL.UnbindVAO = () => {};
    GL.UseProgram = () => program as unknown as ReturnType<typeof GL.UseProgram>;
    mock.method(ShadowMap, 'collectShadowCasters', (...args: unknown[]) => {
      collectCalls.push(args);
      return new Map();
    });
    mock.method(ShadowMap, 'renderShadowCasters', (...args: unknown[]) => { renderCalls.push(args); });

    ShadowMap.pointTarget = createFakeRenderTarget('shadow-point');
    ShadowMap.pointDepthCubes = [{}] as unknown as typeof ShadowMap.pointDepthCubes;
    ShadowMap.pointLightOrigins = [pointLightOrigin];
    ShadowMap.pointLightRadii = [pointLightRadius];
    ShadowMap.pointLightActiveCount = 1;
    ShadowMap.pointLightOwners[0] = 42;

    try {
      ShadowMap.renderPointLightShadow();
    } finally {
      GL.UseProgram = previousUseProgram;
      GL.UnbindVAO = previousUnbindVAO;
      GL.BindVAO = previousBindVAO;
      ShadowMap.pointDepthCubes = previousPointDepthCubes;
      ShadowMap.pointLightOrigins = previousPointLightOrigins;
      ShadowMap.pointLightRadii = previousPointLightRadii;
      ShadowMap.pointLightActiveCount = previousPointLightActiveCount;
      ShadowMap.pointLightOwners.set(previousPointLightOwners);

      GL.gl = previousGL;
      if (previousGL) {
        publishGlReady();
      } else {
        eventBus.publish('gl.shutdown');
      }

      restoreEngineMocks();
    }

    // [cutoffOrigin, cutoffDistSq, lightOwner]: found once for the light, drawn into each of the six faces
    assert.deepEqual(collectCalls, [[pointLightOrigin, pointLightRadius * pointLightRadius, 42]]);
    assert.equal(renderCalls.length, 6);

    for (const [, , isPointLight, lightOrigin] of renderCalls) {
      assert.equal(isPointLight, true);
      assert.equal(lightOrigin, pointLightOrigin);
    }
  });

  void test('renders one cube per active point-light slot', () => {
    const previousGL = GL.gl;
    const previousBindVAO = GL.BindVAO;
    const previousUnbindVAO = GL.UnbindVAO;
    const previousUseProgram = GL.UseProgram;
    const previousPointDepthCubes = ShadowMap.pointDepthCubes;
    const previousPointLightOrigins = ShadowMap.pointLightOrigins;
    const previousPointLightRadii = ShadowMap.pointLightRadii;
    const previousPointLightActiveCount = ShadowMap.pointLightActiveCount;

    const collectCalls: unknown[][] = [];
    const renderCalls: unknown[][] = [];
    const origins = [
      new Vector(0, 0, 0),
      new Vector(64, 0, 0),
      new Vector(128, 0, 0),
    ];
    const radii = [100, 150, 200];
    const mockGl = {
      FRAMEBUFFER: 0,
      DEPTH_ATTACHMENT: 1,
      TEXTURE_CUBE_MAP_POSITIVE_X: 2,
      DEPTH_BUFFER_BIT: 3,
      DEPTH_TEST: 4,
      CULL_FACE: 5,
      bindFramebuffer() {},
      viewport() {},
      enable() {},
      colorMask() {},
      disable() {},
      uniform3f() {},
      uniformMatrix3fv() {},
      uniform3fv() {},
      uniform1f() {},
      framebufferTexture2D() {},
      clear() {},
      uniformMatrix4fv() {},
      drawArrays() {},
      cullFace() {},
    };
    const program = {
      uOrigin: null,
      uAngles: null,
      uLightSpaceMatrix: null,
    };

    const restoreEngineMocks = installEngineMocks({
      CL: {
        state: {
          worldmodel: createEmptyLitWorld(),
        },
      },
    });

    // The shadow pass calls only the context functions the mock has.
    GL.gl = mockGl as unknown as WebGL2RenderingContext;
    publishGlReady();

    GL.BindVAO = () => {};
    GL.UnbindVAO = () => {};
    GL.UseProgram = () => program as unknown as ReturnType<typeof GL.UseProgram>;
    mock.method(ShadowMap, 'collectShadowCasters', (...args: unknown[]) => {
      collectCalls.push(args);
      return new Map();
    });
    mock.method(ShadowMap, 'renderShadowCasters', (...args: unknown[]) => { renderCalls.push(args); });

    ShadowMap.pointTarget = createFakeRenderTarget('shadow-point');
    ShadowMap.pointDepthCubes = [{}, {}, {}] as unknown as typeof ShadowMap.pointDepthCubes;
    ShadowMap.pointLightOrigins = origins;
    ShadowMap.pointLightRadii = radii;
    ShadowMap.pointLightActiveCount = 3;

    try {
      ShadowMap.renderPointLightShadow();
    } finally {
      GL.UseProgram = previousUseProgram;
      GL.UnbindVAO = previousUnbindVAO;
      GL.BindVAO = previousBindVAO;
      ShadowMap.pointDepthCubes = previousPointDepthCubes;
      ShadowMap.pointLightOrigins = previousPointLightOrigins;
      ShadowMap.pointLightRadii = previousPointLightRadii;
      ShadowMap.pointLightActiveCount = previousPointLightActiveCount;

      GL.gl = previousGL;
      if (previousGL) {
        publishGlReady();
      } else {
        eventBus.publish('gl.shutdown');
      }

      restoreEngineMocks();
    }

    // 3 active slots × 6 faces each — each dlight gets its own independent
    // cube depth map instead of only the single strongest one casting a shadow.
    assert.deepEqual(collectCalls.map(([origin, distSq]) => [origin, distSq]), origins.map((origin, slot) => [origin, radii[slot] * radii[slot]]));
    assert.equal(renderCalls.length, 18);

    for (let slot = 0; slot < 3; slot++) {
      for (const [, , isPointLight, lightOrigin] of renderCalls.slice(slot * 6, slot * 6 + 6)) {
        assert.equal(isPointLight, true);
        assert.equal(lightOrigin, origins[slot]);
      }
    }
  });

  void test('skips world leaves that reference inline submodel faces', () => {
    const previousGL = GL.gl;
    const previousBindVAO = GL.BindVAO;
    const previousUnbindVAO = GL.UnbindVAO;
    const previousUseProgram = GL.UseProgram;
    const previousPointDepthCubes = ShadowMap.pointDepthCubes;
    const previousPointLightOrigins = ShadowMap.pointLightOrigins;
    const previousPointLightRadii = ShadowMap.pointLightRadii;
    const previousPointLightActiveCount = ShadowMap.pointLightActiveCount;

    const drawCalls: Array<[number, number]> = [];
    const mockGl = {
      FRAMEBUFFER: 0,
      DEPTH_ATTACHMENT: 1,
      TEXTURE_CUBE_MAP_POSITIVE_X: 2,
      DEPTH_BUFFER_BIT: 3,
      DEPTH_TEST: 4,
      CULL_FACE: 5,
      bindFramebuffer() {},
      viewport() {},
      enable() {},
      colorMask() {},
      disable() {},
      uniform3f() {},
      uniformMatrix3fv() {},
      uniform3fv() {},
      uniform1f() {},
      framebufferTexture2D() {},
      clear() {},
      uniformMatrix4fv() {},
      drawArrays(_mode: number, first: number, count: number) {
        drawCalls.push([first, count]);
      },
      cullFace() {},
    };
    const program = {
      uOrigin: null,
      uAngles: null,
      uLightSpaceMatrix: null,
    };

    // Two leaves drawing from the shared world display list: the first only
    // references a world face, the second references an inline submodel face
    // baked at map-compile position and must be skipped.
    const worldLeaf = { skychain: 1, cmds: [[0, 0, 12]], firstMarkSurface: 0, numMarkSurfaces: 1 };
    const submodelLeaf = { skychain: 1, cmds: [[0, 12, 6]], firstMarkSurface: 1, numMarkSurfaces: 1 };

    const restoreEngineMocks = installEngineMocks({
      CL: {
        state: {
          worldmodel: createRenderedWorld([worldLeaf, submodelLeaf], {
            opaqueVAO: {},
            faces: [{ submodel: false }, { submodel: true }],
            marksurfaces: [0, 1],
            textures: [{ flags: 0 }],
            // the plane x = 0 runs through the light, so it reaches both leafs
            planes: [{ normal: new Vector(1, 0, 0), dist: 0 }],
          }, [{ planeNum: 0, children: [~0, ~1] }]),
        },
      },
    });

    // The shadow pass calls only the context functions the mock has.
    GL.gl = mockGl as unknown as WebGL2RenderingContext;
    publishGlReady();

    GL.BindVAO = () => {};
    GL.UnbindVAO = () => {};
    GL.UseProgram = () => program as unknown as ReturnType<typeof GL.UseProgram>;
    mock.method(ShadowMap, 'collectShadowCasters', () => new Map());

    ShadowMap.pointTarget = createFakeRenderTarget('shadow-point');
    ShadowMap.pointDepthCubes = [{}] as unknown as typeof ShadowMap.pointDepthCubes;
    ShadowMap.pointLightOrigins = [new Vector(0, 0, 0)];
    ShadowMap.pointLightRadii = [128];
    ShadowMap.pointLightActiveCount = 1;

    try {
      ShadowMap.renderPointLightShadow();
    } finally {
      ShadowMap._submodelLeafFlags = null;
      ShadowMap._submodelLeafFlagsModel = null;
      GL.UseProgram = previousUseProgram;
      GL.UnbindVAO = previousUnbindVAO;
      GL.BindVAO = previousBindVAO;
      ShadowMap.pointDepthCubes = previousPointDepthCubes;
      ShadowMap.pointLightOrigins = previousPointLightOrigins;
      ShadowMap.pointLightRadii = previousPointLightRadii;
      ShadowMap.pointLightActiveCount = previousPointLightActiveCount;

      GL.gl = previousGL;
      if (previousGL) {
        publishGlReady();
      } else {
        eventBus.publish('gl.shutdown');
      }

      restoreEngineMocks();
    }

    // The world leaf is drawn once per cube face; the submodel leaf never.
    assert.equal(drawCalls.length, 6);
    for (const [first, count] of drawCalls) {
      assert.equal(first, 0);
      assert.equal(count, 12);
    }
  });
});

void describe('ShadowMap.collectPointLightRanges', () => {
  // Three leafs along x, split at x = 100 and x = 300: A (x < 100), B (100 to 300), C (x > 300). The display lists put
  // the chains texture by texture, leaf by leaf, so the chains of one texture in neighboring leafs touch.
  const leafA = { skychain: 2, cmds: [[0, 0, 6], [1, 21, 6]] };
  const leafB = { skychain: 2, cmds: [[0, 6, 12], [2, 27, 9]] };
  const leafC = { skychain: 1, cmds: [[0, 18, 3]] };

  /**
   *
   */
  /**
   * The world of the three leafs.
   * @returns The model.
   */
  function createLineWorld(): BrushModel {
    return createRenderedWorld([leafA, leafB, leafC], {
      textures: [{ flags: 0 }, { flags: MaterialFlags.MF_SKIP }, { flags: 0 }],
      planes: [{ normal: new Vector(1, 0, 0), dist: 100 }, { normal: new Vector(1, 0, 0), dist: 300 }],
    }, [
      { planeNum: 0, children: [1, ~0] },
      { planeNum: 1, children: [~2, ~1] },
    ]);
  }

  void test('draws only the leafs the light reaches, merging the chains that touch and leaving out skipped materials', () => {
    const ranges = ShadowMap.collectPointLightRanges(createLineWorld(), new Uint8Array(3), new Vector(0, 0, 0), 150);

    // A and B: texture 0 of both as one draw, texture 2 of B; C is 300 units away, texture 1 is MF_SKIP
    assert.deepEqual([...ranges], [0, 18, 27, 9]);
  });

  void test('a light beyond the last split reaches only the leaf it is in', () => {
    const ranges = ShadowMap.collectPointLightRanges(createLineWorld(), new Uint8Array(3), new Vector(400, 0, 0), 50);

    assert.deepEqual([...ranges], [18, 3]);
  });

  void test('leaves out the leafs of inline submodels', () => {
    const ranges = ShadowMap.collectPointLightRanges(createLineWorld(), Uint8Array.from([0, 1, 0]), new Vector(0, 0, 0), 150);

    assert.deepEqual([...ranges], [0, 6]);
  });
});

void describe('ShadowMap.buildPointFaceMatrix', () => {
  /**
   * Transforms a world-space point through the face matrix into NDC depth.
   * @param matrix column-major face view-projection matrix
   * @param x world-space x
   * @param y world-space y
   * @param z world-space z
   * @returns NDC depth in the [-1, 1] range
   */
  function ndcDepthAt(matrix: Float64Array, x: number, y: number, z: number): number {
    const clipZ = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
    const clipW = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
    return clipZ / clipW;
  }

  void test('maps the near plane and light radius to the full NDC depth range', () => {
    const previousOrigins = ShadowMap.pointLightOrigins;
    const previousRadii = ShadowMap.pointLightRadii;

    try {
      ShadowMap.pointLightOrigins = [new Vector(10, -20, 30)];
      ShadowMap.pointLightRadii = [300];
      ShadowMap.buildPointFaceMatrix(0, 0); // +X face, slot 0

      const m = ShadowMap.pointFaceMatrix;
      // POINT_NEAR = 1.0 in front of the light along +X → NDC z = -1
      assert.ok(Math.abs(ndcDepthAt(m, 10 + 1, -20, 30) - (-1.0)) < 1e-9);
      // light radius → NDC z = +1
      assert.ok(Math.abs(ndcDepthAt(m, 10 + 300, -20, 30) - 1.0) < 1e-9);
    } finally {
      ShadowMap.pointLightOrigins = previousOrigins;
      ShadowMap.pointLightRadii = previousRadii;
    }
  });

  void test('stored depth matches the analytic reconstruction used by the scene shaders', () => {
    const previousOrigins = ShadowMap.pointLightOrigins;
    const previousRadii = ShadowMap.pointLightRadii;

    try {
      ShadowMap.pointLightOrigins = [new Vector(0, 0, 0)];
      ShadowMap.pointLightRadii = [200];
      ShadowMap.buildPointFaceMatrix(0, 0); // +X face, slot 0

      const m = ShadowMap.pointFaceMatrix;
      const n = 1.0;
      const f = 200;

      for (const dist of [2, 25, 100, 199]) {
        // window-space depth as stored by the rasterizer (0.5 * ndc + 0.5)
        const stored = ndcDepthAt(m, dist, 0, 0) * 0.5 + 0.5;
        // shader-side reconstruction (zero receiver bias)
        const reconstructed = (f * (dist - n)) / ((f - n) * dist);
        assert.ok(Math.abs(stored - reconstructed) < 1e-9, `depth mismatch at distance ${dist}`);
      }
    } finally {
      ShadowMap.pointLightOrigins = previousOrigins;
      ShadowMap.pointLightRadii = previousRadii;
    }
  });

  void test('selects the correct slot origin/radius when building a non-zero slot', () => {
    const previousOrigins = ShadowMap.pointLightOrigins;
    const previousRadii = ShadowMap.pointLightRadii;

    try {
      ShadowMap.pointLightOrigins = [
        new Vector(0, 0, 0),
        new Vector(50, 0, 0),
      ];
      ShadowMap.pointLightRadii = [300, 120];
      ShadowMap.buildPointFaceMatrix(0, 1); // +X face, slot 1

      const m = ShadowMap.pointFaceMatrix;
      assert.ok(Math.abs(ndcDepthAt(m, 50 + 1, 0, 0) - (-1.0)) < 1e-9);
      assert.ok(Math.abs(ndcDepthAt(m, 50 + 120, 0, 0) - 1.0) < 1e-9);
    } finally {
      ShadowMap.pointLightOrigins = previousOrigins;
      ShadowMap.pointLightRadii = previousRadii;
    }
  });
});

void describe('ShadowMap.selectPointLights', () => {
  /**
   * Minimal duck-typed ClientDynamicLight-like mock: only the fields read by
   * selectPointLights() are populated.
   * @param origin
   * @param radius
   * @param color
   * @returns A mock ClientDynamicLight-like light.
   */
  function createMockDlight(origin: Vector, radius: number, color: Vector = new Vector(1, 1, 1), entity = 0): object {
    return {
      origin,
      radius,
      color,
      entity,
      isFree: () => radius <= 0,
    };
  }

  /**
   * Runs a callback with a minimal CL registry fixture exposing exactly
   * `dlights.length` dlight slots (padded with free/inactive lights beyond
   * that to match Def.limits.dlights).
   * @param dlights
   * @param callback
   */
  function withMockDlightRegistry(dlights: object[], callback: () => void) {
    const previousPointEnabled = ShadowMap.pointEnabled;

    const padded = dlights.slice();
    while (padded.length < 32) {
      padded.push(createMockDlight(new Vector(), 0));
    }

    const restoreEngineMocks = installEngineMocks({
      CL: {
        state: {
          clientEntities: { dlights: padded },
        },
      },
    });
    ShadowMap.pointEnabled = createCvarStub(1);

    try {
      callback();
    } finally {
      restoreEngineMocks();
      ShadowMap.pointEnabled = previousPointEnabled;
    }
  }

  void test('selects up to 3 strongest dlights, strongest first', () => {
    const previousActiveCount = ShadowMap.pointLightActiveCount;
    const previousIndices = Int32Array.from(ShadowMap.pointLightDlightIndices);

    const dlights = [
      createMockDlight(new Vector(0, 0, 100), 300),  // score 3.0
      createMockDlight(new Vector(0, 0, 50), 300),   // score 6.0 (strongest)
      createMockDlight(new Vector(0, 0, 200), 300),  // score 1.5
      createMockDlight(new Vector(0, 0, 150), 300),  // score 2.0
    ];

    try {
      withMockDlightRegistry(dlights, () => {
        const count = ShadowMap.selectPointLights(new Vector(0, 0, 0));

        assert.equal(count, 3);
        assert.equal(ShadowMap.pointLightActiveCount, 3);
        assert.equal(ShadowMap.pointLightDlightIndices[0], 1); // strongest
        assert.equal(ShadowMap.pointLightDlightIndices[1], 0);
        assert.equal(ShadowMap.pointLightDlightIndices[2], 3);
        assert.equal(ShadowMap.pointLightOrigins[0][2], 50);
        assert.equal(ShadowMap.pointLightRadii[0], 300);
      });
    } finally {
      ShadowMap.pointLightActiveCount = previousActiveCount;
      ShadowMap.pointLightDlightIndices.set(previousIndices);
    }
  });

  void test('remembers which entity each selected light belongs to, and 0 for the slots without a light', () => {
    const previousOwners = Int32Array.from(ShadowMap.pointLightOwners);
    const previousActiveCount = ShadowMap.pointLightActiveCount;
    const previousIndices = Int32Array.from(ShadowMap.pointLightDlightIndices);
    const dlights = [
      createMockDlight(new Vector(0, 0, 50), 300, new Vector(1, 1, 1), 17),
      createMockDlight(new Vector(0, 0, 400), 300),
    ];

    ShadowMap.pointLightOwners.fill(99);

    try {
      withMockDlightRegistry(dlights, () => {
        ShadowMap.selectPointLights(new Vector(0, 0, 0));

        assert.deepEqual(Array.from(ShadowMap.pointLightOwners), [17, 0, 0]);
      });
    } finally {
      ShadowMap.pointLightOwners.set(previousOwners);
      ShadowMap.pointLightActiveCount = previousActiveCount;
      ShadowMap.pointLightDlightIndices.set(previousIndices);
    }
  });

  void test('skips free (inactive) dlights', () => {
    const previousActiveCount = ShadowMap.pointLightActiveCount;
    const previousIndices = Int32Array.from(ShadowMap.pointLightDlightIndices);

    const dlights = [
      createMockDlight(new Vector(0, 0, 50), 0), // free — radius 0
      createMockDlight(new Vector(0, 0, 60), 300),
    ];

    try {
      withMockDlightRegistry(dlights, () => {
        const count = ShadowMap.selectPointLights(new Vector(0, 0, 0));

        assert.equal(count, 1);
        assert.equal(ShadowMap.pointLightDlightIndices[0], 1);
        assert.equal(ShadowMap.pointLightDlightIndices[1], -1);
      });
    } finally {
      ShadowMap.pointLightActiveCount = previousActiveCount;
      ShadowMap.pointLightDlightIndices.set(previousIndices);
    }
  });

  void test('returns 0 and clears indices when point shadows are disabled', () => {
    const previousActiveCount = ShadowMap.pointLightActiveCount;
    const previousIndices = Int32Array.from(ShadowMap.pointLightDlightIndices);
    const previousPointEnabled = ShadowMap.pointEnabled;

    const dlights = [createMockDlight(new Vector(0, 0, 50), 300)];

    try {
      withMockDlightRegistry(dlights, () => {
        ShadowMap.pointEnabled = createCvarStub(0);
        const count = ShadowMap.selectPointLights(new Vector(0, 0, 0));

        assert.equal(count, 0);
        assert.equal(ShadowMap.pointLightActiveCount, 0);
        assert.equal(ShadowMap.pointLightDlightIndices[0], -1);
        assert.equal(ShadowMap.pointLightDlightIndices[1], -1);
        assert.equal(ShadowMap.pointLightDlightIndices[2], -1);
      });
    } finally {
      ShadowMap.pointLightActiveCount = previousActiveCount;
      ShadowMap.pointLightDlightIndices.set(previousIndices);
      ShadowMap.pointEnabled = previousPointEnabled;
    }
  });

  void test('propagates each selected light color into pointLightColors', () => {
    const previousActiveCount = ShadowMap.pointLightActiveCount;
    const previousIndices = Int32Array.from(ShadowMap.pointLightDlightIndices);

    const lightColor = new Vector(0.2, 0.8, 0.4);
    const dlights = [createMockDlight(new Vector(0, 0, 50), 300, lightColor)];

    try {
      withMockDlightRegistry(dlights, () => {
        ShadowMap.selectPointLights(new Vector(0, 0, 0));

        assert.equal(ShadowMap.pointLightColors[0][0], lightColor[0]);
        assert.equal(ShadowMap.pointLightColors[0][1], lightColor[1]);
        assert.equal(ShadowMap.pointLightColors[0][2], lightColor[2]);
      });
    } finally {
      ShadowMap.pointLightActiveCount = previousActiveCount;
      ShadowMap.pointLightDlightIndices.set(previousIndices);
    }
  });

  void test('clears stale radii from slots that held a light last frame but are unused this frame', () => {
    // Regression test: an explosion dlight occupying slot 2 (because two
    // stronger lights held slots 0/1) must not leave a permanent unshadowed
    // glow behind once it expires and the active count drops, even though
    // the scene shaders derive their glow purely from radius (no separate
    // active-count uniform) — see selectPointLights()'s slot-clearing loop.
    const previousActiveCount = ShadowMap.pointLightActiveCount;
    const previousIndices = Int32Array.from(ShadowMap.pointLightDlightIndices);
    const previousRadii = ShadowMap.pointLightRadii.slice();

    try {
      const threeLights = [
        createMockDlight(new Vector(0, 0, 10), 400), // strongest -> slot 0
        createMockDlight(new Vector(0, 0, 20), 300), // slot 1
        createMockDlight(new Vector(0, 0, 30), 200), // weakest, e.g. the explosion -> slot 2
      ];

      withMockDlightRegistry(threeLights, () => {
        const count = ShadowMap.selectPointLights(new Vector(0, 0, 0));
        assert.equal(count, 3);
        assert.ok(ShadowMap.pointLightRadii[2] > 0, 'slot 2 should hold the explosion light');
      });

      // Next frame: only the strongest light remains (the other two, including
      // the explosion in slot 2, have died and are no longer candidates).
      const oneLight = [
        createMockDlight(new Vector(0, 0, 10), 400),
      ];

      withMockDlightRegistry(oneLight, () => {
        const count = ShadowMap.selectPointLights(new Vector(0, 0, 0));

        assert.equal(count, 1);
        assert.equal(ShadowMap.pointLightRadii[1], 0, 'stale slot 1 radius must be cleared');
        assert.equal(ShadowMap.pointLightRadii[2], 0, 'stale slot 2 radius (the expired explosion) must be cleared');
      });
    } finally {
      ShadowMap.pointLightActiveCount = previousActiveCount;
      ShadowMap.pointLightDlightIndices.set(previousIndices);
      ShadowMap.pointLightRadii.splice(0, ShadowMap.pointLightRadii.length, ...previousRadii);
    }
  });
});

void describe('ShadowMap.updateTopDownMatrix', () => {
  /**
   * Transforms a world-space point through the light-space matrix into NDC.
   * @param matrix column-major light-space view-projection matrix
   * @param x world-space x
   * @param y world-space y
   * @param z world-space z
   * @returns Clip-space coordinates.
   */
  function transform(matrix: Float64Array, x: number, y: number, z: number): {x: number, y: number, z: number, w: number} {
    return {
      x: matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
      y: matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
      z: matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
      w: matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15],
    };
  }

  void test('centers the frustum on the camera, independent of any entity or light', () => {
    const previousRange = ShadowMap.range;
    const previousYaw = ShadowMap.yaw;
    const previousPitch = ShadowMap.pitch;

    try {
      ShadowMap.range = createCvarStub(512);
      ShadowMap.yaw = createCvarStub(0);
      ShadowMap.pitch = createCvarStub(-90); // straight down

      ShadowMap.updateTopDownMatrix(new Vector(100, 200, 300));

      const m = ShadowMap.topdownMatrix;
      // The camera position itself must land at the center of the ortho
      // frustum (NDC x/y ≈ 0), regardless of range. Tolerance accounts for
      // the deliberate texel-snap on the frustum's translation (up to one
      // texel width, 2/TOPDOWN_SHADOW_SIZE in NDC, to stop the shadow from
      // shimmering as the camera moves continuously).
      const clip = transform(m, 100, 200, 300);
      const texelToleranceNdc = 2.0 / 2048 + 1e-6;
      assert.ok(Math.abs(clip.x / clip.w) < texelToleranceNdc, `expected NDC x≈0, got ${clip.x / clip.w}`);
      assert.ok(Math.abs(clip.y / clip.w) < texelToleranceNdc, `expected NDC y≈0, got ${clip.y / clip.w}`);
    } finally {
      ShadowMap.range = previousRange;
      ShadowMap.yaw = previousYaw;
      ShadowMap.pitch = previousPitch;
    }
  });

  void test('a point straight down from the camera stays centered horizontally with a straight-down pitch', () => {
    const previousRange = ShadowMap.range;
    const previousYaw = ShadowMap.yaw;
    const previousPitch = ShadowMap.pitch;

    try {
      ShadowMap.range = createCvarStub(512);
      ShadowMap.yaw = createCvarStub(0);
      ShadowMap.pitch = createCvarStub(-90);

      ShadowMap.updateTopDownMatrix(new Vector(0, 0, 0));

      const m = ShadowMap.topdownMatrix;
      const clip = transform(m, 0, 0, -200); // straight down from the camera
      assert.ok(Math.abs(clip.x / clip.w) < 1e-6, `expected NDC x≈0, got ${clip.x / clip.w}`);
      assert.ok(Math.abs(clip.y / clip.w) < 1e-6, `expected NDC y≈0, got ${clip.y / clip.w}`);
    } finally {
      ShadowMap.range = previousRange;
      ShadowMap.yaw = previousYaw;
      ShadowMap.pitch = previousPitch;
    }
  });

  void test('a point at the edge of the range maps close to the NDC boundary', () => {
    const previousRange = ShadowMap.range;
    const previousYaw = ShadowMap.yaw;
    const previousPitch = ShadowMap.pitch;

    try {
      ShadowMap.range = createCvarStub(256);
      ShadowMap.yaw = createCvarStub(0);
      ShadowMap.pitch = createCvarStub(-90);

      ShadowMap.updateTopDownMatrix(new Vector(0, 0, 0));

      const m = ShadowMap.topdownMatrix;
      // Looking straight down is a degenerate case for the "which world axis
      // is the frustum's right axis" question (see updateTopDownMatrix's
      // near-vertical fallback), so probe both horizontal world axes and
      // require at least one of them to hit the NDC boundary — whichever one
      // the fallback picked as "right" this time.
      const clipX = transform(m, 256, 0, -50);
      const clipY = transform(m, 0, 256, -50);
      const ndcMagnitudeX = Math.abs(clipX.x / clipX.w);
      const ndcMagnitudeY = Math.abs(clipY.x / clipY.w);
      const hitsBoundary = Math.abs(ndcMagnitudeX - 1.0) < 0.02 || Math.abs(ndcMagnitudeY - 1.0) < 0.02;
      assert.ok(hitsBoundary, `expected an offset of range along one horizontal axis to reach NDC x≈1, got x-offset→${ndcMagnitudeX}, y-offset→${ndcMagnitudeY}`);
    } finally {
      ShadowMap.range = previousRange;
      ShadowMap.yaw = previousYaw;
      ShadowMap.pitch = previousPitch;
    }
  });

  void test('stores the light travel direction for the shader-side surface-facing mask', () => {
    const previousRange = ShadowMap.range;
    const previousYaw = ShadowMap.yaw;
    const previousPitch = ShadowMap.pitch;

    try {
      ShadowMap.range = createCvarStub(512);
      ShadowMap.yaw = createCvarStub(0);
      ShadowMap.pitch = createCvarStub(-90); // straight down

      ShadowMap.updateTopDownMatrix(new Vector(0, 0, 0));

      // Straight down means the light travels along -Z.
      assertNear(ShadowMap.lightDir[0], 0, 1e-6);
      assertNear(ShadowMap.lightDir[1], 0, 1e-6);
      assertNear(ShadowMap.lightDir[2], -1, 1e-6);
    } finally {
      ShadowMap.range = previousRange;
      ShadowMap.yaw = previousYaw;
      ShadowMap.pitch = previousPitch;
    }
  });
});

void describe('ShadowMap.renderTopDownShadow', () => {
  /**
   * Builds a minimal mock gl/program pair sufficient for renderTopDownShadow
   * and returns the recorded draw calls.
   * @param onDrawArrays
   * @returns The mock GL context and shadow-brush program stub.
   */
  function createMockGl(onDrawArrays: (mode: number, first: number, count: number) => void): {mockGl: object, program: object} {
    const mockGl = {
      FRAMEBUFFER: 0,
      DEPTH_ATTACHMENT: 1,
      TEXTURE_2D: 2,
      DEPTH_BUFFER_BIT: 3,
      DEPTH_TEST: 4,
      CULL_FACE: 5,
      POLYGON_OFFSET_FILL: 6,
      FRONT: 7,
      bindFramebuffer() {},
      viewport() {},
      enable() {},
      disable() {},
      clear() {},
      colorMask() {},
      polygonOffset() {},
      cullFace() {},
      uniform3f() {},
      uniformMatrix3fv() {},
      uniformMatrix4fv() {},
      uniform1f() {},
      drawArrays: onDrawArrays,
    };
    const program = {
      uOrigin: null,
      uAngles: null,
      uLightSpaceMatrix: null,
    };
    return { mockGl, program };
  }

  void test('renders only entities, never world geometry, centered on the camera', () => {
    const previousGL = GL.gl;
    const previousRange = ShadowMap.range;
    const previousYaw = ShadowMap.yaw;
    const previousPitch = ShadowMap.pitch;
    const previousTopdownTarget = ShadowMap.topdownTarget;

    const drawCalls: Array<[number, number]> = [];
    const collectCalls: unknown[][] = [];
    const renderCalls: unknown[][] = [];
    const { mockGl } = createMockGl((_mode, first, count) => {
      drawCalls.push([first, count]);
    });

    // A worldmodel is present (shadows require an active map) but its leafs
    // must never be walked or drawn by this pass — a literal top-down ray
    // would be blocked by whatever roof is overhead, which would mark
    // virtually every indoor room "in shadow" all the time instead of just
    // the spots actually shadowed by something.
    const worldLeaf = { skychain: 1, cmds: [[0, 0, 12]], firstMarkSurface: 0, numMarkSurfaces: 1 };

    const restoreEngineMocks = installEngineMocks({
      CL: {
        state: {
          worldmodel: createRenderedWorld([worldLeaf], {
            opaqueVAO: {},
            faces: [{ submodel: false }],
            marksurfaces: [0],
            textures: [{ flags: 0 }],
          }),
        },
      },
    });

    // The shadow pass calls only the context functions the mock has.
    GL.gl = mockGl as unknown as WebGL2RenderingContext;
    publishGlReady();
    mock.method(ShadowMap, 'collectShadowCasters', (...args: unknown[]) => {
      collectCalls.push(args);
      return new Map();
    });
    mock.method(ShadowMap, 'renderShadowCasters', (...args: unknown[]) => { renderCalls.push(args); });

    ShadowMap.topdownTarget = createFakeRenderTarget('shadow-topdown');
    ShadowMap.range = createCvarStub(512);
    ShadowMap.yaw = createCvarStub(0);
    ShadowMap.pitch = createCvarStub(-90);

    const viewOrigin = new Vector(10, 20, 30);

    try {
      ShadowMap.renderTopDownShadow(viewOrigin);
    } finally {
      ShadowMap.range = previousRange;
      ShadowMap.yaw = previousYaw;
      ShadowMap.pitch = previousPitch;
      ShadowMap.topdownTarget = previousTopdownTarget;

      GL.gl = previousGL;
      if (previousGL) {
        publishGlReady();
      } else {
        eventBus.publish('gl.shutdown');
      }

      restoreEngineMocks();
    }

    // No world geometry is drawn into the depth map.
    assert.equal(drawCalls.length, 0);

    // Entities are rendered once, centered on the camera with a
    // range²-based cutoff, and not flagged as a point-light pass.
    assert.deepEqual(collectCalls, [[viewOrigin, 512 * 512]]);
    assert.equal(renderCalls.length, 1);
    assert.equal(renderCalls[0][2], false);
  });

  void test('does nothing when there is no worldmodel', () => {
    let bindFramebufferCalls = 0;

    const restoreEngineMocks = installEngineMocks({ CL: { state: { worldmodel: null } } });

    const previousGL = GL.gl;
    GL.gl = { bindFramebuffer() { bindFramebufferCalls++; } } as unknown as WebGL2RenderingContext;
    publishGlReady();

    try {
      ShadowMap.renderTopDownShadow(new Vector(0, 0, 0));
    } finally {
      GL.gl = previousGL;
      if (previousGL) {
        publishGlReady();
      } else {
        eventBus.publish('gl.shutdown');
      }
      restoreEngineMocks();
    }

    assert.equal(bindFramebufferCalls, 0);
  });
});

void describe('ShadowMap.renderTopDownBlockers', () => {
  void test('draws the opaque world surfaces of the revealed leafs into the blocker map, testing them against the caster map', () => {
    const previousGL = GL.gl;
    const previousBindVAO = GL.BindVAO;
    const previousUnbindVAO = GL.UnbindVAO;
    const previousUseProgram = GL.UseProgram;
    const previousRange = ShadowMap.range;
    const previousTopdownTarget = ShadowMap.topdownTarget;
    const previousBlockerTarget = ShadowMap.topdownBlockerTarget;
    const previousDepthTexture = ShadowMap.topdownDepthTexture;

    const log: string[] = [];
    const mockGl = {
      DEPTH_BUFFER_BIT: 0,
      DEPTH_TEST: 1,
      CULL_FACE: 2,
      FRONT: 3,
      SCISSOR_TEST: 4,
      bindFramebuffer() {},
      viewport() {},
      enable() {},
      disable() {},
      clearDepth(depth: number) {
        log.push(`clear depth to ${depth}`);
      },
      clear() {
        log.push('clear');
      },
      scissor(x: number, y: number, width: number, height: number) {
        log.push(`scissor ${x} ${y} ${width} ${height}`);
      },
      colorMask() {},
      cullFace() {},
      uniform3f() {},
      uniform1f() {},
      uniformMatrix3fv() {},
      uniformMatrix4fv() {},
      drawArrays(_mode: number, first: number, count: number) {
        log.push(`draw ${first} ${count}`);
      },
    };
    const casterUnit = 7;
    const program = { uOrigin: null, uAngles: null, uLightSpaceMatrix: null, uCasterEpsilon: null, tShadowMap: casterUnit };
    const casterMap = {
      bind(unit: number) {
        log.push(`bind caster map ${unit}`);
      },
    };

    // Textures: 0 opaque, 1 translucent (fence, glass), 2 skip. The last leaf is not revealed from the view leaf.
    const MF_TRANSPARENT = 1;
    const MF_SKIP = 8;
    const revealedLeaf = { skychain: 3, cmds: [[0, 0, 12], [1, 12, 6], [2, 18, 3]], visframe: 1 };
    const secondRevealedLeaf = { skychain: 1, cmds: [[0, 21, 9]], visframe: 1 };
    const hiddenLeaf = { skychain: 1, cmds: [[0, 30, 24]] };

    const restoreEngineMocks = installEngineMocks({
      CL: {
        state: {
          worldmodel: createRenderedWorld([revealedLeaf, secondRevealedLeaf, hiddenLeaf], {
            opaqueVAO: {},
            textures: [{ flags: 0 }, { flags: MF_TRANSPARENT }, { flags: MF_SKIP }],
          }),
        },
      },
    });

    // The pass calls only the context functions the mock has.
    GL.gl = mockGl as unknown as WebGL2RenderingContext;
    publishGlReady();
    GL.BindVAO = () => {};
    GL.UnbindVAO = () => {};
    GL.UseProgram = () => program as unknown as ReturnType<typeof GL.UseProgram>;

    ShadowMap.range = createCvarStub(512);
    ShadowMap.topdownTarget = createFakeRenderTarget('shadow-topdown', log);
    ShadowMap.topdownBlockerTarget = createFakeRenderTarget('shadow-topdown-blockers', log);
    ShadowMap.topdownDepthTexture = casterMap as unknown as typeof ShadowMap.topdownDepthTexture;
    // two casters' footprints, x, y, width, height
    ShadowMap.topdownFootprints.push(100, 200, 30, 40, 300, 50, 20, 10);

    try {
      ShadowMap.renderTopDownBlockers();
    } finally {
      ShadowMap.topdownFootprints.length = 0;
      GL.BindVAO = previousBindVAO;
      GL.UnbindVAO = previousUnbindVAO;
      GL.UseProgram = previousUseProgram;
      ShadowMap.range = previousRange;
      ShadowMap.topdownTarget = previousTopdownTarget;
      ShadowMap.topdownBlockerTarget = previousBlockerTarget;
      ShadowMap.topdownDepthTexture = previousDepthTexture;

      GL.gl = previousGL;
      if (previousGL) {
        publishGlReady();
      } else {
        eventBus.publish('gl.shutdown');
      }
      restoreEngineMocks();
    }

    // The caster map is read, never drawn to: the surfaces go into the blocker map, open (depth 1) only inside the
    // footprints and drawn within their bounds. Translucent surfaces let the shadow through and skip surfaces are
    // never drawn, so neither ends a shadow.
    assert.deepEqual(log, [
      'bind shadow-topdown-blockers',
      'clear depth to 0',
      'clear',
      'clear depth to 1',
      'scissor 100 200 30 40',
      'clear',
      'scissor 300 50 20 10',
      'clear',
      'scissor 100 50 220 190',
      `bind caster map ${casterUnit}`,
      'draw 0 12',
      'draw 21 9',
    ]);
  });

  void test('does nothing when no caster left a footprint', () => {
    const log: string[] = [];
    const previousBlockerTarget = ShadowMap.topdownBlockerTarget;
    const restoreEngineMocks = installEngineMocks({ CL: { state: { worldmodel: createRenderedWorld([]) } } });
    ShadowMap.topdownBlockerTarget = createFakeRenderTarget('shadow-topdown-blockers', log);

    try {
      ShadowMap.renderTopDownBlockers();
    } finally {
      ShadowMap.topdownBlockerTarget = previousBlockerTarget;
      restoreEngineMocks();
    }

    assert.deepEqual(log, []);
  });
});

void describe('ShadowMap.computeTopDownFootprint', () => {
  const previous = { range: ShadowMap.range, yaw: ShadowMap.yaw, pitch: ShadowMap.pitch };

  beforeEach(() => {
    ShadowMap.range = createCvarStub(512);
    ShadowMap.yaw = createCvarStub(0);
    ShadowMap.pitch = createCvarStub(-90);
  });

  afterEach(() => {
    ShadowMap.range = previous.range;
    ShadowMap.yaw = previous.yaw;
    ShadowMap.pitch = previous.pitch;
  });

  /**
   * A caster as far as the footprint reads it.
   * @returns The entity.
   */
  function createCaster(model: BaseModel, origin: Vector, angles: Vector = new Vector()): ClientEdict {
    return { model, lerp: { origin, angles } } as unknown as ClientEdict;
  }

  // 2048 texels over 2 * 512 world units
  const TEXELS_PER_UNIT = 2;

  void test('holds a rotated model whole, centered on its origin', () => {
    // the camera above the caster puts it at the center of the map
    ShadowMap.updateTopDownMatrix(new Vector(100, 50, 0));
    const model = new AliasModel('progs/soldier.mdl');
    model.mins = new Vector(-16, -16, -24);
    model.maxs = new Vector(16, 16, 40);

    const footprint = ShadowMap.computeTopDownFootprint(createCaster(model, new Vector(100, 50, 0), new Vector(0, 45, 0)))!;

    // a corner (16, 16, 40) of the bounds lies hypot(16, 16, 40) from the origin, in any rotation
    const reach = Math.hypot(16, 16, 40) * TEXELS_PER_UNIT;
    assert.ok(footprint[0] <= 1024 - reach && footprint[2] >= 1024 + reach, `x ${footprint[0]}..${footprint[2]}`);
    assert.ok(footprint[1] <= 1024 - reach && footprint[3] >= 1024 + reach, `y ${footprint[1]}..${footprint[3]}`);
    assert.ok(footprint[2] - footprint[0] < 2 * reach + 16, 'tight around the model');
  });

  // a door's bounds are in world space and its origin is 0 0 0: a square around the origin would cover the map
  void test('centers an unrotated brush entity on its bounds, not its origin', () => {
    ShadowMap.updateTopDownMatrix(new Vector(1032, 0, 0));
    const door = new BrushModel('*3');
    door.mins = new Vector(1000, -32, 0);
    door.maxs = new Vector(1064, 32, 64);

    const footprint = ShadowMap.computeTopDownFootprint(createCaster(door, new Vector(0, 0, 0)))!;

    // the door's center is under the camera, the center of the map
    assert.ok(footprint[0] <= 1024 - 32 * TEXELS_PER_UNIT && footprint[2] >= 1024 + 32 * TEXELS_PER_UNIT, `x ${footprint[0]}..${footprint[2]}`);
    assert.ok(footprint[2] - footprint[0] < 300, `x ${footprint[0]}..${footprint[2]}`);
  });

  void test('is clipped to the map, and nothing for a caster outside of it', () => {
    ShadowMap.updateTopDownMatrix(new Vector(0, 0, 0));
    const model = new AliasModel('progs/soldier.mdl');
    model.mins = new Vector(-16, -16, -24);
    model.maxs = new Vector(16, 16, 40);

    // 510 units from the camera along both axes reaches past the map's edges, whichever way they run
    const atEdge = ShadowMap.computeTopDownFootprint(createCaster(model, new Vector(510, 510, 0)))!;

    assert.ok(atEdge[0] === 0 || atEdge[2] === 2048, `x ${atEdge[0]}..${atEdge[2]}`);
    assert.ok(atEdge[1] === 0 || atEdge[3] === 2048, `y ${atEdge[1]}..${atEdge[3]}`);

    assert.equal(ShadowMap.computeTopDownFootprint(createCaster(model, new Vector(2000, 0, 0))), null);
  });
});

// A muzzle flash light sits at the weapon of its entity, 20 units ahead and 16 up. In the poses of shooting and running an arm
// or the weapon covers a large part of the light, and the model casts again once the flash flag, which keeps the entity out
// of the shadow passes, is gone after a frame while the light fades for another fraction of a second: the flash was blocked
// by the shooter's own model in some frames, and showed in others. Measured: the lit floor beside the player lost up to a
// third of its light in the attack frames of the player model.
void describe('ShadowMap.collectShadowCasters light owner', () => {
  const previousDrawEntities = rendererCvars.drawentities;
  let drawn: number[] = [];
  let restoreEngineMocks: () => void = () => {};

  /**
   * @param num The entity's number.
   * @param attachedTo The entity it is attached to.
   * @returns A server entity with a model, standing at the light.
   */
  function createCaster(num: number, attachedTo: ClientEdict | null = null): ClientEdict {
    const entity = new ClientEdict(num);
    const model = new AliasModel('progs/soldier.mdl');

    model.mins = new Vector(-16, -16, -24);
    model.maxs = new Vector(16, 16, 40);
    entity.model = model;
    entity.origin.setTo(0, 0, 0);
    entity.angles.setTo(0, 0, 0);
    entity.attachmentParent = attachedTo;

    return entity;
  }

  /**
   * Runs the caster pass of a point light for the entities that are on screen.
   * @param entities The entities on screen.
   * @param lightOwner The entity number the light belongs to.
   * @returns The numbers of the entities that were drawn as casters.
   */
  function cast(entities: ClientEdict[], lightOwner?: number): number[] {
    restoreEngineMocks = installEngineMocks({ CL: { state: { clientEntities: { iterateVisibleEntities: () => entities } } } });
    drawn = [];

    const origin = new Vector(0, 0, 0);

    ShadowMap.renderShadowCasters(ShadowMap.collectShadowCasters(origin, 192 * 192, lightOwner), new Float64Array(16), true, origin);

    return drawn;
  }

  beforeEach(() => {
    rendererCvars.drawentities = { value: 1 } as unknown as Cvar;
    modelRendererRegistry.register(new (class extends ModelRenderer {
      override getModelClass(): typeof BaseModel {
        return AliasModel;
      }

      override renderShadow(_model: BaseModel, entity: ClientEdict): void {
        drawn.push(entity.num);
      }
    })());
  });

  afterEach(() => {
    rendererCvars.drawentities = previousDrawEntities;
    modelRendererRegistry.clear();
    restoreEngineMocks();
  });

  void test('draws every caster for a light that belongs to no entity', () => {
    assert.deepEqual(cast([createCaster(5), createCaster(6)]), [5, 6]);
    assert.deepEqual(cast([createCaster(5), createCaster(6)], 0), [5, 6]);
  });

  void test('leaves out the entity the light belongs to and draws the others', () => {
    assert.deepEqual(cast([createCaster(5), createCaster(6), createCaster(7)], 6), [5, 7]);
  });

  void test('leaves out what is attached to the owner, a weapon and a flash on it, and not what is attached to something else', () => {
    const owner = createCaster(5);
    const weapon = createCaster(6, owner);
    const flash = createCaster(7, weapon);
    const bystander = createCaster(8);
    const bystandersHat = createCaster(9, bystander);

    assert.deepEqual(cast([owner, weapon, flash, bystander, bystandersHat], 5), [8, 9]);
  });
});
