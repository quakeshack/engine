import W from '../../../common/W.ts';
import { BrushModel } from '../../../common/model/BSP.ts';
import Host from '../../../common/Host.ts';
import { eventBus } from '../../../common/EventBus.ts';
import Vector from '../../../../shared/Vector.ts';
import { WorldRenderState } from '../../../common/model/WorldRenderState.ts';
import GL, { ATTRIB_LOCATIONS, GLTexture, type GLCubeTexture, type GLRenderTexture } from '../../GL.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

/**
 * @param strength Requested sky bloom strength.
 * @returns Sanitized sky bloom strength.
 */
export function resolveSkyBloomEmissiveScale(strength: number): number {
  return Number.isFinite(strength) && strength > 0.0 ? strength : 0.0;
}

/**
 * What a sky renderer reads of the frame it draws in. `SkyBox` builds it per draw, so the renderers need nothing of
 * the camera, the visibility or the lighting systems themselves, and run in a realm that has none of them.
 */
export interface SkyDrawContext {
  /** The camera origin. */
  readonly vieworg: Vector;

  /** The `r_bloom_sky_strength` value, or 0 before the cvar exists. */
  readonly bloomSkyStrength: number;

  /** The top-down shadow map to sample (the real one or the dummy), `null` before shadow mapping is set up. */
  readonly shadowTexture: GLRenderTexture | null;

  /** The blocker map of the top-down shadow (the real one or the dummy), `null` before shadow mapping is set up. */
  readonly shadowBlockerTexture: GLRenderTexture | null;

  /** The point-light shadow cubes to sample (real or dummy), one per slot. */
  readonly pointShadowTextures: ReadonlyArray<GLCubeTexture | null>;

  /**
   * Whether a box is outside of the view frustum.
   * @returns True when the box can be skipped.
   */
  cullBox(mins: Vector, maxs: Vector): boolean;
}

/**
 * Base class for sky rendering.
 * Allows different sky rendering techniques to be implemented.
 * Right now the BSP model loader sets up the desired sky renderer.
 */
export class SkyRenderer {
  /** Bounds of the leaf the sky loop looks at. */
  static readonly #leafMins = new Vector();
  static readonly #leafMaxs = new Vector();

  /** Current world model. */
  worldmodel: BrushModel;

  constructor(worldmodel: BrushModel) {
    this.worldmodel = worldmodel;
  }

  /**
   * Renders the stencil mask for sky surfaces.
   */
  protected _renderStencilMask(context: SkyDrawContext): void {
    // Disable color writes - we only want to mark the depth buffer where sky is visible
    gl.colorMask(false, false, false, false);

    const program = GL.UseProgram('sky-chain')!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.worldmodel.cmds);
    gl.vertexAttribPointer(program.aPosition!.location, 3, gl.FLOAT, false, 12, this.worldmodel.skychain);

    // Render all visible sky surfaces from the BSP tree
    // This writes to the depth buffer, creating a stencil of where sky should appear
    const state = WorldRenderState.of(this.worldmodel);
    const mins = SkyRenderer.#leafMins;
    const maxs = SkyRenderer.#leafMaxs;

    const visibleLeafs = state.visibleLeafs;

    for (let i = 0; i < visibleLeafs.length; i++) {
      const leaf = visibleLeafs[i];

      // Skip leafs that don't have sky surfaces
      if (state.skychains[leaf] === state.waterchains[leaf]) {
        continue;
      }

      // Frustum culling
      const base = leaf * 6;
      mins.setTo(state.leafBounds[base], state.leafBounds[base + 1], state.leafBounds[base + 2]);
      maxs.setTo(state.leafBounds[base + 3], state.leafBounds[base + 4], state.leafBounds[base + 5]);

      if (context.cullBox(mins, maxs)) {
        continue;
      }

      // Draw all sky surface commands in this leaf
      for (let j = state.skychains[leaf]; j < state.waterchains[leaf]; j++) {
        const cmds = state.cmds[leaf][j];
        gl.drawArrays(gl.TRIANGLES, cmds[0], cmds[1]);
      }
    }

    // Re-enable color writes
    gl.colorMask(true, true, true, true);
  }

  init(): void {}

  shutdown(): void {}

  render(_context: SkyDrawContext): void {}
}

