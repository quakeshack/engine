import Cmd, { ConsoleCommand } from '../common/Cmd.ts';
import Cvar from '../common/Cvar.ts';
import { MissingResourceError, ShaderError, SysError } from '../common/Errors.ts';
import { WadLumpTexture } from '../common/W.ts';
import { SpriteFilter } from '../common/model/sprite/SpriteTypes.ts';
import { eventBus } from '../common/EventBus.ts';
import VID from './VID.ts';
import Con from '../common/Console.ts';
import { com } from './PageServices.ts';

interface TextureMode {
  min: number;
  max: number;
}

interface GLProgramAttrib {
  name: string;
  location: number;
  type: number;
  components: number;
  normalized: boolean;
  offset: number;
}

export type GLProgramDynamicProperties = {
  [key in `a${string}`]?: GLProgramAttrib;
} & {
  [key in `u${string}`]?: WebGLUniformLocation | null;
} & {
  [key in `t${string}`]?: number;
};

export type GLProgramInfo = {
  identifier: string;
  program: WebGLProgram;
  attribs: GLProgramAttrib[];
  vertexSize: number;
  attribBits: number;
  uOrtho?: WebGLUniformLocation | null;
} & GLProgramDynamicProperties;

type GLProgramMutable = GLProgramInfo & Record<string, string | number | WebGLProgram | GLProgramAttrib[] | GLProgramAttrib | WebGLUniformLocation | null | undefined>;

type TextureWrapMode = 'repeat' | 'clamp';

/**
 * One shader stage as `GL.CreateProgram` compiles it.
 */
export interface ShaderStageSource {
  readonly source: string;
  /**
   * Rewrites a driver info log so it points at the files the source was assembled from.
   */
  mapInfoLog(log: string): string;
}

/**
 * Where `GL.CreateProgram` gets its shader text from. The composition root of the page installs one into
 * `GL.shaderLibrary`, so this module does not carry the shader text (and the server worker, which reaches this module, does not either).
 */
export interface ShaderSourceProvider {
  build(identifier: string): { readonly vertex: ShaderStageSource; readonly fragment: ShaderStageSource };
}

/**
 * @param value value that must be present
 * @param message error message when the value is null
 * @returns value when it is non-null
 */
function requireValue<T>(value: T | null, message: string): T {
  if (value === null) {
    throw new SysError(message);
  }
  return value;
}

class GL {
  static programs: GLProgramInfo[] = [];
  static currentProgram: GLProgramInfo | null = null;
  static maxtexturesize = 0;
  /** Most layers an array texture can have. */
  static maxArrayTextureLayers = 0;
  static picmip: Cvar = null!;
  static clear: Cvar = null!;
  static streamArray: ArrayBuffer = null!;
  static streamArrayBytes: Uint8Array = null!;
  static streamArrayPosition = 0;
  static streamArrayVertexCount = 0;
  static streamArrayView: DataView = null!;
  static streamBuffer: WebGLBuffer = null!;
  static streamBufferPosition = 0;
  static gl: WebGL2RenderingContext = null!;
  static identity = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
  static currentVAO: WebGLVertexArrayObject | null = null;
  static shaderLibrary: ShaderSourceProvider | null = null;
  /** The interval that prints the GL profiling stats, while `profileGL` is on. */
  static #profilingTimer: ReturnType<typeof setInterval> | null = null;

  static Set2D(): void {
    gl.viewport(0, 0, Math.floor(VID.width * VID.pixelRatio), Math.floor(VID.height * VID.pixelRatio));
    GL.UnbindProgram();

    for (const { program, uOrtho } of GL.programs) {
      if (!uOrtho) {
        continue;
      }

      gl.useProgram(program);
      gl.uniformMatrix4fv(uOrtho, false, ortho);
    }

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    // the scene may have left another function behind (sprites blend premultiplied)
    GL.BlendStraightAlpha();
  }

