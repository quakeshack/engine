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

void describe('QSMatLoader.applySurfaceParameters environmentLight and reflectionFloor', () => {
  void test('stay null without the keys, so the cvars stand in', () => {
    const material = apply({});

    assert.equal(material.environmentLight, null);
    assert.equal(material.reflectionFloor, null);
  });

  void test('store an explicit 0 as 0, not as missing, so a material can switch a cvar off', () => {
    const material = apply({ environmentLight: 0, reflectionFloor: 0 });

    assert.equal(material.environmentLight, 0);
    assert.equal(material.reflectionFloor, 0);
  });

  void test('lightSpecular stays null without the key, keeps 0, clamps and skips non-finite', () => {
    assert.equal(apply({}).lightSpecular, null);
    assert.equal(apply({ lightSpecular: 0 }).lightSpecular, 0);
    assert.equal(apply({ lightSpecular: 5 }).lightSpecular, 1);
    assert.equal(apply({ lightSpecular: Number.NaN }).lightSpecular, null);
  });

  void test('clamp to 0..1 and skip what is not a finite number', () => {
    assert.equal(apply({ environmentLight: 4 }).environmentLight, 1);
    assert.equal(apply({ reflectionFloor: -1 }).reflectionFloor, 0);
    assert.equal(apply({ environmentLight: Number.NaN }).environmentLight, null);
    assert.equal(apply({ reflectionFloor: Number.NEGATIVE_INFINITY }).reflectionFloor, null);
  });
});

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
