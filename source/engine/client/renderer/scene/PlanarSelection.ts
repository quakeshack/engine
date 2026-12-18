import type Vector from '../../../../shared/Vector.ts';
import type { Plane } from '../../../common/model/BaseModel.ts';
import type { ScreenRect } from './Camera.ts';
import type { OcclusionBox, OcclusionSubject } from './PlanarOcclusion.ts';

/**
 * Most planes `r_planar_reflections` lets a frame choose, each a view of the opaque scene. One more may keep its
 * picture while it fades out (`PlanarSelection.AdvanceFades`).
 */
export const MAX_PLANAR_REFLECTIONS = 4;

/** How long a plane's picture takes to fade in when it gets the picture, and out when it loses it in view, in seconds. */
export const PLANAR_FADE_SECONDS = 0.3;

/**
 * How much a plane that had the picture last frame outranks the others for the budget: a challenger has to be this
 * many times stronger to take it, so two planes of about the same strength do not swap it back and forth.
 */
export const PLANAR_HOLD_ADVANTAGE = 1.5;

/** The share of `r_planar_reflections_distance` at which the picture begins to fade to the probe. */
const FADE_START_SHARE = 0.75;

/**
 * How far the eye has to be in front of a plane, in units, for its mirror to be drawn. Closer, the near plane of the
 * mirrored view passes through its eye and has no depth left to resolve; the surface takes its probe there, as a
 * liquid does from below.
 */
const MIN_EYE_DISTANCE = 1.0;

/**
 * How close two planes have to be to share a picture: their normals within about 0.8° and their distances within a
 * quarter unit. A brush entity's planes are moved with it every frame and come out a little off the world's.
 */
const SAME_PLANE_NORMAL_EPSILON = 1e-4;
const SAME_PLANE_DIST_EPSILON = 0.25;

/**
 * A surface in view that may reflect a picture of its plane: a liquid, or a mirror or glass whose material has the
 * `mirrorDistort` key, of the world or of a brush entity (`BrushModelRenderer.collectPlanarSurfaces`).
 */
export interface PlanarSurface {
  /** The plane it lies on, in world space, facing the way it faces. */
  readonly plane: Plane;

  /** Its reflectance (F0), 0 when it does not reflect. */
  readonly reflectance: number;

  /** The leafs it lies in: the mirrored view of its plane sees what they see. */
  readonly leafs: readonly number[];

  /** The rectangle of the view it covers, 0 to 1. */
  readonly rect: ScreenRect;

  /** The box of its faces, world space: drawn to find out whether the opaque scene hides it (`PlanarOcclusion`). */
  readonly mins: Vector;
  readonly maxs: Vector;
}

/** A candidate while {@link PlanarSelection.GatherCandidates} gathers its surfaces. */
interface CandidateDraft {
  readonly plane: Plane;
  farthest: number;

  /** Whether a surface of it is nearer than where the picture has faded out. */
  near: boolean;
  reflectance: number;
  readonly leafs: number[];
  readonly boxes: OcclusionBox[];

  /** The rectangle around its near surfaces. */
  readonly rect: ScreenRect;
}

/** A plane the frame could render the mirrored view of, with what ranks it. */
export interface PlanarCandidate extends OcclusionSubject {
  /** The plane, facing the eye. */
  readonly plane: Plane;

  /**
   * How far from the eye the farthest corner of the box of any of its surfaces is, those beyond the fade's end included:
   * nearer than where the fade starts, the picture is all of the plane's reflection (`PlanarReflections.pictureCovers`).
   */
  readonly farthest: number;

  /** Share of the view the screen rectangle around its visible surfaces covers, 0 to 1. */
  area: number;

  /** The strongest reflectance (F0) of its visible surfaces. */
  reflectance: number;

  /** The leafs its visible surfaces lie in, each once. */
  readonly leafs: number[];

  /** The boxes of its visible surfaces. */
  readonly boxes: OcclusionBox[];
}

/** Where a picture fades to the probe, in units from the eye: whole up to `start`, gone from `end` on. */
export interface PlanarFadeRange {
  readonly start: number;
  readonly end: number;
}

/** A plane that has a picture this frame, and how much of its reflection the picture is. */
export interface PlanarFade {
  /** The candidate of the plane this frame: its plane (a brush entity's is a new object every frame) and its leafs. */
  candidate: PlanarCandidate;

  /** How much of its reflection the picture is, 0 to 1: rising while the budget chooses the plane, falling otherwise. */
  weight: number;

  /** Whether the budget chose the plane this frame; one that is not fades out, still in view. */
  chosen: boolean;
}

/**
 * A fade range that never fades, for `r_planar_reflections_distance` 0: farther than any map reaches, and start below
 * end, which the shader's smoothstep needs.
 */
