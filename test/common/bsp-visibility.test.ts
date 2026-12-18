import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { BrushModel, Visibility } from '../../source/engine/common/model/BSP.ts';
import Vector from '../../source/shared/Vector.ts';
import { createTreeModel, setBspTree } from '../support/bspTree.ts';
import { content } from '../../source/shared/Defs.ts';

void describe('Visibility.mergeFrom', () => {
  /**
   * Builds a minimal real BrushModel instance for Visibility construction.
   * `Visibility.fromBrushModel` asserts its `model` argument is an actual BrushModel, so a
   * duck-typed plain object won't do here.
   * @returns model fixture.
   */
  function buildFixtureModel(): BrushModel {
    const model = new BrushModel('test-model');
    model.numclusters = 8;
    model.visdata = new Uint8Array(0);
    setBspTree(model, [], [{ cluster: 0 }, { cluster: 1 }, { cluster: 2 }]);

    return model;
  }

  void test('unions revealed clusters from another Visibility instance', () => {
    const model = buildFixtureModel();

    const visA = Visibility.fromBrushModel(model, 0, new Uint8Array([0x02])); // reveals cluster 1
    const visB = Visibility.fromBrushModel(model, 0, new Uint8Array([0x04])); // reveals cluster 2

    const merged = new Visibility(model);
    merged.mergeFrom(visA);
    merged.mergeFrom(visB);

    assert.equal(merged.isRevealed(0), false);
    assert.equal(merged.isRevealed(1), true);
    assert.equal(merged.isRevealed(2), true);
    assert.deepEqual(
      [merged.areRevealed([0]), merged.areRevealed([1]), merged.areRevealed([2])],
      [false, true, true],
    );
  });

  void test('propagates unconditional reveal from the merged-in instance', () => {
    const model = buildFixtureModel();

    const hidden = new Visibility(model);
    const revealed = new Visibility(model).revealAll();

    hidden.mergeFrom(revealed);

    assert.equal(hidden.areRevealed([0]), true);
    assert.equal(hidden.areRevealed([999]), true); // unconditional reveal ignores leaf validity
  });
});

void describe('BrushModel.getPhsByLeafs', () => {
  /**
   * Builds a minimal BrushModel with hand-crafted PHS rows for two clusters.
   * Leaf index 0 is reserved (matches the real "outside/solid" leaf convention that
   * getPhsByLeaf special-cases), so occupied leafs start at index 1.
   * @returns model fixture.
   */
  function buildFixtureModel(): BrushModel {
    const model = new BrushModel('test-model');
    model.numclusters = 8;
    model.visdata = new Uint8Array(0);
    // cluster 0's PHS row reveals cluster 1 (0x02); cluster 1's PHS row reveals cluster 2 (0x04).
    model.phsdata = new Uint8Array([0x02, 0x04]);
    model.clusterPhsOffsets = [0, 1];
    setBspTree(model, [], [
      { cluster: -1 }, // index 0: reserved outside/solid leaf, never contributes
      { cluster: 0 },  // index 1: entity-occupied leaf A
      { cluster: 1 },  // index 2: entity-occupied leaf B
      { cluster: 2 },  // index 3: a client leaf only reachable through leaf B's row
    ]);

    return model;
  }

  void test('merges PHS across every leaf an entity occupies, reaching beyond any single leaf\'s own row', () => {
    const model = buildFixtureModel();

    const merged = model.getPhsByLeafs([1, 2]);

    assert.equal(merged.isRevealed(1), false); // leaf A's own cluster never appears in either row
    assert.equal(merged.isRevealed(2), true); // reached via leaf A's row (cluster 0 -> cluster 1)
    assert.equal(merged.isRevealed(3), true); // reached via leaf B's row (cluster 1 -> cluster 2), missed if only leaf A were sampled
  });

  void test('ignores unknown leaf indices without throwing', () => {
    const model = buildFixtureModel();

    const merged = model.getPhsByLeafs([1, 99]);

    assert.equal(merged.isRevealed(2), true);
  });

  void test('returns a fully hidden result for an entity with no linked leafs', () => {
    const model = buildFixtureModel();

    const merged = model.getPhsByLeafs([]);

    assert.equal(merged.areRevealed([1, 2, 3]), false);
  });
});

