import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import Vector from '../../source/shared/Vector.ts';
import GL from '../../source/engine/client/GL.ts';
import R from '../../source/engine/client/R.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import EnvProbeBaker, { ENV_PROBE_FACE_ANGLES } from '../../source/engine/client/renderer/lighting/EnvProbeBaker.ts';
import EnvProbeAmbient from '../../source/engine/client/renderer/lighting/EnvProbeAmbient.ts';
import EnvProbes from '../../source/engine/client/renderer/lighting/EnvProbes.ts';
import LightSampler from '../../source/engine/client/renderer/lighting/LightSampler.ts';
import LightStyles from '../../source/engine/client/renderer/lighting/LightStyles.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import FrameUniforms from '../../source/engine/client/renderer/scene/FrameUniforms.ts';
import SkyBox from '../../source/engine/client/renderer/scene/SkyBox.ts';
import Visibility from '../../source/engine/client/renderer/scene/Visibility.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import { patchMembers, useClientStateOf } from '../support/clientState.ts';
import { createCvarStub } from '../support/cvarStub.ts';
import { createRecordingContext, type RecordingContext, createNamingProgram } from '../support/recordingContext.ts';
import { createEnvProbe } from '../support/envProbe.ts';
import { assertNear } from '../support/assertions.ts';

void describe('EnvProbeBaker.SizeOf and LevelsOf', () => {
  void test('clamps the face size to 32..256 and rounds it to a power of two', () => {
    assert.equal(EnvProbeBaker.SizeOf(64), 64);
    assert.equal(EnvProbeBaker.SizeOf(1), 32);
    assert.equal(EnvProbeBaker.SizeOf(1000), 256);
    assert.equal(EnvProbeBaker.SizeOf(100), 128);
    assert.equal(EnvProbeBaker.SizeOf(Number.NaN), 64);
  });

  void test('keeps mip levels down to 4 texels: five for 64, six for 128', () => {
    assert.equal(EnvProbeBaker.LevelsOf(64), 5);
    assert.equal(EnvProbeBaker.LevelsOf(128), 6);
    assert.equal(EnvProbeBaker.LevelsOf(32), 4);
  });
});

