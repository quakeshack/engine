import type { WorldSurfaceBatch } from '../../../common/model/BSP.ts';
import type { Plane } from '../../../common/model/BaseModel.ts';
import type { EntityGlassPlane } from '../models/BrushModelRenderer.ts';
import type { ScreenRect } from './Camera.ts';
import { TransparentKind, type SortKindDistance, type TransparentItem } from './TransparentPass.ts';

/**
 * Units in front of a plane that a box still counts as behind it, for the copies of the scene: the faces of a pane meet
 * on each other's planes, and the box of a turned brush entity is rounded.
 */
const PLANE_SIDE_EPSILON = 0.5;

/**
 * Largest shift of a refracting surface per axis and unit of strength, as a share of the screen. Must match
 * `REFRACTION_MAX_SHIFT` in `include/refraction.glsl`: the copy of the scene has to reach as far as the shader samples.
 */
export const REFRACTION_MAX_SHIFT = 0.02;

/**
 * Where the transparent pass copies the scene for what refracts, and how much of it each copy covers
 * (`docs/refraction.md`): the planning of `TransparentPass.Render`, without a GL context.
 */
export default class SceneCopyPlan {
  /** The screen bounds of the item `PlanItemRects()` is looking at. */
  static readonly #itemBounds: ScreenRect = { x0: 0.0, y0: 0.0, x1: 1.0, y1: 1.0 };

  /**
   * Decides before which items of a sorted pass the scene color is copied for the items that refract what is behind
   * them. A refracting item replaces its pixels with the copy, so everything drawn before it has to be in the copy,
   * or it vanishes behind it. A copy is made before the first item of every run of refracting items, and again within
   * a run before an item that needs what one drawn earlier with the same copy drew (`sharesCopy` false): a pane behind
   * a nearer one, a glass wall in front of a pool. Items that do not cover each other share a copy: a full-screen blit
   * per refracting item would be too much on maps full of liquid.
   * @param items The items in drawing order.
   * @param isRefractive Whether an item refracts.
   * @param copyBefore Filled with one entry per item, true where the copy is made before drawing it.
   * @param sharesCopy Whether the refracting item at index `later` can do with a copy made before the one at index
   * `earlier` was drawn; asked for every earlier item that uses the copy.
   * @returns `copyBefore`.
   */
  static PlanSceneCopies<T extends SortKindDistance>(
    items: readonly T[],
    isRefractive: (item: T) => boolean,
    copyBefore: boolean[],
    sharesCopy: (earlier: number, later: number) => boolean = () => true,
  ): boolean[] {
    // the first item that uses the copy made last, -1 outside a run of refracting items
    let first = -1;

    copyBefore.length = items.length;

    for (let i = 0; i < items.length; i++) {
      if (!isRefractive(items[i])) {
        copyBefore[i] = false;
        first = -1;
        continue;
      }

      let shares = first >= 0;

      for (let earlier = first; shares && earlier < i; earlier++) {
        shares = sharesCopy(earlier, i);
      }

      copyBefore[i] = !shares;
      first = shares ? first : i;
    }

    return copyBefore;
  }

  /**
   * Works out what each refracting item of a pass reads of the copy of the scene: its screen bounds grown by how far
   * it can shift. Strength has no upper limit, it comes from the map, the material and `r_refraction`, so the shift is
   * taken from the strength of the item.
   * @param items The items in drawing order.
   * @param strengthOf How strongly an item refracts, 0 when it does not.
   * @param boundsOf Fills in the screen bounds of an item.
   * @param rects Receives one entry per item: a new rectangle, `null` for an item that does not refract. Reused.
   */
  static PlanItemRects<T>(
    items: readonly T[],
    strengthOf: (item: T) => number,
    boundsOf: (item: T, out: ScreenRect) => void,
    rects: (ScreenRect | null)[],
  ): void {
    const bounds = SceneCopyPlan.#itemBounds;

    rects.length = items.length;

    for (let i = 0; i < items.length; i++) {
      const strength = strengthOf(items[i]);

      if (strength <= 0.0) {
        rects[i] = null;
        continue;
      }

      const shift = strength * REFRACTION_MAX_SHIFT;

      boundsOf(items[i], bounds);
      rects[i] = { x0: bounds.x0 - shift, y0: bounds.y0 - shift, x1: bounds.x1 + shift, y1: bounds.y1 + shift };
    }
  }

