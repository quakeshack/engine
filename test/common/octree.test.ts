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
 * @param name item identifier
 * @param center center of the box
 * @param half half the size of the box
 * @returns bounded item whose origin is the map's, as a brush entity's is, wherever its box lies
 */
function createBrushItem(name: string, center: Vector, half: Vector): TestItem {
  return {
    name,
    origin: new Vector(0, 0, 0),
    absmin: center.copy().subtract(half),
    absmax: center.copy().add(half),
    octreeNode: null,
  };
}

/**
 * @param item item to measure
 * @param point point to measure from
 * @returns distance of the item's box from the point, of its origin when it has no box
 */
function distanceFrom(item: TestItem, point: Vector): number {
  const mins = item.absmin ?? item.origin;
  const maxs = item.absmax ?? item.origin;

  return Math.hypot(
    Math.max(0, mins[0] - point[0], point[0] - maxs[0]),
    Math.max(0, mins[1] - point[1], point[1] - maxs[1]),
    Math.max(0, mins[2] - point[2], point[2] - maxs[2]),
  );
}

/**
 * Compares the box query and the sphere query around a point with a scan of every item.
 * @param tree octree under test
 * @param inside every item in the tree
 * @param center center of both queries
 * @param reach half the size of the box, radius of the sphere
 */
function assertQueriesMatchFullScan(tree: Octree<TestItem>, inside: TestItem[], center: Vector, reach: number): void {
  const mins = new Vector(center[0] - reach, center[1] - reach, center[2] - reach);
  const maxs = new Vector(center[0] + reach, center[1] + reach, center[2] + reach);

  assert.deepEqual(
    tree.getItemsInAABB(mins, maxs).map((item) => item.name).sort(),
    inside.filter((item) => (item.absmin ?? item.origin).lte(maxs) && (item.absmax ?? item.origin).gte(mins)).map((item) => item.name).sort(),
  );

  const inSphere = [...tree.root.iterateInSphere(center, reach)];

  assert.deepEqual(
    inSphere.map(([, item]) => item.name).sort(),
    inside.filter((item) => distanceFrom(item, center) <= reach).map((item) => item.name).sort(),
  );

  for (const [distance, item] of inSphere) {
    assert.ok(Math.abs(distance - distanceFrom(item, center)) < 1e-9, `distance of ${item.name}`);
  }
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

      assertQueriesMatchFullScan(tree, inside, randomVector(200), random(1, 80));
    }
  });

  void test('finds a box by where it is, not by an origin far outside it', () => {
    const tree = new Octree<TestItem>(new Vector(0, 0, 0), 512, 1, 16);
    const door = createBrushItem('door', new Vector(300, 300, 40), new Vector(32, 4, 40));
    const monster = createBoxItem('monster', new Vector(-300, -300, 0), new Vector(-16, -16, -24), new Vector(16, 16, 32));
    const waypoint = createPointItem('waypoint', new Vector(20, 0, 0));

    insertTracked(tree, door);
    insertTracked(tree, monster);
    insertTracked(tree, waypoint);

    const names = (found: Iterable<[number, TestItem]>): string[] => [...found].map(([, item]) => item.name).sort();

    // at the door's origin there is no door
    assert.deepEqual(names(tree.root.iterateInSphere(new Vector(0, 0, 0), 64)), ['waypoint']);
    assert.deepEqual(tree.getItemsInAABB(new Vector(-8, -8, -8), new Vector(8, 8, 8)), []);
    assert.equal(tree.nearest(new Vector(0, 0, 0), 16), null);

    // at its box there is, by the distance to the box
    assert.deepEqual([...tree.root.iterateInSphere(new Vector(300, 320, 40), 20)], [[16, door]]);
    assert.deepEqual(tree.getItemsInAABB(new Vector(330, 290, 0), new Vector(340, 310, 8)), [door]);
    assert.equal(tree.nearest(new Vector(300, 300, 40)), door);
    assert.equal(tree.nearest(new Vector(-300, -300, 100)), monster);
  });

  void test('finds what a full scan finds while brushes with their origin elsewhere move, come and go', () => {
    const tree = new Octree<TestItem>(new Vector(0, 0, 0), 512, 4, 16);
    const inside: TestItem[] = [];
    let seed = 7;

    // a fixed sequence, so a failure repeats
    const random = (min: number, max: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.fround(min + (max - min) * (seed / 2147483648));
    };
    const randomVector = (reach: number): Vector => new Vector(random(-reach, reach), random(-reach, reach), random(-reach, reach));
    const randomHalf = (step: number): Vector => {
      const most = step % 10 === 0 ? 100 : 20;
      return new Vector(random(1, most), random(1, most), random(1, most));
    };

    for (let step = 0; step < 3000; step++) {
      // grows to some 150 items, then empties again, so nodes split, merge and start over
      const leaving = step % 1000 > 500 ? 0.75 : 0.35;
      const choice = random(0, 1);

      if (inside.length > 0 && choice < leaving) {
        const [item] = inside.splice(Math.floor(random(0, inside.length)), 1);
        assert.equal(tree.remove(item), true);
      } else if (inside.length > 0 && step % 4 === 1) {
        // a door moves: out, a new box, in again, its origin staying where it was
        const item = inside[Math.floor(random(0, inside.length))];
        const center = randomVector(400);
        const half = randomHalf(step);
        assert.equal(tree.remove(item), true);

        if (item.absmin === null) {
          item.origin = center;
        } else {
          item.absmin = center.copy().subtract(half);
          item.absmax = center.copy().add(half);
        }

        insertTracked(tree, item);
      } else {
        // mostly away from the map's origin, where the brushes' origins are
        const center = randomVector(step % 2 === 0 ? 60 : 400);
        const item = step % 5 === 0 ? createPointItem(`${step}`, center) : createBrushItem(`${step}`, center, randomHalf(step));
        insertTracked(tree, item);
        inside.push(item);
      }

      assert.equal(tree.root.totalCount, inside.length);

      // every other query at the map's origin, where no brush may be found that is not there
      assertQueriesMatchFullScan(tree, inside, step % 2 === 0 ? randomVector(30) : randomVector(400), random(1, 80));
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
