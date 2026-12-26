import type Vector from '../../../../shared/Vector.ts';
import { eventBus } from '../../../common/EventBus.ts';
import { SkeletalAnimation } from '../../../common/model/SkeletalAnimation.ts';
import type { SkeletalModel } from '../../../common/model/SkeletalModel.ts';
import type { ClientEdict } from '../../ClientEntities.ts';
import GL, { GLRenderTexture } from '../../GL.ts';
import { SkeletalPoseSelection } from './SkeletalPoseSelection.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  // the canvas keeps its context, and the next `GL.Init` gets the same one with everything that was not deleted
  SkeletalPoses.reset();
  gl = null!;
});

/** Texels of a matrix: one per row of a 3×4 matrix. */
const MATRIX_TEXELS = 3;

/**
 * Matrices in a row of the texture, `POSE_MATRICES_PER_ROW` in skeletal-pose.glsl. A matrix never runs over the end of a
 * row, and the 1536 texels fit in the smallest texture size WebGL 2 allows (2048).
 */
const MATRICES_PER_ROW = 512;

const ROW_FLOATS = MATRICES_PER_ROW * SkeletalAnimation.MATRIX_FLOATS;

/** Rows the texture starts with, room for some 250 monsters of 30 joints. It doubles when a frame needs more. */
const INITIAL_ROWS = 16;

/** The pose of an entity in the frame being drawn. */
export interface SkeletalPose {
  /** The index of its first matrix, what the shaders are given. */
  readonly start: number;

  /** Where the entity is, `lerp.origin`. */
  readonly origin: Vector;

  /** Its rotation, `lerp.rotationMatrix`. */
  readonly rotation: number[];
}

/** The pose of an entity, and the frame and the model it was made for. */
interface PoseSlot {
  frame: number;
  model: SkeletalModel;
  pose: SkeletalPose;
}

/**
 * The poses of the frame's skeletal entities, in one float texture the vertex shaders skin with (skeletal-pose.glsl).
 *
 * A pose is a run of 3×4 matrices, a texel per row: first the entity's own (model space to world space), then the
 * skinning matrix of every joint. An entity is posed the first time a pass of the frame asks for it, and every later
 * pass (the shadow maps, the mirrored views, the view itself) draws with the same pose.
 *
 * {@link SkeletalPoses.of} only writes to memory. {@link SkeletalPoses.upload} has to run before a draw that uses a new
 * pose: a pass that knows its entities asks for all of them first and uploads once.
 */
export class SkeletalPoses {
  private constructor() {
    // Static-only helper class.
  }

  /** Counts the frames, so that a slot of an earlier one is not taken for this one's. */
  static #frame = 0;

  static #slots = new WeakMap<ClientEdict, PoseSlot>();

  /** What the texture holds, or will after the next upload. Always whole rows. */
  static #matrices = new Float32Array(INITIAL_ROWS * ROW_FLOATS);

  /** Matrices written this frame. */
  static #count = 0;

  /** Of those, the ones the texture has. */
  static #uploaded = 0;

  static #texture: GLRenderTexture | null = null;

  /** Rows of the texture. */
  static #textureRows = 0;

  /** Joint matrices of the pose being made, grown to the largest model. */
  static #jointMatrices = new Float32Array(0);

  /**
   * Forgets the poses of the last frame. Run before anything of a frame is drawn.
   */
  static beginFrame(): void {
    SkeletalPoses.#frame++;
    SkeletalPoses.#count = 0;
    SkeletalPoses.#uploaded = 0;
  }

