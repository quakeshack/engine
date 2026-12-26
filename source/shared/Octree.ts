import Vector from './Vector.ts';

/** Numbers per box in `OctreeNode`'s flat list of boxes: the minimum corner, then the maximum corner. */
const BOX_STRIDE = 6;

/**
 * What an octree can hold: a box (`absmin` and `absmax`), or a point (`origin`) when it has no box.
 *
 * An item with a box is filed and found by the box alone, by the box query and the sphere query alike. Its `origin` is
 * not looked at: it may lie far outside the box, as a brush entity's does.
 *
 * The tree files an item by the box it has when it is inserted, and finds it by that box: remove it before changing its
 * box, and insert it again after.
 */
export interface OctreeItem<T extends OctreeItem<T>> {
  origin: Vector | null;
  absmin: Vector | null;
  absmax: Vector | null;
  octreeNode: OctreeNode<T> | null;
}

/**
 * A cube of the octree, holding the items whose center lies in it and that are too big for its children.
 *
 * The octree is loose: an item goes to the child its center is in, even when it sticks out of that child, as long as it
 * is no bigger than the child. Were it kept here because it straddles the children, a crowd standing across the middle
 * of the map would end up in the biggest nodes, and every query would test all of it.
 *
 * Its items can thus reach half their size out of the cube, so queries go by the box the items really fill, never by the
 * cube. That box grows with every item inserted and starts over once the node is empty.
 * @template T
 */
export class OctreeNode<T extends OctreeItem<T>> {
  readonly center: Vector;
  readonly halfSize: number;
  readonly capacity: number;
  readonly minSize: number;
  readonly parent: OctreeNode<T> | null;
  /** Items in this node and all nodes below it. */
  totalCount = 0;
  items: T[] = [];
  children: OctreeNode<T>[] | null = null;

  /**
   * The boxes of `items`, `BOX_STRIDE` numbers each, in the same order. A query tests far more items than it finds, and
   * reading each one's box through the item (for an edict: its entity, then two vectors) cost more than the tests.
   */
  #boxes: number[] = [];

  /** The box around every item inserted into this node or below it since it was last empty. */
  #minX = Infinity;
  #minY = Infinity;
  #minZ = Infinity;
  #maxX = -Infinity;
  #maxY = -Infinity;
  #maxZ = -Infinity;

  /**
   * @param center center point, e.g (mins + maxs) / 2
   * @param halfSize half the size of the longest dimension, e.g. (Math.max of (maxs - mins)) / 2 +1
   * @param capacity maximum items per node before splitting
   * @param minSize minimum halfSize to allow splitting
   * @param parent parent node
   */
  constructor(center: Vector, halfSize: number, capacity = 8, minSize = 4, parent: OctreeNode<T> | null = null) {
    this.center = center;
    this.halfSize = halfSize;
    this.capacity = capacity;
    this.minSize = minSize;
    this.parent = parent;
  }

  /**
   * @param mins minimum bounds
   * @param maxs maximum bounds
   * @returns true if box is fully inside this node's cube
   */
  #containsBox(mins: Vector, maxs: Vector): boolean {
    const { center, halfSize } = this;

