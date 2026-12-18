import GL, { GLRenderTexture } from '../../GL.ts';
import { eventBus } from '../../../common/EventBus.ts';

let gl: WebGL2RenderingContext = null!;

/** What the context of the page supports, read on first use after `gl.ready`. */
let cachedLimits: RenderTargetLimits | null = null;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
  cachedLimits = null;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
  cachedLimits = null;
});

/** How a texture attachment is sampled. */
export type TextureFilter = 'linear' | 'nearest';

/** The texel format of a color attachment: 8 bits per channel, or half floats for values above 1 (needs `EXT_color_buffer_float`). */
export type ColorFormat = 'rgba8' | 'rgba16f';

/** An attachment the target creates and owns, backed by a texture a pass can sample. */
export interface TextureAttachmentDescriptor {
  readonly storage: 'texture';

  /** Defaults to `linear` for a color attachment and `nearest` for depth. */
  readonly filter?: TextureFilter;

  /** Defaults to `rgba8`. Ignored for depth. */
  readonly format?: ColorFormat;

  /** A color attachment that is there only while asked for, see {@link RenderTarget.attachOptional}. */
  readonly optional?: boolean;

  /**
   * A color texture sampled at mip levels too (between them by `filter`), which {@link RenderTarget.generateMipmaps}
   * fills from level 0 after a draw into it. Until they are filled at the target's size, only level 0 is read. Not
   * for depth.
   */
  readonly mipmapped?: boolean;
}

/** An attachment the target creates and owns, backed by a renderbuffer: not sampled, and multisampled on request. */
export interface RenderbufferAttachmentDescriptor {
  readonly storage: 'renderbuffer';

  /** Defaults to `rgba8`. Ignored for depth. */
  readonly format?: ColorFormat;

  /** A color attachment that is there only while asked for, see {@link RenderTarget.attachOptional}. */
  readonly optional?: boolean;
}

/** A texture that belongs to someone else: it is attached, but never allocated, resized or freed by the target. */
export interface ExternalAttachmentDescriptor {
  readonly storage: 'external';
  readonly texture: GLRenderTexture;
}

/** Where one attachment of a target comes from. */
export type AttachmentDescriptor = TextureAttachmentDescriptor | RenderbufferAttachmentDescriptor | ExternalAttachmentDescriptor;

/** What a render target is made of. */
export interface RenderTargetDescriptor {
  /** Names the target in logs and assertions. */
  readonly name: string;

  /** The color attachments in order; none for a depth-only target. The optional ones come last. */
  readonly color: readonly AttachmentDescriptor[];

  /** The depth attachment, `null` when the pass that draws into it brings its own (a cube face, say). */
  readonly depth: AttachmentDescriptor | null;

  /**
   * Whether what the target holds is the result of an earlier frame (a history), so that reading it before it was
   * written this frame is not a hazard.
   */
  readonly persistent?: boolean;
}

/** The limits of the context that decide what a target can have. */
export interface RenderTargetLimits {
  readonly maxColorAttachments: number;
  readonly maxDrawBuffers: number;
  readonly maxSamples: number;
}

/** Which target a texture belongs to, and what it is called there. */
interface TextureOwner {
  readonly target: RenderTarget;
  readonly label: string;
}

/** Owners of the textures of every target, so that a pass can be checked and named by the textures it samples. */
const textureOwners = new WeakMap<GLRenderTexture, TextureOwner>();

/** One attachment of a target. */
interface AttachmentSlot {
  readonly texture: GLRenderTexture | null;
  readonly renderbuffer: WebGLRenderbuffer | null;
  readonly owned: boolean;
  readonly format: ColorFormat;
  readonly optional: boolean;
  readonly mipmapped: boolean;
}

/**
 * A framebuffer with the attachments it owns: creates them from a descriptor, resizes them together (with a sample
 * count for renderbuffers), binds, and frees. Every offscreen surface of the renderer (the scene, the post-process
 * chain, the shadow maps) is one of these, so that allocation lives in one place and a pass is handed a target
 * instead of reaching for a global framebuffer.
 */
export default class RenderTarget {
  /**
   * The context's limits; reads them from the context the first time after it became ready.
   * @returns The limits.
   */
  static get limits(): RenderTargetLimits {
    if (cachedLimits === null) {
      cachedLimits = {
        maxColorAttachments: gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) as number,
        maxDrawBuffers: gl.getParameter(gl.MAX_DRAW_BUFFERS) as number,
        maxSamples: gl.getParameter(gl.MAX_SAMPLES) as number,
      };
    }

