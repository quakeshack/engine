import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { after, before, describe, mock, test } from 'node:test';

import GL from '../../source/engine/client/GL.ts';
import type { GLProgramInfo } from '../../source/engine/client/GL.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import ShaderPrograms from '../../source/engine/client/renderer/programs/ShaderPrograms.ts';
import { ShaderLibrary } from '../../source/engine/client/renderer/programs/ShaderLibrary.ts';
import { publishGlReady } from '../support/glEvents.ts';

const SHADER_DIRECTORY = new URL('../../source/engine/client/shaders/', import.meta.url);

/** One `GL.CreateProgram` call of `ShaderPrograms.Init`. */
interface ProgramEntry {
  readonly identifier: string;
  readonly uniforms: readonly string[];
  readonly textures: ReadonlyArray<string | null>;
  readonly attributes: ReadonlyArray<readonly [string, number, number]>;
}

/**
 * Reads all files with one of the extensions from a directory, by file name.
 * @param directory Directory to read.
 * @param extensions Extensions to keep, with the dot.
 * @returns File contents by file name.
 */
function readSources(directory: URL, extensions: string[]): Record<string, string> {
  const sources: Record<string, string> = {};

  for (const name of readdirSync(directory)) {
    if (extensions.some((extension) => name.endsWith(extension))) {
      sources[name] = readFileSync(new URL(name, directory), 'utf8');
    }
  }

  return sources;
}

/**
 * Collects the uniforms a GLSL source declares, an array by the name of its first element (`uDlightPos[0]`), the
 * way `GL.CreateProgram` is given them.
 * @param source Expanded shader source.
 * @returns The declared names.
 */
function declaredUniforms(source: string): string[] {
  const names: string[] = [];

  for (const match of source.matchAll(/^\s*uniform\s+(?:(?:lowp|mediump|highp)\s+)?\w+\s+(\w+)(\[\d+\])?\s*;/gm)) {
    names.push(match[2] !== undefined ? `${match[1]}[0]` : match[1]);
  }

  return names;
}

const library = new ShaderLibrary(
  readSources(SHADER_DIRECTORY, ['.vert', '.frag']),
  readSources(new URL('include/', SHADER_DIRECTORY), ['.glsl']),
);

