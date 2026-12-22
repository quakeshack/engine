import Vector from '../../shared/Vector.ts';
import { MissingResourceError, SysError } from '../common/Errors.ts';

import VID from './VID.ts';
import W, { WadFileInterface, WadLumpTexture } from '../common/W.ts';

import { eventBus } from '../common/EventBus.ts';
import GL, { GLTexture } from './GL.ts';
import Host from '../common/Host.ts';
import { SpriteSample } from '../common/model/sprite/SpriteAnimator.ts';
import { SpriteBlend } from '../common/model/sprite/SpriteTypes.ts';
import rendererCvars from './renderer/resources/RendererCvars.ts';
import type { SpritePlayback } from './renderer/sprite/SpritePlayback.ts';


let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  gl = null!;
});

const HIDPI_THRESHOLD = 1.0;

/** The values of `uBlendMode` in `sprite-texel.glsl`. */
const SPRITE_BLEND_MODES: Readonly<Record<SpriteBlend, number>> = {
  [SpriteBlend.alphaTest]: 0,
  [SpriteBlend.alpha]: 1,
  [SpriteBlend.additive]: 2,
};

/** How {@link Draw.Sprite} draws a playback. */
export interface DrawSpriteOptions {
  /** Size of the image as a multiple of its natural size (the file's pixels times the sidecar's `scale`), 1 by default. */
  readonly scale?: number;
  /** Draws only the region of this name (a sidecar's `regions`, an Aseprite file's slices) instead of the whole image. */
  readonly region?: string;
  /** Multiplies the colors of the sprite: white (1, 1, 1) by default. The components go from 0 to 1. */
  readonly tint?: Readonly<ArrayLike<number>>;
  /** Opacity from 0 to 1, 1 by default. */
  readonly alpha?: number;
}

/**
 * Based on the old Draw.CharToConback function but in 32 bit, this function places conchars into the conback texture data.
 */
function charToConback(conback: Uint8Array, chars: Uint8Array, num: number, dest: number, color: number[]): void {
  let source = ((num >> 4) << 10) + ((num & 15) << 3);
  for (let drawline = 0; drawline < 8; drawline++) {
    for (let x = 0; x < 8; x++) {
      if (chars[(source + x) * 4 + 3] > 0) {
        conback[(dest + x) * 4 + 0] = chars[(source + x) * 4 + 0] * color[0];
        conback[(dest + x) * 4 + 1] = chars[(source + x) * 4 + 1] * color[1];
        conback[(dest + x) * 4 + 2] = chars[(source + x) * 4 + 2] * color[2];
      }
    }
    source += 128;
    dest += 320;
  }
}

/**
 * Provides static methods and properties for rendering UI elements and graphics.
 */
export default class Draw {
  /** Loading indicator image element. */
  static #loadingElem: HTMLImageElement | null = null;
  static #gfxWad: WadFileInterface | null = null;
  static #chars: GLTexture | null = null;
  static #charsLarge: GLTexture | null = null;
  static #charsLargeWidthTable: Record<string, number> = {};
  static #loading: WadLumpTexture | null = null;
  static #conback: GLTexture | null = null;
  static #loadingCounter = 0;
  static readonly #sample = new SpriteSample();

  /**
   * Generates a GLTexture from a given font string to be used as a replacement for ConChars.
   * NOTE: does not generate the special symbols, only ASCII 32-127.
   * @returns The generated font texture.
   */
  static async CreateFontTexture(font: string, size = 512, widthTable: Record<string, number> = {}): Promise<GLTexture> {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new SysError('Failed to get 2d context');
    }

    ctx.clearRect(0, 0, size, size);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = font;

    const cellSize = size / 16;
    const halfCell = cellSize / 2;
    const shadowOffset = size / 512;

    const c = W.IndexToRGB(95);
    const r = Math.floor(c[0] * 255);
    const g = Math.floor(c[1] * 255);
    const b = Math.floor(c[2] * 255);
    const gold = `rgb(${r},${g},${b})`;
    const white = '#fff';