    return mins[0] >= center[0] - halfSize && maxs[0] <= center[0] + halfSize &&
      mins[1] >= center[1] - halfSize && maxs[1] <= center[1] + halfSize &&
      mins[2] >= center[2] - halfSize && maxs[2] <= center[2] + halfSize;
  }

  /**
   * Counts an item in and grows the box the items fill by its box.
   */
  #countIn(mins: Vector, maxs: Vector): void {
    this.totalCount++;
    this.#growBounds(mins, maxs);
  }

  /**
   * Keeps an item in this node, its box beside it.
   */
  #keep(item: T, mins: Vector, maxs: Vector): void {
    this.items.push(item);
    this.#boxes.push(mins[0], mins[1], mins[2], maxs[0], maxs[1], maxs[2]);
  }

  #growBounds(mins: Vector, maxs: Vector): void {
    if (mins[0] < this.#minX) {
      this.#minX = mins[0];
    }
    if (mins[1] < this.#minY) {
      this.#minY = mins[1];
    }
    if (mins[2] < this.#minZ) {
      this.#minZ = mins[2];
    }
    if (maxs[0] > this.#maxX) {
      this.#maxX = maxs[0];
    }
    if (maxs[1] > this.#maxY) {
      this.#maxY = maxs[1];
    }
    if (maxs[2] > this.#maxZ) {
      this.#maxZ = maxs[2];
    }
  }

  /**
   * @returns true if the box touches the box the items of this node and the nodes below it fill, never for an empty node
   */
  #touchesBox(mins: Vector, maxs: Vector): boolean {
    return maxs[0] >= this.#minX && mins[0] <= this.#maxX &&
      maxs[1] >= this.#minY && mins[1] <= this.#maxY &&
      maxs[2] >= this.#minZ && mins[2] <= this.#maxZ;
  }

  #resetBounds(): void {
    this.#minX = Infinity;
    this.#minY = Infinity;
    this.#minZ = Infinity;
    this.#maxX = -Infinity;
    this.#maxY = -Infinity;
    this.#maxZ = -Infinity;
  }

  /**
   * Finds the child a box belongs in: the one its center lies in.
   * @returns The child, `null` when the box is bigger than a child or there are no children.
   */
  #findChildFor(mins: Vector, maxs: Vector): OctreeNode<T> | null {
    const { children, center, halfSize } = this;

    // a child is `halfSize` wide
    if (children === null || maxs[0] - mins[0] > halfSize || maxs[1] - mins[1] > halfSize || maxs[2] - mins[2] > halfSize) {
      return null;
    }

    // in the order `#subdivide` creates them
    return children[
      ((mins[0] + maxs[0]) * 0.5 >= center[0] ? 4 : 0) +
      ((mins[1] + maxs[1]) * 0.5 >= center[1] ? 2 : 0) +
      ((mins[2] + maxs[2]) * 0.5 >= center[2] ? 1 : 0)
    ];
  }

  /**
   * Subdivides this node into eight children and hands them the items that fit.
   */
  #subdivide(): void {
    const hs = this.halfSize / 2;
    const offs = [-hs, hs];
    const children: OctreeNode<T>[] = [];

    for (let ix = 0; ix < 2; ix++) {
      for (let iy = 0; iy < 2; iy++) {
        for (let iz = 0; iz < 2; iz++) {
          const c = new Vector(
            this.center[0] + offs[ix],
            this.center[1] + offs[iy],
            this.center[2] + offs[iz],
          );

          children.push(new OctreeNode(c, hs, this.capacity, this.minSize, this));
        }
      }
    }

    this.children = children;

    const items = this.items;
    const boxes = this.#boxes;
    this.items = [];
    this.#boxes = [];

    for (const [index, item] of items.entries()) {
      const box = index * BOX_STRIDE;
      const mins = new Vector(boxes[box], boxes[box + 1], boxes[box + 2]);
      const maxs = new Vector(boxes[box + 3], boxes[box + 4], boxes[box + 5]);
      const child = this.#findChildFor(mins, maxs);

      if (child === null) {
        this.#keep(item, mins, maxs);
        continue;
      }

      child.#countIn(mins, maxs);
      child.#keep(item, mins, maxs);
      item.octreeNode = child;
    }
  }

  /**
   * Inserts item. The caller keeps the returned node in the item's `octreeNode`.
   * @param obj item
   * @returns node where item was inserted, or null when it is not fully inside this node's cube
   */
  insert(obj: T): OctreeNode<T> | null {
    const hasBox = obj.absmin !== null && obj.absmax !== null;
    const mins = hasBox ? obj.absmin : obj.origin;
    const maxs = hasBox ? obj.absmax : obj.origin;

    if (mins === null || maxs === null || !this.#containsBox(mins, maxs)) {
      return null;
    }

    let node: OctreeNode<T> = this; // eslint-disable-line consistent-this

    while (true) {
      node.#countIn(mins, maxs);

      if (node.children === null && node.items.length >= node.capacity && node.halfSize > node.minSize) {
        node.#subdivide();
      }

      const child = node.#findChildFor(mins, maxs);

      if (child === null) {
        node.#keep(obj, mins, maxs);
        return node;
      }

      node = child;
    }
  }

  /**
   * Removes item from this node.
   * @param obj item
   * @returns true if removed
   */
  remove(obj: T): boolean {
    const idx = this.items.indexOf(obj);

    if (idx === -1) {
      return false;
    }

    this.items.splice(idx, 1);
    this.#boxes.splice(idx * BOX_STRIDE, BOX_STRIDE);

    let node: OctreeNode<T> | null = this; // eslint-disable-line consistent-this
    let sparse: OctreeNode<T> | null = null;

    while (node !== null) {
      node.totalCount--;

      if (node.totalCount === 0) {
        node.#resetBounds();
      }

      if (node.children !== null && node.totalCount <= node.capacity) {
        sparse = node;
      }

      node = node.parent;
    }

    if (sparse !== null) {
      sparse.#merge(); // the topmost one, it takes the nodes below it along
    }

    return true;
  }

  /**
   * Merges all children into this node.
   */
  #merge(): void {
    for (const child of this.children!) {
      child.#moveItemsTo(this);
    }

    this.children = null;
  }

  /**
   * Hands the items of this node and its children to another node, which has them counted already.
   */
  #moveItemsTo(node: OctreeNode<T>): void {
    for (const item of this.items) {
      node.items.push(item);
      item.octreeNode = node;
    }

    for (const coordinate of this.#boxes) {
      node.#boxes.push(coordinate);
    }

    if (this.children !== null) {
      for (const child of this.children) {
        child.#moveItemsTo(node);
      }
    }
  }

  /**
   * Collects the items of this node and its children that touch the box, see `Octree.getItemsInAABB`.
   * @returns `items`.
   */
  getItemsInAABB(mins: Vector, maxs: Vector, items: T[]): T[] {
    const boxes = this.#boxes;

    for (let index = 0, box = 0; index < this.items.length; index++, box += BOX_STRIDE) {
      if (boxes[box] <= maxs[0] && boxes[box + 3] >= mins[0] &&
        boxes[box + 1] <= maxs[1] && boxes[box + 4] >= mins[1] &&
        boxes[box + 2] <= maxs[2] && boxes[box + 5] >= mins[2]) {
        items.push(this.items[index]);
      }
    }

    if (this.children !== null) {
      for (const child of this.children) {
        if (child.#touchesBox(mins, maxs)) {
          child.getItemsInAABB(mins, maxs, items);
        }
      }
    }

    return items;
  }

  /**
   * Walks, lazily, the items of this node and its children that touch the sphere, see `Octree.nearest` for what the
   * distance of an item is.
   * @param point Center of the sphere.
   * @param radius Radius of the sphere.
   * @yields Each item touching the sphere, after its distance from `point`.
   */
  *iterateInSphere(point: Vector, radius: number): IterableIterator<[number, T]> {
    if (this.totalCount === 0) {
      return;
    }

    const x = point[0];
    const y = point[1];
    const z = point[2];
    const radiusSquared = radius * radius;
    const dx = Math.max(0, this.#minX - x, x - this.#maxX);
    const dy = Math.max(0, this.#minY - y, y - this.#maxY);
    const dz = Math.max(0, this.#minZ - z, z - this.#maxZ);

    if (dx * dx + dy * dy + dz * dz > radiusSquared) {
      return;
    }

    const boxes = this.#boxes;

    for (let index = 0, box = 0; index < this.items.length; index++, box += BOX_STRIDE) {
      const itemDx = Math.max(0, boxes[box] - x, x - boxes[box + 3]);
      const itemDy = Math.max(0, boxes[box + 1] - y, y - boxes[box + 4]);
      const itemDz = Math.max(0, boxes[box + 2] - z, z - boxes[box + 5]);
      const distanceSquared = itemDx * itemDx + itemDy * itemDy + itemDz * itemDz;

      if (distanceSquared <= radiusSquared) {
        yield [Math.sqrt(distanceSquared), this.items[index]];
      }
    }

    const children = this.children;

    if (children !== null) {
      for (const child of children) {
        yield* child.iterateInSphere(point, radius);
      }
    }
  }
}

/**
 * Loose octree for spatial-indexing of anything with a box or a position.
 * @template T
 */
export class Octree<T extends OctreeItem<T>> {
  root: OctreeNode<T>;

  /**
   * @param center center point, e.g (mins + maxs) / 2
   * @param halfSize half the size of the longest dimension, e.g. (Math.max of (maxs - mins)) / 2 +1
   * @param capacity maximum items per node before splitting, default 8
   * @param minSize minimum halfSize to allow splitting, default 4
   */
  constructor(center: Vector, halfSize: number, capacity = 8, minSize = 4) {
    this.root = new OctreeNode(center, halfSize, capacity, minSize);
  }

  /**
   * Inserts item.
   * @param item item to add
   * @returns node where item was inserted
   */
  insert(item: T): OctreeNode<T> | null {
    return this.root.insert(item);
  }

  /**
   * Removes item.
   * @param item item to remove
   * @returns true if removed
   */
  remove(item: T): boolean {
    if (item.octreeNode !== null) {
      const removed = item.octreeNode.remove(item);
      if (removed) {
        item.octreeNode = null;
      }
      return removed;
    }

    return false;
  }

  /**
   * Collects the items that touch the box. The array is the caller's: items may be moved and removed while walking it.
   * @param mins Minimum corner of the box.
   * @param maxs Maximum corner of the box.
   * @param items Array the items are appended to, for hot paths that reuse one.
   * @returns `items`, in no particular order.
   */
  getItemsInAABB(mins: Vector, maxs: Vector, items: T[] = []): T[] {
    return this.root.getItemsInAABB(mins, maxs, items);
  }

  /**
   * Finds nearest item to point within maxDist. The distance of an item is that of its box from the point, zero when the
   * point is inside it; an item without a box is the point at its origin.
   * @param point point in space to search nearest to
   * @param maxDist maximum distance to search, default unlimited
   * @returns nearest item within maxDist, or null
   */
  nearest(point: Vector, maxDist = Infinity): T | null {
    let best: T | null = null;
    let bestDist = Infinity;

    for (const [d, item] of this.root.iterateInSphere(point, maxDist)) {
      if (d < bestDist) {
        bestDist = d;
        best = item;
      }
    }

    return best;
  }
}
