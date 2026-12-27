import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

import { GLTexture } from '../../source/engine/client/GL.ts';
import Lightmaps from '../../source/engine/client/renderer/lighting/Lightmaps.ts';
import DefaultTextures from '../../source/engine/client/renderer/resources/DefaultTextures.ts';
import { patchMembers } from '../support/clientState.ts';
import { installGlContext } from '../support/glEvents.ts';
import { createRecordingContext } from '../support/recordingContext.ts';

void describe('DefaultTextures', () => {
  let recording = createRecordingContext();
  let restores: Array<() => void> = [];

  beforeEach(() => {
    recording = createRecordingContext();
    restores = [
      // both Init calls replace the textures they own
      patchMembers(DefaultTextures, { ...DefaultTextures }),
      patchMembers(Lightmaps, { lightmap_texture: Lightmaps.lightmap_texture, dlightmap_rgba_texture: Lightmaps.dlightmap_rgba_texture }),
      installGlContext(recording.gl),
    ];
    // the 2D textures need a browser and are not what is tested here
    mock.method(GLTexture, 'Allocate', () => null);
  });

  afterEach(() => {
    mock.restoreAll();

    for (const restore of restores.reverse()) {
      restore();
    }
  });

  /**
   * Runs an Init and finds the array texture it stores in a member.
   * @param init Creates the textures.
   * @param textureOf Reads the member.
   * @returns The number of layers of the texture's storage and the texels uploaded to it.
   */
  function arrayTextureOf(init: () => void, textureOf: () => { texture: WebGLTexture }): { layers: unknown; texels: unknown } {
    const bound: unknown[] = [];
    const storages = new Map<unknown, unknown>();
    const uploads = new Map<unknown, unknown>();

    restores.push(installGlContext(new Proxy(recording.gl, {
      get: (target, property) => {
        switch (property) {
          case 'bindTexture':
            return (_target: number, texture: unknown) => { bound.push(texture); };
          case 'texStorage3D':
            return (...args: unknown[]) => { storages.set(bound.at(-1), args[5]); };
          case 'texSubImage3D':
            return (...args: unknown[]) => { uploads.set(bound.at(-1), args.at(-1)); };
          default:
            return Reflect.get(target, property) as unknown;
        }
      },
    })));
    init();

    const texture = textureOf().texture;

    return { layers: storages.get(texture), texels: uploads.get(texture) };
  }

  // A layer past the end of an array texture reads as its last one: a stand-in of three layers would give the brush
  // shaders light for a direction with r_fullbright on a map with a deluxemap, without a GL error.
  void test('the stand-in for the lightmaps has every layer of the atlas', () => {
    const standIn = arrayTextureOf(() => { DefaultTextures.Init(); }, () => DefaultTextures.fullbright_texture);
    const atlas = arrayTextureOf(() => { Lightmaps.Init(); }, () => Lightmaps.lightmap_texture);

    assert.equal(standIn.layers, atlas.layers);
    // four bytes to a layer of one texel
    assert.equal((standIn.texels as Uint8Array).length, Number(atlas.layers) * 4);
  });
});
