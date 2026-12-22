import type { ServerEdict } from '../Edict.ts';
import type Server from '../Server.ts';

import Vector from '../../../shared/Vector.ts';
import * as Defs from '../../../shared/Defs.ts';
import { STEPSIZE } from '../../common/Pmove.ts';
import { ServerCollision } from './ServerCollision.ts';

/** Coordinates per box in the flat list of blockers: minimum x and y, maximum x and y. */
const BOX_STRIDE = 4;

/**
 * What one monster has learned while it looks for a direction to step in during one think. A blocked monster tries up to a dozen
 * directions from the same spot, in a crowd nearly all of them into another monster. The attempt finds the entities
 * around it once, so a direction that ends inside one of them is refused without a trace, and it remembers the directions that failed.
 *
 * It refuses only what `ServerMovement.movestep` would refuse too. Valid while the monster stands where it stood at `begin`.
 */
export class ChaseAttempt {
  /** How deep in a blocker a step has to end to be refused here. A closer call is left to the traces. */
  static readonly #OVERLAP = 0.1;

  /** Whether a direction was refused because another monster stands there. */
  blockedByMonster = false;

  readonly #sv: Server;
  readonly #failedYaws: number[] = [];

  /** The entities a step could end in, and for each the box the monster's origin must stay out of. */
  readonly #blockers: ServerEdict[] = [];
  readonly #blockerBoxes: number[] = [];

  /** The tree's answer, and the box it is asked for. Reused, a horde asks hundreds of times per frame. */
  readonly #found: ServerEdict[] = [];
  readonly #searchMins = new Vector();
  readonly #searchMaxs = new Vector();

  /**
   * @param sv The server whose entities may stand in the way.
   */
  constructor(sv: Server) {
    this.#sv = sv;
  }

  /**
   * Starts over for a monster about to step.
   * @param monster The monster.
   * @param dist How far it steps.
   */
  begin(monster: ServerEdict, dist: number): void {
    this.blockedByMonster = false;
    this.#failedYaws.length = 0;
    this.#blockers.length = 0;
    this.#blockerBoxes.length = 0;

    // these also climb and dive while they step, so where they end is up to the traces
    if ((monster.entity!.flags & (Defs.flags.FL_FLY | Defs.flags.FL_SWIM)) === 0) {
      this.#findBlockers(monster, dist);
    }
  }

  /**
   * Remembers that the step in a direction failed.
   */
  markFailed(yaw: number): void {
    this.#failedYaws.push(yaw);
  }

  /**
   * Whether the step in a direction failed before.
   * @returns True when it did.
   */
  hasFailed(yaw: number): boolean {
    return this.#failedYaws.includes(yaw);
  }

  /**
   * Whether a step would end inside another entity.
   * @param x Where the monster's origin would be.
   * @param y Where the monster's origin would be.
   * @returns True when the step cannot work. False says nothing: the world is not looked at.
   */
  isOccupied(x: number, y: number): boolean {
    const boxes = this.#blockerBoxes;

    for (let index = 0, box = 0; index < this.#blockers.length; index++, box += BOX_STRIDE) {
      if (x > boxes[box] && y > boxes[box + 1] && x < boxes[box + 2] && y < boxes[box + 3]) {
        this.blockedByMonster ||= (this.#blockers[index].entity!.flags & Defs.flags.FL_MONSTER) !== 0;
        return true;
      }
    }

    return false;
  }

  /**
   * Collects the entities with a box that a step could end in. `movestep` starts its trace a step up and, when that is solid,
   * again at the monster's own height, so only an entity in the way at both heights is certain to stop it.
   */
  #findBlockers(monster: ServerEdict, dist: number): void {
    const tree = this.#sv.area.tree;

    if (tree === null) {
      return;
    }

    const { origin, mins, maxs } = monster.entity!;
    const overlap = ChaseAttempt.#OVERLAP;
    const bottom = origin[2] + mins[2] + STEPSIZE;
    const top = origin[2] + maxs[2];

    this.#searchMins.setTo(origin[0] + mins[0] - dist, origin[1] + mins[1] - dist, origin[2] + mins[2]);
    this.#searchMaxs.setTo(origin[0] + maxs[0] + dist, origin[1] + maxs[1] + dist, top);
    this.#found.length = 0;

    for (const blocker of tree.getItemsInAABB(this.#searchMins, this.#searchMaxs, this.#found)) {
      const entity = blocker.entity!;

      // brush and mesh models are not boxes
      if (entity.solid !== Defs.solid.SOLID_BBOX && entity.solid !== Defs.solid.SOLID_SLIDEBOX) {
        continue;
      }

      if (ServerCollision.passesThrough(monster, blocker)) {
        continue;
      }

      if (bottom > entity.origin[2] + entity.maxs[2] - overlap || top < entity.origin[2] + entity.mins[2] + overlap) {
        continue;
      }

      this.#blockers.push(blocker);
      this.#blockerBoxes.push(
        entity.origin[0] + entity.mins[0] - maxs[0] + overlap,
        entity.origin[1] + entity.mins[1] - maxs[1] + overlap,
        entity.origin[0] + entity.maxs[0] - mins[0] - overlap,
        entity.origin[1] + entity.maxs[1] - mins[1] - overlap,
      );
    }
  }
}
