import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Octree, type OctreeItem, type OctreeNode } from '../../source/shared/Octree.ts';
import Vector from '../../source/shared/Vector.ts';

type TestOctreeNode = OctreeNode<TestItem>;

interface TestItem extends OctreeItem<TestItem> {
  /** Item identifier. */
  name: string;
  /** Item origin. */
  origin: Vector;
  /** Minimum bounds when the item has box extents. */
  absmin: Vector | null;
  /** Maximum bounds when the item has box extents. */
  absmax: Vector | null;
  /** Node currently storing the item. */
  octreeNode: TestOctreeNode | null;
}

/**
 * @param name item identifier
 * @param origin item origin
 * @returns point item
 */
function createPointItem(name: string, origin: Vector): TestItem {
  return {
    name,
    origin,
    absmin: null,
    absmax: null,
    octreeNode: null,
  };
}

/**
 * @param name item identifier
 * @param origin item origin
 * @param mins local minimum bounds
 * @param maxs local maximum bounds
 * @returns bounded item
 */
function createBoxItem(name: string, origin: Vector, mins: Vector, maxs: Vector): TestItem {
  return {
    name,
    origin,
    absmin: origin.copy().add(mins),
    absmax: origin.copy().add(maxs),
    octreeNode: null,
  };
}

/**
 * @param tree octree under test
 * @param item item to insert and track
 * @returns node that stored the item
 */
function insertTracked(tree: Octree<TestItem>, item: TestItem): TestOctreeNode {
  const node = tree.insert(item);
  assert.notEqual(node, null);
  item.octreeNode = node;
  return node!;
}

/**
 * @param node node whose children must exist
 * @returns node children
 */
function requireChildren(node: OctreeNode<TestItem>): TestOctreeNode[] {
  assert.notEqual(node.children, null);
  return node.children!;
}

