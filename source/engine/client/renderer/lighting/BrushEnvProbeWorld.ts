import type { content } from '../../../../shared/Defs.ts';
import Vector from '../../../../shared/Vector.ts';
import type { BrushModel, Visibility } from '../../../common/model/BSP.ts';
import type { CollisionTrace } from '../../../common/collision/CollisionTrace.ts';
import type { CollisionEdict } from '../../../common/collision/CollisionContracts.ts';
import type { EnvProbeFace, EnvProbeWorld } from './EnvProbePlacement.ts';

/** What the world adapter asks of collision. */
export interface EnvProbeCollision {
  /** Contents of the static world at a point. */
  pointContents(point: Vector): content;

  /** Traces a point along a line against the static world. */
  traceStaticWorldLine(start: Vector, end: Vector): Pick<CollisionTrace<CollisionEdict>, 'fraction'>;
}

/**
 * A map as the probe placement reads it: the tree and faces of a brush model, and the traces of the client's collision.
 */
export default class BrushEnvProbeWorld implements EnvProbeWorld {
  readonly mins: Vector;
  readonly maxs: Vector;
  readonly leafCount: number;

  readonly #model: BrushModel;
  readonly #collision: EnvProbeCollision;
  readonly #visibility = new Map<number, Visibility>();
  readonly #faces = new Map<number, EnvProbeFace>();

  constructor(model: BrushModel, collision: EnvProbeCollision) {
    this.#model = model;
    this.#collision = collision;
    this.mins = model.mins;
    this.maxs = model.maxs;
    this.leafCount = model.leafTable.count;
  }

  pointContents(point: Vector): content {
    return this.#collision.pointContents(point);
  }

  leafOfPoint(point: Vector): number {
    return this.#model.getLeafIndexForPoint(point);
  }

  leafContents(leaf: number): content {
    return this.#model.leafTable.contents[leaf];
  }

  leafBounds(leaf: number): ArrayLike<number> {
    return this.#model.leafTable.bounds.subarray(leaf * 6, leaf * 6 + 6);
  }

  /**
   * Walks the faces the leaf draws, lazily, through its mark surfaces.
   * @yields Each face of the leaf.
   */
  *iterateLeafFaces(leaf: number): Generator<EnvProbeFace, void, void> {
    const leafs = this.#model.leafTable;
    const first = leafs.firstMarkSurfaces[leaf];

    for (let index = 0; index < leafs.numMarkSurfaces[leaf]; index++) {
      yield this.#faceOf(this.#model.marksurfaces[first + index]);
    }
  }

  leafsInBox(mins: Vector, maxs: Vector): number[] {
    const leafs: number[] = [];

    this.#model.collectLeafsOfBox(mins, maxs, leafs);

    return leafs;
  }

  traceFraction(start: Vector, end: Vector): number {
    return this.#collision.traceStaticWorldLine(start, end).fraction;
  }

  isRevealed(fromLeaf: number, leaf: number): boolean {
    let visibility = this.#visibility.get(fromLeaf);

    if (visibility === undefined) {
      visibility = this.#model.getPvsByLeaf(fromLeaf);
      this.#visibility.set(fromLeaf, visibility);
    }

    return visibility.isRevealed(leaf);
  }

  /**
   * @returns The face with its center and bounds, from the corners of its edges.
   */
  #faceOf(faceIndex: number): EnvProbeFace {
    let result = this.#faces.get(faceIndex);

    if (result === undefined) {
      const model = this.#model;
      const face = model.faces[faceIndex];
      const center = new Vector();
      const mins = new Vector(Infinity, Infinity, Infinity);
      const maxs = new Vector(-Infinity, -Infinity, -Infinity);

      for (let index = 0; index < face.numedges; index++) {
        const edge = model.surfedges[face.firstedge + index];
        const vertex = model.vertexes[edge >= 0 ? model.edges[edge][0] : model.edges[-edge][1]];

        center.add(vertex);

        for (let axis = 0; axis < 3; axis++) {
          mins[axis] = Math.min(mins[axis], vertex[axis]);
          maxs[axis] = Math.max(maxs[axis], vertex[axis]);
        }
      }

      center.multiply(1 / Math.max(face.numedges, 1));
      result = { center, normal: face.normal, styles: face.styles, mins, maxs };
      this.#faces.set(faceIndex, result);
    }

    return result;
  }
}