  /**
   * Blends what pictures hold: straight alpha. The 2D pass runs on it.
   */
  static BlendStraightAlpha(): void {
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE);
  }

  /**
   * Blends what sprites hold: premultiplied alpha, where an additive sprite writes an alpha of 0. Whoever sets this in
   * the 2D pass puts {@link GL.BlendStraightAlpha} back after the flush that draws with it.
   */
  static BlendPremultipliedAlpha(): void {
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE);
  }

  /**
   * Creates a shader program.
   * @param {string} identifier unique program identifier
   * @param {string[]} uniforms uniform names
   * @param {Array<[string, number, number, boolean?]>} attribs attribute parameters
   * @param {Array<string | null>} textures sampler names: each gets the texture unit of its index. `null` leaves a unit
   * empty, to keep a sampler on the unit other programs give theirs (texture units are shared by all programs, and what
   * one leaves on a unit is what the next one finds there).
   * @returns {GLProgramInfo} the program object
   */
  static CreateProgram(identifier: string, uniforms: string[], attribs: Array<[string, number, number, boolean?]>, textures: Array<string | null>): GLProgramInfo {
    const p = requireValue(gl.createProgram(), 'Failed to create WebGL program');
    const program = {
      identifier,
      program: p,
      attribs: [] as GLProgramAttrib[],
      vertexSize: 0,
      attribBits: 0,
    } as GLProgramMutable;

    if (GL.shaderLibrary === null) {
      throw new SysError('Shader sources are unavailable in this runtime');
    }

    const { vertex, fragment } = GL.shaderLibrary.build(identifier);

    const vsh = requireValue(gl.createShader(gl.VERTEX_SHADER), 'Failed to create vertex shader');
    gl.shaderSource(vsh, vertex.source);
    gl.compileShader(vsh);
    if (!gl.getShaderParameter(vsh, gl.COMPILE_STATUS)) {
      throw new ShaderError(`Error compiling shader: ${vertex.mapInfoLog(gl.getShaderInfoLog(vsh) ?? '')}`);
    }

    const fsh = requireValue(gl.createShader(gl.FRAGMENT_SHADER), 'Failed to create fragment shader');
    gl.shaderSource(fsh, fragment.source);
    gl.compileShader(fsh);
    if (!gl.getShaderParameter(fsh, gl.COMPILE_STATUS)) {
      throw new ShaderError(`Error compiling shader: ${fragment.mapInfoLog(gl.getShaderInfoLog(fsh) ?? '')}`);
    }

    gl.attachShader(p, vsh);
    gl.attachShader(p, fsh);

    // Bind standard attribute locations before linking so VAOs work across programs
    for (const [name] of attribs) {
      if (name in ATTRIB_LOCATIONS) {
        gl.bindAttribLocation(p, ATTRIB_LOCATIONS[name as keyof typeof ATTRIB_LOCATIONS], name);
      }
    }

    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new ShaderError(`Error linking program: ${gl.getProgramInfoLog(p) ?? ''}`);
    }

    gl.useProgram(p);

    for (const uniformName of uniforms) {
      program[uniformName] = gl.getUniformLocation(p, uniformName);
    }

    for (const attribParameters of attribs) {
      const location = gl.getAttribLocation(p, attribParameters[0]);
      console.assert(location !== -1, 'vertex shader attribute must exist and be used!', attribParameters[0]);
      const attrib: GLProgramAttrib = {
        name: attribParameters[0],
        location,
        type: attribParameters[1],
        components: attribParameters[2],
        normalized: attribParameters[3] ?? false,
        offset: program.vertexSize,
      };
      program.attribs.push(attrib);
      program[attrib.name] = attrib;
      if (attrib.type === gl.FLOAT) {
        program.vertexSize += attrib.components * 4;
      } else if (attrib.type === gl.BYTE || attrib.type === gl.UNSIGNED_BYTE) {
        program.vertexSize += 4;
      } else {
        throw new SysError('Unknown vertex attribute type');
      }
      program.attribBits |= 1 << attrib.location;
    }

    for (let i = 0; i < textures.length; i++) {
      const textureName = textures[i];

      if (textureName === null) {
        continue;
      }

      program[textureName] = i;
      gl.uniform1i(gl.getUniformLocation(p, textureName), i);
    }

    GL.programs.push(program);
    return program;
  }

  /**
   * Uses a shader program.
   * @param {string} identifier program identifier
   * @param {boolean} flushStream flush stream before using
   * @returns {GLProgramInfo | null} the program object
   */
  static UseProgram(identifier: string, flushStream = false): GLProgramInfo | null {
    const currentProgram = GL.currentProgram;
    if (currentProgram !== null) {
      if (currentProgram.identifier === identifier) {
        return currentProgram;
      }
      if (flushStream) {
        GL.StreamFlush();
      }
    }

    const program = GL.programs.find((candidate) => candidate.identifier === identifier) ?? null;

    if (program === null) {
      return null;
    }

    GL.currentProgram = program;
    gl.useProgram(program.program);

    // When a model VAO is bound, it manages attribute state — skip enables
    if (GL.currentVAO !== null) {
      return program;
    }

    let enableAttribs = program.attribBits;
    let disableAttribs = 0;
    if (currentProgram !== null) {
      enableAttribs &= ~currentProgram.attribBits;
      disableAttribs = currentProgram.attribBits & ~program.attribBits;
    }
    for (let attrib = 0; enableAttribs !== 0 || disableAttribs !== 0; attrib++) {
      const mask = 1 << attrib;
      if ((enableAttribs & mask) !== 0) {
        gl.enableVertexAttribArray(attrib);
      } else if ((disableAttribs & mask) !== 0) {
        gl.disableVertexAttribArray(attrib);
      }
      enableAttribs &= ~mask;
      disableAttribs &= ~mask;
    }

    return program;
  }

  static UnbindProgram(): void {
    if (GL.currentProgram === null) {
      return;
    }
    GL.StreamFlush();
    if (GL.currentVAO !== null) {
      GL.UnbindVAO();
    }
    for (const attrib of GL.currentProgram.attribs) {
      gl.disableVertexAttribArray(attrib.location);
    }
    GL.currentProgram = null;
  }

  /**
   * Checks for WebGL errors.
   * @param {string} operation operation description
   * @throws {GLError} if an error occurred
   */
  static CheckError(operation = 'WebGL operation'): void {
    const error = gl.getError();

    if (error !== gl.NO_ERROR) {
      const errorNames: Record<number, string> = {
        [gl.INVALID_ENUM]: 'GL_INVALID_ENUM',
        [gl.INVALID_VALUE]: 'GL_INVALID_VALUE',
        [gl.INVALID_OPERATION]: 'GL_INVALID_OPERATION',
        [gl.INVALID_FRAMEBUFFER_OPERATION]: 'GL_INVALID_FRAMEBUFFER_OPERATION',
        [gl.OUT_OF_MEMORY]: 'GL_OUT_OF_MEMORY',
        [gl.CONTEXT_LOST_WEBGL]: 'CONTEXT_LOST_WEBGL',
      };

      const errorName = errorNames[error] ?? `Unknown error (${error})`;
      const message = `WebGL Error: ${errorName} during ${operation}`;

      throw new GLError(message, error, errorName, operation);
    }
  }

  static StreamFlush(): void {
    if (GL.streamArrayVertexCount === 0) {
      return;
    }
    const program = GL.currentProgram;
    if (program !== null) {
      gl.bindBuffer(gl.ARRAY_BUFFER, GL.streamBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, GL.streamBufferPosition,
        GL.streamArrayBytes.subarray(0, GL.streamArrayPosition));
      for (const attrib of program.attribs) {
        gl.vertexAttribPointer(attrib.location,
          attrib.components, attrib.type, attrib.normalized,
          program.vertexSize, GL.streamBufferPosition + attrib.offset);
      }
      gl.drawArrays(gl.TRIANGLES, 0, GL.streamArrayVertexCount);
      GL.streamBufferPosition += GL.streamArrayPosition;
    }
    GL.streamArrayPosition = 0;
    GL.streamArrayVertexCount = 0;
  }

  static StreamGetSpace(vertexCount: number): void {
    const program = GL.currentProgram;
    if (program === null) {
      return;
    }
    const length = vertexCount * program.vertexSize;
    if ((GL.streamBufferPosition + GL.streamArrayPosition + length) > GL.streamArray.byteLength) {
      GL.StreamFlush();
      GL.streamBufferPosition = 0;
    }
    GL.streamArrayVertexCount += vertexCount;
  }

  static StreamWriteFloat(x: number): void {
    GL.streamArrayView.setFloat32(GL.streamArrayPosition, x, true);
    GL.streamArrayPosition += 4;
  }

  static StreamWriteFloat2(x: number, y: number): void {
    const view = GL.streamArrayView;
    const position = GL.streamArrayPosition;
    view.setFloat32(position, x, true);
    view.setFloat32(position + 4, y, true);
    GL.streamArrayPosition += 8;
  }

  static StreamWriteFloat3(x: number, y: number, z: number): void {
    const view = GL.streamArrayView;
    const position = GL.streamArrayPosition;
    view.setFloat32(position, x, true);
    view.setFloat32(position + 4, y, true);
    view.setFloat32(position + 8, z, true);
    GL.streamArrayPosition += 12;
  }

  static StreamWriteFloat4(x: number, y: number, z: number, w: number): void {
    const view = GL.streamArrayView;
    const position = GL.streamArrayPosition;
    view.setFloat32(position, x, true);
    view.setFloat32(position + 4, y, true);
    view.setFloat32(position + 8, z, true);
    view.setFloat32(position + 12, w, true);
    GL.streamArrayPosition += 16;
  }

  static StreamWriteUByte4(x: number, y: number, z: number, w: number): void {
    const view = GL.streamArrayView;
    const position = GL.streamArrayPosition;
    view.setUint8(position, x);
    view.setUint8(position + 1, y);
    view.setUint8(position + 2, z);
    view.setUint8(position + 3, w);
    GL.streamArrayPosition += 4;
  }

  static StreamDrawTexturedQuad(x: number, y: number, w: number, h: number, u: number, v: number, u2: number, v2: number): void {
    const x2 = x + w;
    const y2 = y + h;
    GL.StreamGetSpace(6);
    GL.StreamWriteFloat4(x, y, u, v);
    GL.StreamWriteFloat4(x, y2, u, v2);
    GL.StreamWriteFloat4(x2, y, u2, v);
    GL.StreamWriteFloat4(x2, y, u2, v);
    GL.StreamWriteFloat4(x, y2, u, v2);
    GL.StreamWriteFloat4(x2, y2, u2, v2);
  }

  /**
   * Rounds a virtual-to-screen scale factor to the nearest whole pixel multiple (minimum 1), for
   * sizing a nearest-filtered pixel-art quad (conchars, `BitmapFont` glyphs).
   *
   * Nearest-filtered textures with fine, hard-edged detail (drop-shadowed console-font glyphs,
   * the header font's diagonal hazard stripes) only stay crisp when every source texel maps to a
   * uniform block of screen pixels. Drawing them at a fractional scale -- the norm once a
   * flexible virtual-resolution viewport resolves to something like 1.5 -- makes nearest
   * filtering duplicate some texel rows/columns more than others, which reads as uneven/moiré
   * banding rather than a clean scaled copy. Snapping to a whole multiple avoids that. Exposed as
   * a standalone method so it can be unit-tested without a WebGL context.
   * @returns The snapped scale, always >= 1.
   */
  static SnapPixelScale(scale: number): number {
    return Math.max(1, Math.round(scale));
  }

  static StreamDrawColoredQuad(x: number, y: number, w: number, h: number, r: number, g: number, b: number, a: number): void {
    const x2 = x + w;
    const y2 = y + h;
    GL.StreamGetSpace(6);
    GL.StreamWriteFloat2(x, y);
    GL.StreamWriteUByte4(r, g, b, a);
    GL.StreamWriteFloat2(x, y2);
    GL.StreamWriteUByte4(r, g, b, a);
    GL.StreamWriteFloat2(x2, y);
    GL.StreamWriteUByte4(r, g, b, a);
    GL.StreamWriteFloat2(x2, y);
    GL.StreamWriteUByte4(r, g, b, a);
    GL.StreamWriteFloat2(x, y2);
    GL.StreamWriteUByte4(r, g, b, a);
    GL.StreamWriteFloat2(x2, y2);
    GL.StreamWriteUByte4(r, g, b, a);
  }

  /**
   * Bind a model VAO for static geometry rendering.
   * Flushes the stream buffer and skips attribute management in UseProgram.
   * @param {WebGLVertexArrayObject} vao the VAO to bind
   */
  static BindVAO(vao: WebGLVertexArrayObject): void {
    GL.StreamFlush();
    savedDefaultAttribBits = GL.currentProgram !== null ? GL.currentProgram.attribBits : 0;
    gl.bindVertexArray(vao);
    GL.currentVAO = vao;
  }

  /**
   * Unbind the model VAO, returning to the default VAO for stream rendering.
   * Disables stale attributes on the default VAO and invalidates the current
   * program so the next UseProgram re-enables only the attributes it needs.
   */
  static UnbindVAO(): void {
    gl.bindVertexArray(null);
    GL.currentVAO = null;
    GL.currentProgram = null;
    // Disable attributes that were enabled on the default VAO before the
    // model VAO was bound, preventing "no buffer bound" errors on drawArrays.
    for (let bits = savedDefaultAttribBits, i = 0; bits !== 0; i++, bits >>>= 1) {
      if ((bits & 1) !== 0) {
        gl.disableVertexAttribArray(i);
      }
    }
    savedDefaultAttribBits = 0;
  }

  /**
   * Create a VAO for a static VBO with the given vertex attribute layout.
   * The VAO captures the VBO binding, attribute pointer state, and optionally an IBO.
   * @param {WebGLBuffer} vbo the VBO to bind in the VAO
   * @param {Array<{location: number, components: number, type: number, normalized: boolean, stride: number, offset: number}>} attributes attribute descriptors
   * @param {WebGLBuffer} [ibo] optional index buffer to bind in the VAO
   * @returns {WebGLVertexArrayObject} the created VAO
   */
  static CreateVAO(vbo: WebGLBuffer, attributes: Array<{location: number; components: number; type: number; normalized: boolean; stride: number; offset: number}>, ibo?: WebGLBuffer): WebGLVertexArrayObject {
    const vao = requireValue(gl.createVertexArray(), 'Failed to create vertex array object');
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    for (const attr of attributes) {
      gl.enableVertexAttribArray(attr.location);
      gl.vertexAttribPointer(attr.location, attr.components, attr.type, attr.normalized, attr.stride, attr.offset);
    }
    if (ibo) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    }
    gl.bindVertexArray(null);
    return vao;
  }

  /**
   * Initializes the WebGL context and sets up the default state. Called by `ClientHost` once the viewport exists.
   */
  static Init(): void {
    try {
      const options: WebGLContextAttributes = {
        alpha: false,
        preserveDrawingBuffer: true,
      };

      gl = requireValue(VID.mainwindow.getContext('webgl2', options) as WebGL2RenderingContext | null, 'Unable to initialize WebGL2. Your browser may not support it.');
    } catch (error) {
      if (error instanceof Error) {
        throw new SysError(`Unable to initialize WebGL2. ${error.message}`);
      }
      throw new SysError('Unable to initialize WebGL2.');
    }

    GL.maxtexturesize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    GL.maxArrayTextureLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS);

    gl.cullFace(gl.FRONT);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE);

    textureModes['GL_NEAREST'] = { min: gl.NEAREST, max: gl.NEAREST };
    textureModes['GL_LINEAR'] = { min: gl.LINEAR, max: gl.LINEAR };
    textureModes['GL_NEAREST_MIPMAP_NEAREST'] = { min: gl.NEAREST_MIPMAP_NEAREST, max: gl.NEAREST };
    textureModes['GL_LINEAR_MIPMAP_NEAREST'] = { min: gl.LINEAR_MIPMAP_NEAREST, max: gl.LINEAR };
    textureModes['GL_NEAREST_MIPMAP_LINEAR'] = { min: gl.NEAREST_MIPMAP_LINEAR, max: gl.NEAREST };
    textureModes['GL_LINEAR_MIPMAP_LINEAR'] = { min: gl.LINEAR_MIPMAP_LINEAR, max: gl.LINEAR };

    currentTextureMode = 'GL_LINEAR_MIPMAP_LINEAR';

    GL.picmip = new Cvar('gl_picmip', '0');
    GL.clear = new Cvar('gl_clear', '0', Cvar.FLAG.ARCHIVE, '1 = clear with magenta color, 0 = clear black', { onChange: initClear });
    Cmd.AddCommand('gl_texturemode', TextureModeCommand);
    Cmd.AddCommand('gl_texturelist', TextureListCommand);

    initClear();

    GL.streamArray = new ArrayBuffer(8192);
    GL.streamArrayBytes = new Uint8Array(GL.streamArray);
    GL.streamArrayPosition = 0;
    GL.streamArrayVertexCount = 0;
    GL.streamArrayView = new DataView(GL.streamArray);
    GL.streamBuffer = requireValue(gl.createBuffer(), 'Failed to create stream vertex buffer');
    gl.bindBuffer(gl.ARRAY_BUFFER, GL.streamBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, GL.streamArray.byteLength, gl.DYNAMIC_DRAW);
    GL.streamBufferPosition = 0;
    missingPicTexture.upload((() => {
      const l = 32;
      const data = new Uint8Array(l * l * 4);
      for (let i = 0; i < data.length; i += 4) {
        const unevenRow = Math.floor(i / (l * 4)) % 2 === 1;
        data[i] = ((unevenRow ? 1 : 0) + Math.floor(i / 4)) % 2 === 0 ? 255 : 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 255;
      }
      return data;
    })());

    if (profileGL) {
      // wrap the context in a debug proxy to trap errors and do some profiling
      gl = wrapGL(gl);

      GL.#profilingTimer ??= setInterval(() => {
        const pairs = Object.entries(glProfilingStats);
        pairs.sort((a, b) => b[1] - a[1]);

        if (pairs.length > 0) {
          console.info('GL Profiling Stats:');
          for (const [key, value] of pairs) {
            if (value === 0) {
              continue;
            }

            console.info(`  ${key}: ${value}`);
          }
        }

        for (const key in glProfilingStats) {
          glProfilingStats[key] = 0;
        }
      }, 5000);
    }

    GL.gl = gl;
    eventBus.publish('gl.ready', gl);
  }

  /**
   * Cleans up the WebGL context and releases resources. Called by `ClientHost` after the viewport is shut down.
   */
  static Shutdown(): void {
    if (GL.#profilingTimer !== null) {
      clearInterval(GL.#profilingTimer);
      GL.#profilingTimer = null;
    }

    for (const { program } of GL.programs) {
      gl.deleteProgram(program);
    }

    currentTextureTargets.length = 0;
    currentTextureTarget = null;

    for (const texture of textureCache.values()) {
      texture.free();
    }

    textureCache.clear();

    for (const texture of followingTextureArrays) {
      texture.free();
    }

    GL.programs.length = 0;
    GL.currentProgram = null;
    GL.currentVAO = null;
    savedDefaultAttribBits = 0;
    GL.gl = null!;
    gl = null!;
    eventBus.publish('gl.shutdown');
  }
}

