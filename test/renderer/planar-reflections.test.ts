import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import PlanarReflections from '../../source/engine/client/renderer/scene/PlanarReflections.ts';
import type { PlanarSurface } from '../../source/engine/client/renderer/scene/PlanarSelection.ts';
import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import Visibility from '../../source/engine/client/renderer/scene/Visibility.ts';
import FrameUniforms from '../../source/engine/client/renderer/scene/FrameUniforms.ts';
import PostProcess from '../../source/engine/client/renderer/postprocess/PostProcess.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import { modelRendererRegistry } from '../../source/engine/client/renderer/models/ModelRendererRegistry.ts';
import GL, { GLRenderTexture, GLTextureArray } from '../../source/engine/client/GL.ts';
import DefaultTextures from '../../source/engine/client/renderer/resources/DefaultTextures.ts';
import R from '../../source/engine/client/R.ts';
import Host from '../../source/engine/common/Host.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { Plane } from '../../source/engine/common/model/BaseModel.ts';
import { Visibility as VisibilityData } from '../../source/engine/common/model/BSP.ts';
import Vector from '../../source/shared/Vector.ts';
import { patchMembers, useClientStateOf } from '../support/clientState.ts';
import { createMutableCvarStub } from '../support/cvarStub.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { createRecordingContext, type RecordingContext, createNamingProgram } from '../support/recordingContext.ts';
import RenderTarget from '../../source/engine/client/renderer/frame/RenderTarget.ts';