    return cachedLimits;
  }

  /** The target the draw framebuffer is, as far as the renderer's own binds know; `null` for the screen. */
  static #bound: RenderTarget | null = null;

  /**
   * The target drawn into now. Every bind of a framebuffer goes through this class, so this is what GL has bound
   * without asking it.
   * @returns The target, `null` when the default framebuffer (the screen) is bound.
   */
  static get bound(): RenderTarget | null {
    return RenderTarget.#bound;
  }

  /**
   * Binds the output of a pass: a target, or the screen.
   * @param target The target, `null` for the screen.
   */
  static bindOutput(target: RenderTarget | null): void {
    if (target === null) {
      RenderTarget.unbind();
      return;
    }

    target.bind();
  }

  /** Binds the default framebuffer, the screen. */
  static unbind(): void {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    RenderTarget.#bound = null;
  }

  /**
   * The target a texture belongs to.
   * @param texture A texture of a target, attached or external.
   * @returns The target, `null` for a texture that no target registered.
   */
  static ownerOf(texture: GLRenderTexture): RenderTarget | null {
    return textureOwners.get(texture)?.target ?? null;
  }

  /**
   * A name for a texture of a target, for logs: `scene.color1`, `scene.depth`.
   * @param texture A texture.
   * @returns The name, `a texture` for one that no target registered.
   */
  static describeTexture(texture: GLRenderTexture): string {
    return textureOwners.get(texture)?.label ?? 'a texture';
  }

  /** Names the target in logs and assertions. */
  readonly name: string;

  /** The framebuffer object. */
  readonly framebuffer: WebGLFramebuffer;

  /** Whether the target holds the result of an earlier frame, see {@link RenderTargetDescriptor.persistent}. */
  readonly persistent: boolean;

  /** Width of the attachments in pixels, 0 before the first {@link RenderTarget.resize}. */
  width = 0;

  /** Height of the attachments in pixels, 0 before the first {@link RenderTarget.resize}. */
  height = 0;

  /** Sample count of the renderbuffers, 0 for single-sampled. */
  samples = 0;

  readonly #colors: AttachmentSlot[] = [];
  readonly #depth: AttachmentSlot | null;

  /** How many color attachments are always there; the optional ones follow them. */
  readonly #requiredColors: number;

  /** Whether the optional color attachments are attached and have storage, see {@link RenderTarget.attachOptional}. */
  #optionalAttached = false;

  /**
   * Creates the framebuffer and its attachments. The framebuffer binding is left on the default framebuffer, as
   * every creation in the renderer did.
   * @param descriptor What the target is made of.
   */
  constructor(descriptor: RenderTargetDescriptor) {
    console.assert(descriptor.color.length <= RenderTarget.limits.maxDrawBuffers, `render target ${descriptor.name} has more color attachments than the context draws to`);

    this.name = descriptor.name;
    this.persistent = descriptor.persistent ?? false;
    this.framebuffer = gl.createFramebuffer();

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);

    for (let i = 0; i < descriptor.color.length; i++) {
      const slot = RenderTarget.#createSlot(descriptor.color[i], 'linear');

      console.assert(slot.optional || this.#colors.every((earlier) => !earlier.optional), `render target ${descriptor.name}: the optional color attachments come last`);

      this.#colors.push(slot);
      this.#register(slot, `${descriptor.name}.color${i}`);

      if (!slot.optional) {
        RenderTarget.#attach(slot, gl.COLOR_ATTACHMENT0 + i);
      }
    }

    this.#requiredColors = this.#colors.filter((slot) => !slot.optional).length;

    if (descriptor.depth !== null) {
      this.#depth = RenderTarget.#createSlot(descriptor.depth, 'nearest');
      console.assert(!this.#depth.mipmapped, `render target ${descriptor.name}: depth is not mipmapped`);
      RenderTarget.#attach(this.#depth, gl.DEPTH_ATTACHMENT);
      this.#register(this.#depth, `${descriptor.name}.depth`);
    } else {
      this.#depth = null;
    }

    if (this.#requiredColors > 0) {
      this.#setDrawBuffers(this.#requiredColors);
    } else {
      // a depth-only target draws no color, and has no color buffer to read either
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    RenderTarget.#bound = null;
  }

  /**
   * Remembers that the texture of a slot belongs to this target, unless an earlier target already owns it (an
   * external attachment keeps the name its first owner gave it).
   * @param slot The attachment.
   * @param label What the attachment is called.
   */
  #register(slot: AttachmentSlot, label: string): void {
    if (slot.texture !== null && !textureOwners.has(slot.texture)) {
      textureOwners.set(slot.texture, { target: this, label });
    }
  }

  /**
   * Creates one attachment from its descriptor.
   * @param descriptor Where the attachment comes from.
   * @param defaultFilter The filter of a texture whose descriptor does not say.
   * @returns The attachment.
   */
  static #createSlot(descriptor: AttachmentDescriptor, defaultFilter: TextureFilter): AttachmentSlot {
    switch (descriptor.storage) {
      case 'texture': {
        const linear = (descriptor.filter ?? defaultFilter) === 'linear';
        const mipmapped = descriptor.mipmapped ?? false;
        const texture = new GLRenderTexture();

        texture.bindForUpdate(0);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, RenderTarget.#minFilter(linear, mipmapped));
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        return { texture, renderbuffer: null, owned: true, format: descriptor.format ?? 'rgba8', optional: descriptor.optional ?? false, mipmapped };
      }

      case 'renderbuffer': {
        const renderbuffer = gl.createRenderbuffer();

        // Some drivers require a renderbuffer to be bound at least once before attaching it with
        // framebufferRenderbuffer.
        gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer);
        gl.bindRenderbuffer(gl.RENDERBUFFER, null);

        return { texture: null, renderbuffer, owned: true, format: descriptor.format ?? 'rgba8', optional: descriptor.optional ?? false, mipmapped: false };
      }

      case 'external':
      default:
        return { texture: descriptor.texture, renderbuffer: null, owned: false, format: 'rgba8', optional: false, mipmapped: false };
    }
  }

  /**
   * The minifying filter of a texture attachment.
   * @param linear Whether it is filtered linearly, within a level and between them.
   * @param mipmapped Whether it is sampled at mip levels too.
   * @returns The filter.
   */
  static #minFilter(linear: boolean, mipmapped: boolean): GLenum {
    if (mipmapped) {
      return linear ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_NEAREST;
    }

    return linear ? gl.LINEAR : gl.NEAREST;
  }

  /**
   * Attaches a slot to the framebuffer that is bound.
   * @param slot The attachment.
   * @param attachmentPoint `COLOR_ATTACHMENTn` or `DEPTH_ATTACHMENT`.
   */
  static #attach(slot: AttachmentSlot, attachmentPoint: GLenum): void {
    if (slot.texture !== null) {
      slot.texture.attachToFramebuffer(attachmentPoint);
      return;
    }

    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachmentPoint, gl.RENDERBUFFER, slot.renderbuffer);
  }

  /**
   * Takes a slot off the framebuffer that is bound.
   * @param slot The attachment.
   * @param attachmentPoint Where it is attached.
   */
  static #detach(slot: AttachmentSlot, attachmentPoint: GLenum): void {
    if (slot.texture !== null) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, attachmentPoint, gl.TEXTURE_2D, null, 0);
      return;
    }

    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachmentPoint, gl.RENDERBUFFER, null);
  }

  /**
   * Draws into the first color attachments of the framebuffer that is bound.
   * @param count How many.
   */
  #setDrawBuffers(count: number): void {
    const buffers: GLenum[] = [];

    for (let i = 0; i < count; i++) {
      buffers.push(gl.COLOR_ATTACHMENT0 + i);
    }

    gl.drawBuffers(buffers);
  }

  /**
   * Whether a color attachment is on the framebuffer now.
   * @param slot The attachment.
   * @returns False for an optional one while they are off.
   */
  #isPresent(slot: AttachmentSlot): boolean {
    return !slot.optional || this.#optionalAttached;
  }

  /**
   * (Re)allocates the storage of an attachment the target owns.
   * @param slot The attachment.
   * @param isDepth Whether it is the depth attachment.
   */
  #allocate(slot: AttachmentSlot, isDepth: boolean): void {
    if (!slot.owned) {
      return;
    }

    // an optional attachment that is off keeps no storage
    const width = this.#isPresent(slot) ? this.width : 0;
    const height = this.#isPresent(slot) ? this.height : 0;

    if (slot.texture !== null) {
      slot.texture.bindForUpdate(0);

      if (isDepth) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, width, height, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
        return;
      }

      // Every level of a mipmapped texture, at this size: a pass can draw into a level above 0 (attachColorTexture)
      // only while the texture is mipmap complete. They hold nothing until generateMipmaps() fills them, so the
      // texture reads level 0 alone until then.
      const top = slot.mipmapped && width > 0 ? this.maxMipLevel : 0;

      for (let level = 0; level <= top; level++) {
        RenderTarget.#allocateColorLevel(slot.format, level, level === 0 ? width : Math.max(1, width >> level), level === 0 ? height : Math.max(1, height >> level));
      }

      if (slot.mipmapped) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 0);
      }

      return;
    }

    const format = isDepth ? gl.DEPTH_COMPONENT24 : (slot.format === 'rgba16f' ? gl.RGBA16F : gl.RGBA8);

    gl.bindRenderbuffer(gl.RENDERBUFFER, slot.renderbuffer);

    if (this.samples > 0) {
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, format, width, height);
    } else {
      gl.renderbufferStorage(gl.RENDERBUFFER, format, width, height);
    }

    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  }

  /**
   * Gives one level of the color texture bound to unit 0 its storage.
   * @param format The texel format.
   * @param level The mip level.
   * @param width Its width.
   * @param height Its height.
   */
  static #allocateColorLevel(format: ColorFormat, level: number, width: number, height: number): void {
    if (format === 'rgba16f') {
      gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
  }

  /**
   * Gives the attachments the target owns a new size and sample count, and does nothing when neither changed. A
   * size of 0 by 0 releases the storage.
   * @param width Width in pixels.
   * @param height Height in pixels.
   * @param samples Sample count of the renderbuffers (textures are never multisampled), 0 for single-sampled.
   */
  resize(width: number, height: number, samples = 0): void {
    if (width === this.width && height === this.height && samples === this.samples) {
      return;
    }

    this.width = width;
    this.height = height;
    this.samples = samples;

    for (const slot of this.#colors) {
      // an optional attachment that is off has no storage to resize, attachOptional() gives it some
      if (this.#isPresent(slot)) {
        this.#allocate(slot, false);
      }
    }

    if (this.#depth !== null) {
      this.#allocate(this.#depth, true);
    }
  }

  /**
   * Attaches the optional color attachments and gives them storage at the size and sample count of the target, or
   * takes them off and releases their storage; does nothing when they are as asked. The framebuffer is bound for this
   * and the binding the renderer knows of is put back. They are not drawn into until {@link RenderTarget.drawToOptional}.
   * @param attached Whether they are to be there.
   */
  attachOptional(attached: boolean): void {
    if (attached === this.#optionalAttached || this.#requiredColors === this.#colors.length) {
      return;
    }

    this.#optionalAttached = attached;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);

    for (let i = this.#requiredColors; i < this.#colors.length; i++) {
      const slot = this.#colors[i];

      this.#allocate(slot, false);

      if (attached) {
        RenderTarget.#attach(slot, gl.COLOR_ATTACHMENT0 + i);
      } else {
        RenderTarget.#detach(slot, gl.COLOR_ATTACHMENT0 + i);
      }
    }

    // a target whose optional attachments go away must not go on drawing into them
    this.#setDrawBuffers(this.#requiredColors);
    gl.bindFramebuffer(gl.FRAMEBUFFER, RenderTarget.#bound?.framebuffer ?? null);
  }

  /**
   * Whether the optional color attachments are there, see {@link RenderTarget.attachOptional}.
   * @returns True while they are attached.
   */
  get optionalAttached(): boolean {
    return this.#optionalAttached;
  }

  /**
   * Draws into the optional color attachments as well as the others, or into the others only. The target has to be
   * bound, and the optional attachments attached to draw into them; every program drawn while they are drawn into has
   * to write every one of them, or what it leaves out is undefined there.
   * @param enabled Whether to draw into them.
   */
  drawToOptional(enabled: boolean): void {
    console.assert(RenderTarget.#bound === this, `render target ${this.name} is bound to choose its draw buffers`);
    console.assert(!enabled || this.#optionalAttached, `render target ${this.name} has its optional attachments attached to draw into them`);

    this.#setDrawBuffers(enabled ? this.#colors.length : this.#requiredColors);
  }

  /**
   * Draws into the first color attachments only, for a pass that writes some of what the target holds and keeps the
   * rest (the color but not the emissive). The target has to be bound; {@link RenderTarget.drawToOptional} with false
   * goes back to the ones that are always there.
   * @param count How many, from the first; no more than the target has now.
   */
  drawIntoFirst(count: number): void {
    console.assert(RenderTarget.#bound === this, `render target ${this.name} is bound to choose its draw buffers`);
    console.assert(count >= 1 && count <= (this.#optionalAttached ? this.#colors.length : this.#requiredColors), `render target ${this.name} has ${count} color attachments to draw into`);

    this.#setDrawBuffers(count);
  }

  /**
   * Puts the color attachments back where they belong and draws into the ones that are always there, after a pass
   * attached other images to the framebuffer (a resolve that blits into one texture at a time). The target has to be
   * bound.
   */
  reattach(): void {
    console.assert(RenderTarget.#bound === this, `render target ${this.name} is bound to put its attachments back`);

    for (let i = 0; i < this.#colors.length; i++) {
      if (this.#isPresent(this.#colors[i])) {
        RenderTarget.#attach(this.#colors[i], gl.COLOR_ATTACHMENT0 + i);
      }
    }

    this.#setDrawBuffers(this.#requiredColors);
  }

  /**
   * The texture behind a color attachment.
   * @param index The attachment, the first when left out.
   * @returns The texture; the attachment has to be texture-backed.
   */
  colorTexture(index = 0): GLRenderTexture {
    const texture = this.#colors[index]?.texture ?? null;

    console.assert(texture !== null, `render target ${this.name} has no color texture at ${index}`);

    return texture!;
  }

  /**
   * The highest mip level of a mipmapped color texture at the size of the target, 0 before the first
   * {@link RenderTarget.resize}.
   * @returns `floor(log2(max(width, height)))`.
   */
  get maxMipLevel(): number {
    return Math.floor(Math.log2(Math.max(this.width, this.height, 1)));
  }

  /**
   * Fills the mip levels of a mipmapped color texture from its level 0 with generateMipmap's 2 × 2 box, after a pass
   * drew into it: until then the levels above it hold an earlier draw, and after a resize the texture reads level 0
   * alone. Leaves the texture bound to unit 0.
   * @param index The attachment, the first when left out.
   */
  generateMipmaps(index = 0): void {
    const slot = this.#colors[index];

    console.assert(slot?.mipmapped && this.#isPresent(slot), `render target ${this.name} has a mipmapped color texture at ${index}`);

    slot.texture!.bindForUpdate(0);
    // generateMipmap fills the levels up to TEXTURE_MAX_LEVEL only, which a resize set to 0
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, this.maxMipLevel);

    if (this.maxMipLevel > 0) {
      gl.generateMipmap(gl.TEXTURE_2D);
    }
  }

  /**
   * Samples every level of a mipmapped color texture, and readies the levels above 0 to be drawn or copied into
   * through a colorless target's {@link RenderTarget.attachColorTexture}: a level above 0 can be attached only while
   * the texture's top level reaches it, which a resize set to 0. Nothing may sample this texture while a level of it is
   * drawn into (a feedback loop), and the levels above 0 are read once they are filled. Leaves the texture bound to
   * unit 0.
   * @param index The attachment, the first when left out.
   * @returns The texture.
   */
  openMipLevels(index = 0): GLRenderTexture {
    const slot = this.#colors[index];

    console.assert(slot?.mipmapped && this.#isPresent(slot), `render target ${this.name} has a mipmapped color texture at ${index}`);

    slot.texture!.bindForUpdate(0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, this.maxMipLevel);

    return slot.texture!;
  }

  /**
   * The depth texture of the target.
   * @returns The texture, `null` when the depth attachment is a renderbuffer or there is none.
   */
  get depthTexture(): GLRenderTexture | null {
    return this.#depth?.texture ?? null;
  }

  /**
   * The depth renderbuffer of the target.
   * @returns The renderbuffer, `null` when the depth attachment is a texture or there is none.
   */
  get depthRenderbuffer(): WebGLRenderbuffer | null {
    return this.#depth?.renderbuffer ?? null;
  }

  /** Binds the framebuffer for reading and drawing. */
  bind(): void {
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    RenderTarget.#bound = this;
  }

  /** Binds the framebuffer as the source of a blit. */
  bindForRead(): void {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.framebuffer);
  }

  /** Binds the framebuffer as the destination of a blit, and of everything drawn until the next bind. */
  bindForDraw(): void {
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.framebuffer);
    RenderTarget.#bound = this;
  }

  /**
   * Whether a texture is attached to the framebuffer, which makes sampling it while the framebuffer is drawn into a
   * feedback loop.
   * @param texture The texture a pass is about to sample.
   * @returns True when the framebuffer would draw into it.
   */
  isAttached(texture: GLRenderTexture): boolean {
    for (const slot of this.#colors) {
      if (slot.texture === texture && this.#isPresent(slot)) {
        return true;
      }
    }

    return this.#depth !== null && this.#depth.texture === texture;
  }

  /**
   * Attaches one face of a cube texture as the depth attachment, for a pass that draws six faces in turn. The
   * framebuffer has to be bound.
   * @param texture The cube texture.
   * @param face The face, 0 to 5 in `POSITIVE_X` to `NEGATIVE_Z` order.
   */
  attachDepthCubeFace(texture: WebGLTexture, face: number): void {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, texture, 0);
  }

  /**
   * Attaches one face and mip level of a cube texture as the only color attachment, for a pass that draws into the
   * faces of a cube map in turn. The framebuffer has to be bound.
   * @param texture The cube texture.
   * @param face The face, 0 to 5 in `POSITIVE_X` to `NEGATIVE_Z` order.
   * @param level The mip level.
   */
  attachColorCubeFace(texture: WebGLTexture, face: number, level: number): void {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, texture, level);
    RenderTarget.#useOnlyColor();
  }

  /**
   * Attaches one layer and mip level of an array texture as the only color attachment, for a pass that draws into the
   * layers of an array (the probe atlas). The framebuffer has to be bound.
   * @param texture The array texture.
   * @param layer The layer.
   * @param level The mip level.
   */
  attachColorLayer(texture: WebGLTexture, layer: number, level: number): void {
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, level, layer);
    RenderTarget.#useOnlyColor();
  }

  /**
   * Attaches the first layers of an array texture at one mip level as the color attachments in order, layer n on
   * `COLOR_ATTACHMENTn`, for a pass that writes several layers at once (a planar reflection's picture and its depth).
   * The framebuffer has to be bound.
   * @param texture The array texture.
   * @param level The mip level.
   * @param count How many layers, at most the context's draw buffers.
   */
  attachColorLayers(texture: WebGLTexture, level: number, count: number): void {
    const buffers: GLenum[] = [];

    for (let layer = 0; layer < count; layer++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + layer, texture, level, layer);
      buffers.push(gl.COLOR_ATTACHMENT0 + layer);
    }

    gl.drawBuffers(buffers);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
  }

  /**
   * Attaches one mip level of a 2D texture as the only color attachment, for a pass that fills the levels of a texture
   * in turn. The framebuffer has to be bound.
   * @param texture The texture.
   * @param level The mip level.
   */
  attachColorTexture(texture: WebGLTexture, level: number): void {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, level);
    RenderTarget.#useOnlyColor();
  }

  /**
   * Draws into and reads from the image the methods above attach. A target made without colors reads none
   * (`readBuffer(NONE)`, see the constructor), and WebGL 2 fails a blit from it with `INVALID_OPERATION` then, as it
   * did every copy of a probe's bake (`EnvProbeAtlas.copy`). The framebuffer has to be bound.
   */
  static #useOnlyColor(): void {
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
  }

  /** Deletes the framebuffer and the attachments the target owns. */
  free(): void {
    gl.deleteFramebuffer(this.framebuffer);

    if (RenderTarget.#bound === this) {
      RenderTarget.#bound = null;
    }

    const slots = this.#depth !== null ? [...this.#colors, this.#depth] : this.#colors;

    for (const slot of slots) {
      if (!slot.owned) {
        continue;
      }

      if (slot.texture !== null) {
        slot.texture.free();
      } else if (slot.renderbuffer !== null) {
        gl.deleteRenderbuffer(slot.renderbuffer);
      }
    }

    this.width = 0;
    this.height = 0;
    this.samples = 0;
    this.#optionalAttached = false;
  }
}
