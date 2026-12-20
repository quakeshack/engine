import type { Hull } from './Hull.ts';

import Vector from '../../../shared/Vector.ts';
import * as Defs from '../../../shared/Defs.ts';
import type { CollisionModelSource } from '../CollisionModelSource.ts';
import { AliasModel, BrushModel, MeshModel } from '../Mod.ts';
import { SkeletalModel } from '../model/SkeletalModel.ts';
import { BrushTrace, DIST_EPSILON, Trace as SharedTrace } from '../Pmove.ts';
import {
  AliasCollisionState,
  BrushCollisionState,
  CollisionTriangle,
  CollisionState,
  HullCollisionState,
  MeshCollisionState,
  SkeletalCollisionState,
  TriangleCollisionState,
  TriangleTraceContext,
} from './CollisionStates.ts';
import { CollisionTrace } from './CollisionTrace.ts';
import { pointContents as legacyPointContents } from './LegacyHullCollision.ts';
import { EntityHulls } from './EntityHulls.ts';
import type { ConsoleOutput } from '../Services.ts';
import type { CollisionEdict } from './CollisionContracts.ts';

type CollisionModel = BrushModel | MeshModel | AliasModel | SkeletalModel | object | null;

interface StaticWorldSource<TEdict extends CollisionEdict> {
  readonly worldEntity: TEdict | null;
  readonly worldModel: BrushModel | null;
}

/**
 * What the narrow phase needs from whoever owns it. A server hands its console, the hulls of its area and its time
 * (`ServerCollision`); a client its console, hulls over its own models and time 0 (`ClientPhysics.ts`).
 */
export interface EntityCollisionHost {
  readonly con: Pick<ConsoleOutput, 'PrintWarning'>;
  readonly hulls: EntityHulls;
  /** Time used to interpolate alias-model frames: the server's time, 0 on a client. */
  readonly time: number;
}

/**
 * The narrow phase of collision, the same in both realms: traces a moving box against one entity (brush, hull, mesh,
 * alias or skeletal model) and answers static-world queries (contents, traces through the world, a brush model at
 * rest). It knows no entity list and no spatial tree; finding the entities a move may touch is the server's broad
 * phase (`ServerCollision`). Brush models trace through the shared brush path when they carry brush data, through
 * their legacy clipnode hulls otherwise.
 *
 * Which world and models it sees is up to its `CollisionModelSource`: the server's, or the page's copy of the map.
 * The world entity, which a trace against the world hands back, comes from there as well (`null` on a client).
 *
 * Generic on the edict of its realm (`ServerEdict`, `ClientCollisionTarget`): the entities it traces against are of
 * that type, and so is `ent` of every trace it returns.
 */
export class EntityCollision<TEdict extends CollisionEdict> {
  readonly #host: EntityCollisionHost;
  readonly #modelSource: CollisionModelSource<TEdict>;
  readonly #warnedMissingGeometry = new Set<string>();

  /**
   * @param host Console, hulls and time of the realm this collision answers for.
   * @param modelSource World and models of that realm.
   */
  constructor(host: EntityCollisionHost, modelSource: CollisionModelSource<TEdict>) {
    this.#host = host;
    this.#modelSource = modelSource;
  }

  /**
   * Resolve a collision model by model index from the model source of this realm.
   * @returns The resolved collision model, if any.
   */
  _getModelByIndex(modelIndex: number): CollisionModel {
    return this.#modelSource.getModelByIndex(modelIndex);
  }

  /**
   * Resolve the model used by an entity for collision.
   * @returns The collision model associated with the entity.
   */
  _getEntityModel(ent: TEdict): CollisionModel {
    if (ent === this.#modelSource.getWorldEntity()) {
      return this._getStaticWorldSource().worldModel;
    }

    return this._getModelByIndex(ent.entity!.modelindex);
  }

  /**
   * Tells the developer, once per model, that a `SOLID_MESH` entity is traced as its bounding box because
   * the game precached the model without `{ meshCollision: true }`.
   */
  #warnMissingCollisionGeometry(ent: TEdict, model: AliasModel | SkeletalModel): void {
    if (this.#warnedMissingGeometry.has(model.name)) {
      return;
    }

