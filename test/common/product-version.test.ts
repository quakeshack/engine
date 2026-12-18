import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { productVersion } from '../../source/engine/common/Def.ts';

interface PackageManifest {
  readonly version: string;
}

void describe('productVersion', () => {
  void test('matches the version in package.json, so a bump cannot miss one of them', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as PackageManifest;

    assert.equal(productVersion, manifest.version);
  });
});
