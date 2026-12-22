import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

import Vector from '../../source/shared/Vector.ts';
import type { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import GL, { ATTRIB_LOCATIONS, type GLProgramInfo, type GLTexture } from '../../source/engine/client/GL.ts';
import type { ShadowRenderContext } from '../../source/engine/client/renderer/models/ModelRenderer.ts';
import { SkeletalModelRenderer } from '../../source/engine/client/renderer/models/SkeletalModelRenderer.ts';
import { SkeletalPoses } from '../../source/engine/client/renderer/models/SkeletalPoses.ts';
import EntityLighting from '../../source/engine/client/renderer/lighting/EntityLighting.ts';
import EnvProbes from '../../source/engine/client/renderer/lighting/EnvProbes.ts';
import DefaultTextures from '../../source/engine/client/renderer/resources/DefaultTextures.ts';
import rendererCvars from '../../source/engine/client/renderer/resources/RendererCvars.ts';
import Camera from '../../source/engine/client/renderer/scene/Camera.ts';
import type Cvar from '../../source/engine/common/Cvar.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { IQMModel } from '../../source/engine/common/model/IQMModel.ts';
import { IQMLoader } from '../../source/engine/common/model/loaders/IQMLoader.ts';
import { SkeletalAnimation } from '../../source/engine/common/model/SkeletalAnimation.ts';
import W from '../../source/engine/common/W.ts';
import { effect } from '../../source/shared/Defs.ts';
import { assertNear } from '../support/assertions.ts';
import { patchMembers } from '../support/clientState.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { buildIqm, createTwoJointSpec, type IqmSpec } from '../support/iqmBuilder.ts';
import { createModelLoadContext } from '../support/modelContext.ts';
import { createRecordingContext, type RecordingContext } from '../support/recordingContext.ts';
import { JointAdjustments } from '../../source/engine/common/model/JointAdjustments.ts';

const SQRT_HALF = Math.SQRT1_2;
/** Bytes per vertex: position, texture coordinate, normal, four weights as floats, then four joints as 16-bit numbers. */
const VERTEX_BYTES = 56;
const MATRICES_PER_ROW = 512;
const GL_TRIANGLES = 4;
const GL_UNSIGNED_SHORT = 0x1403;

/** What a test says about the pose of an entity: the frames `lerp.frame` gives, and the entity's plain frame. */
interface EntityPose {
  lerpFrame: [number, number, number];
  frame: number;
}

/** A texture that records where it was bound. */
interface RecordingTexture {
  readonly label: string;
  bind(unit: number): RecordingTexture;
}

/**
 * @param identifier Program name.
 * @param uniforms Uniforms the program has; each is its own name, so a recorded call shows which one it was.
 * @returns A program for `GL.programs`, with sampler units 0 to 3 for the material layers.
 */
function createProgram(identifier: string, uniforms: readonly string[]): GLProgramInfo {
  const program: Record<string, unknown> = {
    identifier,
    program: { label: `program ${identifier}` },
    attribs: [],
    attribBits: 0,
    tTexture: 0,
    tGlow: 1,
    tShirt: 2,
    tPants: 3,
    tPoses: 17,
  };

  for (const uniform of uniforms) {
    program[uniform] = uniform;
  }

  return program as unknown as GLProgramInfo;
}

/**
 * @param spec The model file.
 * @returns The loaded model with its mesh, as the client realm has it.
 */
async function loadModel(spec: IqmSpec = createTwoJointSpec()): Promise<IQMModel> {
  return await new IQMLoader(createModelLoadContext({ loadRenderData: true })).load(buildIqm(spec), 'progs/two.iqm');
}

/**
 * Two meshes on two materials, a triangle each, so that a draw has two ranges.
 * @returns The description of the model.
 */
function createTwoMaterialSpec(): IqmSpec {
  return createTwoJointSpec({
    triangles: [0, 1, 2, 0, 2, 1],
    meshes: [
      { name: 'first', material: 'progs/first', firstVertex: 0, vertexCount: 3, firstTriangle: 0, triangleCount: 1 },
      { name: 'second', material: 'progs/second', firstVertex: 0, vertexCount: 3, firstTriangle: 1, triangleCount: 1 },
    ],
  });
}

void describe('SkeletalModelRenderer', () => {
  const previous = {
    context: GL.gl,
    programs: GL.programs,
    currentProgram: GL.currentProgram,
    maxtexturesize: GL.maxtexturesize,
    interpolation: rendererCvars.interpolation,
    nocolors: rendererCvars.nocolors,
    notexture: DefaultTextures.notexture,
    blacktexture: DefaultTextures.blacktexture,
    colorTable: W.d_8to24table,
  };
  const renderer = new SkeletalModelRenderer(IQMModel);
  const bound: string[] = [];
  let recording: RecordingContext = createRecordingContext();
  let culled = false;
  /** The `mins` of every box the renderer asked the camera about. */
  const culledBoxes: number[][] = [];
  let restoreClientState: () => void = () => {};
  let posing: { mock: { callCount(): number } } = { mock: { callCount: () => 0 } };

  /**
   * @param label How the texture shows in `bound`.
   * @returns A texture that records its binds as `label@unit`.
   */
  function createTexture(label: string): GLTexture {
    const texture: RecordingTexture = {
      label,
      bind(unit: number) {
        bound.push(`${label}@${unit}`);
        return texture;
      },
    };

    return texture as unknown as GLTexture;
  }

  /**
   * @param pose The frames the entity is in.
   * @param overrides Other members of the entity.
   * @returns An entity at (10, 20, 30).
   */
  function createEntity(pose: Partial<EntityPose> = {}, overrides: Record<string, unknown> = {}): ClientEdict {
    const entityPose: EntityPose = { lerpFrame: [0, 0, 0], frame: 0, ...pose };

    return {
      origin: new Vector(10, 20, 30),
      worldOrigin: new Vector(10, 20, 30),
      lerp: { origin: new Vector(10, 20, 30), angles: new Vector(), rotationMatrix: new Vector().toRotationMatrix(), frame: entityPose.lerpFrame },
      frame: entityPose.frame,
      sequence: -1,
      animtime: 0,
      framerate: 1,
      effects: 0,
      alpha: 1,
      colormap: 0,
      jointAdjustments: null,
      ...overrides,
    } as unknown as ClientEdict;
  }

  /**
   * @returns The bind pose vertices of the model drawn last, as they were uploaded.
   */
  function uploadedVertices(): ArrayBuffer {
    const upload = recording.invocations('bufferData').findLast((args) => args[1] instanceof ArrayBuffer);
    assert.ok(upload, 'no vertices were uploaded');
    return upload[1] as ArrayBuffer;
  }

  /**
   * Replays the uploads to the pose texture and reads a matrix the way skeletal-pose.glsl does.
   * @param index Index of the matrix.
   * @returns Its three rows, four numbers each.
   */
  function poseMatrix(index: number): number[][] {
    // only what the texture of the last texStorage2D holds: an upload to one it replaced is gone
    const lastStorage = recording.log.findLastIndex((line) => line.startsWith('texStorage2D('));
    const lost = recording.log.slice(0, lastStorage).filter((line) => line.startsWith('texSubImage2D(')).length;
    const texelRow = index >> 9;
    const texelColumn = (index & (MATRICES_PER_ROW - 1)) * 3;
    let rows: number[][] | null = null;

    for (const [, , left, top, width, height, , , data] of recording.invocations('texSubImage2D').slice(lost) as [number, number, number, number, number, number, number, number, Float32Array][]) {
      assert.equal(left, 0);
      assert.equal(data.length, width * height * 4, 'the data has the size the call says');

      if (texelRow >= top && texelRow < top + height) {
        const start = ((texelRow - top) * width + texelColumn) * 4;

        rows = [0, 4, 8].map((row) => Array.from(data.subarray(start + row, start + row + 4)));
      }
    }

    assert.ok(rows, `matrix ${index} was never uploaded`);

    return rows;
  }

  /**
   * @param rows A 3×4 matrix.
   * @param point `x, y, z`.
   * @returns The point moved by the matrix.
   */
  function transform(rows: number[][], point: number[]): number[] {
    return rows.map((row) => row[0] * point[0] + row[1] * point[1] + row[2] * point[2] + row[3]);
  }

  /**
   * Skins a vertex as the vertex shader does, from what was uploaded.
   * @param vertex The vertex.
   * @param pose First matrix of the pose, that of the last draw of the view when left out.
   * @returns Where it is in model space.
   */
  function skinnedPosition(vertex: number, pose = lastPose()): number[] {
    const buffer = uploadedVertices();
    const position = Array.from(new Float32Array(buffer, vertex * VERTEX_BYTES, 3));
    const weights = new Float32Array(buffer, vertex * VERTEX_BYTES + 32, 4);
    const joints = new Uint16Array(buffer, vertex * VERTEX_BYTES + 48, 4);
    const result = [0, 0, 0];

    for (let influence = 0; influence < 4; influence++) {
      transform(poseMatrix(pose + 1 + joints[influence]), position).forEach((value, axis) => { result[axis] += value * weights[influence]; });
    }

    return result;
  }

  /**
   * @returns The pose the last draw of the view was given.
   */
  function lastPose(): number {
    return recording.invocations('uniform1i').filter((args) => args[0] === 'uPose').at(-1)![1] as number;
  }

  /**
   * @param actual A position.
   * @param expected Where it should be.
   * @param epsilon The largest difference on an axis.
   */
  function assertPosition(actual: number[], expected: number[], epsilon = 1e-5): void {
    actual.forEach((value, axis) => { assertNear(value, expected[axis], epsilon); });
  }

  /**
   * @returns How many index buffers were filled, which is once for each model's GL objects.
   */
  function indexBufferUploads(): number {
    return recording.invocations('bufferData').filter((args) => args[1] instanceof Uint16Array || args[1] instanceof Uint32Array).length;
  }

  /**
   * @param method A `create*` or `delete*` method of the context.
   * @returns The labels of the objects the calls made or were given, sorted.
   */
  function objectLabels(method: string): string[] {
    return recording.calls(method).map((call) => call.slice(call.indexOf('(') + 1, -1)).sort();
  }

  /**
   * @returns The buffers, the vertex arrays and the textures deleted so far.
   */
  function deletedObjects(): string[][] {
    return [objectLabels('deleteBuffer'), objectLabels('deleteVertexArray'), objectLabels('deleteTexture')];
  }

  /**
   * The recording context numbers what it makes (`buffer 1`, `buffer 2`, ...) and does not log it, so the next object
   * it hands out tells how many there were.
   * @returns The buffers, the vertex arrays and the textures made so far, in the order of `deletedObjects`.
   */
  function createdObjects(): string[][] {
    const next = [recording.gl.createBuffer(), recording.gl.createVertexArray(), recording.gl.createTexture()] as unknown as { label: string }[];

    return next.map(({ label }) => {
      const kind = label.slice(0, label.lastIndexOf(' '));
      const count = Number(label.slice(kind.length + 1)) - 1;

      return Array.from({ length: count }, (_unused, index) => `${kind} ${index + 1}`);
    });
  }

  /**
   * @returns How many times poses were sent to the texture.
   */
  function poseUploads(): number {
    return recording.invocations('texSubImage2D').length;
  }

  /**
   * @param name The uniform's name, as the fake program has it.
   * @param method The uniform call.
   * @returns The values of the last call, `null` when there was none.
   */
  function lastUniform(name: string, method = 'uniform3fv'): number[] | null {
    const calls = recording.invocations(method).filter((args) => args[0] === name);
    return calls.length === 0 ? null : Array.from(calls[calls.length - 1][1] as ArrayLike<number>);
  }

  /**
   * @returns A point-light shadow pass.
   */
  function shadowPass(): ShadowRenderContext {
    return { lightSpaceMatrix: new Float64Array(16), casterFade: 1, isPointLight: true, pointLightOrigin: new Vector(), lightDirection: new Vector(0, 0, -1) };
  }

  beforeEach(() => {
    recording = createRecordingContext();
    bound.length = 0;
    culled = false;
    culledBoxes.length = 0;

    GL.gl = recording.gl;
    publishGlReady(recording.gl);
    GL.programs = [
      createProgram('skeletal', ['uPose', 'uOrigin', 'uAngles', 'uLightVec', 'uDynamicLightVec', 'uAmbientLight', 'uShadeLight', 'uDynamicShadeLight', 'uAlpha', 'uShirtColor', 'uPantsColor', 'uBloomEmissiveScale']),
      createProgram('shadow-skeletal', ['uLightSpaceMatrix']),
    ];
    GL.currentProgram = null;
    GL.maxtexturesize = 2048;

    rendererCvars.interpolation = { value: 1 } as unknown as Cvar;
    rendererCvars.nocolors = { value: 0 } as unknown as Cvar;
    DefaultTextures.notexture = createTexture('notexture');
    DefaultTextures.blacktexture = createTexture('black');
    restoreClientState = patchMembers(clientRuntimeState, { scores: [{ colors: 0x3c }] });

    mock.method(Camera, 'CullBox', (mins: Vector) => {
      culledBoxes.push(Array.from(mins));
      return culled;
    });
    mock.method(EntityLighting, 'CalculateLightValues', () => [new Vector(), new Vector(), new Vector(), new Vector(), new Vector()]);
    mock.method(EnvProbes, 'bindEntity', () => {});
    posing = mock.method(SkeletalAnimation, 'computePose');
    SkeletalPoses.beginFrame();
  });

  afterEach(() => {
    mock.restoreAll();
    eventBus.publish('gl.shutdown');
    GL.gl = previous.context;
    GL.programs = previous.programs;
    GL.currentProgram = previous.currentProgram;
    GL.maxtexturesize = previous.maxtexturesize;
    rendererCvars.interpolation = previous.interpolation;
    rendererCvars.nocolors = previous.nocolors;
    DefaultTextures.notexture = previous.notexture;
    DefaultTextures.blacktexture = previous.blacktexture;
    W.d_8to24table = previous.colorTable;
    restoreClientState();
  });

  void describe('skinning', () => {
    void test('gives the shader the pose of the entity\'s frame, and the bind pose with its texture coordinates and normals', async () => {
      // Frame 1 of the two-joint model turns `child` 90 degrees about Z; the places of the three vertices are worked
      // out by hand in `createTwoJointSpec`.
      const model = await loadModel();

      renderer.render(model, createEntity({ lerpFrame: [1, 1, 0], frame: 1 }), 0);

      [[9, 0, 0], [0, 1, 0], [7.5, -2.5, 0]].forEach((expected, vertex) => { assertPosition(skinnedPosition(vertex), expected); });

      const vertices = uploadedVertices();
      const texcoords = [0, 1, 2].map((vertex) => Array.from(new Float32Array(vertices, vertex * VERTEX_BYTES + 12, 2)));
      const normals = [0, 1, 2].map((vertex) => Array.from(new Float32Array(vertices, vertex * VERTEX_BYTES + 20, 3)));

      assert.equal(vertices.byteLength, 3 * VERTEX_BYTES);
      assert.deepEqual(texcoords, [[0, 0], [1, 0], [0, 1]]);
      assert.deepEqual(normals, [[0, 0, 1], [0, 0, 1], [0, 0, 1]]);
    });

    void test('blends the two frames of the entity\'s interpolated frame', async () => {
      const model = await loadModel();

      renderer.render(model, createEntity({ lerpFrame: [0, 1, 0.5], frame: 1 }), 0);

      // Halfway through the turn the vertex on `child` is 45 degrees round its joint at (10, 0, 0).
      const [x, y] = skinnedPosition(0);
      assertNear(x, 10 - SQRT_HALF, 1e-5);
      assertNear(y, SQRT_HALF, 1e-5);
    });

    void test('shows the plain frame without blending when interpolation is off', async () => {
      rendererCvars.interpolation = { value: 0 } as unknown as Cvar;
      const model = await loadModel();

      renderer.render(model, createEntity({ lerpFrame: [0, 1, 0.5], frame: 1 }), 0);

      assertPosition(skinnedPosition(0), [9, 0, 0]);
    });

    void test('shows the plain frame during a muzzle flash, where alias models do not blend either', async () => {
      const model = await loadModel();

      renderer.render(model, createEntity({ lerpFrame: [0, 1, 0.5], frame: 1 }, { effects: effect.EF_MUZZLEFLASH }), 0);

      assertPosition(skinnedPosition(0), [9, 0, 0]);
    });

    void describe('playing a sequence', () => {
      // The two-joint model has one sequence, `turn`: frames 0 and 1 at 10 fps, looping. Frame 1 turns `child` 90
      // degrees, so 0.05 s in (half a period) the vertex on `child` is 45 degrees round, see the blend test above.
      let restoreRenderTime: () => void = () => {};

      beforeEach(() => {
        restoreRenderTime = patchMembers(clientRuntimeState.clientMessages, { renderTime: 5.05 });
      });

      afterEach(() => {
        restoreRenderTime();
      });

      /**
       * Draws the first vertex of the two-joint model for an entity.
       * @param overrides The entity's sequence state.
       * @returns Where the vertex on `child` ended up.
       */
      async function drawnVertex(overrides: Record<string, unknown>): Promise<number[]> {
        const model = await loadModel();

        // the frame it would follow without the sequence is 1, the turned one, so a result of any other proves the sequence
        renderer.render(model, createEntity({ lerpFrame: [1, 1, 0], frame: 1 }, overrides), 0);

        return skinnedPosition(0);
      }

      void test('shows the pose the sequence is at, from the entity\'s animtime, blending towards the next frame', async () => {
        const [x, y] = await drawnVertex({ sequence: 0, animtime: 5 });

        assertNear(x, 10 - SQRT_HALF, 1e-4);
        assertNear(y, SQRT_HALF, 1e-4);
      });

      void test('restarting it, a new animtime, is the first frame again', async () => {
        const [x, y] = await drawnVertex({ sequence: 0, animtime: 5.05 });

        assertNear(x, 10, 1e-5);
        assertNear(y, 1, 1e-5);
      });

      void test('plays at the entity\'s framerate times the sequence\'s own', async () => {
        const [x, y] = await drawnVertex({ sequence: 0, animtime: 5.025, framerate: 2 });

        assertNear(x, 10 - SQRT_HALF, 1e-4);
        assertNear(y, SQRT_HALF, 1e-4);
      });

      void test('blends no frames while interpolation is off, but still plays', async () => {
        rendererCvars.interpolation = { value: 0 } as unknown as Cvar;

        const [x, y] = await drawnVertex({ sequence: 0, animtime: 5 });

        assertNear(x, 10, 1e-5);
        assertNear(y, 1, 1e-5);
      });

      void test('does not stop blending for a muzzle flash, which only hides the jump of a frame-driven pose', async () => {
        const [x] = await drawnVertex({ sequence: 0, animtime: 5, effects: effect.EF_MUZZLEFLASH });

        assertNear(x, 10 - SQRT_HALF, 1e-4);
      });

      void test('follows the frame when the entity selects none', async () => {
        const [x, y] = await drawnVertex({ sequence: -1, animtime: 5 });

        assertNear(x, 9, 1e-5);
        assertNear(y, 0, 1e-5);
      });

      void test('follows the frame when the model has no such sequence', async () => {
        const [x, y] = await drawnVertex({ sequence: 4, animtime: 5 });

        assertNear(x, 9, 1e-5);
        assertNear(y, 0, 1e-5);
      });
    });

    void test('does not pose or draw an entity that is outside the view', async () => {
      culled = true;
      const model = await loadModel();

      const entity = createEntity({ frame: 1 }, { model });

      renderer.prepareEntities([entity]);
      renderer.render(model, entity, 0);

      assert.equal(posing.mock.callCount(), 0);
      assert.equal(recording.invocations('drawElements').length, 0);
    });

    // An attached entity's own origin is an offset in tag space: culled by that, a weapon in the player's hand
    // would vanish or stay when the player turns the corner.
    void test('culls an attached entity by where the attachment puts it, not by its own origin', async () => {
      const model = await loadModel();

      renderer.render(model, createEntity({ frame: 1 }, { origin: new Vector(1, 2, 3), worldOrigin: new Vector(500, 600, 700) }), 0);

      assert.equal(culledBoxes.length, 1);
      assert.ok(culledBoxes[0][0] > 400 && culledBoxes[0][1] > 500 && culledBoxes[0][2] > 600, `the box is around (500, 600, 700): ${culledBoxes[0].join(', ')}`);
    });

    void test('draws with the origin and the rotation the entity\'s lerp gives, which for an attached entity are the attachment\'s', async () => {
      const model = await loadModel();
      const rotationMatrix = new Vector(0, 90, 0).toRotationMatrix();
      const entity = createEntity({ frame: 1 });

      Object.assign(entity.lerp, { origin: new Vector(7, 8, 9), rotationMatrix });
      renderer.render(model, entity, 0);

      assert.deepEqual(lastUniform('uOrigin'), [7, 8, 9]);
      // uniformMatrix3fv(location, transpose, values)
      const uploaded = recording.invocations('uniformMatrix3fv').filter((args) => args[0] === 'uAngles').at(-1)!;

      assert.deepEqual(Array.from(uploaded[2] as ArrayLike<number>).map((value) => Math.round(value * 1e6) / 1e6), rotationMatrix.map((value) => Math.round(value * 1e6) / 1e6));
    });

    void test('poses an entity once a frame, for its shadows and the view alike', async () => {
      const model = await loadModel();
      const entity = createEntity({ lerpFrame: [0, 1, 0.25], frame: 1 }, { model });

      renderer.prepareShadowCasters([entity]);
      renderer.renderShadowCasters([entity], shadowPass());
      renderer.prepareEntities([entity]);
      renderer.render(model, entity, 0);

      assert.equal(posing.mock.callCount(), 1);
      assert.equal(poseUploads(), 1);
    });

    void test('poses it again in the next frame', async () => {
      const model = await loadModel();
      const lerpFrame: [number, number, number] = [0, 0, 0];
      const entity = createEntity({ lerpFrame, frame: 1 });

      renderer.render(model, entity, 0);
      SkeletalPoses.beginFrame();
      lerpFrame[0] = lerpFrame[1] = 1;
      renderer.render(model, entity, 0);

      assertPosition(skinnedPosition(0), [9, 0, 0]);
    });

    void test('uploads the poses of the entities it is told about in one go', async () => {
      const model = await loadModel();
      const entities = [0, 1, 0].map((frame) => createEntity({ lerpFrame: [frame, frame, 0], frame }, { model }));

      renderer.prepareEntities(entities);
      entities.forEach((entity) => { renderer.render(model, entity, 0); });

      assert.equal(poseUploads(), 1);
    });

    void test('keeps the poses apart of entities that use the same model, drawn one by one', async () => {
      // The second pose is uploaded after the first was drawn, into the same row of the texture.
      const model = await loadModel();
      const first = createEntity({ lerpFrame: [0, 0, 0], frame: 0 });
      const second = createEntity({ lerpFrame: [1, 1, 0], frame: 1 });

      renderer.render(model, first, 0);
      const firstPose = lastPose();
      renderer.render(model, second, 0);
      const secondPose = lastPose();

      assertPosition(skinnedPosition(0, firstPose), [10, 1, 0]);
      assertPosition(skinnedPosition(0, secondPose), [9, 0, 0]);
    });

    void test('has a place for every pose of a horde, over the end of a row and beyond the first texture', async () => {
      // Three matrices each: pose 170 begins on the last but one of a row (512), and 3000 poses need 9000 matrices, more
      // than the 8192 the texture starts with. The first ones were uploaded to the smaller texture already.
      const model = await loadModel();
      const entities = Array.from({ length: 3000 }, (_, index) => createEntity({ lerpFrame: [index % 2, index % 2, 0], frame: index % 2 }, { model }));
      const poses = new Set<number>();

      renderer.prepareEntities(entities.slice(0, 200));
      renderer.prepareEntities(entities);

      for (const index of [0, 1, 170, 171, 2730, 2731, 2999]) {
        renderer.render(model, entities[index], 0);
        poses.add(lastPose());
        assertPosition(skinnedPosition(0), index % 2 === 0 ? [10, 1, 0] : [9, 0, 0]);
      }

      assert.equal(poses.size, 7);
    });

    void test('turns the vertices with the joint rotations of the entity', async () => {
      const model = await loadModel();
      const adjustments = new JointAdjustments(model.jointCount);
      const entity = createEntity({ lerpFrame: [0, 0, 0], frame: 0 }, { jointAdjustments: adjustments });

      adjustments.setAngles(0, new Vector(0, 90, 0));
      renderer.render(model, entity, 0);

      // a quarter turn of the root takes (10, 1, 0) to (-1, 10, 0)
      assertPosition(skinnedPosition(0), [-1, 10, 0]);
    });

    void test('poses afresh when the entity gets another model in the same frame', async () => {
      // A game may swap an entity's model without touching its frame (a weapon pickup becoming another weapon); the
      // pose that was made belongs to the old model's joints.
      const first = await loadModel();
      const second = await loadModel(createTwoJointSpec({ positions: [20, 2, 0, 0, 2, 0, 10, 0, 0] }));
      const entity = createEntity({ lerpFrame: [1, 1, 0], frame: 1 });

      renderer.render(first, entity, 0);
      renderer.render(second, entity, 0);

      // (20, 2, 0) is 10 right of and 2 above the joint at (10, 0, 0); a quarter turn takes it to (8, 10, 0).
      assertPosition(skinnedPosition(0), [8, 10, 0]);
    });

    void test('draws nothing for a model without mesh data, as the server realm loads it', async () => {
      const model = await new IQMLoader(createModelLoadContext({ loadRenderData: false })).load(buildIqm(createTwoJointSpec()), 'progs/server.iqm');

      const entity = createEntity({}, { model });

      renderer.prepareEntities([entity]);
      renderer.render(model, entity, 0);
      renderer.prepareShadowCasters([entity]);
      renderer.renderShadowCasters([entity], shadowPass());

      assert.equal(recording.invocations('drawElements').length, 0);
      assert.equal(recording.invocations('drawElementsInstanced').length, 0);
      assert.equal(indexBufferUploads(), 0);
    });
  });

  void describe('drawing', () => {
    void test('uploads the triangles with their winding turned round, in 16 bits for a small mesh', async () => {
      // The engine culls the front face, so IQM's counter-clockwise triangles are drawn as 0, 2, 1.
      const model = await loadModel();

      renderer.render(model, createEntity(), 0);

      const indexUpload = recording.invocations('bufferData').find((args) => args[1] instanceof Uint16Array);
      assert.ok(indexUpload, 'no 16-bit index buffer was uploaded');
      assert.deepEqual(Array.from(indexUpload[1] as Uint16Array), [0, 2, 1]);
    });

    void test('draws one range per material with its own textures, each from its place in the index buffer', async () => {
      const model = await loadModel(createTwoMaterialSpec());
      model.materials[0].diffuse = createTexture('first diffuse');
      model.materials[0].glow = createTexture('first glow');
      model.materials[1].diffuse = createTexture('second diffuse');

      renderer.render(model, createEntity(), 0);

      // A triangle is three 16-bit indexes: the second range starts 6 bytes in.
      assert.deepEqual(recording.invocations('drawElements'), [
        [GL_TRIANGLES, 3, GL_UNSIGNED_SHORT, 0],
        [GL_TRIANGLES, 3, GL_UNSIGNED_SHORT, 6],
      ]);
      assert.deepEqual(bound, [
        'first diffuse@0', 'first glow@1', 'black@2', 'black@3',
        'second diffuse@0', 'black@1', 'black@2', 'black@3',
      ]);
    });

    void test('draws the checkerboard for a material without a base image', async () => {
      const model = await loadModel();

      renderer.render(model, createEntity(), 0);

      assert.ok(bound.includes('notexture@0'));
    });

    void test('counts the triangles for r_speeds', async () => {
      const model = await loadModel(createTwoMaterialSpec());
      const stats = await import('../../source/engine/client/renderer/scene/RenderStats.ts');
      const before = stats.default.c_alias_polys;

      renderer.render(model, createEntity(), 0);

      assert.equal(stats.default.c_alias_polys - before, model._num_tris);
    });

    void test('shares one set of GL objects between all entities of a model', async () => {
      const model = await loadModel();

      renderer.render(model, createEntity(), 0);
      renderer.render(model, createEntity(), 0);

      assert.equal(indexBufferUploads(), 1, 'the triangles are uploaded once, with the buffers of the model');
    });

    void test('makes new GL objects after the context was lost', async () => {
      const model = await loadModel();
      renderer.render(model, createEntity(), 0);

      eventBus.publish('gl.shutdown');
      recording = createRecordingContext();
      GL.gl = recording.gl;
      publishGlReady(recording.gl);
      renderer.render(model, createEntity(), 0);

      assert.equal(indexBufferUploads(), 1);
    });

    void test('deletes every GL object it made when the context is shut down, and makes them again for the next draw', async () => {
      // `GL.Init` gets the same context from the canvas again, so what a shutdown only forgets stays allocated in it:
      // the pose texture, the instance buffer of the shadow draws and the buffers and vertex arrays of each mesh.
      const model = await loadModel();
      const other = await loadModel(createTwoMaterialSpec());
      const casters = [createEntity({}, { model }), createEntity({}, { model: other })];

      renderer.render(model, createEntity(), 0);
      renderer.prepareShadowCasters(casters);
      renderer.renderShadowCasters(casters, shadowPass());

      // per mesh a vertex and an index buffer, and the instance buffer; per mesh a vertex array for the view and one
      // for the shadow draws; the pose texture
      const created = createdObjects();
      assert.deepEqual(created.map((labels) => labels.length), [5, 4, 1]);

      eventBus.publish('gl.shutdown');

      assert.deepEqual(deletedObjects(), created, 'each object is deleted, and none twice');

      recording = createRecordingContext();
      GL.gl = recording.gl;
      publishGlReady(recording.gl);
      SkeletalPoses.beginFrame();
      renderer.render(model, createEntity(), 0);
      renderer.prepareShadowCasters(casters);
      renderer.renderShadowCasters(casters, shadowPass());

      assert.deepEqual(createdObjects().map((labels) => labels.length), [5, 4, 1], 'everything is made again');
      assert.equal(recording.invocations('drawElementsInstanced').length, 2);
      assert.deepEqual(deletedObjects(), [[], [], []]);
    });

    void test('does not delete the GL objects of a model a second time when the context is shut down after the model was dropped', async () => {
      const model = await loadModel();

      renderer.render(model, createEntity(), 0);
      renderer.cleanupModel(model);

      const afterCleanup = deletedObjects();

      // a vertex and an index buffer, two vertex arrays
      assert.deepEqual(afterCleanup.slice(0, 2).map((labels) => labels.length), [2, 2]);

      eventBus.publish('gl.shutdown');

      assert.deepEqual(deletedObjects().slice(0, 2), afterCleanup.slice(0, 2));
    });

    void test('blends only in the translucent pass, with the entity\'s alpha', async () => {
      const model = await loadModel();

      renderer.render(model, createEntity({}, { alpha: 0.5 }), 0);
      assert.equal(recording.invocations('enable').length, 0);

      renderer.render(model, createEntity({}, { alpha: 0.5 }), 2);
      assert.equal(recording.invocations('enable').length, 1);
      assert.equal(recording.invocations('disable').length, 1);
      assert.equal(recording.invocations('uniform1f').find((args) => args[0] === 'uAlpha')![1], 0.5);
    });

    void test('draws a fully opaque entity in the opaque pass and a translucent one in the blended pass', async () => {
      const model = await loadModel();

      assert.equal(renderer.rendersOpaquePass(model, createEntity({}, { alpha: 1 })), true);
      assert.equal(renderer.rendersTransparentPass(model, createEntity({}, { alpha: 1 })), false);
      assert.equal(renderer.rendersOpaquePass(model, createEntity({}, { alpha: 0.5 })), false);
      assert.equal(renderer.rendersTransparentPass(model, createEntity({}, { alpha: 0.5 })), true);
      assert.equal(renderer.rendersTransparentPass(model, createEntity({}, { alpha: 0 })), false);
    });
  });

  void describe('player colors', () => {
    beforeEach(() => {
      W.d_8to24table = new Uint32Array(256);
      // colors 0x3c: shirt row 3 (index 59), pants row 12 (index 196)
      W.d_8to24table[59] = 51 + (102 << 8) + (153 << 16);
      W.d_8to24table[196] = 255 + (0 << 8) + (51 << 16);
    });

    void test('tints the shirt and pants of an entity with a colormap, in 0 to 1', async () => {
      const model = await loadModel();

      renderer.render(model, createEntity({}, { colormap: 1 }), 0);

      assert.deepEqual(lastUniform('uShirtColor')!.map((value) => Math.round(value * 255)), [51, 102, 153]);
      assert.deepEqual(lastUniform('uPantsColor')!.map((value) => Math.round(value * 255)), [255, 0, 51]);
    });

    void test('leaves an entity without a colormap uncolored', async () => {
      const model = await loadModel();

      renderer.render(model, createEntity({}, { colormap: 0 }), 0);

      assert.deepEqual(lastUniform('uShirtColor'), [0, 0, 0]);
      assert.deepEqual(lastUniform('uPantsColor'), [0, 0, 0]);
    });

    void test('leaves players uncolored while gl_nocolors is set', async () => {
      rendererCvars.nocolors = { value: 1 } as unknown as Cvar;
      const model = await loadModel();

      renderer.render(model, createEntity({}, { colormap: 1 }), 0);

      assert.deepEqual(lastUniform('uShirtColor'), [0, 0, 0]);
    });

    void test('leaves an entity whose colormap names no player uncolored', async () => {
      // `colormap` is a player's slot number plus one; an entity may carry a number no player has.
      const model = await loadModel();

      renderer.render(model, createEntity({}, { colormap: 9 }), 0);

      assert.deepEqual(lastUniform('uShirtColor'), [0, 0, 0]);
    });

    void test('starts the next entity from its own colors, not the last player\'s', async () => {
      const model = await loadModel();

      renderer.render(model, createEntity({}, { colormap: 1 }), 0);
      renderer.render(model, createEntity({}, { colormap: 0 }), 0);

      assert.deepEqual(lastUniform('uShirtColor'), [0, 0, 0]);
    });
  });

  void describe('shadows', () => {
    /**
     * @returns Per instanced draw, the poses its instances read: the numbers from where the draw pointed the attribute.
     */
    function instancedPoses(): number[][] {
      const uploaded = recording.invocations('bufferData').findLast((args) => args[1] instanceof Float32Array)![1] as Float32Array;
      const offsets = recording.invocations('vertexAttribPointer').filter((args) => args[0] === ATTRIB_LOCATIONS.aPose).map((args) => args[5] as number);

      return recording.invocations('drawElementsInstanced').map((args, draw) => {
        const first = offsets[draw] / Float32Array.BYTES_PER_ELEMENT;

        return Array.from(uploaded.subarray(first, first + (args[4] as number)));
      });
    }

    void test('draws the casters of a mesh together, every triangle whatever the materials, each at its own place and pose', async () => {
      const model = await loadModel(createTwoMaterialSpec());
      const other = await loadModel();
      const casters = [
        createEntity({ lerpFrame: [0, 0, 0] }, { model }),
        createEntity({ lerpFrame: [0, 0, 0] }, { model: other }),
        createEntity({ lerpFrame: [1, 1, 0], frame: 1 }, { model }),
      ];

      // a quarter turn to the left at (100, 0, 0)
      Object.assign(casters[2].lerp, { origin: new Vector(100, 0, 0), rotationMatrix: new Vector(0, 90, 0).toRotationMatrix() });
      renderer.prepareShadowCasters(casters);
      renderer.renderShadowCasters(casters, shadowPass());

      assert.deepEqual(recording.invocations('drawElementsInstanced'), [
        [GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, 0, 2],
        [GL_TRIANGLES, 3, GL_UNSIGNED_SHORT, 0, 1],
      ]);

      const worldPositions = instancedPoses().map((poses) => poses.map((pose) => transform(poseMatrix(pose), skinnedPosition(0, pose))));

      // the vertex on `child` is at (10, 1, 0) in frame 0 and at (9, 0, 0) in frame 1, the entities stand at (10, 20, 30)
      assertPosition(worldPositions[0][0], [20, 21, 30]);
      assertPosition(worldPositions[0][1], [100, 9, 0]);
      assertPosition(worldPositions[1][0], [20, 21, 30]);
    });

    void test('draws the casters into the next map of the light without uploading anything again', async () => {
      const model = await loadModel();
      const casters = [createEntity({}, { model }), createEntity({}, { model })];

      renderer.prepareShadowCasters(casters);
      renderer.renderShadowCasters(casters, shadowPass());
      const uploads = recording.invocations('bufferData').length;
      renderer.renderShadowCasters(casters, shadowPass());

      assert.equal(recording.invocations('drawElementsInstanced').length, 2);
      assert.equal(recording.invocations('bufferData').length, uploads);
      assert.equal(poseUploads(), 1);
    });
  });
});
