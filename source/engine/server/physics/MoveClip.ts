import type { ServerEdict } from '../Edict.ts';
import type { CollisionTrace } from '../../common/collision/CollisionTrace.ts';

import Vector from '../../../shared/Vector.ts';
import type { moveTypes } from '../../../shared/Defs.ts';

export class MoveClip {
  trace: CollisionTrace<ServerEdict>;
  start: Vector;
  end: Vector;
  mins: Vector;
  mins2: Vector;
  maxs: Vector;
  maxs2: Vector;
  type: moveTypes;
  passedict: ServerEdict | null;
  boxmins: Vector;
  boxmaxs: Vector;

  /**
   * @param trace Current best trace result.
   * @param start World-space trace start.
   * @param end World-space trace end.
   * @param mins Default tracing mins.
   * @param mins2 Alternate mins used for missile-vs-monster checks.
   * @param maxs Default tracing maxs.
   * @param maxs2 Alternate maxs used for missile-vs-monster checks.
   * @param type Move type constant from Defs.moveTypes.
   * @param passedict Entity to skip during tracing.
   */
  constructor(
    trace: CollisionTrace<ServerEdict>,
    start: Vector,
    end: Vector,
    mins: Vector,
    mins2: Vector,
    maxs: Vector,
    maxs2: Vector,
    type: number,
    passedict: ServerEdict | null,
  ) {
    this.trace = trace;
    this.start = start;
    this.end = end;
    this.mins = mins;
    this.mins2 = mins2;
    this.maxs = maxs;
    this.maxs2 = maxs2;
    this.type = type;
    this.passedict = passedict;
    this.boxmins = new Vector();
    this.boxmaxs = new Vector();
  }
}