export default GL;

let gl: WebGL2RenderingContext = null!;

// `GL.Init` publishes the context it created; taking it from the event lets a test hand this module its own.
eventBus.subscribe('gl.ready', (context) => {
  gl = context;
});

const textureModes: Record<string, TextureMode> = {};
let currentTextureMode = 'GL_LINEAR_MIPMAP_LINEAR';

/**
 * Standard vertex attribute locations used across all shader programs.
 * Consistent locations enable VAO reuse across different programs that
 * share the same VBO layout (e.g., brush opaque, turbulent, fog-volume).
 */
export const ATTRIB_LOCATIONS = {
  aPosition: 0,
  aOrigin: 0, // particle (same slot as aPosition)
  aTexCoord: 1,
  aCoord: 1, // particle (same slot as aTexCoord)
  aLightStyle: 2,
  aScale: 2, // particle (same slot as aLightStyle)
  aNormal: 3,
  aTangent: 4,
  aColor: 5,
  aBitangent: 5, // brush surfaces; on turbulent vertices the face normal
  aPositionA: 6,
  aPositionB: 7,
  aNormalA: 8,
  aNormalB: 9,
  aBlend: 10, // sprites: next image and fade
  aJoints: 11, // skeletal models
  aJointWeights: 12,
  aPose: 13, // skeletal shadow casters, per instance
} as const;

