import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Vector from '../../source/shared/Vector.ts';
import { GlintSelection, GlintSources, MAX_GLINTS, MIN_EMISSION, type GlintFace, type GlintLight, type GlintSource, type GlintWorld } from '../../source/engine/client/renderer/lighting/GlintSources.ts';
import { assertNear } from '../support/assertions.ts';

/**
 * @param overrides Members to replace.
 * @returns A world where every point is in leaf 1, everything sees everything and no line is blocked.
 */
function createWorld(overrides: Partial<GlintWorld> = {}): GlintWorld {
  return {
    leafOfPoint: () => 1,
    isRevealed: () => true,
    traceFraction: () => 1,
    ...overrides,
  };
}

const MATERIAL = {};

/**
 * @param overrides Members to replace.
 * @returns A lamp face of 64 × 64 units.
 */
function createFace(overrides: Partial<GlintFace> = {}): GlintFace {
  return {
    key: MATERIAL,
    name: 'LAMP',
    center: new Vector(0, 0, 0),
    normal: new Vector(0, 0, 1),
    area: 64 * 64,
    emission: [0.5, 0.5, 0.5],
    coverage: 1,
    ...overrides,
  };
}

/**
 * @param overrides Members to replace.
 * @returns A source of radius 8 facing up.
 */
function createSource(overrides: Partial<GlintSource> = {}): GlintSource {
  return {
    kind: 'face',
    name: 'lamp',
    center: new Vector(0, 0, 0),
    radius: 8,
    normal: new Vector(0, 0, 1),
    leaf: 1,
    emission: [0.5, 0.5, 0.5],
    coverage: 1,
    style: 0,
    factor: 1,
    ...overrides,
  };
}

/**
 * @param overrides Members to replace.
 * @returns A light entity.
 */
function createLight(overrides: Partial<GlintLight> = {}): GlintLight {
  return { origin: new Vector(0, 0, 20), value: 300, style: 0, surface: null, ...overrides };
}

/** @returns Lightstyle values with every style at normal brightness (12, 'm'). */
function normalStyles(): Uint8Array {
  return new Uint8Array(64).fill(12);
}

void describe('GlintSources.LightsFromEntities', () => {
  void test('reads light and light_* classes and nothing that only starts like one', () => {
    const lights = GlintSources.LightsFromEntities([
      { classname: 'light', origin: '1 2 3' },
      { classname: 'light_fluoro', origin: '4 5 6' },
      { classname: 'lightning', origin: '7 8 9' },
      { classname: 'info_null', origin: '0 0 0' },
      { classname: 'light', origin: 'nonsense' },
      { classname: 'light' },
    ]);

    assert.equal(lights.length, 2);
    assert.deepEqual([...lights[1].origin], [4, 5, 6]);
  });

  void test('defaults, `_light` with four numbers, out of range styles and lower-cased surfaces', () => {
    const [plain, colored, bad, surface] = GlintSources.LightsFromEntities([
      { classname: 'light', origin: '0 0 0' },
      { classname: 'light', origin: '0 0 0', _light: '255 200 100 150' },
      { classname: 'light', origin: '0 0 0', light: 'abc', style: '64' },
      { classname: 'light', origin: '0 0 0', style: '12', _surface: 'LAMP01' },
    ]);

    assert.deepEqual([plain.value, plain.style, plain.surface], [300, 0, null]);
    assert.equal(colored.value, 150);
    assert.deepEqual([bad.value, bad.style], [300, 0]);
    assert.deepEqual([surface.style, surface.surface], [12, 'lamp01']);
  });
});