    const drawChar = (i: number, color: string) => {
      const charCode = i % 128; // splitting it in half
      if (charCode < 32) {
        return; // the font most likely does not have the Quake special symbols
      }

      const char = String.fromCharCode(charCode);
      const row = Math.floor(i / 16);
      const col = i % 16;

      const y = (row * cellSize) + halfCell;

      ctx.fillStyle = color;
      ctx.shadowColor = 'black';
      ctx.shadowOffsetX = shadowOffset;
      ctx.shadowOffsetY = shadowOffset;
      ctx.shadowBlur = 0;

      ctx.fillText(char, col * cellSize, y);

      const metrics = ctx.measureText(char);

      widthTable[char] = metrics.width;
    };

    for (let i = 0; i < 256; i++) {
      drawChar(i, i < 128 ? white : gold);
    }

    const bitmap = await createImageBitmap(canvas);
    return GLTexture.Allocate('font:' + font, size, size, bitmap).lockTextureMode('GL_LINEAR');
  }

  /**
   * Initializes the Draw system, loads resources, and sets up event listeners.
   */
  static async Init(): Promise<void> {
    GL.CreateProgram('fill',
      ['uOrtho'],
      [['aPosition', gl.FLOAT, 2], ['aColor', gl.UNSIGNED_BYTE, 4, true]],
      []);
    GL.CreateProgram('pic',
      ['uOrtho', 'uColor'],
      [['aPosition', gl.FLOAT, 2], ['aTexCoord', gl.FLOAT, 2]],
      ['tTexture']);
    GL.CreateProgram('pic-sprite',
      ['uOrtho', 'uColor', 'uAlpha', 'uBlendMode'],
      [['aPosition', gl.FLOAT, 2], ['aTexCoord', gl.FLOAT, 3], ['aBlend', gl.FLOAT, 2]],
      ['tTexture']);
    GL.CreateProgram('pic-translate',
      ['uOrtho', 'uTop', 'uBottom'],
      [['aPosition', gl.FLOAT, 2], ['aTexCoord', gl.FLOAT, 2]],
      ['tTexture', 'tTrans']);

    // Load gfx.wad and essential lumps in parallel
    const [gfxWad, conback, loading, conback32, concharsLarge] = await Promise.all([
      W.LoadFile('gfx.wad'),
      W.LoadLump('gfx/conback.lmp'),
      W.LoadLump('gfx/loading.lmp'),
      GLTexture.FromImageFile('gfx/conback.png', true), // optional 32-bit conback
      GLTexture.FromImageFile('gfx/concharslarge.png', true), // optional large conchars
    ]);

    Draw.#gfxWad = gfxWad;
    Draw.#loading = loading;

    const conchars = Draw.#gfxWad.getLumpMipmap('CONCHARS', 0);

    if (conchars === null) {
      throw new MissingResourceError('gfx.wad/CONCHARS');
    }

    Draw.#chars = GLTexture.FromLumpTexture(conchars).lockTextureMode('GL_NEAREST');

    Draw.#conback = (() => {
      if (conback32 !== null) {
        return conback32.lockTextureMode('GL_LINEAR');
      }

      if (conback === null) {
        throw new MissingResourceError('gfx/conback.lmp');
      }

      // we are writing the version into the conback texture
      const version = Host.version!.string;
      const color = W.IndexToRGB(95);
      for (let i = 0; i < version.length; i++) {
        charToConback(conback.data, conchars.data, version.charCodeAt(i), 59829 - ((version.length - i) * 8), color);
      }

      return GLTexture.FromLumpTexture(conback).lockTextureMode('GL_NEAREST');
    })();

    if (concharsLarge !== null) {
      Draw.#charsLarge = concharsLarge.lockTextureMode('GL_LINEAR');
      Draw.#charsLargeWidthTable = { '0': 17, '1': 17, '2': 17, '3': 17, '4': 17, '5': 17, '6': 17, '7': 17, '8': 17, '9': 17, ' ': 17, '!': 17, '"': 17, '#': 17, '$': 17, '%': 17, '&': 17, "'": 17, '(': 17, ')': 17, '*': 17, '+': 17, ',': 17, '-': 17, '.': 17, '/': 17, ':': 17, ';': 17, '<': 17, '=': 17, '>': 17, '?': 17, '@': 17, 'A': 17, 'B': 17, 'C': 17, 'D': 17, 'E': 17, 'F': 17, 'G': 17, 'H': 17, 'I': 17, 'J': 17, 'K': 17, 'L': 17, 'M': 17, 'N': 17, 'O': 17, 'P': 17, 'Q': 17, 'R': 17, 'S': 17, 'T': 17, 'U': 17, 'V': 17, 'W': 17, 'X': 17, 'Y': 17, 'Z': 17, '[': 17, '\\': 17, ']': 17, '^': 17, '_': 17, '`': 17, 'a': 17, 'b': 17, 'c': 17, 'd': 17, 'e': 17, 'f': 17, 'g': 17, 'h': 17, 'i': 17, 'j': 17, 'k': 17, 'l': 17, 'm': 17, 'n': 17, 'o': 17, 'p': 17, 'q': 17, 'r': 17, 's': 17, 't': 17, 'u': 17, 'v': 17, 'w': 17, 'x': 17, 'y': 17, 'z': 17, '{': 17, '|': 17, '}': 17, '~': 17, '\x7f': 0 };
    } else {
      Draw.#charsLarge = Draw.#chars; // fallback to normal chars
    }

    const elem = document.getElementById('loading');
    if (elem instanceof HTMLImageElement) {
      Draw.#loadingElem = elem;
      Draw.#loadingElem.src = Draw.#loading.toDataURL();
    }

    eventBus.subscribe('com.fs.being', Draw.BeginDisc);
    eventBus.subscribe('com.fs.end', Draw.EndDisc);

    const backtile = Draw.#gfxWad.getLumpMipmap('BACKTILE', 0);

    if (backtile !== null) {
      VID.mainwindow.style.backgroundImage = `url("${backtile.toDataURL()}")`;
    }

  }

  /**
   * Draws a single character at the specified position. `scale` is snapped to the nearest whole
   * pixel multiple (see `GL.SnapPixelScale`) since the conchars atlas is nearest-filtered pixel
   * art -- drawing it at a fractional scale shows up as uneven/moiré banding across the glyph's
   * shadowed edges instead of a clean scaled copy.
   * @param x The x position.
   * @param y The y position.
   * @param num The character code.
   * @param scale The scale factor.
   */
  static Char(x: number, y: number, num: number, scale = 1.0): void {
    const pixelScale = GL.SnapPixelScale(scale);
    GL.StreamDrawTexturedQuad(Math.floor(x), Math.floor(y), pixelScale * 8, pixelScale * 8,
      (num & 15) * 0.0625, (num >> 4) * 0.0625,
      ((num & 15) + 1) * 0.0625, ((num >> 4) + 1) * 0.0625);
  }

  /**
   * Draws a character using the loaded font texture.
   * @param x The x position.
   * @param y The y position.
   * @param num The character code.
   * @param scale The scale factor.
   */
  static Character(x: number, y: number, num: number, scale = 1.0): void {
    const program = GL.UseProgram('pic', true)!;
    gl.uniform3f(program.uColor!, 1.0, 1.0, 1.0);
    if (scale > HIDPI_THRESHOLD) {
      Draw.#charsLarge!.bind(program.tTexture, true);
    } else {
      Draw.#chars!.bind(program.tTexture, true);
    }
    Draw.Char(x, y, num, scale);
  }

  /**
   * Draws a string at the specified position.
   * @param x The x position.
   * @param y The y position.
   * @param str The string to draw.
   * @param scale The scale factor.
   * @param color The color vector.
   * @returns The new x position after drawing the string.
   */
  static String(x: number, y: number, str: string, scale = 1.0, color = new Vector(1.0, 1.0, 1.0)): number {
    const program = GL.UseProgram('pic', true)!;
    gl.uniform3f(program.uColor!, color[0], color[1], color[2]);
    if (scale > HIDPI_THRESHOLD) {
      Draw.#charsLarge!.bind(program.tTexture, true);
    } else {
      Draw.#chars!.bind(program.tTexture, true);
    }
    for (let i = 0; i < str.length; i++) {
      Draw.Char(x, y, str.charCodeAt(i), scale);
      x += Math.floor((Draw.#charsLargeWidthTable[str.charAt(i)] || 32) * scale * 0.25);
    }
    GL.StreamFlush();
    return x;
  }

  /**
   * Draws a string in white color at the specified position.
   * @param x The x position.
   * @param y The y position.
   * @param str The string to draw.
   * @param scale The scale factor.
   * @returns The new x position after drawing the string.
   */
  static StringWhite(x: number, y: number, str: string, scale = 1.0): number {
    const program = GL.UseProgram('pic', true)!;
    gl.uniform3f(program.uColor!, 1.0, 1.0, 1.0);
    if (scale > HIDPI_THRESHOLD) {
      Draw.#charsLarge!.bind(program.tTexture, true);
    } else {
      Draw.#chars!.bind(program.tTexture, true);
    }
    for (let i = 0; i < str.length; i++) {
      Draw.Char(x, y, str.charCodeAt(i) + 128, scale);
      x += Math.floor((Draw.#charsLargeWidthTable[str.charAt(i)] || 32) * scale * 0.25);
    }
    return x;
  }

  /**
   * Loads a picture from the WAD file.
   * @param name The lump name.
   * @returns The loaded GLTexture.
   */
  static LoadPicFromWad(name: string): GLTexture {
    const texdata = Draw.#gfxWad!.getLumpMipmap(name, 0);
    console.assert(texdata !== null, `Lump ${name} not found in gfx.wad`);
    return GLTexture.FromLumpTexture(texdata!).lockTextureMode('GL_NEAREST');
  }

  /**
   * Loads a picture from a lump file.
   * @returns The loaded picture texture.
   */
  static async LoadPicFromLump(name: string): Promise<GLTexture> {
    return GLTexture.FromLumpTexture(await W.LoadLump(`gfx/${name}.lmp`)).lockTextureMode('GL_NEAREST');
  }

  /**
   * Loads a picture from a lump file, returning a placeholder immediately while loading asynchronously.
   * @returns The placeholder or cached texture.
   */
  static LoadPicFromLumpDeferred(name: string): GLTexture {
    const glt = GLTexture.Allocate(name, 1, 1, new Uint8Array([0, 0, 0, 0])).lockTextureMode('GL_NEAREST');

    if (glt.width > 1 && glt.height > 1) {
      return glt;
    }

    W.LoadLump(`gfx/${name}.lmp`).then((lump) => {
      if (lump === null) {
        return;
      }

      glt.resize(lump.width, lump.height);
      glt.upload(lump.data);
    }).catch((err: Error) => {
      console.error(`LoadPicFromLumpDeferred('${name}'): ${err.message}`);
    });

    return glt;
  }

  /**
   * Loads a picture from an image file.
   * @returns The loaded picture texture.
   */
  static async LoadPicFromFile(filename: string): Promise<GLTexture> {
    return (await GLTexture.FromImageFile(filename))!.lockTextureMode('GL_NEAREST');
  }

  /**
   * Draws a picture at the specified position.
   * @param x The x position.
   * @param y The y position.
   * @param pic The texture to draw.
   * @param scale The scale factor for the picture.
   */
  static Pic(x: number, y: number, pic: GLTexture, scale = 1.0): void {
    if (!pic.ready) {
      return;
    }
    const program = GL.UseProgram('pic', true)!;
    gl.uniform3f(program.uColor!, 1.0, 1.0, 1.0);
    pic.bind(program.tTexture, true);
    GL.StreamDrawTexturedQuad(x, y, pic.width * scale, pic.height * scale, 0.0, 0.0, 1.0, 1.0);
    GL.StreamFlush();
  }

  /**
   * Draws what a sprite playback shows now: its current image, or a region of it, with the blend mode the sprite asks
   * for. Sprites hold premultiplied alpha, so the blend function is switched for this one quad and put back.
   * @param x The x position of the top left corner.
   * @param y The y position of the top left corner.
   * @param playback What to draw.
   * @param options See {@link DrawSpriteOptions}.
   * @throws RangeError when `options.region` names a region the sprite does not have.
   */
  static Sprite(x: number, y: number, playback: SpritePlayback, options: DrawSpriteOptions = {}): void {
    const { asset } = playback;
    const texture = asset.texture;

    if (texture === null) {
      return;
    }

    const region = options.region === undefined ? null : asset.regions.get(options.region);

    if (region === undefined) {
      throw new RangeError(`Draw.Sprite: the sprite has no region "${options.region}" (it has: ${[...asset.regions.keys()].join(', ') || 'none'})`);
    }

    const sample = Draw.#sample;

    playback.sample(asset.interpolate && rendererCvars.interpolation.value !== 0, sample);

    const { image, nextLayer, fade } = sample;
    const pixelWidth = region?.width ?? image.pixelWidth;
    const pixelHeight = region?.height ?? image.pixelHeight;
    const pixelSize = (image.width / image.pixelWidth) * (options.scale ?? 1.0);
    // the texture may be smaller than the file's pixels, so the coordinates are shares of the image
    const u1 = ((region?.x ?? 0) / image.pixelWidth) * image.uvScale[0];
    const v1 = ((region?.y ?? 0) / image.pixelHeight) * image.uvScale[1];
    const u2 = (((region?.x ?? 0) + pixelWidth) / image.pixelWidth) * image.uvScale[0];
    const v2 = (((region?.y ?? 0) + pixelHeight) / image.pixelHeight) * image.uvScale[1];
    const x2 = x + pixelWidth * pixelSize;
    const y2 = y + pixelHeight * pixelSize;
    const tint = options.tint;

    const program = GL.UseProgram('pic-sprite', true)!;
    gl.uniform3f(program.uColor!, tint?.[0] ?? 1.0, tint?.[1] ?? 1.0, tint?.[2] ?? 1.0);
    gl.uniform1f(program.uAlpha!, options.alpha ?? 1.0);
    gl.uniform1f(program.uBlendMode!, SPRITE_BLEND_MODES[asset.blend]);
    texture.bind(program.tTexture!, true);

    GL.StreamGetSpace(6);

    Draw.#writeSpriteVertex(x, y, u1, v1, image.layer, nextLayer, fade);
    Draw.#writeSpriteVertex(x, y2, u1, v2, image.layer, nextLayer, fade);
    Draw.#writeSpriteVertex(x2, y, u2, v1, image.layer, nextLayer, fade);
    Draw.#writeSpriteVertex(x2, y, u2, v1, image.layer, nextLayer, fade);
    Draw.#writeSpriteVertex(x, y2, u1, v2, image.layer, nextLayer, fade);
    Draw.#writeSpriteVertex(x2, y2, u2, v2, image.layer, nextLayer, fade);

    GL.BlendPremultipliedAlpha();
    GL.StreamFlush();
    GL.BlendStraightAlpha();
  }

  /**
   * Streams one vertex of the `pic-sprite` program: position, texture coordinate and layer, next layer and fade.
   */
  static #writeSpriteVertex(x: number, y: number, u: number, v: number, layer: number, nextLayer: number, fade: number): void {
    GL.StreamWriteFloat2(x, y);
    GL.StreamWriteFloat3(u, v, layer);
    GL.StreamWriteFloat2(nextLayer, fade);
  }

  /**
   * Draws a translated picture at the specified position.
   * @param x The x position.
   * @param y The y position.
   * @param pic The texture to draw.
   * @param top The top color index.
   * @param bottom The bottom color index.
   * @param scale The scale factor for the picture.
   */
  static PicTranslate(x: number, y: number, pic: GLTexture, top: number, bottom: number, scale = 1.0): void {
    if (!pic.ready) {
      return;
    }
    GL.StreamFlush();
    const program = GL.UseProgram('pic-translate')!;
    gl.uniform3f(program.uColor!, 1.0, 1.0, 1.0);
    pic.bind(program.tTexture);
    // @ts-ignore: translate may be dynamically added
    console.assert(pic.translate !== null, 'pic.translate must not be null');
    // @ts-ignore: translate may be dynamically added
    pic.translate && pic.translate.bind(program.tTrans);
    let p = W.d_8to24table[top];
    const uvscale = 1.0 / 191.25;
    gl.uniform3f(program.uTop!, (p & 0xff) * uvscale, ((p >> 8) & 0xff) * uvscale, (p >> 16) * uvscale);
    p = W.d_8to24table[bottom];
    gl.uniform3f(program.uBottom!, (p & 0xff) * uvscale, ((p >> 8) & 0xff) * uvscale, (p >> 16) * uvscale);
    GL.StreamDrawTexturedQuad(x, y, pic.width * scale, pic.height * scale, 0.0, 0.0, 1.0, 1.0);
    GL.StreamFlush();
  }

  /**
   * Draws the console background.
   * @param lines The number of lines to show.
   */
  static ConsoleBackground(lines: number): void {
    const program = GL.UseProgram('pic', true)!;
    gl.uniform3f(program.uColor!, 1.0, 1.0, 1.0);
    Draw.#conback!.bind(program.tTexture, true);
    GL.StreamDrawTexturedQuad(0, lines - VID.height, VID.width, VID.height, 0.0, 0.0, 1.0, 1.0);
    GL.StreamFlush();
  }

  /**
   * Fills a rectangle with a solid indexed-palette color.
   * @param x The x position.
   * @param y The y position.
   * @param w The width of the rectangle.
   * @param h The height of the rectangle.
   * @param c The color index.
   */
  static FillIndexed(x: number, y: number, w: number, h: number, c: number): void {
    GL.UseProgram('fill', true);
    const color = W.d_8to24table[c];
    GL.StreamDrawColoredQuad(x, y, w, h, color & 0xff, (color >> 8) & 0xff, color >> 16, 255);
  }

  /**
   * Fills a rectangle with a solid color.
   * @param x The x position.
   * @param y The y position.
   * @param w The width of the rectangle.
   * @param h The height of the rectangle.
   * @param c The color vector.
   * @param a Optional alpha value (default is 1.0).
   */
  static Fill(x: number, y: number, w: number, h: number, c: Vector, a = 1.0): void {
    GL.UseProgram('fill', true);
    GL.StreamDrawColoredQuad(x, y, w, h, Math.floor(c[0] * 255.0), Math.floor(c[1] * 255.0), Math.floor(c[2] * 255.0), Math.floor(a * 255.0));
  }

  /**
   * Draws a faded screen overlay.
   */
  static FadeScreen(): void {
    GL.UseProgram('fill', true);
    GL.StreamDrawColoredQuad(0, 0, VID.width, VID.height, 0, 0, 0, 204);
  }

  /**
   * Draws a black screen overlay.
   */
  static BlackScreen(): void {
    GL.UseProgram('fill', true);
    GL.StreamDrawColoredQuad(0, 0, VID.width, VID.height, 0, 0, 0, 255);
  }

  /**
   * Begins showing the loading disc.
   */
  static BeginDisc(this: void): void {
    Draw.#loadingCounter++;
    if (Draw.#loadingElem === null) {
      return;
    }
    Draw.UpdateDiscPosition();
    Draw.#loadingElem.style.display = 'inline-block';
  }

  /**
   * Ends showing the loading disc.
   */
  static EndDisc(this: void): void {
    if (--Draw.#loadingCounter > 0) {
      return;
    }
    if (Draw.#loadingElem === null) {
      return;
    }
    Draw.#loadingElem.style.display = 'none';
  }

  /**
   * Updates the position of the loading disc based on current viewport dimensions.
   */
  static UpdateDiscPosition(): void {
    if (Draw.#loadingElem === null) {
      return;
    }
    Draw.#loadingElem.style.left = `${VID.width - Draw.#loading!.width}px`;
    Draw.#loadingElem.style.top = `${VID.height - Draw.#loading!.height}px`;
  }
}

eventBus.subscribe('vid.resize', () => { Draw.UpdateDiscPosition(); });