export const BRUSH_VERTEX_STRIDE = 80;

const ortho = [
  0.0, 0.0, 0.0, 0.0,
  0.0, 0.0, 0.0, 0.0,
  0.0, 0.0, -1.0, 0.0,
  -1.0, 1.0, 0.0, 1.0,
];

// recalculate the ortho matrix when the video size changes
eventBus.subscribe('vid.resize', ({ width, height }: { width: number; height: number }) => {
  ortho[0] = 2.0 / width;
  ortho[5] = -2.0 / height;
});

const textureCache = new Map<string, GLTexture>();

/** Array textures that follow `gl_texturemode`. */
const followingTextureArrays = new Set<GLTextureArray>();

class TextureListCommand extends ConsoleCommand {
  override run(): void {
    for (const [identifier, texture] of textureCache.entries()) {
      if (!texture.ready) {
        Con.Print(`${identifier} - NOT ready\n`);
        continue;
      }

      Con.Print(`${identifier} (${texture.width} x ${texture.height})\n`);
    }
  }
}

const currentTextureTargets: Array<WebGLTexture | null> = [];
let currentTextureTarget: number | null = null;
let savedDefaultAttribBits = 0;

/**
 *
 */
function activateTextureUnit(target: number): void {
  if (currentTextureTarget !== target) {
    currentTextureTarget = target;
    gl.activeTexture(gl.TEXTURE0 + target);
  }
}

