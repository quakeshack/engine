import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { QSMatLoader } from '../../source/engine/common/model/QSMatLoader.ts';
import { PBRMaterial } from '../../source/engine/client/renderer/models/Materials.ts';

/**
 * Applies a material entry to a fresh material.
 * @param definition The entry.
 * @returns The material.
 */
function apply(definition: Parameters<typeof QSMatLoader.applySurfaceParameters>[1]): PBRMaterial {
  const material = new PBRMaterial('wall', 64, 64);

  QSMatLoader.applySurfaceParameters(material, definition, null);

  return material;
}

void describe('QSMatLoader.applySurfaceParameters probeLight and specularFactor', () => {
  void test('probeLight stays null without the key, so the cvar stands in', () => {
    assert.equal(apply({}).probeLight, null);
  });

  void test('probeLight stores an explicit 0 as 0, not as missing, so a material can switch the cvar off', () => {
    assert.equal(apply({ probeLight: 0 }).probeLight, 0);
  });

  void test('specularFactor stays null without the key, keeps 0, clamps and skips non-finite', () => {
    assert.equal(apply({}).specularFactor, null);
    assert.equal(apply({ specularFactor: 0 }).specularFactor, 0);
    assert.equal(apply({ specularFactor: 5 }).specularFactor, 1);
    assert.equal(apply({ specularFactor: Number.NaN }).specularFactor, null);
  });

  void test('probeLight is clamped to 0..1 and skipped when it is not a finite number', () => {
    assert.equal(apply({ probeLight: 4 }).probeLight, 1);
    assert.equal(apply({ probeLight: -1 }).probeLight, 0);
    assert.equal(apply({ probeLight: Number.NaN }).probeLight, null);
  });
});

void describe('QSMatLoader.applySurfaceParameters roughness and reflectivity', () => {
  void test('leaves both unset, so the cvars stand in, when the entry has neither', () => {
    const material = apply({});

    assert.equal(material.roughness, null);
    assert.equal(material.reflectivity, null);
  });

  void test('takes values in range as they are, 0 reflectivity included', () => {
    const material = apply({ roughness: 0.2, reflectivity: 0 });

    assert.equal(material.roughness, 0.2);
    assert.equal(material.reflectivity, 0);
  });

  void test('clamps roughness to 0.05..1 and reflectivity to 0..1', () => {
    assert.equal(apply({ roughness: 0 }).roughness, 0.05);
    assert.equal(apply({ roughness: 7 }).roughness, 1);
    assert.equal(apply({ reflectivity: -1 }).reflectivity, 0);
    assert.equal(apply({ reflectivity: 3 }).reflectivity, 1);
  });

  void test('skips values that are not finite numbers', () => {
    const material = apply({ roughness: Number.NaN, reflectivity: Number.POSITIVE_INFINITY });

    assert.equal(material.roughness, null);
    assert.equal(material.reflectivity, null);
  });
});

void describe('QSMatLoader.applySurfaceParameters mirrorDistort', () => {
  void test('opts in only with the key, keeps 0 (a flat mirror) and any distortion above it', () => {
    // 0 is a mirror whose normal map does not shift the picture, not a material without one
    assert.equal(apply({}).mirrorDistort, null);
    assert.equal(apply({ mirrorDistort: 0 }).mirrorDistort, 0);
    assert.equal(apply({ mirrorDistort: 2.5 }).mirrorDistort, 2.5);
  });

  void test('clamps a negative distortion to 0 and skips values that are not finite numbers', () => {
    assert.equal(apply({ mirrorDistort: -1 }).mirrorDistort, 0);
    assert.equal(apply({ mirrorDistort: Number.NaN }).mirrorDistort, null);
  });
});

void describe('QSMatLoader.renameFormerKeys', () => {
  // files written before 2026-12-18 name these keys reflect, environmentLight and lightSpecular
  void test('reads a key under its former name and names it for the warning', () => {
    const formerKeys = new Map<string, string>();
    const material = apply(QSMatLoader.renameFormerKeys({ reflect: 0.1, environmentLight: 1, lightSpecular: 0.5 }, formerKeys));

    assert.equal(material.mirrorDistort, 0.1);
    assert.equal(material.probeLight, 1);
    assert.equal(material.specularFactor, 0.5);
    assert.deepEqual([...formerKeys], [['reflect', 'mirrorDistort'], ['environmentLight', 'probeLight'], ['lightSpecular', 'specularFactor']]);
  });

  void test('the current name wins over the former, and an entry without former names warns of nothing', () => {
    const formerKeys = new Map<string, string>();

    assert.equal(apply(QSMatLoader.renameFormerKeys({ mirrorDistort: 0, reflect: 1 }, formerKeys)).mirrorDistort, 0);
    formerKeys.clear();
    assert.equal(apply(QSMatLoader.renameFormerKeys({ specularFactor: 0.25 }, formerKeys)).mirrorDistort, null);
    assert.equal(formerKeys.size, 0);
  });
});