const NO_FADE: PlanarFadeRange = { start: 1e6, end: 2e6 };

/**
 * Which planes get a planar reflection's picture, and how much of their reflection it is: the pure part of
 * `PlanarReflections`, from the surfaces in view to the fades of the chosen planes (`docs/reflections.md`, "Planar
 * reflections"). Nothing here touches the GPU or the frame's state.
 */
export default class PlanarSelection {
  /**
   * How many planes a value of `r_planar_reflections` allows.
   * @param value The cvar's value.
   * @returns 0 to {@link MAX_PLANAR_REFLECTIONS}.
   */
  static Budget(value: number): number {
    return Number.isFinite(value) ? Math.min(MAX_PLANAR_REFLECTIONS, Math.max(0, Math.floor(value))) : 0;
  }

  /**
   * Whether two planes are one mirror, so they share a picture: the same object, or the same equation within what a
   * brush entity's planes, moved with it every frame, are off by.
   * @returns True for one plane facing one way.
   */
  static SamePlane(a: Plane, b: Plane): boolean {
    return a === b || (a.normal.dot(b.normal) >= 1.0 - SAME_PLANE_NORMAL_EPSILON && Math.abs(a.dist - b.dist) <= SAME_PLANE_DIST_EPSILON);
  }

  /**
   * Groups the reflecting surfaces the view shows by the plane they lie on, the ones whose plane the eye is in front
   * of. A surface whose box is entirely beyond `maxDistance` (where its picture has faded to the probe) adds nothing
   * but its distance, and a plane all of whose surfaces are is no candidate.
   * @param surfaces The surfaces in view that may reflect a picture of their plane.
   * @param eye Where the eye is.
   * @param maxDistance Where the picture has faded out, units from the eye (`PlanarFadeRange.end`).
   * @returns One candidate per plane, in the order their first surface came.
   */
  static GatherCandidates(surfaces: Iterable<PlanarSurface>, eye: Vector, maxDistance: number): PlanarCandidate[] {
    const drafts: CandidateDraft[] = [];

    for (const surface of surfaces) {
      const { plane, reflectance, rect } = surface;

      if (reflectance <= 0.0 || plane.normal.dot(eye) - plane.dist <= MIN_EYE_DISTANCE) {
        continue;
      }

      let candidate = drafts.find((existing) => PlanarSelection.SamePlane(existing.plane, plane));

      if (candidate === undefined) {
        candidate = { plane, farthest: 0.0, near: false, reflectance: 0.0, leafs: [], boxes: [], rect: { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity } };
        drafts.push(candidate);
      }

      candidate.farthest = Math.max(candidate.farthest, PlanarSelection.#farthestOfBox(eye, surface.mins, surface.maxs));

      if (PlanarSelection.#nearestOfBox(eye, surface.mins, surface.maxs) >= maxDistance) {
        continue;
      }

      candidate.near = true;
      candidate.boxes.push({ mins: surface.mins, maxs: surface.maxs });

      for (const leaf of surface.leafs) {
        if (!candidate.leafs.includes(leaf)) {
          candidate.leafs.push(leaf);
        }
      }

      candidate.reflectance = Math.max(candidate.reflectance, reflectance);
      candidate.rect.x0 = Math.min(candidate.rect.x0, rect.x0);
      candidate.rect.y0 = Math.min(candidate.rect.y0, rect.y0);
      candidate.rect.x1 = Math.max(candidate.rect.x1, rect.x1);
      candidate.rect.y1 = Math.max(candidate.rect.y1, rect.y1);
    }

    const candidates: PlanarCandidate[] = [];

    for (const { plane, farthest, near, reflectance, leafs, boxes, rect } of drafts) {
      if (near) {
        const area = Math.max(0.0, rect.x1 - rect.x0) * Math.max(0.0, rect.y1 - rect.y0);

        candidates.push({ plane, farthest, area, reflectance, leafs, boxes });
      }
    }

    return candidates;
  }

  /**
   * How far from a point the nearest point of a box is: where a surface in it may start to reflect its picture.
   * A distance to the surface's bounds, not a query of the map.
   * @returns Units, 0 inside it.
   */
  static #nearestOfBox(point: Vector, mins: Vector, maxs: Vector): number {
    const x = Math.max(mins[0] - point[0], 0.0, point[0] - maxs[0]);
    const y = Math.max(mins[1] - point[1], 0.0, point[1] - maxs[1]);
    const z = Math.max(mins[2] - point[2], 0.0, point[2] - maxs[2]);

    return Math.sqrt(x * x + y * y + z * z);
  }