void describe('GlintSources.MergeFaces', () => {
  void test('two neighboring coplanar faces of one material are one source with the summed area', () => {
    const [source, ...rest] = GlintSources.MergeFaces([
      createFace({ center: new Vector(0, 0, 0) }),
      createFace({ center: new Vector(32, 0, 0) }),
    ], createWorld());

    assert.equal(rest.length, 0);
    assertNear(source.radius, Math.sqrt(2 * 64 * 64 / Math.PI), 1e-4);
    assertNear(source.center[0], 16, 1e-4);
    assert.equal(source.style, 0);
    assert.equal(source.factor, 1);
  });

  void test('different materials, opposite facing and distant faces stay apart', () => {
    const sources = GlintSources.MergeFaces([
      createFace(),
      createFace({ key: {} }),
      createFace({ normal: new Vector(0, 0, -1) }),
      createFace({ center: new Vector(200, 0, 0) }),
    ], createWorld());

    assert.equal(sources.length, 4);
  });

  void test('a lamp where a tenth of the texels glow is a small sphere at the glowing texels\' emission, not a big dim one', () => {
    // the meter reports emission per glowing texel (ten times the texture's average of 0.1) and coverage 0.1
    const [source] = GlintSources.MergeFaces([createFace({ emission: [1, 1, 1], coverage: 0.1 })], createWorld());

    assertNear(source.radius, Math.sqrt(0.1 * 64 * 64 / Math.PI), 1e-4);
    assertNear(source.emission[0], 1);
    assertNear(source.coverage, 0.1);
  });

  void test('faces of one material merge by their glowing areas, so the power is the sum of theirs', () => {
    const faces = [
      createFace({ area: 64 * 64, emission: [1, 0, 0], coverage: 0.25 }),
      createFace({ area: 32 * 32, center: new Vector(16, 0, 0), emission: [0.5, 0, 0], coverage: 0.25 }),
    ];
    const [source, ...rest] = GlintSources.MergeFaces(faces, createWorld());
    const glowingAreas = faces.map((face) => face.area * face.coverage);
    const power = glowingAreas[0] * 1 + glowingAreas[1] * 0.5;

    assert.equal(rest.length, 0);
    assertNear(Math.PI * source.radius * source.radius, glowingAreas[0] + glowingAreas[1], 1e-3);
    assertNear(Math.PI * source.radius * source.radius * source.emission[0], power, 1e-3);
    assertNear(source.coverage, 0.25);
  });

  void test('a face of which nothing glows is dropped', () => {
    const sources = GlintSources.MergeFaces([createFace({ coverage: 0 })], createWorld());

    assert.equal(sources.length, 0);
  });

  void test('a dim face is dropped', () => {
    const sources = GlintSources.MergeFaces([createFace({ emission: [MIN_EMISSION / 2, 0, 0] })], createWorld());

    assert.equal(sources.length, 0);
  });

  void test('a chain of faces stops growing at the largest radius', () => {
    // r = 64 is an area of π × 64² ≈ 12868: three 64 × 64 faces (12288) fit, the fourth does not
    const faces = [0, 1, 2, 3].map((index) => createFace({ center: new Vector(index * 40, 0, 0) }));
    const sources = GlintSources.MergeFaces(faces, createWorld());

    assert.equal(sources.length, 2);
    assert.ok(sources.every((source) => source.radius <= 64));
  });

  void test('a source has the leaf in front of its face', () => {
    const leaves: number[] = [];
    const world = createWorld({ leafOfPoint: (point) => { leaves.push(point[2]); return 7; } });
    const [source] = GlintSources.MergeFaces([createFace()], world);

    assert.equal(source.leaf, 7);
    assertNear(leaves[0], 2, 1e-4);
  });
});

void describe('GlintSources.LinkLights', () => {
  void test('a `_surface` light of the matching texture wins over a nearer plain light', () => {
    const source = createSource({ name: 'LAMP' });
    const [linked] = GlintSources.LinkLights([source], [
      createLight({ origin: new Vector(0, 0, 10), style: 3 }),
      createLight({ origin: new Vector(500, 0, 0), style: 5, surface: 'lamp' }),
    ], createWorld());

    assert.equal(linked.style, 5);
  });

  void test('the nearest light within 96 units with a clear line links, one behind a wall or too far does not', () => {
    const source = createSource();
    const blocked = createWorld({ traceFraction: (_start, end) => (end[0] === 50 ? 0.5 : 1) });
    const [near] = GlintSources.LinkLights([source], [createLight({ origin: new Vector(60, 0, 0), style: 2 }), createLight({ origin: new Vector(20, 0, 0), style: 4 })], createWorld());
    const [behindWall] = GlintSources.LinkLights([source], [createLight({ origin: new Vector(50, 0, 0), style: 2 })], blocked);
    const [far] = GlintSources.LinkLights([source], [createLight({ origin: new Vector(200, 0, 0), style: 2 })], createWorld());

    assert.equal(near.style, 4);
    assert.equal(behindWall.style, 0);
    assert.equal(far.style, 0);
  });

  void test('the factor follows the light value, clamped, and the input is not changed', () => {
    const source = createSource();
    const [dim] = GlintSources.LinkLights([source], [createLight({ value: 30 })], createWorld());
    const [bright] = GlintSources.LinkLights([source], [createLight({ value: 3000 })], createWorld());
    const [torch] = GlintSources.LinkLights([source], [createLight({ value: 200 })], createWorld());

    assert.equal(dim.factor, 0.25);
    assert.equal(bright.factor, 4);
    assertNear(torch.factor, 200 / 300);
    assert.equal(source.factor, 1);
    assert.equal(source.style, 0);
  });
});

