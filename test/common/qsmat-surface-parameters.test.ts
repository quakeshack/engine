import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { QSMatLoader } from '../../source/engine/common/model/QSMatLoader.ts';
import { DEFAULT_REFLECTIVITY, DEFAULT_ROUGHNESS, PBRMaterial } from '../../source/engine/client/renderer/models/Materials.ts';

/**
 *
 */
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

void describe('QSMatLoader.applySurfaceParameters roughness and reflectivity', () => {
  void test('leaves both unset, so the defaults apply, when the entry has neither', () => {
    const material = apply({});

    assert.equal(material.roughness, null);
    assert.equal(material.reflectivity, null);
    assert.ok(DEFAULT_ROUGHNESS > 0.05 && DEFAULT_REFLECTIVITY > 0);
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
