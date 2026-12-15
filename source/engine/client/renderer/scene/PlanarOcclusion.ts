import type Vector from '../../../../shared/Vector.ts';
import { eventBus } from '../../../common/EventBus.ts';
import { Plane } from '../../../common/model/BaseModel.ts';
import GL, { ATTRIB_LOCATIONS, type GLProgramInfo } from '../../GL.ts';
import RenderStats from './RenderStats.ts';
import PlanarReflections from './PlanarReflections.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  // the context is going away with everything it owns, there is nothing to free
  PlanarOcclusion.Forget();
  gl = null!;
});

/**
 * How far the box drawn for a surface reaches past its faces, in units: the side toward the eye then lies in front of
 * an opaque mirror's own depth instead of fighting it.
 */
const BOX_MARGIN = 2.0;

/**
 * How close the eye may come to a box before it counts as inside, in units: the projection's near plane (4) cuts off
 * the box's sides around an eye closer than that, and what is left may all be hidden.
 */
const NEAR_MARGIN = 8.0;

/** How many frames a plane is remembered after it was last asked about. */
const RECORD_FRAMES = 120;

/**
 * How many frames a query may stay unanswered before its plane counts as in view again and its queries are given up:
 * a context that never answers must not hide a plane for good. Answers came 25 to 31 frames late in headless Chromium
 * on the developer's notebook, with the GPU behind the frames (`plans/reflections-rework.md`, R9b), so this is far
 * beyond what a slow answer takes.
 */
const PENDING_FRAMES = 240;

/** A box in world space: the faces of a surface on a plane. */
export interface OcclusionBox {
  readonly mins: Vector;
  readonly maxs: Vector;
}

/** A plane to ask about, with the boxes of its surfaces in view. */
export interface OcclusionSubject {
  readonly plane: Plane;
  readonly boxes: readonly OcclusionBox[];
}

/** A query whose answer has not been read. */
interface PendingQuery {
  readonly query: WebGLQuery;

  /** The frame it was drawn in. */
  readonly frame: number;
}

/** What is known of one plane. */
interface PlaneRecord {
  /** The plane, a copy: a brush entity's planes are new objects every frame. */
  readonly plane: Plane;

  /** Its queries not yet read, the oldest first. */
  readonly pending: PendingQuery[];

  /** What the newest answer read said: none of its boxes' samples passed the depth test of the opaque scene. */
  hidden: boolean;

  /** The frame it was last asked about. */
  seenFrame: number;
}

/**
 * Whether a plane that may reflect a picture is hidden behind the opaque scene, for `PlanarReflections` to give the
 * picture to one in view: the frustum and the PVS keep water behind a wall and a pane in the next room
 * (`plans/reflections-rework.md`, R9b). Once a frame, after the opaque pass, the boxes of every candidate plane's
 * surfaces are drawn against its depth inside an occlusion query (`ANY_SAMPLES_PASSED_CONSERVATIVE`, no color or depth
 * written); the answers arrive a frame or more later ({@link PlanarOcclusion.Collect}), so a plane counts as in view
 * until an answer says otherwise. A plane is asked every frame, with the earlier queries still out, so that a plane
 * coming into view waits for one answer, not for the one outstanding and then its own; it takes its probe meanwhile.
 */
export default class PlanarOcclusion {
  /** The planes asked about lately. */
  static readonly #records: PlaneRecord[] = [];

  /** Counts {@link PlanarOcclusion.Collect}, once a frame. */
  static #frame = 0;

  /** Queries read or given up, to be drawn again. */
  static readonly #spare: WebGLQuery[] = [];

  /** The unit cube the boxes are drawn with, 36 vertices, and its vertex array. */
  static #cube: WebGLBuffer | null = null;
  static #cubeVAO: WebGLVertexArrayObject | null = null;

