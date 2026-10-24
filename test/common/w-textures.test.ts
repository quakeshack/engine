import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import W, { isMiptex, readMiptex, readMiptexIndices, readWad3Texture, translateIndexToLuminanceRGBA, translateIndexToRGBA, Wad2LumpType } from '../../source/engine/common/W.ts';

void describe('translateIndexToRGBA', () => {
  void test('treats palette index 240 as fullbright for legacy Quake textures', () => {
    const palette = new Uint8Array(256 * 3);
    palette[240 * 3] = 10;
    palette[240 * 3 + 1] = 20;
    palette[240 * 3 + 2] = 30;

    const rgba = translateIndexToRGBA(new Uint8Array([239, 240]), 2, 1, palette, null, 240);

    assert.deepEqual(Array.from(rgba), [
      0, 0, 0, 255,
      10, 20, 30, 0,
    ]);
  });
});

void describe('translateIndexToLuminanceRGBA', () => {
  void test('keeps only fullbright palette entries in the luminance texture', () => {
    const palette = new Uint8Array(256 * 3);
    palette[239 * 3] = 1;
    palette[239 * 3 + 1] = 2;
    palette[239 * 3 + 2] = 3;
    palette[240 * 3] = 10;
    palette[240 * 3 + 1] = 20;
    palette[240 * 3 + 2] = 30;
    palette[250 * 3] = 40;
    palette[250 * 3 + 1] = 50;
    palette[250 * 3 + 2] = 60;

    const rgba = translateIndexToLuminanceRGBA(new Uint8Array([239, 240, 250]), 3, 1, palette, null, 240);

    assert.deepEqual(Array.from(rgba), [
      0, 0, 0, 0,
      10, 20, 30, 255,
      40, 50, 60, 255,
    ]);
  });

  void test('skips transparent indexed pixels even when their palette index is fullbright', () => {
    const palette = new Uint8Array(256 * 3);
    palette[255 * 3] = 70;
    palette[255 * 3 + 1] = 80;
    palette[255 * 3 + 2] = 90;

    const rgba = translateIndexToLuminanceRGBA(new Uint8Array([255]), 1, 1, palette, 255, 240);

    assert.deepEqual(Array.from(rgba), [0, 0, 0, 0]);
  });
});

void describe('readWad3Texture', () => {
  void test('applies transparent and fullbright rules from the miptex name markers', () => {
    const width = 8;
    const height = 8;
    const headerSize = 40;
    const mip0Size = width * height;
    const mip1Size = (width / 2) * (height / 2);
    const mip2Size = (width / 4) * (height / 4);
    const mip3Size = (width / 8) * (height / 8);
    const paletteOffset = headerSize + mip0Size + mip1Size + mip2Size + mip3Size + 2;
    const buffer = new ArrayBuffer(paletteOffset + 768);
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);

    bytes.set(new TextEncoder().encode('{A~'), 0);
    view.setUint32(16, width, true);
    view.setUint32(20, height, true);
    view.setUint32(24, headerSize, true);
    view.setUint32(28, headerSize + mip0Size, true);
    view.setUint32(32, headerSize + mip0Size + mip1Size, true);
    view.setUint32(36, headerSize + mip0Size + mip1Size + mip2Size, true);

    bytes[headerSize] = 255;
    bytes[headerSize + 1] = 240;

    view.setUint16(headerSize + mip0Size + mip1Size + mip2Size + mip3Size, 256, true);

    bytes[paletteOffset + 240 * 3] = 10;
    bytes[paletteOffset + 240 * 3 + 1] = 20;
    bytes[paletteOffset + 240 * 3 + 2] = 30;

    const texture = readWad3Texture(buffer, 'fallback', 0);

    assert.equal(texture.name, '{A~');
    assert.equal(texture.width, 8);
    assert.equal(texture.height, 8);
    assert.deepEqual(Array.from(texture.data.slice(0, 8)), [
      0, 0, 0, 0,
      10, 20, 30, 0,
    ]);
  });
});

/**
 * A `miptex_t` of 8 x 8 whose level 0 starts with the given indices and whose level 1 is filled with `level1Fill`.
 * @returns the lump bytes
 */