void describe('BrushModel.getFatPhsByPoint', () => {
  void test('recovers PHS across a plane split when the point sits inside solid content near a wall', () => {
    const model = new BrushModel('test-model');
    model.numclusters = 8;
    model.visdata = new Uint8Array(0);
    model.clusterPhsOffsets = [0];
    model.phsdata = new Uint8Array([0x02]); // cluster 0's row reveals cluster 1

    // leaf 0 is the one the test asks about (cluster 1), leaf 1 is solid and must never contribute, leaf 2 is the room beside the wall
    model.planes = [{ normal: new Vector(1, 0, 0), dist: 0, type: 0, signbits: 0 }];
    setBspTree(model, [{ planeNum: 0, children: [~1, ~2] }], [{ cluster: 1 }, { cluster: -1, contents: -2 }, { cluster: 0, contents: -1 }]);

    // 2 units past the plane, on the solid side: a strict single-path descent lands in the
    // solid leaf and yields nothing. Within the 8-unit fat-point fudge, both sides are merged,
    // and the open-air leaf's PHS row is picked up.
    const merged = model.getFatPhsByPoint(new Vector(2, 0, 0));

    assert.equal(merged.isRevealed(0), true);
  });

  void test('does not merge anything beyond the 8-unit fudge, matching a single strict leaf', () => {
    const model = new BrushModel('test-model');
    model.numclusters = 8;
    model.visdata = new Uint8Array(0);
    model.clusterPhsOffsets = [0];
    model.phsdata = new Uint8Array([0x02]); // cluster 0's row reveals cluster 1

    // leaf 0 is the one the test asks about (cluster 1), leaf 1 is solid and must never contribute, leaf 2 is the room beside the wall
    model.planes = [{ normal: new Vector(1, 0, 0), dist: 0, type: 0, signbits: 0 }];
    setBspTree(model, [{ planeNum: 0, children: [~1, ~2] }], [{ cluster: 1 }, { cluster: -1, contents: -2 }, { cluster: 0, contents: -1 }]);

    // 20 units past the plane, well outside the fudge: only the solid leaf is visited, which
    // never contributes, so the result stays fully hidden.
    const merged = model.getFatPhsByPoint(new Vector(20, 0, 0));

    assert.equal(merged.isRevealed(0), false);
  });
});

void describe('BrushModel.collectLeafsOfBox', () => {
  /**
   * Builds a map split at x = 0 (behind it one open leaf) and, in front, at y = 0: open in front, solid behind.
   * @returns The model: leaf 0 solid, 1 the open leaf at x < 0, 2 the one at x > 0, y > 0.
   */
  function createSplitMap(): BrushModel {
    return createTreeModel(
      [{ normal: [1, 0, 0], dist: 0, type: 0 }, { normal: [0, 1, 0], dist: 0, type: 1 }],
      [{ planeNum: 0, children: [1, ~1] }, { planeNum: 1, children: [~2, ~0] }],
      [{ contents: content.CONTENT_SOLID }, { contents: content.CONTENT_EMPTY }, { contents: content.CONTENT_EMPTY }],
    );
  }

  /**
   * The leafs a box reaches into.
   * @returns Their indices, in the order of the walk.
   */
  function leafsOf(model: BrushModel, mins: number[], maxs: number[]): number[] {
    const leafs: number[] = [];

    model.collectLeafsOfBox(new Vector(...mins), new Vector(...maxs), leafs);

    return leafs;
  }

  void test('goes down both sides of a plane the box lies across, and down one side of a plane it is on one side of', () => {
    const model = createSplitMap();

    assert.deepEqual(leafsOf(model, [-8, 8, 0], [8, 16, 0]), [2, 1]);
    assert.deepEqual(leafsOf(model, [8, 8, 0], [16, 16, 0]), [2]);
  });

  // Found on the GPU: the client renders a scoped view of the map (createScopedView), which a private method rejects
  // ("Receiver must be an instance of class").
  void test('walks a scoped view of the map as well', () => {
    assert.deepEqual(leafsOf(createSplitMap().createScopedView(), [-8, 8, 0], [8, 16, 0]), [2, 1]);
  });

  void test('leaves the solid leafs out', () => {
    // a pane against a wall: the wall's side has nothing a mirror could see from
    assert.deepEqual(leafsOf(createSplitMap(), [8, -8, 0], [16, 8, 0]), [2]);
  });
});
