import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import GL from '../../source/engine/client/GL.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import RenderTarget from '../../source/engine/client/renderer/frame/RenderTarget.ts';
import SavedDrawState from '../../source/engine/client/renderer/frame/SavedDrawState.ts';
import { publishGlReady } from '../support/glEvents.ts';
import { patchMembers } from '../support/clientState.ts';

const DEPTH_TEST = 0x0B71;
const CULL_FACE = 0x0B44;
const BLEND = 0x0BE2;
const VIEWPORT = 0x0BA2;
const DEPTH_WRITEMASK = 0x0B72;

/** A context that keeps the state the class saves: the switches, the viewport and the depth writes. */
interface StateContext {
  readonly gl: WebGL2RenderingContext;
  readonly enabled: Set<number>;
  viewport: number[];
  depthMask: boolean;
}

/**
 * @returns A context with depth test and culling on, blending off, depth writes on, a 640 × 480 viewport.
 */
function createStateContext(): StateContext {
  const state: StateContext = {
    gl: null!,
    enabled: new Set([DEPTH_TEST, CULL_FACE]),
    viewport: [0, 0, 640, 480],
    depthMask: true,
  };
  const gl = {
    DEPTH_TEST,
    CULL_FACE,
    BLEND,
    VIEWPORT,
    DEPTH_WRITEMASK,
    isEnabled: (capability: number) => state.enabled.has(capability),
    enable: (capability: number) => { state.enabled.add(capability); },
    disable: (capability: number) => { state.enabled.delete(capability); },
    viewport: (x: number, y: number, width: number, height: number) => { state.viewport = [x, y, width, height]; },
    depthMask: (on: boolean) => { state.depthMask = on; },
    getParameter: (parameter: number) => (parameter === VIEWPORT ? new Int32Array(state.viewport) : state.depthMask),
  } as unknown as WebGL2RenderingContext;

  return Object.assign(state, { gl });
}

void describe('SavedDrawState', () => {
  const previousContext = GL.gl;
  let context = createStateContext();
  let bound: (RenderTarget | null)[] = [];
  let restores: Array<() => void> = [];

  beforeEach(() => {
    context = createStateContext();
    bound = [];
    GL.gl = context.gl;
    publishGlReady(context.gl);
    restores = [patchMembers(RenderTarget, { bindOutput: (target: RenderTarget | null) => { bound.push(target); } })];
  });

  afterEach(() => {
    for (const restore of restores.reverse()) {
      restore();
    }

    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  // the probe ambient pass put back the switches but not the depth writes, the baker did: the copies had drifted
  void test('puts back the switches, the viewport and the depth writes a pass changed', () => {
    const saved = SavedDrawState.Save();

    context.gl.disable(DEPTH_TEST);
    context.gl.disable(CULL_FACE);
    context.gl.enable(BLEND);
    context.gl.viewport(0, 0, 6, 1);
    context.gl.depthMask(false);

    saved.restore();

    assert.deepEqual([...context.enabled].sort(), [DEPTH_TEST, CULL_FACE].sort());
    assert.deepEqual(context.viewport, [0, 0, 640, 480]);
    assert.equal(context.depthMask, true);
  });

  void test('binds again the target that was bound when it was taken, the screen when none was', () => {
    SavedDrawState.Save().restore();

    assert.deepEqual(bound, [null]);
  });
});