function createMiptex(name: string, level0: number[], level1Fill: number): Uint8Array<ArrayBuffer> {
  const width = 8;
  const height = 8;
  const headerSize = 40;
  const level0Size = width * height;
  const level1Size = (width / 2) * (height / 2);
  const bytes = new Uint8Array(new ArrayBuffer(headerSize + level0Size + level1Size + 16 + 4));
  const view = new DataView(bytes.buffer);

  bytes.set(new TextEncoder().encode(name), 0);
  view.setUint32(16, width, true);
  view.setUint32(20, height, true);
  view.setUint32(24, headerSize, true);
  view.setUint32(28, headerSize + level0Size, true);
  view.setUint32(32, headerSize + level0Size + level1Size, true);
  view.setUint32(36, headerSize + level0Size + level1Size + 4, true);
  bytes.set(level0, headerSize);
  bytes.fill(level1Fill, headerSize + level0Size, headerSize + level0Size + level1Size);

  return bytes;
}

/**
 * A palette that encodes the index in the color: red is the index, green its inverse, blue is 7.
 * @returns 768 bytes
 */
function createPalette(): Uint8Array<ArrayBuffer> {
  const palette = new Uint8Array(new ArrayBuffer(256 * 3));

  for (let i = 0; i < 256; i++) {
    palette[i * 3] = i;
    palette[i * 3 + 1] = 255 - i;
    palette[i * 3 + 2] = 7;
  }

  return palette;
}

void describe('readMiptexIndices', () => {
  void test('reads the pixels of the requested level at an offset inside a larger buffer', () => {
    const miptex = createMiptex('wall', [1, 2, 3], 9);
    const buffer = new Uint8Array(new ArrayBuffer(32 + miptex.length));
    buffer.set(miptex, 32);

    const level0 = readMiptexIndices(buffer.buffer, 32, 0);
    const level1 = readMiptexIndices(buffer.buffer, 32, 1);

    assert.equal(level0.width, 8);
    assert.equal(level0.height, 8);
    assert.deepEqual(Array.from(level0.pixels.slice(0, 4)), [1, 2, 3, 0]);
    assert.equal(level1.width, 4);
    assert.equal(level1.height, 4);
    assert.equal(level1.pixels.length, 16);
    assert.ok(level1.pixels.every((index) => index === 9));
  });
});

void describe('readMiptex', () => {
  void test('translates through the palette and marks fullbright pixels with alpha 0', () => {
    const texture = readMiptex(createMiptex('wall', [1, 240], 0).buffer, 0, createPalette(), 'wall');

    assert.equal(texture.name, 'wall');
    assert.deepEqual(Array.from(texture.data.slice(0, 8)), [
      1, 254, 7, 255,
      240, 15, 7, 0,
    ]);
  });

  void test('makes index 255 transparent only when the name starts with {', () => {
    const miptex = createMiptex('x', [255], 0).buffer;

    assert.deepEqual(Array.from(readMiptex(miptex, 0, createPalette(), '{fence').data.slice(0, 4)), [0, 0, 0, 0]);
    assert.deepEqual(Array.from(readMiptex(miptex, 0, createPalette(), 'fence').data.slice(0, 4)), [255, 0, 7, 0]);
  });

  void test('decodes a smaller mipmap level at its own size', () => {
    const texture = readMiptex(createMiptex('wall', [], 5).buffer, 0, createPalette(), 'wall', 1);

    assert.equal(texture.width, 4);
    assert.equal(texture.height, 4);
    assert.deepEqual(Array.from(texture.data.slice(0, 4)), [5, 250, 7, 255]);
  });
});

/**
 * A WAD2 with the given lumps of `[name, type, bytes]`.
 * @returns the file
 */
function createWad2(lumps: [string, number, Uint8Array][]): ArrayBuffer {
  const directoryOffset = 12 + lumps.reduce((sum, [, , bytes]) => sum + bytes.length, 0);
  const wad = new Uint8Array(new ArrayBuffer(directoryOffset + lumps.length * 32));
  const view = new DataView(wad.buffer);

  wad.set(new TextEncoder().encode('WAD2'), 0);
  view.setUint32(4, lumps.length, true);
  view.setUint32(8, directoryOffset, true);

  let position = 12;

  for (const [index, [name, type, bytes]] of lumps.entries()) {
    const entry = directoryOffset + index * 32;

    wad.set(bytes, position);
    view.setUint32(entry, position, true);
    view.setUint32(entry + 4, bytes.length, true);
    view.setUint32(entry + 8, bytes.length, true);
    view.setUint8(entry + 12, type);
    wad.set(new TextEncoder().encode(name), entry + 16);
    position += bytes.length;
  }

  return wad.buffer;
}

