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

void describe('QSMatLoader.applySurfaceParameters environmentLight and lightSpecular', () => {
  void test('environmentLight stays null without the key, so the cvar stands in', () => {
    assert.equal(apply({}).environmentLight, null);
  });

  void test('environmentLight stores an explicit 0 as 0, not as missing, so a material can switch the cvar off', () => {
    assert.equal(apply({ environmentLight: 0 }).environmentLight, 0);
  });

  void test('lightSpecular stays null without the key, keeps 0, clamps and skips non-finite', () => {
    assert.equal(apply({}).lightSpecular, null);
    assert.equal(apply({ lightSpecular: 0 }).lightSpecular, 0);
    assert.equal(apply({ lightSpecular: 5 }).lightSpecular, 1);
    assert.equal(apply({ lightSpecular: Number.NaN }).lightSpecular, null);
  });

  void test('environmentLight is clamped to 0..1 and skipped when it is not a finite number', () => {
    assert.equal(apply({ environmentLight: 4 }).environmentLight, 1);
    assert.equal(apply({ environmentLight: -1 }).environmentLight, 0);
    assert.equal(apply({ environmentLight: Number.NaN }).environmentLight, null);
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

void describe('QSMatLoader.applySurfaceParameters reflect', () => {
  void test('opts in only with the key, keeps 0 (a flat mirror) and any distortion above it', () => {
    // 0 is a mirror whose normal map does not shift the picture, not a material without one
    assert.equal(apply({}).reflect, null);
    assert.equal(apply({ reflect: 0 }).reflect, 0);
    assert.equal(apply({ reflect: 2.5 }).reflect, 2.5);
  });

  void test('clamps a negative distortion to 0 and skips values that are not finite numbers', () => {
    assert.equal(apply({ reflect: -1 }).reflect, 0);
    assert.equal(apply({ reflect: Number.NaN }).reflect, null);
  });
});