void describe('EnvProbeBaker.Step', () => {
  const previousContext = GL.gl;
  const previousPrograms = GL.programs;
  let recording: RecordingContext = null!;
  let restores: Array<() => void> = [];
  let faces: { angles: number[]; origin: number[]; fov: number[]; viewleaf: number | null; baking: boolean; levelsCleared: boolean }[] = [];
  let styleCalls: string[] = [];
  let failInFace = -1;
  let lightPointColor: [number, number, number] = [0, 0, 0];
  let measured: { size: number; out: Float32Array; facesRenderedBefore: number }[] = [];
  let landed: Float32Array[] = [];

  const probeOrigin = new Vector(100, 200, 300);

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);
    faces = [];
    styleCalls = [];
    measured = [];
    landed = [];
    failInFace = -1;
    lightPointColor = [128, 128, 128];

    const program = createNamingProgram();

    restores = [
      useClientStateOf({
        state: {
          time: 0,
          worldmodel: { getPvsByLeaf: () => ({ isRevealed: () => true }) },
          clientEntities: { static_entities: [], entities: [], lightstyle: Array.from({ length: 64 }, () => '') },
        },
      }),
      patchMembers(rendererCvars, {
        envProbe: createCvarStub(1),
        envProbeSize: createCvarStub(64),
        envProbeEmissive: createCvarStub(3),
        envProbeFaces: createCvarStub(1),
        envProbeVariants: createCvarStub(4),
        fullbright: createCvarStub(0),
      }),
      patchMembers(R, {
        RenderProbeScene: () => {
          faces.push({
            angles: [...Camera.refdef.viewangles],
            origin: [...Camera.refdef.vieworg],
            fov: [Camera.refdef.fov_x, Camera.refdef.fov_y],
            viewleaf: Visibility.viewleaf,
            baking: EnvProbeBaker.baking,
            levelsCleared: true,
          });

          if (faces.length - 1 === failInFace) {
            throw new Error('a renderer failed');
          }
        },
      }),
      patchMembers(EnvProbeAmbient, {
        Measure: (_scratch: unknown, size: number, _hdr: boolean, out: Float32Array) => {
          measured.push({ size, out, facesRenderedBefore: faces.length });
        },
        Poll: () => landed,
        Cancel: () => undefined,
      }),
      patchMembers(Visibility, { MarkLeafs: () => undefined }),
      patchMembers(FrameUniforms, { Upload: () => undefined }),
      patchMembers(LightStyles, { BeginBake: () => { styleCalls.push('begin'); }, EndBake: () => { styleCalls.push('end'); } }),
      patchMembers(LightSampler, {
        LightPoint: () => {
          styleCalls.push('light');

          return [new Vector(...lightPointColor), new Vector(0, 0, 0)];
        },
      }),
      patchMembers(GL, { UseProgram: () => program, StreamFlush: () => undefined }),
    ];

    Camera.refdef.vieworg.setTo(1, 2, 3);
    Camera.refdef.viewangles.setTo(10, 20, 0);
    Camera.refdef.fov_x = 100;
    Camera.refdef.fov_y = 75;
    Camera.UpdateProjection(75, 1.5);
    Visibility.viewleaf = 3;

    EnvProbes.Clear();
    EnvProbes.probes.push(createEnvProbe({ origin: probeOrigin, leaf: 7 }));
  });

  afterEach(() => {
    EnvProbeBaker.Clear();
    EnvProbes.probes.length = 0;

    for (const restore of restores.reverse()) {
      restore();
    }

    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
    GL.programs = previousPrograms;
  });

  void test('gl.shutdown drops the bake targets and the kept bakes without touching the context', () => {
    // the bug this pins: the handler freed the targets through a RenderTarget whose context was already gone, threw,
    // and the event bus skipped every gl.shutdown listener after it
    EnvProbeBaker.Step();
    assert.ok(EnvProbeBaker.memoryBytes > 0, 'a bake is kept');
    recording.log.length = 0;

    assert.doesNotThrow(() => { eventBus.publish('gl.shutdown'); });
    assert.deepEqual(recording.log.filter((line) => line.startsWith('delete')), []);
    assert.equal(EnvProbeBaker.memoryBytes, 0);
  });

  void test('renders the six faces of a new probe in one frame, from its origin, looking through each face', () => {
    EnvProbeBaker.Step();

    assert.equal(faces.length, 6);
    assert.deepEqual(faces.map((face) => face.angles), ENV_PROBE_FACE_ANGLES.map((angles) => [...angles]));
    assert.ok(faces.every((face) => face.origin.every((value, axis) => value === probeOrigin[axis])));
    assert.ok(faces.every((face) => face.fov[0] === 90 && face.fov[1] === 90));
    assert.ok(faces.every((face) => face.viewleaf === 7 && face.baking));

    const [probe] = EnvProbes.probes;

    assert.ok(probe.baked);
    assert.notEqual(probe.bake, null);
    assert.equal(probe.maxLod, 4, 'a 64 texel probe has five levels');
  });

  void test('leaves the camera, the view leaf and the baking flag as the frame had them', () => {
    const projection = [Camera.perspective[0], Camera.perspective[5]];

    EnvProbeBaker.Step();

    assert.deepEqual([...Camera.refdef.vieworg], [1, 2, 3]);
    assert.deepEqual([...Camera.refdef.viewangles], [10, 20, 0]);
    assert.deepEqual([Camera.refdef.fov_x, Camera.refdef.fov_y], [100, 75]);
    assert.deepEqual([Camera.perspective[0], Camera.perspective[5]], projection);
    assert.equal(Visibility.viewleaf, 3);
    assert.equal(Visibility.oldviewleaf, null, 'the view has to mark its own leafs again');
    assert.equal(EnvProbeBaker.baking, false);
  });

  void test('puts everything back when a face fails, and does not bake the probe on', () => {
    failInFace = 2;

    assert.throws(() => { EnvProbeBaker.Step(); }, /a renderer failed/);

    assert.deepEqual([...Camera.refdef.vieworg], [1, 2, 3]);
    assert.equal(Visibility.viewleaf, 3);
    assert.equal(EnvProbeBaker.baking, false);
    assert.deepEqual(styleCalls.filter((call) => call === 'begin').length, styleCalls.filter((call) => call === 'end').length, 'the lightstyles were left baked');
    assert.equal(EnvProbes.probes[0].baked, false);
  });

  void test('has nothing to do once every probe is baked', () => {
    EnvProbeBaker.Step();
    faces.length = 0;

    EnvProbeBaker.Step();

    assert.equal(faces.length, 0);
  });

  // a layer of a 64 texel probe is 128 wide with five levels: 16384 + 4096 + 1024 + 256 + 64 texels
  const LAYER_TEXELS = 21824;
  // the scratch cube keeps 7 levels of 64: 6 faces x 5461 texels; the bake target two RGBA16F colors and a 4 byte depth
  const BAKE_RESOURCES = 6 * 5461 * 8 + 64 * 64 * (8 * 2 + 4);
  // a row of the data texture: 9 RGBA32F texels
  const DATA_ROW = 9 * 16;

  void test('stores the probes as layers of one RGBA16F array, twice a face wide, with the levels of the cube', () => {
    EnvProbeBaker.Step();

    const arrays = recording.calls('texStorage3D');

    assert.deepEqual(arrays, ['texStorage3D(TEXTURE_2D_ARRAY, 5, RGBA16F, 128, 128, 1)']);
    assert.ok(!recording.calls('texStorage2D').some((call) => call.includes('TEXTURE_CUBE_MAP, 5,')), 'no cube map per probe any more');
    assert.equal(EnvProbeBaker.memoryBytes, LAYER_TEXELS * 8 + DATA_ROW + BAKE_RESOURCES);
  });

  void test('a change of the glow factor bakes over the shown layer and keeps no copy of the stale bake', () => {
    // the bug this pins: with r_envprobe_variants above 1 the stale bake was copied out into a texture of its own that
    // no state could find again, one full mip chain per probe
    EnvProbeBaker.Step();
    restores.push(patchMembers(rendererCvars, { envProbeEmissive: createCvarStub(5) }));

    for (let face = 0; face < 6; face++) {
      EnvProbeBaker.Step();
    }

    assert.equal(EnvProbes.probes[0].baked, true);
    assert.equal(EnvProbeBaker.memoryBytes, LAYER_TEXELS * 8 + DATA_ROW + BAKE_RESOURCES);
  });

  void test('filters a bake into the layer of its probe, one quad per level at the size of the level', () => {
    EnvProbeBaker.Step();

    const storage = recording.log.indexOf('texStorage3D(TEXTURE_2D_ARRAY, 5, RGBA16F, 128, 128, 1)');
    const array = /texture \d+/.exec(recording.log.slice(0, storage).findLast((line) => line.startsWith('bindTexture(TEXTURE_2D_ARRAY'))!)![0];
    const filterStart = recording.log.findIndex((line) => line.startsWith('framebufferTextureLayer('));
    const filter = recording.log.slice(filterStart).filter((line) => line.startsWith('framebufferTextureLayer(') || line.startsWith('viewport(') || line.startsWith('drawArrays('));

    // level, then layer: the probe is layer 0
    assert.deepEqual(filter.slice(0, 15), [0, 1, 2, 3, 4].flatMap((level) => [
      `framebufferTextureLayer(FRAMEBUFFER, COLOR_ATTACHMENT0, ${array}, ${level}, 0)`,
      `viewport(0, 0, ${128 >> level}, ${128 >> level})`,
      'drawArrays(4, 0, 3)',
    ]));
  });

  void test('writes the data row of a probe when its bake finishes, with its origin, box and light', () => {
    EnvProbeBaker.Step();

    const rows = recording.invocations('texSubImage2D').filter((call) => call[4] === 9 && call[5] === 1);
    const row = rows.at(-1)![8] as Float32Array;

    assert.equal(rows.at(-1)![3], 0, 'the row of probe 0');
    // the box is read twice by the shader: projected onto, and weighed by (1 inside it)
    assert.deepEqual([...row.subarray(0, 12)], [100, 200, 300, 4, 0, 0, 0, 1, 1, 1, 1, 0], 'origin, last level; box mins, light; box maxs');
  });

  void test('writes the data row of the probe that shows a cube when its readback lands, and no other', () => {
    EnvProbeBaker.Step();

    const rowsBefore = recording.calls('texSubImage2D').length;

    EnvProbeBaker.Step();
    assert.equal(recording.calls('texSubImage2D').length, rowsBefore);

    landed = [measured[0].out];
    measured[0].out.fill(0.5);
    EnvProbeBaker.Step();

    const written = recording.invocations('texSubImage2D').slice(rowsBefore);

    assert.deepEqual(written.map((call) => call[3]), [0], 'the row of probe 0 alone');
    assert.deepEqual([...(written[0][8] as Float32Array).subarray(12, 16)], [0.5, 0.5, 0.5, 0], 'the +X color of the ambient cube');
  });

  void test('writes no row and no uniforms for a landed cube no probe shows (a kept variant)', () => {
    EnvProbeBaker.Step();

    let resets = 0;
    const rowsBefore = recording.calls('texSubImage2D').length;

    restores.push(patchMembers(EnvProbes, { resetBinds: () => { resets++; } }));
    landed = [new Float32Array(18)];
    EnvProbeBaker.Step();

    assert.equal(recording.calls('texSubImage2D').length, rowsBefore);
    assert.equal(resets, 0);
  });

  void test('keeps the depth of a face as a texture and gives the compose pass that depth and the projection of the face', () => {
    // the projection is a plain array that the restore overwrites, so the call has to be looked at when it is made
    const uploaded: number[][] = [];
    const watching = new Proxy(recording.gl, {
      get: (target, property: string) => (property === 'uniformMatrix4fv'
        ? (location: unknown, transpose: boolean, matrix: number[]) => { uploaded.push([matrix[0], matrix[5]]); }
        : Reflect.get(target, property) as unknown),
    });

    GL.gl = watching;
    publishGlReady(watching);
    EnvProbeBaker.Step();

    assert.ok(recording.calls('texImage2D').some((call) => call.includes('DEPTH_COMPONENT24')), 'the bake target allocates a depth texture, not a renderbuffer');
    assert.ok(uploaded.length >= 6, 'every face uploads a projection to the compose pass');
    // a 90 degree square frustum has a scale of 1; the view that is restored afterwards (75 degrees, 1.5) does not
    assert.ok(uploaded.every(([x, y]) => Math.abs(x - 1) < 1e-6 && Math.abs(y - 1) < 1e-6), `the faces use their own projection: ${JSON.stringify(uploaded)}`);
    assert.ok(Math.abs(Camera.perspective[5] - 1) > 0.1, 'the view projection is back');
  });

  void test('bakes the lightstyles at their mean around every face', () => {
    EnvProbeBaker.Step();

    // one measurement of the light at the probe, then one begin/end pair per face
    assert.deepEqual(styleCalls.filter((call) => call !== 'light'), ['begin', 'end', 'begin', 'end', 'begin', 'end', 'begin', 'end', 'begin', 'end', 'begin', 'end', 'begin', 'end']);
  });

  void test('measures the light at the probe at the baked lightstyle values, in the units of the shaders', () => {
    lightPointColor = [128, 128, 128];
    EnvProbeBaker.Step();

    assert.equal(styleCalls.slice(0, 3).join(), 'begin,light,end', 'the light is taken between BeginBake and EndBake');
    // LightPoint's value divided by 128 is the unit of uAmbientLight and of the lightmap term
    assertNear(EnvProbes.probes[0].light, 1, 1e-9);
  });

  void test('keeps the light of a bake with the bake: switching back to a kept bake restores its light', () => {
    const probe = EnvProbes.probes[0];
    const lightstyle = clientRuntimeState.clientEntities.lightstyle;

    probe.styleMask[0] = 1 << 4;
    lightstyle[4] = 'm';
    lightPointColor = [128, 128, 128];
    EnvProbeBaker.Step();
    assertNear(probe.light, 1, 1e-9);

    lightstyle[4] = 'a';
    lightPointColor = [32, 32, 32];
    clientRuntimeState.time = 10;
    EnvProbeBaker.Step();
    clientRuntimeState.time = 11;

    for (let frame = 0; frame < 6; frame++) {
      EnvProbeBaker.Step();
    }

    // the dark bake shows the dark light
    assertNear(probe.light, 0.25, 1e-9);

    lightstyle[4] = 'm';
    lightPointColor = [128, 128, 128];
    clientRuntimeState.time = 12;
    EnvProbeBaker.Step();

    // the kept bright bake is back with its light
    assertNear(probe.light, 1, 1e-9);
  });

  void test('bakes again after the probe size changed, one face a frame for a probe that has a texture', () => {
    EnvProbeBaker.Step();
    faces.length = 0;

    restores.push(patchMembers(rendererCvars, { envProbeSize: createCvarStub(128) }));
    EnvProbeBaker.Step();

    // the size change drops the old cube map, so this is a first bake again: all six faces
    assert.equal(faces.length, 6);
    assert.equal(EnvProbes.probes[0].maxLod, 5);

    // a change of the glow factor keeps the cube map and bakes the faces over the next frames
    faces.length = 0;
    restores.push(patchMembers(rendererCvars, { envProbeEmissive: createCvarStub(5) }));
    EnvProbeBaker.Step();
    assert.equal(faces.length, 1);
    assert.equal(EnvProbes.probes[0].baked, false, 'the old bake stays in use until the last face is done');
    EnvProbeBaker.Step();
    EnvProbeBaker.Step();
    EnvProbeBaker.Step();
    EnvProbeBaker.Step();
    EnvProbeBaker.Step();
    assert.equal(faces.length, 6);
    assert.equal(EnvProbes.probes[0].baked, true);
  });

  void test('re-bakes a probe whose light was switched, after the settle time and one face a frame; switching back shows the kept bake without rendering', () => {
    const probe = EnvProbes.probes[0];
    const lightstyle = clientRuntimeState.clientEntities.lightstyle;

    probe.styleMask[0] = 1 << 4;
    lightstyle[4] = 'm';
    EnvProbeBaker.Step();

    const lit = probe.bake;

    assert.notEqual(lit, null);
    faces.length = 0;

    lightstyle[4] = 'a';
    clientRuntimeState.time = 10;
    EnvProbeBaker.Step();
    assert.equal(faces.length, 0, 'waits for the style to settle');
    assert.equal(probe.bake, lit, 'the old bake is shown meanwhile');
    assert.equal(probe.baked, false);

    clientRuntimeState.time = 10.3;

    for (let frame = 0; frame < 6; frame++) {
      EnvProbeBaker.Step();
      assert.equal(faces.length, frame + 1, 'one face a frame, no spike');
    }

    const dark = probe.bake;

    assert.notEqual(dark, lit, 'the new state got its own cube map');
    assert.equal(probe.baked, true);

    faces.length = 0;
    lightstyle[4] = 'm';
    clientRuntimeState.time = 11;
    EnvProbeBaker.Step();

    assert.equal(probe.bake, lit, 'the kept bake is back in the frame the style changed');
    assert.equal(probe.baked, true);
    assert.equal(faces.length, 0);

    lightstyle[4] = 'a';
    clientRuntimeState.time = 12;
    EnvProbeBaker.Step();
    assert.equal(probe.bake, dark);
    assert.equal(faces.length, 0);
  });

  void test('copies a kept bake out of the layer before a new one is filtered in, and swaps them when the kept one is shown again', () => {
    const probe = EnvProbes.probes[0];
    const lightstyle = clientRuntimeState.clientEntities.lightstyle;
    const blits = () => recording.calls('blitFramebuffer').length;

    probe.styleMask[0] = 1 << 4;
    lightstyle[4] = 'm';
    EnvProbeBaker.Step();
    assert.equal(blits(), 0, 'the first bake goes straight into the layer');

    lightstyle[4] = 'a';
    clientRuntimeState.time = 10;
    EnvProbeBaker.Step();
    clientRuntimeState.time = 10.3;

    const beforeDark = recording.log.length;

    for (let frame = 0; frame < 6; frame++) {
      EnvProbeBaker.Step();
    }

    const dark = recording.log.slice(beforeDark);
    const firstBlit = dark.findIndex((line) => line.startsWith('blitFramebuffer('));
    // the filter draws level 0 of the layer at its full size; faces and compose are 64 wide, a copy sets no viewport
    const firstDraw = dark.indexOf('viewport(0, 0, 128, 128)');

    assert.equal(blits(), 5, 'the lit bake, five levels, copied out to be kept');
    assert.ok(firstBlit >= 0 && firstBlit < firstDraw, 'copied out before the dark bake is filtered over it');
    // the layer, the lit bake in a texture of its own
    assert.equal(EnvProbeBaker.memoryBytes, 2 * LAYER_TEXELS * 8 + DATA_ROW + BAKE_RESOURCES);

    faces.length = 0;
    lightstyle[4] = 'm';
    clientRuntimeState.time = 11;
    EnvProbeBaker.Step();

    assert.equal(faces.length, 0);
    assert.equal(blits(), 15, 'the dark bake copied out and the lit one in');
    // the layer, the dark bake in a texture, and the texture the lit bake left as the spare for the next swap
    assert.equal(EnvProbeBaker.memoryBytes, 3 * LAYER_TEXELS * 8 + DATA_ROW + BAKE_RESOURCES);

    lightstyle[4] = 'a';
    clientRuntimeState.time = 12;
    EnvProbeBaker.Step();
    assert.equal(blits(), 25);
    assert.equal(EnvProbeBaker.memoryBytes, 3 * LAYER_TEXELS * 8 + DATA_ROW + BAKE_RESOURCES, 'the spare is used, not a new texture');
  });

  void test('with one variant a switched light bakes into the shown layer again and copies nothing', () => {
    restores.push(patchMembers(rendererCvars, { envProbeVariants: createCvarStub(1) }));

    const probe = EnvProbes.probes[0];
    const lightstyle = clientRuntimeState.clientEntities.lightstyle;

    probe.styleMask[0] = 1 << 4;
    lightstyle[4] = 'm';
    EnvProbeBaker.Step();

    const first = probe.bake;

    lightstyle[4] = 'a';
    clientRuntimeState.time = 10;
    EnvProbeBaker.Step();
    clientRuntimeState.time = 11;

    for (let frame = 0; frame < 6; frame++) {
      EnvProbeBaker.Step();
    }

    assert.equal(probe.bake, first);
    assert.equal(probe.baked, true);
    assert.equal(recording.calls('blitFramebuffer').length, 0);
  });

  void test('measures the ambient cube of a bake once its six faces are rendered, into the cube the probe shows', () => {
    EnvProbeBaker.Step();

    assert.equal(measured.length, 1);
    assert.equal(measured[0].facesRenderedBefore, 6, 'the scratch cube holds the probe only after the last face');
    assert.equal(measured[0].size, 64);
    assert.equal(EnvProbes.probes[0].ambient, measured[0].out, 'a result that lands later shows without being assigned again');
  });

  void test('shows the ambient cube of the kept bake when switching back, not the one measured last', () => {
    const probe = EnvProbes.probes[0];
    const lightstyle = clientRuntimeState.clientEntities.lightstyle;

    probe.styleMask[0] = 1 << 4;
    lightstyle[4] = 'm';
    EnvProbeBaker.Step();

    const lit = probe.ambient;

    lightstyle[4] = 'a';
    clientRuntimeState.time = 10;
    EnvProbeBaker.Step();
    clientRuntimeState.time = 11;

    for (let frame = 0; frame < 6; frame++) {
      EnvProbeBaker.Step();
    }

    const dark = probe.ambient;

    assert.notEqual(dark, lit, 'each bake has a cube of its own');

    lightstyle[4] = 'm';
    clientRuntimeState.time = 12;
    EnvProbeBaker.Step();
    assert.equal(probe.ambient, lit);
  });

  void test('writes the probe uniforms again when a readback lands', () => {
    EnvProbeBaker.Step();

    let resets = 0;

    restores.push(patchMembers(EnvProbes, { resetBinds: () => { resets++; } }));
    EnvProbeBaker.Step();
    assert.equal(resets, 0);

    landed = [measured[0].out];
    EnvProbeBaker.Step();
    assert.equal(resets, 1);
  });

  void test('collects readbacks also when r_envprobe is 0 or nothing is due', () => {
    landed = [EnvProbes.probes[0].ambient];
    restores.push(patchMembers(rendererCvars, { envProbe: createCvarStub(0) }));

    let resets = 0;

    restores.push(patchMembers(EnvProbes, { resetBinds: () => { resets++; } }));
    EnvProbeBaker.Step();
    assert.equal(resets, 1);
  });

  void test('does nothing with r_envprobe 0', () => {
    restores.push(patchMembers(rendererCvars, { envProbe: createCvarStub(0) }));

    EnvProbeBaker.Step();

    assert.equal(faces.length, 0);
  });
});

void describe('R.RenderProbeScene', () => {
  const previousContext = GL.gl;
  let recording: RecordingContext = null!;
  let restores: Array<() => void> = [];

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);
    restores = [
      useClientStateOf({ state: { clientEntities: { getEntity: () => null } } }),
      patchMembers(SkyBox, { Draw: () => { recording.log.push('sky()'); } }),
      patchMembers(R, { DrawEntities: () => { recording.log.push('entities()'); } }),
    ];
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }

    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  void test('draws the sky with its depth (the dome shows only where its surfaces wrote one), then marks every texel far in alpha alone, then the world', () => {
    R.RenderProbeScene([]);

    const order = recording.log.filter((line) => line.startsWith('depthMask') || line.startsWith('colorMask') || line.startsWith('clearBuffer')
      || line === 'sky()' || line === 'entities()');

    assert.deepEqual(order, [
      'sky()',
      'colorMask(false, false, false, true)',
      'clearBufferfv(COLOR, 0, 0,0,0,-1)',
      'colorMask(true, true, true, true)',
      'entities()',
    ]);
  });
});
