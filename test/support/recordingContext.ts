import type { GLProgramInfo } from '../../source/engine/client/GL.ts';

/** The WebGL constants the tests of the render targets and the display lists need, by name. */
const CONSTANTS: Readonly<Record<string, number>> = {
  NONE: 0,
  ONE: 1,
  TRIANGLES: 4,
  ARRAY_BUFFER: 0x8892,
  SRC_ALPHA: 0x0302,
  ONE_MINUS_SRC_ALPHA: 0x0303,
  FRAMEBUFFER: 0x8D40,
  READ_FRAMEBUFFER: 0x8CA8,
  DRAW_FRAMEBUFFER: 0x8CA9,
  RENDERBUFFER: 0x8D41,
  COLOR_ATTACHMENT0: 0x8CE0,
  COLOR_ATTACHMENT1: 0x8CE1,
  COLOR_ATTACHMENT2: 0x8CE2,
  COLOR_ATTACHMENT3: 0x8CE3,
  DEPTH_ATTACHMENT: 0x8D00,
  TEXTURE_2D: 0x0DE1,
  TEXTURE0: 0x84C0,
  TEXTURE_MIN_FILTER: 0x2801,
  TEXTURE_MAG_FILTER: 0x2800,
  TEXTURE_WRAP_S: 0x2802,
  TEXTURE_WRAP_T: 0x2803,
  LINEAR: 0x2601,
  NEAREST: 0x2600,
  CLAMP_TO_EDGE: 0x812F,
  RGBA: 0x1908,
  RGBA8: 0x8058,
  RGBA16F: 0x881a,
  HALF_FLOAT: 0x140b,
  DEPTH_COMPONENT: 0x1902,
  DEPTH_COMPONENT24: 0x81A6,
  UNSIGNED_BYTE: 0x1401,
  UNSIGNED_INT: 0x1405,
  TEXTURE_CUBE_MAP: 0x8513,
  TEXTURE_CUBE_MAP_POSITIVE_X: 0x8515,
  MAX_COLOR_ATTACHMENTS: 0x8CDF,
  MAX_DRAW_BUFFERS: 0x8824,
  MAX_SAMPLES: 0x8D57,
  COLOR_BUFFER_BIT: 0x4000,
  DEPTH_BUFFER_BIT: 0x0100,
  COLOR: 0x1800,
  BLEND: 0x0BE2,
  DEPTH_TEST: 0x0B71,
  CULL_FACE: 0x0B44,
  SCISSOR_TEST: 0x0C11,
  CONSTANT_COLOR: 0x8001,
  ZERO: 0,
  LESS: 0x0201,
  VIEWPORT: 0x0BA2,
  STATIC_DRAW: 0x88E4,
  DYNAMIC_DRAW: 0x88E8,
  ELEMENT_ARRAY_BUFFER: 0x8893,
  UNSIGNED_SHORT: 0x1403,
  FLOAT: 0x1406,
  R11F_G11F_B10F: 0x8C3A,
  DEPTH: 0x1801,
  DEPTH_WRITEMASK: 0x0B72,
  CW: 0x0900,
  CCW: 0x0901,
  LINEAR_MIPMAP_LINEAR: 0x2703,
  TEXTURE_MAX_LEVEL: 0x813D,
  TEXTURE_BASE_LEVEL: 0x813C,
  NEAREST_MIPMAP_NEAREST: 0x2700,
  TEXTURE_2D_ARRAY: 0x8C1A,
  RGBA32F: 0x8814,
  R32F: 0x822E,
  ANY_SAMPLES_PASSED_CONSERVATIVE: 0x8D6A,
  QUERY_RESULT: 0x8866,
  QUERY_RESULT_AVAILABLE: 0x8867,
};

/** What `createRecordingContext` returns. */
export interface RecordingContext {
  /** The stand-in for the context. */
  readonly gl: WebGL2RenderingContext;

  /** Every call made on it, in order, as `name(arguments)`. */
  readonly log: string[];

  /**
   * The recorded calls of one method.
   * @param method The method name.
   * @returns The calls, in order.
   */
  calls(method: string): string[];

  /**
   * The arguments of the recorded calls of one method, in order. A typed array is copied when the call is made, so
   * the numbers are the ones the call saw even when the caller reuses the array.
   * @param method The method name.
   * @returns One list of arguments per call.
   */
  invocations(method: string): unknown[][];

  /**
   * The answers of the occlusion queries, by label (`query 1`): `getQueryParameter` finds a query's result available
   * once the test puts it here, and `beginQuery` takes it out again, as a query asked anew has no answer yet.
   */
  readonly queryResults: Map<string, number>;
}