  /**
   * Deletes the texture and forgets every pose; the next upload makes a new texture. Run on `gl.shutdown`, while this
   * module still has the context.
   */
  static reset(): void {
    SkeletalPoses.beginFrame();

    if (SkeletalPoses.#texture !== null) {
      // not `free()`: `GL` has let go of the context by the time it publishes `gl.shutdown`, and has emptied its record
      // of what is bound to the texture units already
      gl.deleteTexture(SkeletalPoses.#texture.texture);
      SkeletalPoses.#texture = null;
    }

    SkeletalPoses.#textureRows = 0;
  }

  /**
   * The pose of an entity in this frame, made on the first call.
   * @param model The entity's model, with its mesh.
   * @param entity The entity.
   * @returns The pose, valid for this frame.
   */
  static of(model: SkeletalModel, entity: ClientEdict): SkeletalPose {
    const slot = SkeletalPoses.#slots.get(entity);

    if (slot !== undefined && slot.frame === SkeletalPoses.#frame && slot.model === model) {
      return slot.pose;
    }

    const pose = SkeletalPoses.#write(model, entity);

    if (slot === undefined) {
      SkeletalPoses.#slots.set(entity, { frame: SkeletalPoses.#frame, model, pose });
    } else {
      slot.frame = SkeletalPoses.#frame;
      slot.model = model;
      slot.pose = pose;
    }

    return pose;
  }

  /**
   * Sends the poses made since the last upload to the texture and binds it.
   * @param unit The texture unit of the program's `tPoses`.
   */
  static upload(unit: number): void {
    const rows = SkeletalPoses.#matrices.length / ROW_FLOATS;

    if (SkeletalPoses.#texture === null || SkeletalPoses.#textureRows < rows) {
      SkeletalPoses.#createTexture(unit, rows);
    }

    if (SkeletalPoses.#uploaded === SkeletalPoses.#count) {
      SkeletalPoses.#texture!.bind(unit);
      return;
    }

    const firstRow = Math.floor(SkeletalPoses.#uploaded / MATRICES_PER_ROW);
    const endRow = Math.ceil(SkeletalPoses.#count / MATRICES_PER_ROW);

    SkeletalPoses.#texture!.bindForUpdate(unit);
    gl.texSubImage2D(
      gl.TEXTURE_2D, 0, 0, firstRow, MATRICES_PER_ROW * MATRIX_TEXELS, endRow - firstRow, gl.RGBA, gl.FLOAT,
      SkeletalPoses.#matrices.subarray(firstRow * ROW_FLOATS, endRow * ROW_FLOATS),
    );
    SkeletalPoses.#uploaded = SkeletalPoses.#count;
  }

  /**
   * Poses an entity into the next free matrices. A joint that places no vertex keeps what an earlier frame left there:
   * finite numbers, which the shader may read, but only with a weight of 0.
   * @returns The pose.
   */
  static #write(model: SkeletalModel, entity: ClientEdict): SkeletalPose {
    const matrixFloats = SkeletalAnimation.MATRIX_FLOATS;
    const start = SkeletalPoses.#count;

    SkeletalPoses.#count += 1 + model.jointCount;
    SkeletalPoses.#reserve(SkeletalPoses.#count);

    const matrices = SkeletalPoses.#matrices;
    const rotation = entity.lerp.rotationMatrix;
    const origin = entity.lerp.origin;

    // the rotation is a column-major 3×3 matrix
    for (let row = 0; row < 3; row++) {
      const offset = start * matrixFloats + row * 4;

      matrices[offset] = rotation[row];
      matrices[offset + 1] = rotation[row + 3];
      matrices[offset + 2] = rotation[row + 6];
      matrices[offset + 3] = origin[row];
    }

    if (SkeletalPoses.#jointMatrices.length < model.jointCount * matrixFloats) {
      SkeletalPoses.#jointMatrices = new Float32Array(model.jointCount * matrixFloats);
    }

    const [frameA, frameB, blend] = SkeletalPoseSelection.select(model, entity);

    SkeletalAnimation.computePose(
      model, frameA, frameB, blend, SkeletalPoses.#jointMatrices,
      matrices.subarray((start + 1) * matrixFloats, SkeletalPoses.#count * matrixFloats), entity.jointAdjustments,
      model.meshData!.joints,
    );

    return { start, origin, rotation };
  }

  /**
   * Makes room for a number of matrices, keeping the ones there are.
   */
  static #reserve(count: number): void {
    let rows = SkeletalPoses.#matrices.length / ROW_FLOATS;

    if (count <= rows * MATRICES_PER_ROW) {
      return;
    }

    while (count > rows * MATRICES_PER_ROW) {
      rows *= 2;
    }

    const grown = new Float32Array(rows * ROW_FLOATS);

    grown.set(SkeletalPoses.#matrices);
    SkeletalPoses.#matrices = grown;
  }

  /**
   * Replaces the texture with one of that many rows, still empty: every pose of the frame is to be uploaded again. What
   * was drawn with the old one is not affected.
   */
  static #createTexture(unit: number, rows: number): void {
    console.assert(rows <= GL.maxtexturesize, 'the poses of a frame fit in a texture');

    SkeletalPoses.#texture?.free();
    SkeletalPoses.#texture = new GLRenderTexture();
    SkeletalPoses.#texture.bindForUpdate(unit);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, MATRICES_PER_ROW * MATRIX_TEXELS, rows);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    SkeletalPoses.#textureRows = rows;
    SkeletalPoses.#uploaded = 0;
  }
}