/** Bind-cache-aware 2D texture-unit bind, shared by GLTexture, GLRenderTexture, and GL.Bind. */
function bindTexture2D(target: number, texnum: WebGLTexture | null, flushStream: boolean): void {
  if (currentTextureTargets[target] === texnum) {
    return;
  }

  if (flushStream) {
    GL.StreamFlush();
  }

  activateTextureUnit(target);

  currentTextureTargets[target] = texnum;
  gl.bindTexture(gl.TEXTURE_2D, texnum);
}

/**
 * Binds a non-2D texture (3D/array/cube) to a unit. Always issues gl.bindTexture (no
 * same-texture skip — these targets aren't rebound often enough per frame for that to have
 * mattered) and unconditionally invalidates the unit's 2D bind-cache entry, even though the 2D
 * and non-2D binding points of a unit don't actually collide in WebGL. This matches the
 * pre-existing Bind3D/BindArray/BindCube behavior exactly; it's a pure API-surface change, not a
 * behavior change.
 */
function bindTextureToUnit(target: number, glTarget: number, texnum: WebGLTexture): void {
  activateTextureUnit(target);
  currentTextureTargets[target] = null;
  gl.bindTexture(glTarget, texnum);
}

/**
 * A raw 2D render-target texture (post-process buffers, shadow maps, lightmap data textures,
 * ...) that isn't a loaded asset and doesn't belong in GLTexture's identifier cache. Owns only
 * bind-cache participation and lifecycle; callers keep issuing texImage2D/texStorage2D/
 * texParameteri/texSubImage2D themselves via `.texture`.
 */
export class GLRenderTexture {
  #texnum: WebGLTexture;

  constructor() {
    this.#texnum = requireValue(gl.createTexture(), 'Failed to create WebGL texture');
  }

  /**
   * Raw handle, for gl.* calls this wrapper does not itself cover.
   * @returns the raw WebGL texture handle.
   */
  get texture(): WebGLTexture {
    return this.#texnum;
  }

