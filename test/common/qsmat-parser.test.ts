import assert from 'node:assert/strict';
import { relative, resolve } from 'node:path';
import { describe, test } from 'node:test';

import { MaterialFlags } from '../../source/engine/client/renderer/models/Materials.ts';
import { QSMatParser } from '../../source/engine/common/model/QSMatParser.ts';
import { importClosure } from '../support/importClosure.ts';

void describe('QSMatParser', () => {
  void test('reads the images, flags and size of an entry', () => {
    const file = QSMatParser.parse(JSON.stringify({
      version: 1,
      materials: {
        window: {
          diffuse: 'textures/window.png',
          normal: 'textures/window_n.png',
          flags: ['MF_TRANSPARENT', 'MF_FULLBRIGHT'],
          width: 64,
          height: 32,
        },
      },
    }), 'test.qsmat.json');

    const window = file.materials.get('window')!;

    assert.equal(file.version, 1);
    assert.deepEqual(window.images, { diffuse: 'textures/window.png', normal: 'textures/window_n.png' });
    assert.equal(window.flags, MaterialFlags.MF_TRANSPARENT | MaterialFlags.MF_FULLBRIGHT);
    assert.deepEqual(window.unknownFlags, []);
    assert.equal(window.width, 64);
    assert.equal(window.height, 32);
  });

  void test('gives an entry without flags or size no flags and a null size', () => {
    const file = QSMatParser.parse('{"version":1,"materials":{"a":{"diffuse":"a.png"}}}', 'test.qsmat.json');
    const entry = file.materials.get('a')!;

    assert.equal(entry.flags, MaterialFlags.MF_NONE);
    assert.equal(entry.width, null);
    assert.equal(entry.height, null);
  });

  void test('ignores an empty image path', () => {
    const file = QSMatParser.parse('{"version":1,"materials":{"a":{"diffuse":"","specular":"s.png"}}}', 'test.qsmat.json');

    assert.deepEqual(file.materials.get('a')!.images, { specular: 's.png' });
  });

  void test('keeps the order of the entries', () => {
    const file = QSMatParser.parse('{"version":1,"materials":{"zeta":{},"alpha":{},"mid":{}}}', 'test.qsmat.json');

    assert.deepEqual(Array.from(file.materials.keys()), ['zeta', 'alpha', 'mid']);
  });

  void test('returns the flag names it does not know and the bits of the ones it does', () => {
    const file = QSMatParser.parse('{"version":1,"materials":{"a":{"flags":["MF_SKY","MF_SHINY","0","toString"]}}}', 'test.qsmat.json');
    const entry = file.materials.get('a')!;

    assert.equal(entry.flags, MaterialFlags.MF_SKY);
    assert.deepEqual(entry.unknownFlags, ['MF_SHINY', '0', 'toString']);
  });

  void test('accepts a file without materials', () => {
    assert.equal(QSMatParser.parse('{"version":1}', 'test.qsmat.json').materials.size, 0);
  });

  void test('names the file when it is not valid JSON', () => {
    assert.throws(() => QSMatParser.parse('{"version":', 'broken.qsmat.json'), {
      name: 'CorruptedResourceError',
      message: /broken\.qsmat\.json/,
    });
  });

  void test('refuses a version it does not know', () => {
    assert.throws(() => QSMatParser.parse('{"version":2,"materials":{}}', 'future.qsmat.json'), {
      name: 'CorruptedResourceError',
      message: /unsupported version 2/,
    });
    assert.throws(() => QSMatParser.parse('{"materials":{}}', 'none.qsmat.json'), { name: 'CorruptedResourceError' });
  });

  void test('refuses JSON that is not an object, and an entry that is not an object', () => {
    assert.throws(() => QSMatParser.parse('null', 'null.qsmat.json'), { name: 'CorruptedResourceError' });
    assert.throws(() => QSMatParser.parse('{"version":1,"materials":{"a":"b"}}', 'entry.qsmat.json'), {
      name: 'CorruptedResourceError',
      message: /material a is not an object/,
    });
  });
});

void describe('QSMatParser imports', () => {
  void test('load nothing beyond the material flags and the error classes, so an app without GL can use it', () => {
    const sourceRoot = resolve(import.meta.dirname, '../../source/engine');
    const closure = Array.from(importClosure(resolve(sourceRoot, 'common/model/QSMatParser.ts')), (path) => relative(sourceRoot, path)).sort();

    assert.deepEqual(closure, [
      'client/renderer/models/Materials.ts',
      'common/Errors.ts',
      'common/model/QSMatParser.ts',
    ]);
  });
});