  /**
   * Works out what each copy of a plan from `PlanSceneCopies` has to cover: what the refracting items that use it read
   * (`PlanItemRects`).
   * @param copyBefore The plan.
   * @param itemRects What each item reads, `null` for one that does not refract.
   * @param rects Receives one rectangle per copy, in drawing order. Reused, and only as long as it has to be.
   */
  static PlanCopyRects(copyBefore: readonly boolean[], itemRects: readonly (ScreenRect | null)[], rects: ScreenRect[]): void {
    let copies = 0;
    let rect: ScreenRect | null = null;

    for (let i = 0; i < copyBefore.length; i++) {
      if (copyBefore[i]) {
        if (copies === rects.length) {
          rects.push({ x0: 0.0, y0: 0.0, x1: 0.0, y1: 0.0 });
        }

        rect = rects[copies++];
        rect.x0 = Infinity;
        rect.y0 = Infinity;
        rect.x1 = -Infinity;
        rect.y1 = -Infinity;
      }

      const read = itemRects[i];

      if (rect === null || read === null) {
        continue;
      }

      rect.x0 = Math.min(rect.x0, read.x0);
      rect.y0 = Math.min(rect.y0, read.y0);
      rect.x1 = Math.max(rect.x1, read.x1);
      rect.y1 = Math.max(rect.y1, read.y1);
    }
  }

  /**
   * Whether a refracting item can be drawn with a copy of the scene made before an earlier refracting item was drawn:
   * when the earlier one drew nowhere this one reads; when both lie on one plane of the world, so neither can be behind
   * the other (the shift may still read across their edge, the price of one copy for the batches of a lake); and when
   * each lies behind the other's plane, the faces of one pane, which meet at most along an edge (a ray from the eye
   * that met both would meet each where it crosses the other's plane, the same point). A pane behind a nearer one, a
   * glass wall in front of a pool and the liquid seen through a window get a copy of their own where they overlap on
   * screen.
   * @param earlierRect What the earlier item reads (`PlanItemRects`), which covers what it drew.
   * @param laterRect What this item reads.
   * @returns True when this item does not need what the earlier one drew.
   */
  static SharesCopy(this: void, earlier: TransparentItem, earlierRect: ScreenRect, later: TransparentItem, laterRect: ScreenRect): boolean {
    const earlierPlane = SceneCopyPlan.#planeOf(earlier);
    const laterPlane = SceneCopyPlan.#planeOf(later);

    if (earlierPlane !== null && earlierPlane === laterPlane) {
      return true;
    }

    if (earlierRect.x1 <= laterRect.x0 || laterRect.x1 <= earlierRect.x0 || earlierRect.y1 <= laterRect.y0 || laterRect.y1 <= earlierRect.y0) {
      return true;
    }

    return earlierPlane !== null && laterPlane !== null && SceneCopyPlan.#liesBehind(later, earlierPlane) && SceneCopyPlan.#liesBehind(earlier, laterPlane);
  }

  /**
   * @returns The plane an item's surfaces lie on, facing the way they face, world space: of a batch of the world
   * (batches on one plane name the same object) or the glass of a brush entity's plane; `null` for any other item and a
   * batch on several.
   */
  static #planeOf(item: TransparentItem): Plane | null {
    switch (item.kind) {
      case TransparentKind.RefractiveWorldSurface:
      case TransparentKind.Turbulent:
        return (item.data as WorldSurfaceBatch).plane;
      case TransparentKind.EntityGlass:
        return (item.data as EntityGlassPlane).worldPlane;
      default:
        return null;
    }
  }

  /**
   * Whether the box of an item that has a plane ({@link SceneCopyPlan.#planeOf}) is behind a plane or on it, up to
   * {@link PLANE_SIDE_EPSILON}. A test of the batch's bounds against the plane, not of the map.
   * @param item A world batch or a brush entity's glass plane.
   * @param plane The plane, world space.
   * @returns True when no corner of the box is in front of the plane.
   */
  static #liesBehind(item: TransparentItem, plane: Plane): boolean {
    const { mins, maxs } = item.data as WorldSurfaceBatch | EntityGlassPlane;
    const normal = plane.normal;
    let farthest = -plane.dist;

    for (let axis = 0; axis < 3; axis++) {
      farthest += Math.max(normal[axis] * mins[axis], normal[axis] * maxs[axis]);
    }

    return farthest <= PLANE_SIDE_EPSILON;
  }
}