void describe('PlanarReflections.Render', () => {
  const previousContext = GL.gl;
  const previousAngles = Camera.refdef.viewangles.copy();
  const previousOrigin = Camera.refdef.vieworg.copy();
  // a pool at z = 0 seen from 64 units above it, in the lower half of the screen
  const water = new Plane(new Vector(0.0, 0.0, 1.0), 0.0);
  const program = createNamingProgram();
  let recording: RecordingContext = null!;
  let restores: Array<() => void> = [];
  let captured = true;
  let realtime = 0.0;
  let mirroredViews: { mirrored: boolean; rendering: boolean; pictureWhileDrawn: unknown[]; perspective: Float32Array }[] = [];
  let pvsReads = 0;
  let markings: string[] = [];

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);
    captured = true;
    realtime = 0.0;
    mirroredViews = [];
    pvsReads = 0;
    markings = [];

    const worldmodel = {
      numclusters: 1,
      visdata: null,
      leafTable: { contents: [0, -1] },
      getPvsByLeaf: () => {
        pvsReads++;
        return new VisibilityData(null);
      },
    };
    const brushRenderer = {
      collectPlanarSurfaces: (_world: unknown, _entities: unknown, _liquids: boolean, out: PlanarSurface[]) => {
        out.push({ plane: water, rect: { x0: 0.0, y0: 0.0, x1: 1.0, y1: 0.5 }, reflectance: 0.02, leafs: [1], mins: new Vector(-64.0, -64.0, 0.0), maxs: new Vector(64.0, 64.0, 0.0) });
      },
    };

    restores = [
      patchMembers(rendererCvars, {
        planarReflections: createMutableCvarStub(1),
        planarReflectionsDistance: createMutableCvarStub(0),
        planarReflectionsDebug: createMutableCvarStub(0),
        envProbe: createMutableCvarStub(1),
        envProbeEmissive: createMutableCvarStub(1),
        refractReflectScale: createMutableCvarStub(0.5),
      }),
      useClientStateOf({ state: { worldmodel, clientEntities: { iterateVisibleEntities: () => [], getHiddenBodyEntities: () => [] } } }),
      patchMembers(modelRendererRegistry, { getRendererForModelClass: () => brushRenderer }),
      patchMembers(PostProcess, { needsSceneCapture: () => captured }),
      patchMembers(Host, { get realtime() { return realtime; } }),
      patchMembers(Visibility, {
        viewleaf: 0,
        SaveMarking: () => {
          markings.push('save');
        },
        MarkRevealed: () => {
          markings.push('mirrored');
        },
        RestoreMarking: () => {
          markings.push('restore');
        },
      }),
      patchMembers(FrameUniforms, { Upload: () => undefined }),
      patchMembers(GL, { UseProgram: () => program, StreamFlush: () => undefined }),
      patchMembers(DefaultTextures, { null_texture: new GLRenderTexture(), emptyReflectionArray: new GLTextureArray() }),
      patchMembers(R, {
        RenderMirroredScene: () => {
          recording.log.length = 0;
          PlanarReflections.bind(program, water);
          mirroredViews.push({ mirrored: Camera.mirrored, rendering: PlanarReflections.rendering, pictureWhileDrawn: lastUniform('uPlanarReflection'), perspective: Float32Array.from(Camera.perspective) });
        },
      }),
    ];

    Camera.refdef.vieworg.setTo(0.0, 0.0, 64.0);
    Camera.refdef.viewangles.setTo(30.0, 0.0, 0.0);
    Camera.UpdateProjection(90.0, 1.0);
    Camera.UpdateView();
    Camera.SetFrustum();
    PlanarReflections.invalidate();
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }

    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
    Camera.refdef.vieworg.set(previousOrigin);
    Camera.refdef.viewangles.set(previousAngles);
    Camera.UpdateView();
  });

  /**
   * @param name A uniform.
   * @returns The values of its last `uniform1f`, `[]` when it was not set.
   */
  function lastUniform(name: string): unknown[] {
    return recording.invocations('uniform1f').filter((args) => args[0] === name).at(-1)?.slice(1) ?? [];
  }

  /**
   * Renders a frame of the pictures, a tenth of a second after the last one: the longest step a fade takes.
   */
  function frame(): void {
    realtime += 0.1;
    PlanarReflections.Render(640, 480);
  }

  /**
   * Renders the frames that fade the water's picture in: the first one takes no time, three more take 0.3 s.
   */
  function fadeIn(): void {
    for (let i = 0; i < 4; i++) {
      frame();
    }
  }

  /**
   * @returns The weight the water's next draw reads its picture with, 0 for none.
   */
  function pictureWeight(): number {
    recording.log.length = 0;
    PlanarReflections.bind(program, water);

    return lastUniform('uPlanarReflection')[0] as number;
  }

  void test('gives the water its picture once it has faded in', () => {
    fadeIn();

    assert.equal(mirroredViews.length, 4);
    assert.equal(pictureWeight(), 1.0);
    assert.equal(PlanarReflections.pictureCovers(water), true);
  });

  void test('a frame that is not captured ends the pictures instead of showing an older frame\'s', () => {
    // the bug this pins: R.RenderScene skipped Render without the capture, and bind kept handing out the last picture
    // at full weight, while pictureCovers kept the screen march off the plane
    fadeIn();
    captured = false;
    frame();

    assert.equal(mirroredViews.length, 4, 'no mirrored view is drawn');
    assert.equal(pictureWeight(), 0.0);
    assert.equal(PlanarReflections.pictureCovers(water), false);
  });

  void test('reads the PVS of a mirror\'s leafs once while they stay the same, and again on a new map', () => {
    fadeIn();
    assert.equal(pvsReads, 1, 'one leaf, read in the first frame only');

    PlanarReflections.invalidate();
    fadeIn();
    assert.equal(pvsReads, 2, 'the map may be another one');
  });

  void test('puts back the camera, the front face, the bound target, the viewport and the view\'s marking', () => {
    const scene = new RenderTarget({ name: 'scene', color: [{ storage: 'texture' }], depth: null });
    const forward = Camera.vpn.copy();

    scene.resize(640, 480);
    scene.bind();
    frame();

    assert.equal(mirroredViews.length, 1);
    assert.equal(Camera.mirrored, false);
    assert.deepEqual([...Camera.vpn], [...forward]);
    assert.equal(recording.calls('frontFace').at(-1), 'frontFace(CCW)', 'the mirrored view drew clockwise');
    assert.equal(RenderTarget.bound, scene);
    assert.equal(recording.calls('viewport').at(-1), 'viewport(0, 0, 640, 480)');
    // the view's marking is kept aside, the mirror marks what it sees, the view's comes back for the passes after
    assert.deepEqual(markings, ['save', 'mirrored', 'restore']);
    scene.free();
  });

  void test('draws the mirrored view mirrored and flagged, and gives a draw inside it no picture', () => {
    // a picture inside the mirrored view would be the one being drawn, or an older frame's of the same plane
    fadeIn();

    assert.deepEqual(mirroredViews.map((view) => [view.mirrored, view.rendering, view.pictureWhileDrawn[0]]), [
      [true, true, 0.0], [true, true, 0.0], [true, true, 0.0], [true, true, 0.0],
    ]);
    assert.equal(PlanarReflections.rendering, false);
  });

  void test('composes each picture with its mirrored view\'s projection, into both layers of the picture the water reads', () => {
    // the compose runs after Camera.EndMirror: with the frame's projection, whose near plane is not on the mirror, the
    // depths it linearizes for the blur would be wrong everywhere but on the axis
    fadeIn();

    const { gl } = recording;
    const composed = recording.invocations('uniformMatrix4fv').filter((args) => args[0] === 'uMirrorPerspective');

    assert.deepEqual(composed.map((args) => args[2]), mirroredViews.map((view) => view.perspective));
    assert.notDeepEqual(mirroredViews[0].perspective, Float32Array.from(Camera.perspective), 'the mirror is the near plane');

    const layers = recording.invocations('framebufferTextureLayer').filter((args) => args[3] === 0).slice(-2);

    assert.deepEqual(layers.map((args) => [args[1], args[4]]), [[gl.COLOR_ATTACHMENT0, 0], [gl.COLOR_ATTACHMENT1, 1]]);
    assert.equal(layers[0][2], layers[1][2], 'the picture and its depth are layers of one texture');

    PlanarReflections.bind(program, water);

    assert.equal(recording.invocations('bindTexture').at(-1)![1], layers[0][2]);
  });

  void test('frees the pictures a lowered budget no longer allows, and draws none', () => {
    fadeIn();

    rendererCvars.planarReflections.set(0);
    recording.log.length = 0;
    frame();

    assert.equal(mirroredViews.length, 4, 'no mirrored view is drawn');
    // the picture, the scene target's color, glow and depth, and the downsample's scratch: every texture made for it
    assert.equal(recording.calls('deleteTexture').length, 5);
    assert.equal(pictureWeight(), 0.0);
  });
});
