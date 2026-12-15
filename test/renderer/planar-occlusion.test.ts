import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import GL from '../../source/engine/client/GL.ts';
import type { GLProgramInfo } from '../../source/engine/client/GL.ts';
import PlanarOcclusion, { type OcclusionSubject } from '../../source/engine/client/renderer/scene/PlanarOcclusion.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { Plane } from '../../source/engine/common/model/BaseModel.ts';
import Vector from '../../source/shared/Vector.ts';
import { patchMembers } from '../support/clientState.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { createRecordingContext, type RecordingContext } from '../support/recordingContext.ts';

// Whether a plane that may reflect a picture is hidden behind the opaque scene: boxes drawn in an occlusion query after
// the opaque pass, answered a frame or more later.
void describe('PlanarOcclusion', () => {
  const previousContext = GL.gl;
  const water = new Plane(new Vector(0.0, 0.0, 1.0), 0.0);
  const pool: OcclusionSubject = { plane: water, boxes: [{ mins: new Vector(0.0, 0.0, 0.0), maxs: new Vector(256.0, 256.0, 0.0) }] };
  const above = new Vector(128.0, -512.0, 64.0);
  let recording: RecordingContext = null!;
  let restores: Array<() => void> = [];

  beforeEach(() => {
    recording = createRecordingContext();
    GL.gl = recording.gl;
    publishGlReady(recording.gl);

    // a program whose uniform locations are their own names, so the record names them
    const program = new Proxy({}, { get: (_target, property) => (property === 'identifier' ? 'occlusion-box' : String(property)) }) as unknown as GLProgramInfo;

    restores = [
      patchMembers(GL, { UseProgram: () => program, BindVAO: () => {}, UnbindVAO: () => {}, CreateVAO: () => ({}) as WebGLVertexArrayObject }),
    ];
  });

  afterEach(() => {
    PlanarOcclusion.Shutdown();

    for (const restore of restores.reverse()) {
      restore();
    }

    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  /** Runs the part of a frame the queries take part in: the answers read, then the planes asked about. */
  function frame(subjects: readonly OcclusionSubject[], eye: Vector = above): void {
    PlanarOcclusion.Collect();
    PlanarOcclusion.Test(subjects, eye);
  }

  void test('a plane counts as in view until an answer says it is hidden, and again once one says it is not', () => {
    frame([pool]);
    assert.equal(PlanarOcclusion.IsHidden(water), false, 'no answer yet');

    recording.queryResults.set('query 1', 0);
    frame([pool]);
    assert.equal(PlanarOcclusion.IsHidden(water), true);

    // the query read is drawn again in the same frame
    recording.queryResults.set('query 1', 1);
    frame([pool]);
    assert.equal(PlanarOcclusion.IsHidden(water), false);
  });

  // Found on the GPU (R9b): answers came 25 to 31 frames late. Asked only once answered, a plane that came into view
  // waited for the answer still out and then for its own.
  void test('asks every frame while answers are out, and draws every box of a plane in its one query', () => {
    const twoPools: OcclusionSubject = { plane: water, boxes: [...pool.boxes, { mins: new Vector(512.0, 0.0, 0.0), maxs: new Vector(640.0, 128.0, 0.0) }] };

    frame([twoPools]);
    frame([twoPools]);
    frame([twoPools]);

    assert.deepEqual(recording.calls('beginQuery'), ['beginQuery(ANY_SAMPLES_PASSED_CONSERVATIVE, query 1)', 'beginQuery(ANY_SAMPLES_PASSED_CONSERVATIVE, query 2)', 'beginQuery(ANY_SAMPLES_PASSED_CONSERVATIVE, query 3)']);
    assert.equal(recording.calls('drawArrays').length, 6);

    // the boxes reach past the faces by the margin, so an opaque mirror's own depth does not hide its box
    const mins = recording.invocations('uniform3f').filter((args) => args[0] === 'uBoxMins').slice(0, 2).map((args) => args.slice(1));

    assert.deepEqual(mins, [[-2, -2, -2], [510, -2, -2]]);
  });

  void test('goes by the newest answer that has arrived, read in the order the queries were drawn', () => {
    frame([pool]);
    frame([pool]);
    frame([pool]);

    // the first two frames' answers arrive together: the plane went out of view between them
    recording.queryResults.set('query 1', 1);
    recording.queryResults.set('query 2', 0);
    frame([pool]);
    assert.equal(PlanarOcclusion.IsHidden(water), true);

    // the third frame's query is answered next, the fourth's not yet
    recording.queryResults.set('query 3', 1);
    frame([pool]);
    assert.equal(PlanarOcclusion.IsHidden(water), false);
  });

  void test('finds a plane moved a little, as a brush entity\'s are every frame, by its equation', () => {
    frame([pool]);
    recording.queryResults.set('query 1', 0);
    frame([pool]);

    assert.equal(PlanarOcclusion.IsHidden(new Plane(new Vector(0.0, 0.0, 1.0), 0.1)), true);
    assert.equal(PlanarOcclusion.IsHidden(new Plane(new Vector(0.0, 0.0, 1.0), 16.0)), false);
  });

  // the near plane cuts the box's sides off around an eye on it: what is left may all be hidden behind the wall
  void test('does not ask about a plane whose box is around the eye, which counts it in view', () => {
    const onTheWater = new Vector(128.0, 128.0, 6.0);

    frame([pool]);
    recording.queryResults.set('query 1', 0);
    frame([pool]);
    assert.equal(PlanarOcclusion.IsHidden(water), true);

    frame([pool], onTheWater);
    assert.equal(PlanarOcclusion.IsHidden(water), false);
    assert.equal(recording.calls('beginQuery').length, 2);

    // the answer to the query drawn before the eye came close is not read
    recording.queryResults.set('query 1', 0);
    frame([pool], onTheWater);
    assert.equal(PlanarOcclusion.IsHidden(water), false);
  });

  void test('a plane whose answers never come stops being hidden, and its queries are drawn again', () => {
    frame([pool]);
    recording.queryResults.set('query 1', 0);
    frame([pool]);
    assert.equal(PlanarOcclusion.IsHidden(water), true);

    // nothing is answered from the second frame on: 240 frames later the plane is in view again
    for (let i = 0; i < 250; i++) {
      frame([pool]);
    }

    const asked = recording.calls('beginQuery');

    assert.equal(PlanarOcclusion.IsHidden(water), false);
    assert.ok(new Set(asked).size < asked.length, 'the queries given up are drawn again, not made anew');
  });

  void test('forgets every plane after a map change, and deletes its queries', () => {
    frame([pool]);
    recording.queryResults.set('query 1', 0);
    frame([pool]);

    PlanarOcclusion.invalidate();

    assert.equal(PlanarOcclusion.IsHidden(water), false);
    assert.deepEqual(recording.calls('deleteQuery'), ['deleteQuery(query 1)']);
  });

  void test('leaves color, depth writes and culling as the frame draws with them', () => {
    frame([pool]);

    assert.deepEqual(recording.calls('colorMask').at(-1), 'colorMask(true, true, true, true)');
    assert.deepEqual(recording.calls('depthMask').at(-1), 'depthMask(true)');
    assert.deepEqual(recording.calls('enable').at(-1), 'enable(CULL_FACE)');
  });
});