void describe('ShaderPrograms.Init', () => {
  const entries: ProgramEntry[] = [];
  const previousContext = GL.gl;

  before(async () => {
    // Init reads only the attribute type constants of the context.
    GL.gl = { FLOAT: 0x1406, UNSIGNED_BYTE: 0x1401 } as unknown as WebGL2RenderingContext;
    publishGlReady(GL.gl);
    mock.method(GL, 'CreateProgram', (identifier: string, uniforms: string[], attributes: Array<[string, number, number]>, textures: Array<string | null>) => {
      entries.push({ identifier, uniforms, textures, attributes });

      return {} as GLProgramInfo;
    });

    await ShaderPrograms.Init();
  });

  after(() => {
    mock.restoreAll();
    eventBus.publish('gl.shutdown');
    GL.gl = previousContext;
  });

  void test('creates programs', () => {
    assert.ok(entries.length > 0);
  });

  // A uniform that is not listed has no location on the program, so FrameUniforms and the renderers silently skip
  // it and the shader reads 0: r_shadow_point_bias never reached the point shadows that way.
  void test('lists every uniform and sampler a program declares, chunks included', () => {
    const unlisted: string[] = [];

    for (const { identifier, uniforms, textures } of entries) {
      const { vertex, fragment } = library.build(identifier);
      const listed = new Set([...uniforms, ...textures.filter((name) => name !== null)]);

      for (const name of new Set([...declaredUniforms(vertex.source), ...declaredUniforms(fragment.source)])) {
        if (!listed.has(name)) {
          unlisted.push(`${identifier}: ${name}`);
        }
      }
    }

    assert.deepEqual(unlisted, []);
  });

  // Texture units are shared by all programs. A shadow texture has a compare mode that a plain sampler2D rejects, and
  // `brush` binds its tSpecular (unit 7) and tNormal (unit 8) only for a world with a deluxemap, so a program that
  // leaves a shadow texture on one of those makes the next world draw fail with "Mismatch between texture format and
  // sampler type" (found by the browser pass of the skeletal models, a translucent entity turned the world black).
  void test('the skeletal program keeps its shadow samplers on the units the brush program gives its own', () => {
    const unitsOf = (identifier: string): Record<string, number> => {
      const entry = entries.find((candidate) => candidate.identifier === identifier)!;

      return Object.fromEntries(['tShadowMap', 'tPointShadowMap0', 'tPointShadowMap1', 'tPointShadowMap2', 'tShadowBlockerMap']
        .map((name) => [name, entry.textures.indexOf(name)]));
    };

    assert.deepEqual(unitsOf('skeletal'), unitsOf('brush'));
    assert.ok(Object.values(unitsOf('brush')).every((unit) => unit >= 10), 'brush has its shadow samplers behind its own layers');
  });

  // Found by the browser pass: a colored MDL player (the `player` program had its blocker map on unit 7) made every world
  // draw fail for good, about 9,400 errors per 3 seconds, and the world stayed black once the player was gone.
  // The cube samplers are no risk: they use another texture target than brush's sampler2Ds.
  void test('no program but brush keeps a 2D shadow sampler on a unit brush reads as a plain sampler2D without binding it', () => {
    const BRUSH_UNBOUND_UNITS = [7, 8]; // tSpecular and tNormal, bound only for a world with a deluxemap
    const offenders: string[] = [];

    for (const { identifier, textures } of entries) {
      if (identifier === 'brush' || identifier === 'brush-refract') {
        continue;
      }

      for (const name of ['tShadowMap', 'tShadowBlockerMap']) {
        if (BRUSH_UNBOUND_UNITS.includes(textures.indexOf(name))) {
          offenders.push(`${identifier}: ${name} on unit ${textures.indexOf(name)}`);
        }
      }
    }

    assert.deepEqual(offenders, []);
  });

  // WebGL 2 guarantees 16 samplers to a fragment shader (MAX_TEXTURE_IMAGE_UNITS); a program past that links on one GPU
  // and not on another. Brush is at 16 since it reads the planar picture (the `mirrorDistort` key), so a new sampler there has to
  // free one; brush-refract is at 15, the liquid program at 11.
  void test('no program declares more samplers in a stage than WebGL 2 guarantees', () => {
    const counts: string[] = [];

    for (const { identifier } of entries) {
      const { vertex, fragment } = library.build(identifier);

      for (const [stage, source] of [['vertex', vertex.source], ['fragment', fragment.source]]) {
        let count = 0;

        for (const match of source.matchAll(/^\s*uniform\s+(?:(?:lowp|mediump|highp)\s+)?[iu]?sampler\w*\s+\w+(?:\[(\d+)\])?\s*;/gm)) {
          count += match[1] !== undefined ? Number(match[1]) : 1;
        }

        if (count > 16) {
          counts.push(`${identifier} ${stage}: ${count}`);
        }
      }
    }

    assert.deepEqual(counts, []);
  });

  // The probe atlas (a sampler2DArray) and its data (an RGBA32F sampler2D) sit on the same units in every program that
  // reflects, so EnvProbeAtlas.bind can bind them by the program's own locations and never meets another sampler type
  // there; the draw names its probes by index in uProbeList and uProbeFallback.
  void test('every program that reflects has the probe atlas on unit 15, its data on 16 and the probe list', () => {
    const withProbes = entries.filter((entry) => entry.textures.includes('tEnvProbes'));

    assert.deepEqual(withProbes.map((entry) => entry.identifier).sort(), ['alias', 'brush', 'brush-refract', 'mesh', 'player', 'skeletal', 'turbulent']);

    for (const entry of withProbes) {
      assert.equal(entry.textures.indexOf('tEnvProbes'), 15, entry.identifier);
      assert.equal(entry.textures.indexOf('tEnvProbeData'), 16, entry.identifier);
      assert.ok(entry.uniforms.includes('uProbeList[0]'), entry.identifier);
      assert.ok(entry.uniforms.includes('uProbeFallback'), entry.identifier);
    }
  });

  // The opaque pass is reflected by the screen pass after it (ScreenSpaceReflections), which swaps the probe's
  // reflection for the screen's; what is drawn after it, liquids and glass, marches the same pyramid itself (ssr.glsl).
  // An opaque program that marched as well would have its reflection swapped twice, and `brush` would declare more
  // samplers than WebGL 2 guarantees.
  void test('only the programs drawn after the screen pass march what is on screen', () => {
    const marching = entries
      .filter((entry) => !entry.identifier.startsWith('ssr-'))
      .filter((entry) => /\buniform\s+sampler2D\s+tHiZ\b/.test(library.build(entry.identifier).fragment.source))
      .map((entry) => entry.identifier)
      .sort();

    assert.deepEqual(marching, ['brush-refract', 'turbulent']);
  });

  // While screen-space reflections are on, the sky and the opaque pass (the view model, the world, brush entities and
  // models) draw into four buffers (PostProcess.beginSurfaceOutputs), which nothing clears. A program drawn there that
  // leaves an output unwritten leaves an earlier frame's values where it drew: stale reflections under it in the
  // screen pass. One drawn later that writes them would draw into buffers that are off.
  void test('the programs of the sky and the opaque pass, and no other, write the reflection and surface outputs', () => {
    const writers = entries
      .filter((entry) => /\bfragSurface\b/.test(library.build(entry.identifier).fragment.source))
      .map((entry) => entry.identifier)
      .sort();

    assert.deepEqual(writers, ['alias', 'brush', 'mesh', 'player', 'skeletal', 'sky']);

    for (const identifier of writers) {
      const main = library.build(identifier).fragment.source.split(/\bvoid main\s*\(/)[1];

      assert.match(main, /\n {2}writeReflectionOutputs\(/, `${identifier} writes them in main, unconditionally`);
    }
  });

  void test('the liquid program has what its reflection reads, and the face normal as its bitangent', () => {
    const entry = entries.find((candidate) => candidate.identifier === 'turbulent')!;

    for (const uniform of ['uReflection', 'uBloomSpecularScale', 'uEnvProbeStrength']) {
      assert.ok(entry.uniforms.includes(uniform), uniform);
    }

    assert.ok(entry.attributes.some(([name]) => name === 'aBitangent'));
  });

  void test('the lit model programs have the model scale and the glints', () => {
    for (const identifier of ['alias', 'mesh', 'player', 'skeletal']) {
      const entry = entries.find((candidate) => candidate.identifier === identifier)!;

      assert.ok(entry.uniforms.includes('uEnvProbeEntities'), identifier);

      for (const uniform of ['uGlintPosition[0]', 'uGlintRadiance[0]', 'uGlintCount']) {
        assert.ok(entry.uniforms.includes(uniform), `${identifier} ${uniform}`);
      }
    }
  });

  void test('the brush programs list the material keys, the lit programs the static highlight switch, and the measuring program exists', () => {
    for (const identifier of ['brush', 'brush-refract']) {
      const entry = entries.find((candidate) => candidate.identifier === identifier)!;

      assert.ok(entry.uniforms.includes('uProbeLight'), identifier);
      assert.ok(entry.uniforms.includes('uReflectMask'), identifier);
      assert.ok(entry.uniforms.includes('uSpecularFactor'), identifier);
    }

    // without it a program draws its highlight of static light into the probes, where it shows from the wrong place
    for (const identifier of ['alias', 'mesh', 'player', 'skeletal', 'brush', 'brush-refract']) {
      const entry = entries.find((candidate) => candidate.identifier === identifier)!;

      assert.ok(entry.uniforms.includes('uStaticHighlight'), identifier);
    }

    const compose = entries.find((candidate) => candidate.identifier === 'envprobe-compose')!;

    assert.ok(compose.textures.includes('tDepth'));
    assert.ok(compose.uniforms.includes('uPerspective'));

    const measuring = entries.find((candidate) => candidate.identifier === 'envprobe-ambient')!;

    assert.deepEqual(measuring.uniforms, ['uSourceLod']);
    assert.deepEqual(measuring.textures, ['tSource']);
  });
});