  /**
   * Reads the answers that have arrived and forgets the planes not asked about for a while. Once a frame, before the
   * planes are chosen.
   */
  static Collect(): void {
    const records = PlanarOcclusion.#records;
    const frame = ++PlanarOcclusion.#frame;

    for (let i = records.length - 1; i >= 0; i--) {
      const record = records[i];

      if (frame - record.seenFrame > RECORD_FRAMES) {
        PlanarOcclusion.#release(record);
        records.splice(i, 1);
        continue;
      }

      PlanarOcclusion.#readAnswers(record, frame);
    }
  }

  /**
   * Whether the newest answer about a plane said it is hidden.
   * @param plane The plane, world space, as {@link PlanarReflections.SamePlane} matches it.
   * @returns False for a plane never asked about.
   */
  static IsHidden(plane: Plane): boolean {
    return PlanarOcclusion.#recordOf(plane)?.hidden ?? false;
  }

  /**
   * Asks about the planes of the frame: draws the boxes of each one's surfaces against the depth of the opaque pass,
   * one query per plane. Runs once the opaque pass is drawn and while its target is bound; leaves the depth test on,
   * culling on and every color and depth write on.
   * @param subjects The planes and their boxes.
   * @param eye Where the eye is: a plane with a box around it is in view and not asked about.
   */
  static Test(subjects: readonly OcclusionSubject[], eye: Vector): void {
    if (subjects.length === 0) {
      return;
    }

    const program = PlanarOcclusion.#begin();

    for (const subject of subjects) {
      const record = PlanarOcclusion.#recordOf(subject.plane) ?? PlanarOcclusion.#remember(subject.plane);

      record.seenFrame = PlanarOcclusion.#frame;

      // the answers still out were asked from elsewhere, and would hide the plane in the frame they arrive
      if (subject.boxes.some((box) => PlanarOcclusion.#holds(box, eye))) {
        record.hidden = false;
        PlanarOcclusion.#release(record);
        continue;
      }

      const query = PlanarOcclusion.#spare.pop() ?? gl.createQuery()!;

      record.pending.push({ query, frame: PlanarOcclusion.#frame });
      gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, query);

      for (const box of subject.boxes) {
        gl.uniform3f(program.uBoxMins!, box.mins[0] - BOX_MARGIN, box.mins[1] - BOX_MARGIN, box.mins[2] - BOX_MARGIN);
        gl.uniform3f(program.uBoxMaxs!, box.maxs[0] + BOX_MARGIN, box.maxs[1] + BOX_MARGIN, box.maxs[2] + BOX_MARGIN);
        gl.drawArrays(gl.TRIANGLES, 0, 36);
        RenderStats.c_brush_draws++;
      }

      gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE);
    }

    PlanarOcclusion.#end();
  }

  /**
   * Forgets every plane: after a map change.
   */
  static invalidate(): void {
    for (const record of PlanarOcclusion.#records) {
      PlanarOcclusion.#release(record);
    }

    for (const query of PlanarOcclusion.#spare) {
      gl.deleteQuery(query);
    }

    PlanarOcclusion.#records.length = 0;
    PlanarOcclusion.#spare.length = 0;
  }

  /**
   * Lets go of the queries and the cube without freeing them, for a context that is gone.
   */
  static Forget(): void {
    PlanarOcclusion.#records.length = 0;
    PlanarOcclusion.#spare.length = 0;
    PlanarOcclusion.#cube = null;
    PlanarOcclusion.#cubeVAO = null;
  }

  /**
   * Frees the queries and the cube.
   */
  static Shutdown(): void {
    PlanarOcclusion.invalidate();

    if (PlanarOcclusion.#cube !== null) {
      gl.deleteVertexArray(PlanarOcclusion.#cubeVAO);
      gl.deleteBuffer(PlanarOcclusion.#cube);
    }

    PlanarOcclusion.Forget();
  }

  /**
   * Sets up the draw of the boxes: the cube, its program, no color, depth or culling.
   * @returns The program.
   */
  static #begin(): GLProgramInfo {
    GL.BindVAO(PlanarOcclusion.#cubeVertexArray());

    const program = GL.UseProgram('occlusion-box')!;

    gl.colorMask(false, false, false, false);
    gl.depthMask(false);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    return program;
  }

  /** Puts back what {@link PlanarOcclusion.#begin} changed. */
  static #end(): void {
    GL.UnbindVAO();
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
  }

  /**
   * The record of a plane.
   * @returns `null` when it was not asked about lately.
   */
  static #recordOf(plane: Plane): PlaneRecord | null {
    for (const record of PlanarOcclusion.#records) {
      if (PlanarReflections.SamePlane(record.plane, plane)) {
        return record;
      }
    }

    return null;
  }

  /**
   * Starts the record of a plane.
   * @returns The record, in view until asked.
   */
  static #remember(plane: Plane): PlaneRecord {
    const record: PlaneRecord = { plane: new Plane(plane.normal.copy(), plane.dist), pending: [], hidden: false, seenFrame: PlanarOcclusion.#frame };

    PlanarOcclusion.#records.push(record);

    return record;
  }

  /**
   * Reads a plane's answers that have arrived, in the order its queries were drawn: the newest says whether it is
   * hidden. Gives its queries up, and counts it in view, when the oldest has been out too long.
   */
  static #readAnswers(record: PlaneRecord, frame: number): void {
    const pending = record.pending;
    let read = 0;

    while (read < pending.length && gl.getQueryParameter(pending[read].query, gl.QUERY_RESULT_AVAILABLE) === true) {
      record.hidden = gl.getQueryParameter(pending[read].query, gl.QUERY_RESULT) === 0;
      PlanarOcclusion.#spare.push(pending[read].query);
      read++;
    }

    pending.splice(0, read);

    if (pending.length > 0 && frame - pending[0].frame > PENDING_FRAMES) {
      record.hidden = false;
      PlanarOcclusion.#release(record);
    }
  }

