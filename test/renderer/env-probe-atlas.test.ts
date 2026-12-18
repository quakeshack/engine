import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import EnvProbeAtlas from '../../source/engine/client/renderer/lighting/EnvProbeAtlas.ts';
import type { GLRenderTexture, GLTextureArray } from '../../source/engine/client/GL.ts';
import RenderTarget from '../../source/engine/client/renderer/frame/RenderTarget.ts';
import { installGlContext } from '../support/glEvents.ts';
import { createRecordingContext, type RecordingContext } from '../support/recordingContext.ts';

/** `RGBA16F`, which the recording context passes through without a name. */
const RGBA16F = 0x881A;

void describe('EnvProbeAtlas.copy', () => {
  let recording: RecordingContext = null!;
  let restoreContext: () => void = () => undefined;

  beforeEach(() => {
    recording = createRecordingContext();
    restoreContext = installGlContext(recording.gl);
    // 16 texels a side, two levels, three layers
    EnvProbeAtlas.create(16, 2, 3, { internal: RGBA16F, bytes: 8 });
  });

  afterEach(() => {
    EnvProbeAtlas.free();
    restoreContext();
  });

  /**
   * Replays the log on the framebuffers: what each blit read and what it wrote, by what was attached to the read and the
   * draw framebuffer as it ran.
   * @returns One `read -> written` line per blit, each side `texture N level L` or `texture N layer K level L`.
   */
  function blits(): string[] {
    const attached = new Map<string, string>();
    const lines: string[] = [];
    let read = 'null';
    let draw = 'null';

    for (const line of recording.log) {
      const bind = /^bindFramebuffer\((\w+), (.+)\)$/.exec(line);
      const texture = /^framebufferTexture2D\(\w+, COLOR_ATTACHMENT0, TEXTURE_2D, (.+), (\d+)\)$/.exec(line);
      const layer = /^framebufferTextureLayer\(\w+, COLOR_ATTACHMENT0, (.+), (\d+), (\d+)\)$/.exec(line);

      if (bind !== null) {
        read = bind[1] === 'DRAW_FRAMEBUFFER' ? read : bind[2];
        draw = bind[1] === 'READ_FRAMEBUFFER' ? draw : bind[2];
      } else if (texture !== null) {
        attached.set(draw, `${texture[1]} level ${texture[2]}`);
      } else if (layer !== null) {
        attached.set(draw, `${layer[1]} layer ${layer[3]} level ${layer[2]}`);
      } else if (line.startsWith('blitFramebuffer(')) {
        lines.push(`${attached.get(read)} -> ${attached.get(draw)}`);
      }
    }

    return lines;
  }

  /**
   * @param texture A texture made on the recording context.
   * @returns Its name in the log.
   */
  function labelOf(texture: GLRenderTexture | GLTextureArray | null): string {
    return (texture!.texture as unknown as { label: string }).label;
  }

  // swapped sides would overwrite the kept bake with the layer's, and the probe would show the stale one
  void test('copies a kept bake into a layer level by level, and the shown bake out of a layer into a texture', () => {
    const bake = EnvProbeAtlas.createBakeTexture();
    const kept = labelOf(bake);
    const array = labelOf(EnvProbeAtlas.array);

    recording.log.length = 0;
    EnvProbeAtlas.copy(bake, 2);

    assert.deepEqual(blits(), [`${kept} level 0 -> ${array} layer 2 level 0`, `${kept} level 1 -> ${array} layer 2 level 1`]);

    recording.log.length = 0;
    EnvProbeAtlas.copy(1, bake);

    assert.deepEqual(blits(), [`${array} layer 1 level 0 -> ${kept} level 0`, `${array} layer 1 level 1 -> ${kept} level 1`]);
    bake.free();
  });

  void test('binds the target that was bound before again', () => {
    const bake = EnvProbeAtlas.createBakeTexture();
    const scene = new RenderTarget({ name: 'scene', color: [{ storage: 'texture' }], depth: null });

    scene.resize(64, 64);
    scene.bind();
    EnvProbeAtlas.copy(bake, 0);

    assert.equal(RenderTarget.bound, scene);
    scene.free();
    bake.free();
  });
});