    this.#warnedMissingGeometry.add(model.name);
    this.#host.con.PrintWarning(`${ent.entity!.classname} is SOLID_MESH, but ${model.name} was precached without { meshCollision: true }, using its bounding box\n`);
  }

  /**
   * Resolve the collision state used by an entity during tracing.
   * @returns The resolved collision state, or `null` when the entity cannot be traced.
   */
  _getEntityCollisionState(ent: TEdict): CollisionState<TEdict> | null {
    const entity = ent.entity!;

    if (entity.solid === Defs.solid.SOLID_MESH) {
      const model = this._getEntityModel(ent);

      if (this._isMeshModel(model)) {
        return new MeshCollisionState(ent, model);
      }

      if (this._isAliasModel(model)) {
        if (!model.hasCollisionGeometry) {
          this.#warnMissingCollisionGeometry(ent, model);
          return new HullCollisionState(ent);
        }

        return new AliasCollisionState(ent, model);
      }

      if (this._isSkeletalModel(model)) {
        if (!model.hasCollisionGeometry) {
          this.#warnMissingCollisionGeometry(ent, model);
          return new HullCollisionState(ent);
        }

        return new SkeletalCollisionState(ent, model);
      }

      return null;
    }

    if (entity.solid === Defs.solid.SOLID_BSP) {
      const model = this._getEntityModel(ent);

      if (!this._isBrushModel(model) || !model.hasBrushData) {
        return new HullCollisionState(ent);
      }

      return new BrushCollisionState(ent, model, entity.origin, entity.angles);
    }

    return new HullCollisionState(ent);
  }

  /**
   * Build a hull fallback state for callers that want a guaranteed collision mode.
   * @returns The legacy hull collision state for the entity.
   */
  _getHullFallbackState(ent: TEdict): HullCollisionState<TEdict> {
    return new HullCollisionState(ent);
  }

  /**
   * Resolve the static world of this realm: its entity (none on a client) and its model.
   * @returns The active world entity and world model.
   */
  _getStaticWorldSource(): StaticWorldSource<TEdict> {
    return {
      worldEntity: this.#modelSource.getWorldEntity(),
      worldModel: this.#modelSource.getWorldModel(),
    };
  }

  /**
   * Returns true when the provided model is a brush model.
   * @returns True when the model is a brush model.
   */
  _isBrushModel(model: CollisionModel): model is BrushModel {
    return model instanceof BrushModel;
  }

  /**
   * Returns true when the provided model is a mesh model.
   * @returns True when the model is a mesh model.
   */
  _isMeshModel(model: CollisionModel): model is MeshModel {
    return model instanceof MeshModel;
  }

  /**
   * Returns true when the provided model is an alias model.
   * @returns True when the model is an alias model.
   */
  _isAliasModel(model: CollisionModel): model is AliasModel {
    return model instanceof AliasModel;
  }

  /**
   * Returns true when the provided model is a skeletal model (IQM).
   * @returns True when the model is a skeletal model.
   */
  _isSkeletalModel(model: CollisionModel): model is SkeletalModel {
    return model instanceof SkeletalModel;
  }

  /**
   * Determine whether a trace is point-sized.
   * @returns True when the trace extents represent a point trace.
   */
  _isPointTrace(mins: Vector, maxs: Vector): boolean {
    return mins.isOrigin() && maxs.isOrigin();
  }

  /**
   * Legacy hull point traces remain the compatibility baseline when brush and
   * hull BSP paths disagree about the first finite hit.
   * @returns True when the legacy hull result should override the brush result.
   */
  _shouldPreferHullPointTrace(brushTrace: CollisionTrace<TEdict>, hullTrace: CollisionTrace<TEdict>): boolean {
    if (hullTrace.fraction >= 1.0) {
      return false;
    }

    if (brushTrace.allsolid && !hullTrace.allsolid) {
      return true;
    }

    if (brushTrace.startsolid && !hullTrace.startsolid) {
      return true;
    }

    return hullTrace.fraction > brushTrace.fraction + DIST_EPSILON;
  }

  /**
   * Hull fallback is only safe for point traces whose BSP entity is not rotated,
   * because the legacy hull path does not apply entity angles. It also requires
   * the model to actually carry legacy hulls: brush-only formats (e.g. BSP38,
   * which has no clipnodes/hulls at all) have nothing to cross-check against.
   * @returns True when the legacy hull fallback is safe for this trace.
   */
  _canUseHullPointFallback(state: BrushCollisionState<TEdict>, mins: Vector, maxs: Vector): boolean {
    if (!this._isPointTrace(mins, maxs)) {
      return false;
    }

    if (state.model.hulls.length === 0) {
      return false;
    }

    if (state.ent === this.#modelSource.getWorldEntity()) {
      return true;
    }

    return state.angles.isOrigin();
  }

  /**
   * Trace a BSP entity through the shared brush path and cross-check supported
   * point traces against the legacy hull path to avoid false early hits.
   * @returns The preferred collision trace for the BSP entity.
   */
  _clipMoveToBrushStateWithHullFallback(
    state: BrushCollisionState<TEdict>,
    start: Vector,
    mins: Vector,
    maxs: Vector,
    end: Vector,
  ): CollisionTrace<TEdict> {
    const brushTrace = this._traceBrushModel(
      state.model,
      start,
      mins,
      maxs,
      end,
      state.origin,
      state.angles,
    );
    const brushCollisionTrace = CollisionTrace.fromSharedTrace(brushTrace, state.ent);

    if (!this._canUseHullPointFallback(state, mins, maxs)) {
      return brushCollisionTrace;
    }

    const hullTrace = this._clipMoveToHullState(this._getHullFallbackState(state.ent), start, mins, maxs, end);

    if (this._shouldPreferHullPointTrace(brushCollisionTrace, hullTrace)) {
      return hullTrace;
    }

    return brushCollisionTrace;
  }

  /**
   * Run the shared brush trace path for a BSP entity, including zero-length
   * position tests that must avoid swept-trace startsolid artifacts.
   * @returns The shared brush trace result.
   */
  _traceBrushModel(
    model: BrushModel,
    start: Vector,
    mins: Vector,
    maxs: Vector,
    end: Vector,
    origin: Vector,
    angles: Vector,
  ): SharedTrace {
    if (start.equals(end)) {
      const blocked = !BrushTrace.transformedTestPosition(
        model,
        start,
        mins,
        maxs,
        origin,
        angles,
      );

      const trace = new SharedTrace();
      trace.allsolid = blocked;
      trace.startsolid = blocked;
      trace.fraction = blocked ? 0.0 : 1.0;
      trace.endpos.set(start);
      trace.plane.normal.clear();
      trace.plane.dist = 0.0;
      trace.inopen = false;
      trace.inwater = false;
      return trace;
    }

    return BrushTrace.transformedBoxTrace(
      model,
      start,
      end,
      mins,
      maxs,
      origin,
      angles,
    );
  }

  /**
   * Trace against an entity through the shared brush path.
   * @returns The collision trace against the brush-backed entity.
   */
  _clipMoveToBrushState(state: BrushCollisionState<TEdict>, start: Vector, mins: Vector, maxs: Vector, end: Vector): CollisionTrace<TEdict> {
    return this._clipMoveToBrushStateWithHullFallback(state, start, mins, maxs, end);
  }

  /**
   * Trace against an entity through the legacy hull path.
   * @returns The collision trace against the legacy hull-backed entity.
   */
  _clipMoveToHullState(state: HullCollisionState<TEdict>, start: Vector, mins: Vector, maxs: Vector, end: Vector): CollisionTrace<TEdict> {
    const trace = CollisionTrace.hullInitial<TEdict>(end);

    const offset = new Vector();
    const hull = this.#host.hulls.forEntity(state.ent, mins, maxs, offset);
    const startLocal = start.copy().subtract(offset);
    const endLocal = end.copy().subtract(offset);

    hull.trace(trace, startLocal, endLocal, false);

    if (trace.fraction !== 1.0) {
      trace.endpos.add(offset);
    }

    if (trace.fraction < 1.0 || trace.startsolid) {
      trace.ent = state.ent;
    }

    return trace;
  }

  /**
   * Trace a line through a specific legacy hull without exposing clipnode walks
   * to higher-level callers.
   * @returns The collision trace through the legacy hull.
   */
  _traceLegacyHullLine(hull: Hull, start: Vector, end: Vector): CollisionTrace<TEdict> {
    const trace = CollisionTrace.hullInitial<TEdict>(end);
    hull.trace(trace, start, end, false);
    return trace;
  }

  /**
   * Normalize static-world contents values so current volumes behave like water.
   * @returns The normalized contents value.
   */
  _normalizeStaticWorldContents(contents: Defs.content): Defs.content {
    if ((contents <= Defs.content.CONTENT_CURRENT_0) && (contents >= Defs.content.CONTENT_CURRENT_DOWN)) {
      return Defs.content.CONTENT_WATER;
    }

    return contents;
  }

  /**
   * Sample the contents of a brush-backed world without exposing brush internals
   * to higher-level callers.
   * @returns The contents sampled from the brush-backed world.
   */
  _pointContentsBrushStaticWorld(worldModel: BrushModel, point: Vector): number {
    if (!BrushTrace.transformedTestPosition(
      worldModel,
      point,
      Vector.origin,
      Vector.origin,
      Vector.origin,
      Vector.origin,
    )) {
      return Defs.content.CONTENT_SOLID;
    }

    return this._normalizeStaticWorldContents(worldModel.leafTable.contents[worldModel.getLeafIndexForPoint(point)]);
  }

  /**
   * Samples the contents of the static world at a point, through the brush data when the map has it, through the point
   * hull otherwise. Current volumes count as water.
   * @returns The static-world contents at the point, `CONTENT_EMPTY` while no map is loaded.
   */
  pointContents(point: Vector): Defs.content {
    const { worldModel } = this._getStaticWorldSource();

    if (worldModel === null) {
      return Defs.content.CONTENT_EMPTY;
    }

    if (worldModel.hasBrushData) {
      return this._pointContentsBrushStaticWorld(worldModel, point);
    }

    return this._normalizeStaticWorldContents(legacyPointContents(worldModel, point));
  }

  /**
   * Trace static-world geometry using the best collision backend for the active
   * map.
   * @returns The collision trace through static world geometry.
   */
  traceStaticWorld(start: Vector, mins: Vector, maxs: Vector, end: Vector, hullNum = 0): CollisionTrace<TEdict> {
    const { worldEntity, worldModel } = this._getStaticWorldSource();

    if (worldModel === null) {
      return CollisionTrace.empty(end);
    }

    if (hullNum === 0 && worldModel.hasBrushData) {
      return CollisionTrace.fromSharedTrace(
        this._traceBrushModel(worldModel, start, mins, maxs, end, Vector.origin, Vector.origin),
        worldEntity,
      );
    }

    if (hullNum === 0) {
      if (worldEntity === null) {
        if (!this._isPointTrace(mins, maxs)) {
          return CollisionTrace.empty(end);
        }

        return this._traceLegacyHullLine(worldModel.hulls[0], start, end);
      }

      return this._clipMoveToHullState(this._getHullFallbackState(worldEntity), start, mins, maxs, end);
    }

    return this._traceLegacyHullLine(worldModel.hulls[hullNum], start, end);
  }

  /**
   * Traces a box against one brush model alone, placed where the map builds it: at origin zero, unrotated, which is
   * where a mapper draws a door closed. Nothing else is traced, not the world, not the model's entity where it is now.
   * @param modelIndex The brush model's index, `*1` and up for a map's submodels.
   * @returns The collision trace against the model; an empty one when the index is no brush model.
   */
  traceModelAtRest(modelIndex: number, start: Vector, mins: Vector, maxs: Vector, end: Vector): CollisionTrace<TEdict> {
    const model = this._getModelByIndex(modelIndex);

    if (!this._isBrushModel(model)) {
      return CollisionTrace.empty(end);
    }

    if (model.hasBrushData) {
      return CollisionTrace.fromSharedTrace<TEdict>(this._traceBrushModel(model, start, mins, maxs, end, Vector.origin, Vector.origin), null);
    }

    const trace = CollisionTrace.hullInitial<TEdict>(end);
    const offset = new Vector();
    const hull = EntityHulls.forBrushModel(model, mins, maxs, Vector.origin, offset);

    hull.trace(trace, start.copy().subtract(offset), end.copy().subtract(offset), false);

    if (trace.fraction !== 1.0) {
      trace.endpos.add(offset);
    }

    return trace;
  }

  /**
   * Trace a point-sized line against the static world.
   * @returns The collision trace through the static world line segment.
   */
  traceStaticWorldLine(start: Vector, end: Vector, hullNum = 0): CollisionTrace<TEdict> {
    return this.traceStaticWorld(start, Vector.origin, Vector.origin, end, hullNum);
  }

  /**
   * Tests whether a point lies inside a triangle using cross-product winding.
   * @returns True when the point lies inside the triangle.
   */
  _pointInTriangle(p: Vector, v0: Vector, v1: Vector, v2: Vector, normal: Vector): boolean {
    // Small negative tolerance closes micro-gaps between adjacent triangles.
    // The cross product magnitude scales with edge length, so for typical
    // game triangles (edges ~5-50 units) this allows roughly 0.01-0.025 units
    // of perpendicular tolerance per edge.
    const EDGE_TOLERANCE = -0.125;

    const d0 = normal.dot(v1.copy().subtract(v0).cross(p.copy().subtract(v0)));
    const d1 = normal.dot(v2.copy().subtract(v1).cross(p.copy().subtract(v1)));
    const d2 = normal.dot(v0.copy().subtract(v2).cross(p.copy().subtract(v2)));

    return d0 >= EDGE_TOLERANCE && d1 >= EDGE_TOLERANCE && d2 >= EDGE_TOLERANCE;
  }

  /**
   * Update a trace with start-solid information for a triangle-backed entity.
   */
  _updateTriangleStartSolid(
    trace: CollisionTrace<TEdict>,
    triangleTrace: TriangleTraceContext<TEdict>,
    triangle: CollisionTriangle,
    startDistance: number,
    supportRadius: number,
    approach: number,
  ): void {
    if (startDistance < -supportRadius) {
      return;
    }

    const projectedStart = triangleTrace.projectPointOntoPlane(triangleTrace.startCenter, triangle.normal, triangle.planeDist);
    if (!this._pointInTriangle(projectedStart, triangle.v0, triangle.v1, triangle.v2, triangle.normal)) {
      return;
    }

    trace.startsolid = true;
    if ((startDistance - approach) <= 0.0) {
      trace.allsolid = true;
    }
  }

  /**
   * Try to record a nearer face impact from a triangle-backed entity.
   */
  _updateTriangleImpact(
    trace: CollisionTrace<TEdict>,
    triangleTrace: TriangleTraceContext<TEdict>,
    triangle: CollisionTriangle,
    startDistance: number,
    approach: number,
  ): void {
    if (approach < DIST_EPSILON) {
      return;
    }

    let fraction = (startDistance - DIST_EPSILON) / approach;
    fraction = Math.max(0.0, Math.min(1.0, fraction));

    if (fraction >= trace.fraction) {
      return;
    }

    const hitCenter = triangleTrace.getCenterAtFraction(fraction);
    const projectedHit = triangleTrace.projectPointOntoPlane(hitCenter, triangle.normal, triangle.planeDist);
    if (!this._pointInTriangle(projectedHit, triangle.v0, triangle.v1, triangle.v2, triangle.normal)) {
      return;
    }

    trace.fraction = fraction;
    trace.plane.normal = triangle.normal.copy();
    trace.plane.dist = triangle.planeDist;
    trace.ent = triangleTrace.ent;
    trace.joint = triangleTrace.adapter.getTriangleJoint(triangle.triangleIndex);
  }

  /**
   * Build a triangle tracing context if the target entity has usable triangle data.
   * @returns The triangle trace context, or `null` when triangle tracing is unavailable.
   */
  _createTriangleTraceContext(
    state: TriangleCollisionState<TEdict>,
    start: Vector,
    mins: Vector,
    maxs: Vector,
    end: Vector,
  ): TriangleTraceContext<TEdict> | null {
    const triangleAdapter = state.createTriangleAdapter(this.#host.time);

    if (triangleAdapter === null || triangleAdapter.triangleCount === 0) {
      return null;
    }

    return new TriangleTraceContext(state.ent, triangleAdapter, start, mins, maxs, end);
  }

  /**
   * Traces a moving box against a triangle-backed entity using expanded face planes.
   * Each triangle face is expanded outward by the box's support radius
   * (Minkowski sum) and tested for ray intersection. A DIST_EPSILON push-back
   * keeps the endpoint slightly in front of the surface, preventing the next
   * frame's trace from starting on or inside the plane.
   * @returns The collision trace against the triangle-backed entity.
   */
  _clipMoveToTriangleState(
    state: TriangleCollisionState<TEdict>,
    start: Vector,
    mins: Vector,
    maxs: Vector,
    end: Vector,
  ): CollisionTrace<TEdict> {
    const trace = CollisionTrace.empty<TEdict>(end);

    const triangleTrace = this._createTriangleTraceContext(state, start, mins, maxs, end);
    if (triangleTrace === null) {
      return trace;
    }

    for (const index of triangleTrace.getCandidateTriangleIndices()) {
      const triangle = CollisionTriangle.fromTraceContext(triangleTrace, index);
      if (triangle === null) {
        continue;
      }

      const supportRadius = triangleTrace.getBoxSupportRadius(triangle.normal);
      const approach = triangle.getApproach(triangleTrace.moveDir);
      const startDistance = triangle.normal.dot(triangleTrace.startCenter) - triangle.planeDist - supportRadius;

      if (startDistance <= 0.0) {
        this._updateTriangleStartSolid(trace, triangleTrace, triangle, startDistance, supportRadius, approach);
        continue;
      }

      this._updateTriangleImpact(trace, triangleTrace, triangle, startDistance, approach);
    }

    if (trace.fraction < 1.0) {
      trace.endpos = triangleTrace.getTraceEndAtFraction(trace.fraction);
    }

    return trace;
  }

  /**
   * Traces a moving box against a mesh entity.
   * @returns The collision trace against the mesh entity.
   */
  clipMoveToMesh(ent: TEdict, start: Vector, mins: Vector, maxs: Vector, end: Vector): CollisionTrace<TEdict> {
    const state = this._getEntityCollisionState(ent);

    if (!(state instanceof MeshCollisionState)) {
      return CollisionTrace.empty(end);
    }

    return this._clipMoveToTriangleState(state, start, mins, maxs, end);
  }

  /**
   * Traces a moving box against a target entity.
   * @returns The collision trace against the target entity.
   */
  clipMoveToEntity(ent: TEdict, start: Vector, mins: Vector, maxs: Vector, end: Vector): CollisionTrace<TEdict> {
    const state = this._getEntityCollisionState(ent) ?? this._getHullFallbackState(ent);

    return this._clipMoveToEntityWithState(state, start, mins, maxs, end);
  }

  /**
   * Trace against a target entity using its pre-resolved collision state.
   * @returns The collision trace against the target entity.
   */
  _clipMoveToEntityWithState(state: CollisionState<TEdict>, start: Vector, mins: Vector, maxs: Vector, end: Vector): CollisionTrace<TEdict> {
    if (state instanceof TriangleCollisionState) {
      return this._clipMoveToTriangleState(state, start, mins, maxs, end);
    }

    if (state instanceof BrushCollisionState) {
      return this._clipMoveToBrushState(state, start, mins, maxs, end);
    }

    return this._clipMoveToHullState(state, start, mins, maxs, end);
  }
}
