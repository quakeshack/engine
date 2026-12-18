import { content } from '../../../../shared/Defs.ts';
import Vector from '../../../../shared/Vector.ts';
import { ENTITY_PROBE_COUNT, EnvProbePlacement, PROBE_LIST_SIZE, type EnvProbeAnchor, type EnvProbeSight, type EnvProbeWorld } from './EnvProbePlacement.ts';

/** How far an entity moves before its probes are chosen again, in units. */
export const ENTITY_PROBE_MOVE = 8;

/** How many lines of sight choosing an entity's probes traces at most (`EnvProbePlacement.NearestVisible`). */
export const ENTITY_PROBE_TRACES = 16;

/** How far a lighting point in a solid leaf is lifted to find its probes, in units: an item lying on the floor. */
export const ENTITY_PROBE_LIFT = 16;

/** The weights `uEntityProbeWeights` holds (`ENTITY_PROBE_SLOTS` in `entity-lighting.glsl`), at least {@link ENTITY_PROBE_COUNT}. */
export const ENTITY_PROBE_SLOTS = 4;

/** The probes an entity weighs ({@link EnvProbeEntityChoices.of}). */
export interface EntityProbes {
  /** The lighting point they were chosen for. */
  readonly sample: Vector;

  /** Where they were chosen from: the lighting point, lifted out of a solid leaf. */
  readonly point: Vector;

  /** The list, {@link PROBE_LIST_SIZE} entries, nearest first, -1 after the last. */
  readonly list: Int16Array;

  /** The weight of each of the list's first {@link ENTITY_PROBE_SLOTS} entries (`uEntityProbeWeights`), 0 for an unused one. */
  readonly weights: Float32Array;

  /** The fallback of the point's leaf when no probe sees the point, else -1. */
  fallback: number;
}

/** What choosing an entity's probes asks of the map. */
export type EnvProbeEntitySight = EnvProbeSight & Pick<EnvProbeWorld, 'pointContents'>;

/**
 * The probes each entity of one map weighs: the nearest that see its lighting point
 * ({@link EnvProbePlacement.NearestVisible}), kept until it moves {@link ENTITY_PROBE_MOVE} units. Built for a map's
 * probes and dropped with them, so nothing chosen for one map is shown on the next.
 */
export class EnvProbeEntityChoices {
  readonly #sight: EnvProbeEntitySight;
  readonly #probes: readonly EnvProbeAnchor[];
  readonly #fallbackOfLeaf: (leaf: number) => number;
  readonly #chosen = new WeakMap<object, EntityProbes>();

  /**
   * @param sight The map.
   * @param probes The probes of the map.
   * @param fallbackOfLeaf The fallback probe of a leaf, -1 for none.
   */
  constructor(sight: EnvProbeEntitySight, probes: readonly EnvProbeAnchor[], fallbackOfLeaf: (leaf: number) => number) {
    console.assert(ENTITY_PROBE_COUNT <= ENTITY_PROBE_SLOTS, 'every chosen probe has a weight slot');

    this.#sight = sight;
    this.#probes = probes;
    this.#fallbackOfLeaf = fallbackOfLeaf;
  }

  /**
   * The probes an entity lit at a point weighs. A lighting point in a solid leaf (an item whose origin lies on the floor)
   * is lifted by {@link ENTITY_PROBE_LIFT}; without a probe that sees the point, the leaf's fallback takes it all.
   * @param entity The entity, the key the choice is kept under.
   * @param sample Its lighting point.
   * @returns The choice, the same object for the same entity: chosen again only when the entity has moved
   *   {@link ENTITY_PROBE_MOVE} units since.
   */
  of(entity: object, sample: Vector): EntityProbes {
    let probes = this.#chosen.get(entity);

    if (probes !== undefined && probes.sample.distanceTo(sample) < ENTITY_PROBE_MOVE) {
      return probes;
    }

    if (probes === undefined) {
      probes = { sample: new Vector(), point: new Vector(), list: new Int16Array(PROBE_LIST_SIZE), weights: new Float32Array(ENTITY_PROBE_SLOTS), fallback: -1 };
      this.#chosen.set(entity, probes);
    }

    this.#choose(probes, sample);

    return probes;
  }

  #choose(probes: EntityProbes, sample: Vector): void {
    probes.sample.set(sample);
    probes.point.set(sample);

    if (this.#sight.pointContents(probes.point) === content.CONTENT_SOLID) {
      probes.point[2] += ENTITY_PROBE_LIFT;
    }

    const choice = EnvProbePlacement.NearestVisible(this.#sight, this.#probes, probes.point, ENTITY_PROBE_COUNT, ENTITY_PROBE_TRACES);

    probes.list.fill(-1);
    probes.weights.fill(0);
    probes.list.set(choice.probes);
    probes.weights.set(choice.weights);
    probes.fallback = choice.probes.length > 0 ? -1 : this.#fallbackOfLeaf(this.#sight.leafOfPoint(probes.point));
  }
}