void describe('Wad2File', () => {
  const previousFiles = W.files;
  const previousPalette = W.d_8to24table_u8;
  let lumps: [string, number, Uint8Array][] = [];

  beforeEach(() => {
    lumps = [];
    W.files = { LoadFile: () => Promise.resolve(createWad2(lumps)) };
    W.d_8to24table_u8 = createPalette();
  });

  afterEach(() => {
    W.files = previousFiles;
    W.d_8to24table_u8 = previousPalette;
  });

  void test('decodes a miptex lump of a texture WAD', async () => {
    lumps = [['WALL01', Wad2LumpType.MIPTEX, createMiptex('wall01', [1, 240], 0)]];
    const wad = await W.LoadFile('textures.wad');
    const texture = wad.getLumpMipmap('wall01');

    assert.equal(wad.getLumpType('wall01'), Wad2LumpType.MIPTEX);
    assert.equal(texture.name, 'WALL01');
    assert.equal(texture.width, 8);
    assert.deepEqual(Array.from(texture.data.slice(0, 8)), [
      1, 254, 7, 255,
      240, 15, 7, 0,
    ]);
  });

  void test('still decodes a qpic lump as before', async () => {
    const qpic = new Uint8Array(new ArrayBuffer(8 + 4));
    new DataView(qpic.buffer).setUint32(0, 2, true);
    new DataView(qpic.buffer).setUint32(4, 2, true);
    qpic.set([3, 255, 4, 5], 8);

    lumps = [['PIC', Wad2LumpType.QPIC, qpic]];
    const wad = await W.LoadFile('textures.wad');
    const texture = wad.getLumpMipmap('PIC');

    assert.equal(texture.width, 2);
    assert.deepEqual(Array.from(texture.data), [
      3, 252, 7, 255,
      0, 0, 0, 0,
      4, 251, 7, 255,
      5, 250, 7, 255,
    ]);
  });

  void test('lists the lump names as the directory spells them and finds them in any case', async () => {
    lumps = [
      ['City4_2', Wad2LumpType.MIPTEX, createMiptex('city4_2', [], 0)],
      ['*lava1', Wad2LumpType.MIPTEX, createMiptex('*lava1', [], 0)],
    ];
    const wad = await W.LoadFile('textures.wad');

    assert.deepEqual(wad.getLumpNames(), ['City4_2', '*lava1']);
    assert.equal(wad.getLumpMipmap('CITY4_2').name, 'City4_2');
    assert.equal(wad.getLumpMipmap('*LAVA1').width, 8);
  });

  void test('reads a lump typed as miptex that is a picture, the way gfx.wad has them', async () => {
    const picture = new Uint8Array(new ArrayBuffer(8 + 16 * 16));
    const view = new DataView(picture.buffer);

    view.setUint32(0, 16, true);
    view.setUint32(4, 16, true);
    picture.fill(7, 8);
    lumps = [['BACKTILE', Wad2LumpType.MIPTEX, picture]];

    const wad = await W.LoadFile('textures.wad');
    const texture = wad.getLumpMipmap('BACKTILE');

    assert.equal(texture.width, 16);
    assert.deepEqual(Array.from(texture.data.slice(0, 4)), [7, 248, 7, 255]);
  });

  void test('names the missing lump when asked for its type', async () => {
    const wad = await W.LoadFile('textures.wad');

    assert.throws(() => wad.getLumpType('nothing'), { name: 'MissingResourceError' });
  });
});

void describe('isMiptex', () => {
  void test('accepts a miptex and refuses a picture, a short lump and a damaged header', () => {
    const miptex = createMiptex('wall', [1], 0);

    assert.equal(isMiptex(miptex.buffer), true);
    assert.equal(isMiptex(new ArrayBuffer(20)), false);
    assert.equal(isMiptex(new Uint8Array(8 + 256).buffer), false);

    const damaged = miptex.slice();

    new DataView(damaged.buffer).setUint32(28, 99, true); // level 1 does not follow level 0
    assert.equal(isMiptex(damaged.buffer), false);
    assert.equal(isMiptex(miptex.slice(0, miptex.length - 20).buffer), false); // cut off inside the last level
  });
});