/**
 * A stand-in for a WebGL context that records the calls made on it and hands out numbered objects (`texture 1`,
 * `framebuffer 2`, ...) for the `create*` methods. It answers `getParameter` for the three capability limits (8
 * attachments, 8 draw buffers, 4 samples) and for the viewport (0, 0, 640, 480), `getQueryParameter` from
 * `queryResults`, and throws on a constant that is not in its table, so a test that needs one has to add it.
 * @returns The context and its record.
 */
export function createRecordingContext(): RecordingContext {
  const log: string[] = [];
  const invocations: { method: string; args: unknown[] }[] = [];
  const counters = new Map<string, number>();
  const names = new Map<number, string>();
  const queryResults = new Map<string, number>();

  for (const [name, value] of Object.entries(CONSTANTS)) {
    // NONE and ZERO are 0, ONE is 1 and TRIANGLES is 4, which are sizes or indices nearly everywhere; see `noneMethods`
    if (name !== 'NONE' && name !== 'ZERO' && name !== 'ONE' && name !== 'TRIANGLES') {
      names.set(value, name);
    }
  }

  const limits = new Map<number, number | Int32Array>([
    [CONSTANTS.MAX_COLOR_ATTACHMENTS, 8],
    [CONSTANTS.MAX_DRAW_BUFFERS, 8],
    [CONSTANTS.MAX_SAMPLES, 4],
    [CONSTANTS.VIEWPORT, new Int32Array([0, 0, 640, 480])],
  ]);

  // GL_NONE is 0, which is also a size or an index everywhere else; only these two methods mean the constant by it
  const noneMethods = new Set(['drawBuffers', 'readBuffer']);

  const describeValue = (value: unknown, zeroIsNone = false): string => {
    if (typeof value === 'number') {
      return zeroIsNone && value === 0 ? 'NONE' : (names.get(value) ?? String(value));
    }

    if (Array.isArray(value)) {
      return `[${value.map((element) => describeValue(element, zeroIsNone)).join(', ')}]`;
    }

    if (typeof value === 'object' && value !== null && 'label' in value) {
      return String((value as { label: unknown }).label);
    }

    return String(value);
  };

  const create = (kind: string) => () => {
    const next = (counters.get(kind) ?? 0) + 1;

    counters.set(kind, next);

    return { label: `${kind} ${next}` };
  };

  const creators: Record<string, () => { label: string }> = {
    createFramebuffer: create('framebuffer'),
    createRenderbuffer: create('renderbuffer'),
    createTexture: create('texture'),
    createBuffer: create('buffer'),
    createVertexArray: create('vertex array'),
    createQuery: create('query'),
  };

  const gl = new Proxy({}, {
    get: (_target, property) => {
      if (typeof property !== 'string') {
        return undefined;
      }

      if (property in CONSTANTS) {
        return CONSTANTS[property];
      }

      if (/^[A-Z][A-Z_0-9]*$/.test(property)) {
        throw new Error(`the recording context does not know the constant ${property}`);
      }

      if (property in creators) {
        return creators[property];
      }

      if (property === 'getQueryParameter') {
        return (query: { label: string }, parameter: number) => {
          log.push(`getQueryParameter(${query.label}, ${describeValue(parameter)})`);

          return parameter === CONSTANTS.QUERY_RESULT_AVAILABLE ? queryResults.has(query.label) : queryResults.get(query.label);
        };
      }

      if (property === 'getParameter') {
        return (parameter: number) => {
          log.push(`getParameter(${describeValue(parameter)})`);

          return limits.get(parameter);
        };
      }

      return (...args: unknown[]) => {
        if (property === 'beginQuery') {
          queryResults.delete((args[1] as { label: string }).label);
        }

        invocations.push({ method: property, args: args.map((argument) => (ArrayBuffer.isView(argument) && !(argument instanceof DataView) ? (argument as Float32Array).slice() : argument)) });
        log.push(`${property}(${args.map((argument) => describeValue(argument, noneMethods.has(property))).join(', ')})`);
      };
    },
  }) as unknown as WebGL2RenderingContext;

  return {
    gl,
    log,
    calls: (method: string) => log.filter((line) => line.startsWith(`${method}(`)),
    invocations: (method: string) => invocations.filter((call) => call.method === method).map((call) => call.args),
    queryResults,
  };
}

/**
 * A program whose every uniform location and sampler unit is the member's own name (`program.uAlpha` is `'uAlpha'`), so
 * the recording context's log shows which uniform or sampler a call set.
 * @param identifier What `program.identifier` answers.
 * @returns The program.
 */
export function createNamingProgram(identifier: string = 'fake'): GLProgramInfo {
  return new Proxy({}, { get: (_target, property) => (property === 'identifier' ? identifier : String(property)) }) as unknown as GLProgramInfo;
}
