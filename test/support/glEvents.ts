import GL from '../../source/engine/client/GL.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';

/**
 * Publishes `gl.ready` the way `GL` does, for a test that has no real context. The subscribers read the context from
 * `GL.gl`, not from the event, so a test that needs one sets that.
 * @param gl What the event carries.
 */
export function publishGlReady(gl: WebGL2RenderingContext = {} as WebGL2RenderingContext): void {
  eventBus.publish('gl.ready', gl);
}

/**
 * Puts a context in place for a test as `GL` does on start: `GL.gl` set, then `gl.ready` published.
 * @param gl The context, usually a recording one.
 * @returns What undoes it: `gl.shutdown` published, then the previous `GL.gl` back.
 */
export function installGlContext(gl: WebGL2RenderingContext): () => void {
  const previous = GL.gl;

  GL.gl = gl;
  publishGlReady(gl);

  return () => {
    eventBus.publish('gl.shutdown');
    GL.gl = previous;
  };
}