/**
 * Quake 1 style sky rendering.
 * It accepts the classic 256x128 sky texture, where the top half is the solid sky
 * and the bottom half is the alphablended sky.
 */
export class Quake1Sky extends SkyRenderer {
  #solidskytexture = new GLTexture('r_solidsky', 128, 128);
  #alphaskytexture = new GLTexture('r_alphasky', 128, 128);
  #skybox: WebGLBuffer | null = null;

  /** VAO for the sky dome VBO (position-only, 12-byte stride). */
  #skyboxVAO: WebGLVertexArrayObject | null = null;

  /**
   * Procedurally generates a dome mesh for skybox rendering.
   *
   * Creates a partial hemisphere (dome) using a grid of triangles.
   * The dome is centered at the origin and extends from 0° to 90° in both
   * horizontal directions, covering one octant of a sphere.
   *
   * The mesh is rendered 8 times with different scale transforms to create
   * a complete spherical skybox.
   *
   * Grid structure:
   * - 4 vertical segments (0-7 in steps of 2)
   * - 8 horizontal segments (0-8)
   * - Each grid cell becomes 2 triangles
   * - Plus a triangle fan at the top (zenith)
   * - Total: 180 vertices (60 triangles)
   */
  #makeSky(): void {
    // Pre-compute sine values for angles from 0° to 90° in steps of 11.25° (π/16)
    // These define the dome's curvature
    const sin = Array.from({ length: 9 }, (_, i) =>
      Number(Math.sin(i * Math.PI / 16).toFixed(6)),
    );
    let vecs: number[] = [];

    // Build the dome mesh in 4 vertical segments
    for (let i = 0; i < 7; i += 2) {
      // Triangle fan at the top (zenith) of this segment
      // Connects the peak (0, 0, 1) to the top edge of the dome
      vecs = vecs.concat(
        [
          0.0, 0.0, 1.0,                                          // Zenith point
          sin[i + 2] * sin[1], sin[6 - i] * sin[1], sin[7],      // Edge point 1
          sin[i] * sin[1], sin[8 - i] * sin[1], sin[7],          // Edge point 2
        ]);

      // Build the dome grid: 8 horizontal rings, each forming a strip of quads
      // Each quad is split into 2 triangles
      for (let j = 0; j < 7; j++) {
        // The vertices form a spherical coordinate grid:
        // sin[i] controls the X/Y position (azimuth angle)
        // sin[j] controls the Z height (elevation angle)
        vecs = vecs.concat(
          [
            // Triangle 1 of the quad
            sin[i] * sin[8 - j], sin[8 - i] * sin[8 - j], sin[j],           // Bottom-left
            sin[i] * sin[7 - j], sin[8 - i] * sin[7 - j], sin[j + 1],       // Top-left
            sin[i + 2] * sin[7 - j], sin[6 - i] * sin[7 - j], sin[j + 1],   // Top-right

            // Triangle 2 of the quad
            sin[i] * sin[8 - j], sin[8 - i] * sin[8 - j], sin[j],           // Bottom-left
            sin[i + 2] * sin[7 - j], sin[6 - i] * sin[7 - j], sin[j + 1],   // Top-right
            sin[i + 2] * sin[8 - j], sin[6 - i] * sin[8 - j], sin[j],       // Bottom-right
          ]);
      }
    }

    this.#skybox = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#skybox);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vecs), gl.STATIC_DRAW);

