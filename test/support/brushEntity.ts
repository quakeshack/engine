import Vector from '../../source/shared/Vector.ts';
import type { ClientEdict } from '../../source/engine/client/ClientEntities.ts';
import type { BrushModel } from '../../source/engine/common/model/BSP.ts';

/** Where a stand-in brush entity is and how it looks; every member has a default. */
export interface BrushEntityPlacement {
  /** How opaque it is, 1 by default. */
  readonly alpha?: number;

  /** Where it is, the world's origin by default; also its `worldOrigin` and the origin it is drawn at. */
  readonly origin?: Vector;

  /** How it is turned, not at all by default. */
  readonly angles?: Vector;
}

/**
 * The part of a brush entity the brush renderer reads: its model, alpha, place and turn. Its own leafs are empty, as
 * the client links no static brush entity into the tree.
 * @param model The model it draws; `null` for the world's entity.
 * @param placement What differs from the defaults.
 * @returns The entity.
 */
export function createBrushEntity(model: BrushModel | null, placement: BrushEntityPlacement = {}): ClientEdict {
  const { alpha = 1.0, origin = new Vector(), angles = new Vector() } = placement;

  // only the members above: the renderer reads no more of a brush entity
  return { model, alpha, origin, worldOrigin: origin, leafs: [], lerp: { origin, angles, rotationMatrix: angles.toRotationMatrix() } } as unknown as ClientEdict;
}