  /**
   * How far from a point the farthest corner of a box is: up to where a surface in it may reflect its picture.
   * A distance to the surface's bounds, not a query of the map.
   * @returns Units.
   */
  static #farthestOfBox(point: Vector, mins: Vector, maxs: Vector): number {
    const x = Math.max(point[0] - mins[0], maxs[0] - point[0]);
    const y = Math.max(point[1] - mins[1], maxs[1] - point[1]);
    const z = Math.max(point[2] - mins[2], maxs[2] - point[2]);

    return Math.sqrt(x * x + y * y + z * z);
  }

  /**
   * The candidates the budget renders: the ones whose screen area times reflectance is largest, none that covers
   * nothing and none the opaque scene hides. A plane that had the picture last frame counts
   * {@link PLANAR_HOLD_ADVANTAGE} times as strong.
   * @param candidates From {@link PlanarSelection.GatherCandidates}.
   * @param budget How many, see {@link PlanarSelection.Budget}.
   * @param isHidden Whether a plane is hidden, by the last answer of its occlusion query (`PlanarOcclusion.IsHidden`).
   * @param isHeld Whether the budget chose a plane last frame.
   * @returns At most `budget` candidates, the strongest first.
   */
  static SelectPlanes(candidates: readonly PlanarCandidate[], budget: number, isHidden: (plane: Plane) => boolean, isHeld: (plane: Plane) => boolean): PlanarCandidate[] {
    const score = (candidate: PlanarCandidate): number => candidate.area * candidate.reflectance * (isHeld(candidate.plane) ? PLANAR_HOLD_ADVANTAGE : 1.0);

    return candidates
      .filter((candidate) => candidate.area > 0.0 && !isHidden(candidate.plane))
      .sort((a, b) => score(b) - score(a))
      .slice(0, budget);
  }

  /**
   * Moves the fades of the planes on by a frame. A plane the budget chooses fades in over {@link PLANAR_FADE_SECONDS}
   * (from nothing when it is new); one it no longer chooses fades out over as long, keeping its picture meanwhile, as
   * long as it is still in view. One that left the view (the frustum, an occlusion answer, the distance) has nothing
   * to fade and goes at once.
   * @param fades The fades of the last frame, changed in place: the chosen planes first, then the fading ones, each
   * with this frame's candidate of its plane.
   * @param chosen The candidates the budget chose this frame ({@link PlanarSelection.SelectPlanes}).
   * @param inView The candidates that cover some of the view and are not hidden: a fading plane stays while among them.
   * @param seconds How long the frame took.
   * @param limit The most fades kept, at least the budget: the faintest fading ones go first.
   */
  static AdvanceFades(fades: PlanarFade[], chosen: readonly PlanarCandidate[], inView: readonly PlanarCandidate[], seconds: number, limit: number): void {
    const step = seconds / PLANAR_FADE_SECONDS;

    for (const fade of fades) {
      fade.chosen = false;
    }

    for (const candidate of chosen) {
      let fade = fades.find((existing) => PlanarSelection.SamePlane(existing.candidate.plane, candidate.plane));

      if (fade === undefined) {
        fade = { candidate, weight: 0.0, chosen: true };
        fades.push(fade);
      }

      fade.candidate = candidate;
      fade.chosen = true;
      fade.weight = Math.min(1.0, fade.weight + step);
    }

    for (let index = fades.length - 1; index >= 0; index--) {
      const fade = fades[index];

      if (fade.chosen) {
        continue;
      }

      const candidate = inView.find((existing) => PlanarSelection.SamePlane(existing.plane, fade.candidate.plane));

      fade.weight -= step;

      if (candidate === undefined || fade.weight <= 0.0) {
        fades.splice(index, 1);
        continue;
      }

      fade.candidate = candidate;
    }

    fades.sort((a, b) => Number(b.chosen) - Number(a.chosen) || b.weight - a.weight);
    fades.length = Math.min(fades.length, limit);
  }

  /**
   * Where the pictures fade to the probe, by `r_planar_reflections_distance`.
   * @param value The cvar's value: the distance from the eye at which a surface reflects its probe alone.
   * @returns From the last quarter before it to it; never for 0 or nonsense.
   */
  static FadeRange(value: number): PlanarFadeRange {
    return Number.isFinite(value) && value > 0.0 ? { start: value * FADE_START_SHARE, end: value } : NO_FADE;
  }

  /**
   * Whether a picture is all of its plane's reflection, see `PlanarReflections.pictureCovers`.
   * @param fade The plane's fade.
   * @param range Where pictures fade to the probe with the distance.
   * @returns True when it has faded in and none of the plane's surfaces reaches to where it fades out.
   */
  static Covers(fade: PlanarFade, range: PlanarFadeRange): boolean {
    return fade.weight >= 1.0 && fade.candidate.farthest <= range.start;
  }
}
