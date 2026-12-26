import { describe, it } from 'node:test';

import tsparser from '@typescript-eslint/parser';
import { RuleTester } from 'eslint';

import plugin from '../../eslint.rules.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: { parser: tsparser, ecmaVersion: 'latest', sourceType: 'module' },
});

ruleTester.run('iterate-prefix', plugin.rules['iterate-prefix'], {
  valid: [
    'function* iterateFaces() { yield 1; }',
    'class A { *iterateFaces() { yield 1; } }',
    'class A { static *IterateMatching() { yield 1; } }',
    'class A { *#iterateNodes() { yield 1; } }',
    'class A { *_iterateItems() { yield 1; } }',
    'async function* iterateFrames() { yield 1; }',
    'const iterateItems = function* () { yield 1; };',
    'const o = { *iterateEntities() { yield 1; } };',
    // the iterator protocol's own names and computed keys
    'class A { *values() { yield 1; } *keys() { yield 1; } *entries() { yield 1; } }',
    'class A { *[Symbol.iterator]() { yield 1; } }',
    // an array, or an Iterable an array satisfies, is not a lazy walk
    'function getFaces(): Face[] { return []; }',
    'interface World { leafsInBox(): Iterable<number>; }',
    'class A { get faces(): IterableIterator<number> { return [].values(); } }',
    'class A { iterateAll(): IterableIterator<number> { return this.map.values(); } }',
    'interface Server { iterateSpawnedClients(): Generator<Client, void, void>; }',
    // the bare word, while "iterated" is another word (see invalid)
    'function* iterate() { yield 1; }',
  ],

  invalid: [
    {
      code: 'function* facesIter() { yield 1; }',
      errors: [{ messageId: 'prefix', data: { name: 'facesIter' } }],
    },
    {
      code: 'class A { *getEntities() { yield 1; } }',
      errors: [{ messageId: 'prefix', data: { name: 'getEntities' } }],
    },
    {
      code: 'class A { static *Filter() { yield 1; } }',
      errors: [{ messageId: 'prefix', data: { name: 'Filter' } }],
    },
    {
      code: 'class A { *#findNearestNodes() { yield 1; } }',
      errors: [{ messageId: 'prefix', data: { name: 'findNearestNodes' } }],
    },
    {
      code: 'async function* replay() { yield 1; }',
      errors: [{ messageId: 'prefix', data: { name: 'replay' } }],
    },
    {
      code: 'const walk = function* () { yield 1; };',
      errors: [{ messageId: 'prefix', data: { name: 'walk' } }],
    },
    {
      code: 'x.filter = function* Filter() { yield 1; };',
      errors: [{ messageId: 'prefix', data: { name: 'Filter' } }],
    },
    {
      code: 'const o = { *getVisibleEntities() { yield 1; } };',
      errors: [{ messageId: 'prefix', data: { name: 'getVisibleEntities' } }],
    },
    {
      // not a generator, but it hands back the registry's own iterator
      code: 'class A { getAll(): IterableIterator<number> { return this.map.values(); } }',
      errors: [{ messageId: 'prefix', data: { name: 'getAll' } }],
    },
    {
      code: 'const getFaces = (): Generator<Face> => source();',
      errors: [{ messageId: 'prefix', data: { name: 'getFaces' } }],
    },
    {
      code: 'interface Adapter { getCandidateTriangleIndices(): IterableIterator<number>; }',
      errors: [{ messageId: 'prefix', data: { name: 'getCandidateTriangleIndices' } }],
    },
    {
      code: 'abstract class A { abstract walk(): Generator<number>; }',
      errors: [{ messageId: 'prefix', data: { name: 'walk' } }],
    },
    {
      code: 'function* iterated() { yield 1; }',
      errors: [{ messageId: 'prefix', data: { name: 'iterated' } }],
    },
  ],
});
