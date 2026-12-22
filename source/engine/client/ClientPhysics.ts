import { Pmove } from '../common/Pmove.ts';
import type { CollisionModelSource } from '../common/CollisionModelSource.ts';
import { EntityCollision } from '../common/collision/EntityCollision.ts';
import { EntityHulls } from '../common/collision/EntityHulls.ts';
import Con from '../common/Console.ts';
import type { ClientEdict } from './ClientEntities.ts';
import ClientCollisionModelSource from './ClientCollisionModelSource.ts';
import { clientRuntimeState } from './ClientState.ts';

/**
 * A client entity as the narrow phase of entity collision sees it: the client's `CollisionEdict`, which a trace that
 * hits the entity hands back as `CollisionTrace.ent`.
 */
export interface ClientCollisionTarget {
  readonly entity: ClientEdict;
}

/**
 * Builds the collision of a client: the same narrow phase the server uses, over the client's own copy of the world
 * and its own models. A client has no world entity, so a trace that hits the world hands back no entity, and no
 * clock of the server, so alias models are traced in the pose they have at time 0.
 * @param modelSource The world and the models to trace against.
 * @returns Collision that answers static-world queries and traces against one client entity at a time.
 */
export function createClientCollision(modelSource: CollisionModelSource<ClientCollisionTarget>): EntityCollision<ClientCollisionTarget> {
  return new EntityCollision<ClientCollisionTarget>({
    // Read at the time of a warning: the console may not be evaluated yet while this module is.
    get con() {
      return Con;
    },
    hulls: new EntityHulls(modelSource),
    time: 0,
  }, modelSource);
}

/** Player movement as the client predicts it, with the movement variables the server sent. */
export const clientPmove = new Pmove();

/**
 * Collision against the client's own world and models, never the server's. Particles, dynamic lights, decals, the
 * chase camera, environment probes and client-only entities trace through this, so they work the same on a remote
 * client and next to a server in a worker.
 */
export const clientCollision = createClientCollision(new ClientCollisionModelSource(() => clientRuntimeState));