void describe('Octree', () => {
  void test('splits into children once capacity is exceeded', () => {
    const tree = new Octree<TestItem>(new Vector(0, 0, 0), 16, 1, 1);
    const first = createPointItem('first', new Vector(-4, -4, -4));
    const second = createPointItem('second', new Vector(4, 4, 4));

    insertTracked(tree, first);
    insertTracked(tree, second);

    const children = requireChildren(tree.root);

    assert.equal(children.length, 8);
    assert.equal(tree.root.items.length, 0);
    assert.equal(tree.root.totalCount, 2);
    assert.notEqual(first.octreeNode, tree.root);
    assert.notEqual(second.octreeNode, tree.root);
    assert.deepEqual(
      tree.getItemsInAABB(new Vector(-16, -16, -16), new Vector(16, 16, 16)).map((item) => item.name).sort(),
      ['first', 'second'],
    );
  });

  void test('keeps a box bigger than a child in the parent after a split', () => {
    const tree = new Octree<TestItem>(new Vector(0, 0, 0), 16, 1, 1);
    const anchor = createPointItem('anchor', new Vector(10, 10, 10));
    const oversized = createBoxItem('oversized', new Vector(4, 4, 4), new Vector(-9, -2, -2), new Vector(9, 2, 2));

    insertTracked(tree, anchor);
    insertTracked(tree, oversized);

    requireChildren(tree.root);

    assert.deepEqual(tree.root.items, [oversized]);
    assert.equal(oversized.octreeNode, tree.root);
    assert.notEqual(anchor.octreeNode, tree.root);
  });

  void test('files a crowd standing across the middle into small nodes, not into the root', () => {
    const tree = new Octree<TestItem>(new Vector(0, 0, 0), 1024, 4, 32);

    // 8 by 8 monster-sized boxes, every one of them across the plane z = 0 and a row of them across x = 0 or y = 0
    for (let index = 0; index < 64; index++) {
      const origin = new Vector((index % 8 - 4) * 40, (Math.floor(index / 8) - 4) * 40, 0);
      insertTracked(tree, createBoxItem(`${index}`, origin, new Vector(-16, -16, -24), new Vector(16, 16, 32)));
    }

    assert.equal(tree.root.totalCount, 64);
    assert.equal(tree.root.items.length, 0);

    // a box that sticks out of its node is found from the far side of the border too
    const found = tree.getItemsInAABB(new Vector(-10, -10, -20), new Vector(-8, -8, -18)).map((item) => item.name);
    assert.deepEqual(found, ['36']);
  });

  void test('refuses an item that is not fully inside the tree', () => {
    const tree = new Octree<TestItem>(new Vector(0, 0, 0), 16, 1, 1);

    assert.equal(tree.insert(createBoxItem('outside', new Vector(15, 0, 0), new Vector(-2, -2, -2), new Vector(2, 2, 2))), null);
    assert.equal(tree.insert(createPointItem('outside', new Vector(0, 0, 17))), null);
    assert.equal(tree.root.totalCount, 0);
  });

  void test('appends to the array it is given', () => {
    const tree = new Octree<TestItem>(new Vector(0, 0, 0), 16, 1, 1);
    const first = createPointItem('first', new Vector(-4, -4, -4));
    const second = createPointItem('second', new Vector(4, 4, 4));
    insertTracked(tree, second);

    const items = [first];

    assert.equal(tree.getItemsInAABB(new Vector(0, 0, 0), new Vector(8, 8, 8), items), items);
    assert.deepEqual(items, [first, second]);
  });

  void test('finds what a full scan finds while items of every size move, come and go', () => {
    const tree = new Octree<TestItem>(new Vector(0, 0, 0), 512, 4, 16);
    const inside: TestItem[] = [];
    let seed = 1;

    // a fixed sequence, so a failure repeats
    const random = (min: number, max: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.fround(min + (max - min) * (seed / 2147483648));
    };
    const randomVector = (reach: number): Vector => new Vector(random(-reach, reach), random(-reach, reach), random(-reach, reach));

    for (let step = 0; step < 3000; step++) {
      // grows to some 150 items, then empties again, so nodes split, merge and start over
      const leaving = step % 1000 > 500 ? 0.75 : 0.35;

      if (inside.length > 0 && random(0, 1) < leaving) {
        const [item] = inside.splice(Math.floor(random(0, inside.length)), 1);
        assert.equal(tree.remove(item), true);
      } else {
        const origin = randomVector(step % 2 === 0 ? 60 : 400);
        const half = random(1, step % 10 === 0 ? 100 : 20);
        const item = step % 3 === 0
          ? createPointItem(`${step}`, origin)
          : createBoxItem(`${step}`, origin, new Vector(-half, -half, -half), new Vector(half, half, half * 0.5));
        insertTracked(tree, item);
        inside.push(item);
      }

      assert.equal(tree.root.totalCount, inside.length);

      const center = randomVector(200);
      const reach = random(1, 80);
      const mins = new Vector(center[0] - reach, center[1] - reach, center[2] - reach);
      const maxs = new Vector(center[0] + reach, center[1] + reach, center[2] + reach);

      assert.deepEqual(
        tree.getItemsInAABB(mins, maxs).map((item) => item.name).sort(),
        inside.filter((item) => (item.absmin ?? item.origin).lte(maxs) && (item.absmax ?? item.origin).gte(mins)).map((item) => item.name).sort(),
      );

      assert.deepEqual(
        [...tree.root.iterateInSphere(center, reach)].map(([, item]) => item.name).sort(),
        inside.filter((item) => item.origin.copy().subtract(center).len() <= reach).map((item) => item.name).sort(),
      );
    }
  });

  void test('merges children back into the parent when removals drop below capacity', () => {
    const tree = new Octree<TestItem>(new Vector(0, 0, 0), 16, 1, 1);
    const first = createPointItem('first', new Vector(-4, -4, -4));
    const second = createPointItem('second', new Vector(4, 4, 4));

    insertTracked(tree, first);
    insertTracked(tree, second);

    assert.equal(tree.remove(second), true);

    assert.equal(tree.root.children, null);
    assert.equal(tree.root.totalCount, 1);
    assert.deepEqual(tree.root.items.map((item) => item.name), ['first']);
    assert.equal(first.octreeNode, tree.root);
    assert.equal(second.octreeNode, null);
  });
});