void describe('GlintSources.ForProbes', () => {
  const probe = { origin: new Vector(0, 0, 100), leaf: 1 };

  void test('a source in a leaf the probe does not reveal, or behind a wall, is not listed', () => {
    const sources = [createSource({ leaf: 1 }), createSource({ leaf: 2 }), createSource({ leaf: 1, center: new Vector(500, 0, 0) })];
    const world = createWorld({
      isRevealed: (_from, leaf) => leaf === 1,
      traceFraction: (_start, end) => (end[0] > 400 ? 0.3 : 1),
    });

    assert.deepEqual([...GlintSources.ForProbes(sources, [probe], world)[0]], [0]);
  });

  void test('at most 32 are kept, the strongest, and the list is sorted by source index', () => {
    // source i is 4 + i units wide; the bigger the radius the better it ranks
    const sources = Array.from({ length: 40 }, (_unused, index) => createSource({ radius: 4 + index }));
    const [list] = GlintSources.ForProbes(sources, [probe], createWorld());

    assert.equal(list.length, 32);
    assert.deepEqual([...list], Array.from({ length: 32 }, (_unused, index) => index + 8));
  });

  void test('a probe that sees nothing gets an empty list', () => {
    const [list] = GlintSources.ForProbes([createSource()], [probe], createWorld({ isRevealed: () => false }));

    assert.equal(list.length, 0);
  });
});

void describe('GlintSources.Select', () => {
  const point = new Vector(0, 0, 100);

  void test('picks the eight strongest of twelve', () => {
    const sources = Array.from({ length: 12 }, (_unused, index) => createSource({ radius: 4 + index }));
    const list = Int32Array.from(sources.keys());
    const out = new GlintSelection();
    const count = GlintSources.Select(sources, [list], point, normalStyles(), out);

    assert.equal(count, MAX_GLINTS);

    const radii = Array.from({ length: count }, (_unused, slot) => out.positions[slot * 4 + 3]);

    assert.deepEqual(radii, [15, 14, 13, 12, 11, 10, 9, 8]);
  });

  void test('a source in both lists counts once', () => {
    const sources = [createSource()];
    const count = GlintSources.Select(sources, [Int32Array.of(0), Int32Array.of(0), null], point, normalStyles(), new GlintSelection());

    assert.equal(count, 1);
  });

  void test('a face the point is behind is skipped, a model glows to all sides', () => {
    const below = new Vector(0, 0, -100);
    const sources = [createSource(), createSource({ kind: 'model', normal: null })];
    const out = new GlintSelection();

    assert.equal(GlintSources.Select(sources, [Int32Array.of(0, 1)], below, normalStyles(), out), 1);
  });

  void test('a switched off style is skipped and a brighter one scales the radiance', () => {
    const styles = normalStyles();
    const sources = [createSource({ style: 1 }), createSource({ style: 2, center: new Vector(1000, 0, 0) })];
    const out = new GlintSelection();

    styles[1] = 0;
    styles[2] = 24;
    assert.equal(GlintSources.Select(sources, [Int32Array.of(0, 1)], new Vector(1000, 0, 100), styles, out), 1);
    // emission 0.5 at twice the normal brightness, facing straight on
    assertNear(out.radiance[0], 1, 1e-4);
  });

  void test('a nearer source scores higher', () => {
    const sources = [createSource({ center: new Vector(300, 0, 0) }), createSource({ center: new Vector(0, 0, 0) })];
    const out = new GlintSelection();

    GlintSources.Select(sources, [Int32Array.of(0, 1)], point, normalStyles(), out);
    assert.equal(out.positions[0], 0);
  });

  void test('a smaller set on the same output reports its own count', () => {
    const sources = Array.from({ length: 5 }, () => createSource());
    const out = new GlintSelection();

    assert.equal(GlintSources.Select(sources, [Int32Array.from(sources.keys())], point, normalStyles(), out), 5);
    assert.equal(GlintSources.Select(sources, [Int32Array.of(0, 1)], point, normalStyles(), out), 2);
  });
});