  bind(target = 0, flushStream = false): this {
    bindTexture2D(target, this.#texnum, flushStream);
    return this;
  }

  /**
   * Binds the texture to a unit and makes that unit the active one, for the calls that act on the active unit's
   * texture (`texImage2D`, `texParameteri`, `generateMipmap`): {@link GLRenderTexture.bind} skips both when the
   * texture is on the unit already, and the active unit may then be another, whose texture those calls would change.
   * @param target The texture unit.
   * @returns This texture.
   */
  bindForUpdate(target = 0): this {
    bindTexture2D(target, this.#texnum, false);
    activateTextureUnit(target);
    return this;
  }

  /** Attaches this texture to the currently bound framebuffer. */
  attachToFramebuffer(attachmentPoint: number): void {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, attachmentPoint, gl.TEXTURE_2D, this.#texnum, 0);
  }

  free(): void {
    gl.deleteTexture(this.#texnum);
  }
}

/** A 3D texture (fog-volume light probes). */
export class GLVolumeTexture {
  #texnum: WebGLTexture;

  constructor() {
    this.#texnum = requireValue(gl.createTexture(), 'Failed to create WebGL texture');
  }

  /**
   * Raw handle, for gl.* calls this wrapper does not itself cover.
   * @returns the raw WebGL texture handle.
   */
  get texture(): WebGLTexture {
    return this.#texnum;
  }

  bind(target = 0): this {
    bindTextureToUnit(target, gl.TEXTURE_3D, this.#texnum);
    return this;
  }

  free(): void {
    gl.deleteTexture(this.#texnum);
  }
}

/** A 2D array texture (lightmap/deluxemap/fullbright/normal-up banks). */
export class GLTextureArray {
  #texnum: WebGLTexture;
  /** Whether `gl_texturemode` changes apply to this array. */
  #followsTextureMode = false;

  constructor() {
    this.#texnum = requireValue(gl.createTexture(), 'Failed to create WebGL texture');
  }

  /**
   * Creates an array texture from equally sized RGBA images, one per layer. The array has a full mip
   * chain, is clamped at its edges and follows `gl_texturemode`.
   * @param width width of every layer
   * @param height height of every layer
   * @param layers premultiplied RGBA pixels of each layer, `width * height * 4` bytes each
   * @param filter how to sample it, `null` to follow `gl_texturemode`
   * @returns the new texture
   */
  static FromRGBALayers(width: number, height: number, layers: readonly Uint8Array[], filter: SpriteFilter | null = null): GLTextureArray {
    console.assert(layers.length > 0 && layers.length <= gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS), 'layer count within the context limit required');

    const texture = new GLTextureArray();
    const levels = Math.floor(Math.log2(Math.max(width, height))) + 1;

    texture.bind(0);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.RGBA8, width, height, layers.length);

    for (let layer = 0; layer < layers.length; layer++) {
      console.assert(layers[layer].length === width * height * 4, 'layer data length must match width and height');
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, width, height, 1, gl.RGBA, gl.UNSIGNED_BYTE, layers[layer]);
    }

    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    GL.CheckError();

    switch (filter) {
      case SpriteFilter.nearest:
        texture.#applyFilter(gl.NEAREST, gl.NEAREST);
        break;
      case SpriteFilter.linear:
        texture.#applyFilter(gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
        break;
      default:
        texture.#followsTextureMode = true;
        texture.#applyTextureMode(currentTextureMode);
        followingTextureArrays.add(texture);
        break;
    }

    return texture;
  }

  /**
   * Raw handle, for gl.* calls this wrapper does not itself cover.
   * @returns the raw WebGL texture handle.
   */
  get texture(): WebGLTexture {
    return this.#texnum;
  }

  /**
   * Binds the array to a texture unit.
   * @param target texture unit
   * @param flushStream flush the stream before binding, for geometry that was streamed with the previous texture
   * @returns this
   */
  bind(target = 0, flushStream = false): this {
    if (flushStream) {
      GL.StreamFlush();
    }

    bindTextureToUnit(target, gl.TEXTURE_2D_ARRAY, this.#texnum);
    return this;
  }

  /**
   * Applies the texture mode the `gl_texturemode` command chose, when the array follows it.
   * @param name texture mode name
   */
  followTextureMode(name: string): void {
    if (this.#followsTextureMode) {
      this.#applyTextureMode(name);
    }
  }

  #applyTextureMode(name: string): void {
    const mode = textureModes[name];
    console.assert(mode !== undefined, 'Valid texture mode required');

    this.#applyFilter(mode.min, mode.max);
  }

  #applyFilter(minFilter: number, magFilter: number): void {
    this.bind(0);
    gl.texParameterf(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, minFilter);
    gl.texParameterf(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, magFilter);
  }

  free(): void {
    followingTextureArrays.delete(this);
    gl.deleteTexture(this.#texnum);
  }
}

/** A cube-map texture (point-light shadow cubes). */
export class GLCubeTexture {
  #texnum: WebGLTexture;

  constructor() {
    this.#texnum = requireValue(gl.createTexture(), 'Failed to create WebGL texture');
  }

  /**
   * Raw handle, for gl.* calls this wrapper does not itself cover.
   * @returns the raw WebGL texture handle.
   */
  get texture(): WebGLTexture {
    return this.#texnum;
  }

  bind(target = 0): this {
    bindTextureToUnit(target, gl.TEXTURE_CUBE_MAP, this.#texnum);
    return this;
  }

  free(): void {
    gl.deleteTexture(this.#texnum);
  }
}

export class GLTexture {
  identifier = '';
  width = 0;
  height = 0;
  #texnum: WebGLTexture | null = null;
  #textureMode = '';
  /** Whether the texture keeps the mode it was given and ignores `gl_texturemode`. */
  #textureModeLocked = false;
  #textureWrap: TextureWrapMode = 'repeat';

  get ready(): boolean {
    return this.#texnum !== null;
  }

  /**
   * @param {string} identifier unique name of the texture
   * @param {number} width width
   * @param {number} height height
   * @param {Uint8Array | ImageBitmap | null} data optional texture data in RGBA format
   */
  constructor(identifier: string, width: number, height: number, data: Uint8Array | ImageBitmap | null = null) {
    this.identifier = identifier;
    this.width = width;
    this.height = height;
    this.#textureMode = currentTextureMode;

    console.assert(this.width > 0 && this.height > 0, 'Texture width and height must be greater than zero');
    console.assert(!textureCache.has(identifier), 'Texture must not already exist in the cache');

    textureCache.set(identifier, this);

    if (data !== null) {
      this.upload(data);
    }
  }

  /**
   * Allocates a new texture or returns an existing one from the cache.
   * @param {string} identifier unique name of the texture
   * @param {number} width width
   * @param {number} height height
   * @param {Uint8Array | ImageBitmap | null} data optional texture data in RGBA format or as ImageBitmap
   * @returns {GLTexture} texture instance
   */
  static Allocate(identifier: string, width: number, height: number, data: Uint8Array | ImageBitmap | null = null): GLTexture {
    const cachedTexture = textureCache.get(identifier);
    if (cachedTexture !== undefined) {
      console.assert((width === 1 || cachedTexture.width === width) && (height === 1 || cachedTexture.height === height), 'Texture dimensions must match'); // 1x1 textures are allowed to be resized, they are coming from deferred loading
      return cachedTexture;
    }

    return new GLTexture(identifier, width, height, data);
  }

  /**
   * Returns an existing texture from the cache.
   * @param {string} identifier unique name of the texture
   * @param {number} width width
   * @param {number} height height
   * @returns {GLTexture | null} texture instance
   */
  static FromCache(identifier: string, width: number, height: number): GLTexture | null {
    const texture = textureCache.get(identifier);
    if (texture === undefined) {
      return null;
    }

    console.assert(texture.width === width && texture.height === height, 'Texture dimensions must match');

    return texture;
  }

  /**
   * Allocates a new texture from a lump or returns an existing one from the cache.
   * @param {WadLumpTexture} lump lump containing texture data
   * @returns {GLTexture} texture instance
   */
  static FromLumpTexture(lump: WadLumpTexture): GLTexture {
    return this.Allocate(lump.name, lump.width, lump.height, lump.data);
  }

  /**
   * Allocates a new texture from an image file or returns an existing one from the cache.
   * @param {string} filename filename an any image
   * @param {boolean} ignoreMissing whether the file may well not exist: a miss then returns `null` and prints nothing
   * @returns {Promise<GLTexture | null>} texture instance
   */
  static async FromImageFile(filename: string, ignoreMissing = false): Promise<GLTexture | null> {
    // shortcut if the texture is already cached, ignore texture dimensions check
    const cachedTexture = textureCache.get(filename);
    if (cachedTexture !== undefined) {
      return cachedTexture;
    }

    const data = ignoreMissing ? await com.LoadOptionalFile(filename) : await com.LoadFile(filename);

    if (data === null) {
      if (ignoreMissing) {
        return null;
      }

      throw new MissingResourceError(filename);
    }

    const image = await createImageBitmap(new Blob([data]));

    return this.Allocate(filename, image.width, image.height, image);
  }

  /**
   * @protected
   * @param {string} name texture mode
   */
  _setTextureMode(name: string): void {
    this.#textureMode = name;

    if (!this.ready) {
      return;
    }

    const mode = textureModes[this.#textureMode];
    console.assert(mode !== undefined, 'Valid texture mode required');
    const { min, max } = mode;
    this.bind(0);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, max);

    switch (this.#textureWrap) {
      case 'clamp':
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        break;

      case 'repeat':
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
        break;
    }
  }

  /**
   * Applies the texture mode the `gl_texturemode` command chose, unless the texture is locked to a mode of its own.
   * @param name texture mode name
   */
  followTextureMode(name: string): void {
    if (!this.#textureModeLocked && this.#textureMode !== name) {
      this._setTextureMode(name);
    }
  }

  /**
   * Will lock the texture mode to the specified name.
   * Changes to gl_texturemode will no longer change this texture’s mode.
   * @param {string} name texture mode name
   * @returns {GLTexture} this
   */
  lockTextureMode(name: string): this {
    console.assert(textureModes[name] !== undefined, 'Valid texture mode required');

    this.#textureModeLocked = true;

    if (this.#textureMode !== name) {
      this._setTextureMode(name);
    }

    return this;
  }

  wrapClamped(): this {
    this.#textureWrap = 'clamp';

    if (this.ready) {
      this._setTextureMode(this.#textureMode);
    }

    return this;
  }

  wrapRepeat(): this {
    this.#textureWrap = 'repeat';

    if (this.ready) {
      this._setTextureMode(this.#textureMode);
    }

    return this;
  }

  resize(width: number, height: number): this {
    console.assert(width > 0 && height > 0, 'Texture width and height must be greater than zero');

    this.width = width;
    this.height = height;

    this.upload(null);

    return this;
  }

  /**
   * Binds the texture.
   * @param {number} target texture target (0-31)
   * @param {boolean} flushStream flush the stream before binding
   * @returns {GLTexture} this
   */
  bind(target = 0, flushStream = false): this {
    if (!this.ready) {
      missingPicTexture.bind(target, flushStream);
      return this;
    }

    bindTexture2D(target, this.#texnum!, flushStream);

    return this;
  }

  /**
   * Attaches this texture to the currently bound framebuffer.
   * @param {number} attachmentPoint framebuffer attachment point
   */
  attachToFramebuffer(attachmentPoint: number): void {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, attachmentPoint, gl.TEXTURE_2D, this.#texnum, 0);
  }

  /**
   * Uploads texture data.
   * @param {Uint8Array | ImageBitmap | null} data texture data in RGBA format or as ImageBitmap
   * @returns {GLTexture} this
   */
  upload(data: Uint8Array | ImageBitmap | null): this {
    if (this.#texnum === null) {
      this.#texnum = requireValue(gl.createTexture(), 'Failed to create WebGL texture');
    }

    this.bind(0);

    if (data instanceof ImageBitmap) {
      this.width = data.width;
      this.height = data.height;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.generateMipmap(gl.TEXTURE_2D);
      GL.CheckError();
    } else if (data instanceof Uint8Array) {
      console.assert(data.length === this.width * this.height * 4, 'Texture data length must match width and height');

      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.width, this.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.generateMipmap(gl.TEXTURE_2D);
      GL.CheckError();
    } else if (data === null) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.width, this.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }

    this._setTextureMode(this.#textureMode);

    eventBus.publish('gl.texture.ready', this.identifier);

    return this;
  }

  free(): void {
    if (this.#texnum !== null) {
      gl.deleteTexture(this.#texnum);
      this.#texnum = null;
    }

    textureCache.delete(this.identifier);
  }

  toString(): string {
    return `${this.identifier} (${this.width} x ${this.height}, ${this.ready ? 'ready' : 'not ready'})`;
  }
}

const missingPicTexture = GLTexture.Allocate('gl_missingpic', 32, 32);

class TextureModeCommand extends ConsoleCommand {
  override run(name?: string): void {
    console.assert(currentTextureMode !== null, 'GL.TextureMode_f: currentTextureMode must be set');

    if (name === undefined) {
      Con.Print('Current texture mode: ' + currentTextureMode + '\n');
      return;
    }

    const uppercaseName = name.toUpperCase();

    if (textureModes[uppercaseName] === undefined) {
      Con.Print('Unknown texture mode: ' + uppercaseName + '\n');
      return;
    }

    currentTextureMode = uppercaseName;

    // every texture in the cache is alive: `free()` takes it out
    for (const texture of textureCache.values()) {
      texture.followTextureMode(uppercaseName);
    }

    for (const texture of followingTextureArrays) {
      texture.followTextureMode(uppercaseName);
    }

    Con.Print('Texture mode set to: ' + uppercaseName + '\n');
  }
}

/**
 * @param {Uint8Array} data 8-bit texture data
 * @param {number} inwidth source texture width
 * @param {number} inheight source texture height
 * @param {number} outwidth target texture width
 * @param {number} outheight target texture height
 * @returns {Uint8Array} resampled texture data
 */
export function resampleTexture8(data: Uint8Array, inwidth: number, inheight: number, outwidth: number, outheight: number): Uint8Array {
  const outdata = new ArrayBuffer(outwidth * outheight);
  const out = new Uint8Array(outdata);
  const xstep = inwidth / outwidth;
  const ystep = inheight / outheight;
  let src = 0;
  let dest = 0;
  for (let i = 0; i < outheight; i++) {
    src = Math.floor(i * ystep) * inwidth;
    for (let j = 0; j < outwidth; j++) {
      out[dest + j] = data[src + Math.floor(j * xstep)];
    }
    dest += outwidth;
  }
  return out;
}

/** Turn this on to enable GL profiling, must be configured at compile-time */
const profileGL = false;

const glProfilingStats: Record<string, number> = {};

/**
 * Wrap GL context functions to track profiling stats.
 * @param {WebGL2RenderingContext} glContext original context
 * @returns {WebGL2RenderingContext} wrapped context
 */
function wrapGL(glContext: WebGL2RenderingContext): WebGL2RenderingContext {
  const keysToCatch = [
    'createBuffer', 'deleteBuffer', 'bindBuffer', 'bufferData', 'bufferSubData',
    'createTexture', 'deleteTexture', 'bindTexture', 'texImage2D', 'texSubImage2D', 'generateMipmap',
    'createShader', 'deleteShader', 'shaderSource', 'compileShader',
    'createProgram', 'deleteProgram', 'attachShader', 'linkProgram',
    'createFramebuffer', 'deleteFramebuffer', 'bindFramebuffer', 'framebufferTexture2D',
    'createRenderbuffer', 'deleteRenderbuffer', 'bindRenderbuffer', 'renderbufferStorage',
    'createVertexArray', 'deleteVertexArray', 'bindVertexArray',
    'readPixels', 'drawArrays', 'drawElements',
  ] as const;

  for (const key of keysToCatch) {
    const original = glContext[key].bind(glContext) as Function;
    console.assert(typeof original === 'function', `Expected gl.${key} to be a function`);

    // @ts-expect-error dynamic WebGL method instrumentation
    glContext[key] = (...args: Array<number | object | null | undefined>) => {
      glProfilingStats[key] = (glProfilingStats[key] || 0) + 1;
      return original(...args);
    };
  }

  return glContext;
}

class GLError extends Error {
  glError: number;
  glErrorName: string;
  operation: string;

  constructor(message: string, glError: number, glErrorName: string, operation: string) {
    super(message);
    this.glError = glError;
    this.glErrorName = glErrorName;
    this.operation = operation;
  }
}

/**
 * Update the default framebuffer clear color used for full-frame clears.
 */
function initClear(): void {
  if (GL.clear.value) {
    gl.clearColor(1.0, 0.0, 1.0, 1.0); // magenta, so areas nothing draws stand out
  } else {
    gl.clearColor(0.0, 0.0, 0.0, 1.0);
  }
}