    this.#skyboxVAO = GL.CreateVAO(this.#skybox!, [
      { location: ATTRIB_LOCATIONS.aPosition, components: 3, type: gl.FLOAT, normalized: false, stride: 12, offset: 0 },
    ]);
  }

  override init(): void {
    this.#makeSky();
    this.#alphaskytexture.lockTextureMode('GL_NEAREST');
    this.#solidskytexture.lockTextureMode('GL_LINEAR');
  }

  override shutdown(): void {
    this.#solidskytexture.free();
    this.#alphaskytexture.free();

    // Without a context (the page is closing) the browser has freed the buffers already.
    if (gl !== null) {
      if (this.#skybox) {
        gl.deleteBuffer(this.#skybox);
      }

      if (this.#skyboxVAO) {
        gl.deleteVertexArray(this.#skyboxVAO);
      }
    }

    this.#skybox = null;
    this.#skyboxVAO = null;
  }

  #renderSkyboxDome(context: SkyDrawContext): void {
    // Configure depth testing: only draw sky where depth > existing (i.e., behind everything)
    gl.depthFunc(gl.GREATER);
    gl.depthMask(false); // Don't write to depth buffer
    gl.disable(gl.CULL_FACE); // Need to see both sides of the dome

    // Set up the sky shader with scrolling textures
    const program = GL.UseProgram('sky')!;
    // Two scrolling layers at different speeds for parallax effect
    gl.uniform2f(program.uTime!, (Host.realtime * 0.125) % 1.0, (Host.realtime * 0.03125) % 1.0);
    gl.uniform1f(program.uBloomEmissiveScale!, resolveSkyBloomEmissiveScale(context.bloomSkyStrength));
    this.#solidskytexture.bind(program.tSolid!); // Base sky layer
    this.#alphaskytexture.bind(program.tAlpha!); // Overlay layer (e.g., clouds)

    // Bind the procedurally-generated dome mesh
    GL.BindVAO(this.#skyboxVAO!);

    // Render the sky dome 8 times - once for each octant of a sphere
    // The uScale uniform transforms the base dome mesh to cover different octants
    // This creates a full spherical skybox from a single dome mesh

    // Octants with positive X
    gl.uniform3f(program.uScale!, 2.0, -2.0, 1.0);  // +X, -Y, +Z
    gl.drawArrays(gl.TRIANGLES, 0, 180);
    gl.uniform3f(program.uScale!, 2.0, -2.0, -1.0); // +X, -Y, -Z
    gl.drawArrays(gl.TRIANGLES, 0, 180);

    gl.uniform3f(program.uScale!, 2.0, 2.0, 1.0);   // +X, +Y, +Z
    gl.drawArrays(gl.TRIANGLES, 0, 180);
    gl.uniform3f(program.uScale!, 2.0, 2.0, -1.0);  // +X, +Y, -Z
    gl.drawArrays(gl.TRIANGLES, 0, 180);

    // Octants with negative X
    gl.uniform3f(program.uScale!, -2.0, -2.0, 1.0);  // -X, -Y, +Z
    gl.drawArrays(gl.TRIANGLES, 0, 180);
    gl.uniform3f(program.uScale!, -2.0, -2.0, -1.0); // -X, -Y, -Z
    gl.drawArrays(gl.TRIANGLES, 0, 180);

    gl.uniform3f(program.uScale!, -2.0, 2.0, 1.0);   // -X, +Y, +Z
    gl.drawArrays(gl.TRIANGLES, 0, 180);
    gl.uniform3f(program.uScale!, -2.0, 2.0, -1.0);  // -X, +Y, -Z
    gl.drawArrays(gl.TRIANGLES, 0, 180);

    GL.UnbindVAO();

    // Restore default GL state
    gl.enable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
  }

  /**
   * Renders the skybox using a two-pass technique:
   * 1. First pass: Render sky surfaces to depth buffer only (stencil mask)
   * 2. Second pass: Render the actual skybox dome where the mask was written
   *
   * This ensures the sky only appears where sky-textured surfaces are visible,
   * not behind walls or geometry. The skybox itself is rendered 8 times (once
   * for each octant of the sphere) using a procedurally-generated dome mesh.
   */
  override render(context: SkyDrawContext): void {
    console.assert(this.#skybox !== null, 'Skybox mesh not initialized');
    this._renderStencilMask(context);
    this.#renderSkyboxDome(context);
  }

  /**
   * Initializes the two-layer skybox textures from Quake's sky texture format.
   *
   * Quake sky textures are 256x128 8-bit indexed images split into two layers:
   * - Left half (0-127): Alpha layer with transparency (clouds/overlay)
   * - Right half (128-255): Solid background layer
   *
   * Each layer is extracted as a 128x128 texture and converted from 8-bit
   * palette indices to 32-bit RGBA. The layers scroll at different speeds
   * in the shader to create a parallax depth effect.
   * @param indexedTexture 256x128 8-bit indexed sky texture data.
   */
  setSkyTexture(indexedTexture: Uint8Array): void {
    const trans = new ArrayBuffer(65536); // 128x128x4 bytes
    const trans32 = new Uint32Array(trans);

    // Extract the SOLID (background) layer from the right half of the texture
    for (let i = 0; i < 128; i++) {
      for (let j = 0; j < 128; j++) {
        // Source: right half starts at offset 128 in each row (256-pixel wide row)
        // Destination: 128x128 texture
        trans32[(i << 7) + j] = W.d_8to24table[indexedTexture[(i << 8) + j + 128]] + 0xff000000;
      }
    }

    this.#solidskytexture.upload(new Uint8Array(trans));

    // Extract the ALPHA (overlay) layer from the left half of the texture
    for (let i = 0; i < 128; i++) {
      for (let j = 0; j < 128; j++) {
        const p = (i << 8) + j; // Left half of the 256-wide texture
        if (indexedTexture[p] !== 0) {
          // Non-zero palette index: convert to RGBA with full opacity
          trans32[(i << 7) + j] = W.d_8to24table[indexedTexture[p]] + 0xff000000;
        } else {
          // Palette index 0: treat as transparent (for clouds)
          trans32[(i << 7) + j] = 0;
        }
      }
    }

    this.#alphaskytexture.upload(new Uint8Array(trans));
  }
}

/**
 * GoldSrc style simple skybox rendering.
 * Accepts 6 separate textures for each face of the skybox cube.
 */
export class SimpleSkyBox extends SkyRenderer {
  #front: GLTexture | null = null;
  #back: GLTexture | null = null;
  #left: GLTexture | null = null;
  #right: GLTexture | null = null;
  #up: GLTexture | null = null;
  #down: GLTexture | null = null;
  #cubeBuffer: WebGLBuffer | null = null;

  /** VAO for the skybox cube VBO (position+texcoord+normal, 32-byte stride). */
  #cubeVAO: WebGLVertexArrayObject | null = null;

  setSkyTextures(front: GLTexture, back: GLTexture, left: GLTexture, right: GLTexture, up: GLTexture, down: GLTexture): void {
    this.#front = front;
    this.#back = back;
    this.#left = left;
    this.#right = right;
    this.#up = up;
    this.#down = down;

    this.#front.wrapClamped();
    this.#back.wrapClamped();
    this.#left.wrapClamped();
    this.#right.wrapClamped();
    this.#up.wrapClamped();
    this.#down.wrapClamped();
  }

  override init(): void {
    const s = 16384.0;
    const verts: number[] = [];
    const push = (x: number, y: number, z: number, u: number, v: number, nx: number, ny: number, nz: number): void => {
      verts.push(x, y, z, u, v, nx, ny, nz);
    };

    // Front (+X)
    const nFront: [number, number, number] = [1, 0, 0];
    push(s,s,-s, 0,1, ...nFront);
    push(s,-s,-s, 1,1, ...nFront);
    push(s,-s,s, 1,0, ...nFront);
    push(s,s,-s, 0,1, ...nFront);
    push(s,-s,s, 1,0, ...nFront);
    push(s,s,s, 0,0, ...nFront);

    // Back (-X)
    const nBack: [number, number, number] = [-1, 0, 0];
    push(-s,-s,-s, 0,1, ...nBack);
    push(-s,s,-s, 1,1, ...nBack);
    push(-s,s,s, 1,0, ...nBack);
    push(-s,-s,-s, 0,1, ...nBack);
    push(-s,s,s, 1,0, ...nBack);
    push(-s,-s,s, 0,0, ...nBack);

    // Left (+Y)
    const nLeft: [number, number, number] = [0, 1, 0];
    push(-s,s,-s, 0,1, ...nLeft);
    push(s,s,-s, 1,1, ...nLeft);
    push(s,s,s, 1,0, ...nLeft);
    push(-s,s,-s, 0,1, ...nLeft);
    push(s,s,s, 1,0, ...nLeft);
    push(-s,s,s, 0,0, ...nLeft);

    // Right (-Y)
    const nRight: [number, number, number] = [0, -1, 0];
    push(s,-s,-s, 0,1, ...nRight);
    push(-s,-s,-s, 1,1, ...nRight);
    push(-s,-s,s, 1,0, ...nRight);
    push(s,-s,-s, 0,1, ...nRight);
    push(-s,-s,s, 1,0, ...nRight);
    push(s,-s,s, 0,0, ...nRight);

    // Up (+Z)
    const nUp: [number, number, number] = [0, 0, 1];
    push(s,s,s, 1,1, ...nUp);
    push(s,-s,s, 1,0, ...nUp);
    push(-s,-s,s, 0,0, ...nUp);
    push(s,s,s, 1,1, ...nUp);
    push(-s,-s,s, 0,0, ...nUp);
    push(-s,s,s, 0,1, ...nUp);

    // Down (-Z)
    const nDown: [number, number, number] = [0, 0, -1];
    push(s,-s,-s, 0,0, ...nDown);
    push(s,s,-s, 0,1, ...nDown);
    push(-s,s,-s, 1,1, ...nDown);
    push(s,-s,-s, 0,0, ...nDown);
    push(-s,s,-s, 1,1, ...nDown);
    push(-s,-s,-s, 1,0, ...nDown);

    this.#cubeBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#cubeBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);

    this.#cubeVAO = GL.CreateVAO(this.#cubeBuffer!, [
      { location: ATTRIB_LOCATIONS.aPosition, components: 3, type: gl.FLOAT, normalized: false, stride: 32, offset: 0 },
      { location: ATTRIB_LOCATIONS.aTexCoord, components: 2, type: gl.FLOAT, normalized: false, stride: 32, offset: 12 },
      { location: ATTRIB_LOCATIONS.aNormal, components: 3, type: gl.FLOAT, normalized: false, stride: 32, offset: 20 },
    ]);
  }

  override shutdown(): void {
    // Without a context (the page is closing) the browser has freed the buffers already.
    if (gl !== null) {
      if (this.#cubeBuffer) {
        gl.deleteBuffer(this.#cubeBuffer);
      }

      if (this.#cubeVAO) {
        gl.deleteVertexArray(this.#cubeVAO);
      }
    }

    this.#cubeBuffer = null;
    this.#cubeVAO = null;

    this.#front = null;
    this.#back = null;
    this.#left = null;
    this.#right = null;
    this.#up = null;
    this.#down = null;
  }

  override render(context: SkyDrawContext): void {
    if (!this.#front) {
      return;
    }

    this._renderStencilMask(context);

    gl.depthFunc(gl.GREATER);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);

    const program = GL.UseProgram('mesh')!;
    gl.uniform3fv(program.uOrigin!, context.vieworg);
    gl.uniformMatrix3fv(program.uAngles!, false, GL.identity);
    gl.uniform3f(program.uAmbientLight!, 1.0, 1.0, 1.0);
    gl.uniform3f(program.uShadeLight!, 0.0, 0.0, 0.0);
    gl.uniform3f(program.uDynamicShadeLight!, 0.0, 0.0, 0.0);
    gl.uniform3f(program.uLightVec!, 0.0, 0.0, 1.0);
    gl.uniform1f(program.uAlpha!, 1.0);
    gl.uniform1f(program.uBloomEmissiveScale!, resolveSkyBloomEmissiveScale(context.bloomSkyStrength));

    if (program.tShadowMap !== undefined && context.shadowTexture) {
      context.shadowTexture.bind(program.tShadowMap);
    }
    if (program.tShadowBlockerMap !== undefined && context.shadowBlockerTexture) {
      context.shadowBlockerTexture.bind(program.tShadowBlockerMap);
    }
    if (program.tPointShadowMap0 !== undefined && context.pointShadowTextures[0]) {
      context.pointShadowTextures[0].bind(program.tPointShadowMap0);
    }
    if (program.tPointShadowMap1 !== undefined && context.pointShadowTextures[1]) {
      context.pointShadowTextures[1].bind(program.tPointShadowMap1);
    }
    if (program.tPointShadowMap2 !== undefined && context.pointShadowTextures[2]) {
      context.pointShadowTextures[2].bind(program.tPointShadowMap2);
    }

    GL.BindVAO(this.#cubeVAO!);

    const faces = [this.#front, this.#back, this.#right, this.#left, this.#up, this.#down];
    for (let i = 0; i < 6; i++) {
      if (faces[i]) {
        faces[i]!.bind(0);
        gl.drawArrays(gl.TRIANGLES, i * 6, 6);
      }
    }

    GL.UnbindVAO();
    gl.enable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
  }
}
