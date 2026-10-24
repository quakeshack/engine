import assert from 'node:assert/strict';
import { afterEach, before, describe, test } from 'node:test';

import GL from '../../source/engine/client/GL.ts';
import Cvar from '../../source/engine/common/Cvar.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';

/** A WebGL context that accepts every call and answers numbers and objects. */
const fakeGl = new Proxy({} as Record<string, unknown>, {
  get(_target, key: string) {
    if (key === 'getParameter') {
      return () => 4096;
    }

    if (key === 'getError') {
      return () => 0; // every constant is 0, so this is NO_ERROR
    }

    return /^[A-Z][A-Z0-9_]*$/.test(key) ? 0 : () => ({});
  },
}) as unknown as WebGL2RenderingContext;

/**
 * A canvas that records what it was asked for.
 * @returns The canvas and the calls to `getContext`.
 */
function fakeCanvas(): { canvas: HTMLCanvasElement; requests: { type: string; attributes: WebGLContextAttributes | undefined }[] } {
  const requests: { type: string; attributes: WebGLContextAttributes | undefined }[] = [];
  const canvas = {
    getContext: (type: string, attributes?: WebGLContextAttributes) => {
      requests.push({ type, attributes });
      return fakeGl;
    },
  } as unknown as HTMLCanvasElement;

  return { canvas, requests };
}

before(() => {
  // GL's texture upload tells pixel data from an ImageBitmap by `instanceof`, which Node does not have
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class ImageBitmap {};
});

afterEach(() => {
  GL.Shutdown();
  Cvar.Shutdown();
});

void describe('GL.Init', () => {
  void test('creates a WebGL2 context on the canvas it is given, with the game\'s attributes by default', () => {
    const { canvas, requests } = fakeCanvas();

    GL.Init(canvas);

    assert.deepEqual(requests, [{ type: 'webgl2', attributes: { alpha: false, preserveDrawingBuffer: true } }]);
    assert.equal(GL.gl, fakeGl);
  });

  void test('creates the context with the attributes the caller chooses', () => {
    const { canvas, requests } = fakeCanvas();

    GL.Init(canvas, { antialias: true, alpha: false });

    assert.deepEqual(requests[0].attributes, { antialias: true, alpha: false });
  });

  void test('does not hand the shared default attributes to the context to change', () => {
    const { canvas, requests } = fakeCanvas();

    GL.Init(canvas);

    assert.notEqual(requests[0].attributes, GL.defaultContextAttributes);
  });

  void test('publishes gl.ready with the context', () => {
    const { canvas } = fakeCanvas();
    const published: WebGL2RenderingContext[] = [];
    const unsubscribe = eventBus.subscribe('gl.ready', (context) => published.push(context));

    GL.Init(canvas);
    unsubscribe();

    assert.deepEqual(published, [fakeGl]);
  });

  void test('names the problem when the browser has no WebGL2', () => {
    const canvas = { getContext: () => null } as unknown as HTMLCanvasElement;

    assert.throws(() => { GL.Init(canvas); }, /Unable to initialize WebGL2\. Unable to initialize WebGL2/);
  });
});