  /** Gives up a plane's queries not yet read: their answers are not wanted, and the queries are drawn again. */
  static #release(record: PlaneRecord): void {
    for (const { query } of record.pending) {
      PlanarOcclusion.#spare.push(query);
    }

    record.pending.length = 0;
  }

  /**
   * Whether the eye is in a box grown by what the near plane cuts off, where its drawn sides could all be clipped.
   * A test of the eye against the box the query draws, not of the map.
   * @returns True when the query could not tell.
   */
  static #holds(box: OcclusionBox, eye: Vector): boolean {
    const margin = BOX_MARGIN + NEAR_MARGIN;

    for (let axis = 0; axis < 3; axis++) {
      if (eye[axis] < box.mins[axis] - margin || eye[axis] > box.maxs[axis] + margin) {
        return false;
      }
    }

    return true;
  }

  /**
   * The unit cube, made on first use.
   * @returns Its vertex array: positions 0 to 1 on `aPosition`.
   */
  static #cubeVertexArray(): WebGLVertexArrayObject {
    if (PlanarOcclusion.#cubeVAO !== null) {
      return PlanarOcclusion.#cubeVAO;
    }

    // two triangles per side; the winding does not matter, culling is off
    const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
    const sides = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [3, 2, 6, 7], [0, 3, 7, 4], [1, 2, 6, 5]];
    const vertices = new Float32Array(sides.flatMap(([a, b, c, d]) => [a, b, c, a, c, d].flatMap((corner) => corners[corner])));

    PlanarOcclusion.#cube = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, PlanarOcclusion.#cube);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    PlanarOcclusion.#cubeVAO = GL.CreateVAO(PlanarOcclusion.#cube, [
      { location: ATTRIB_LOCATIONS.aPosition, components: 3, type: gl.FLOAT, normalized: false, stride: 12, offset: 0 },
    ]);

    return PlanarOcclusion.#cubeVAO;
  }
}
