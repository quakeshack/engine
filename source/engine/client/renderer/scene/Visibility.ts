import Vector from '../../../../shared/Vector.ts';
import { content } from '../../../../shared/Defs.ts';
import { eventBus } from '../../../common/EventBus.ts';
import { revealedVisibility, type BrushModel, type Visibility as VisibilityData } from '../../../common/model/BSP.ts';
import { clientRuntimeState } from '../../ClientState.ts';
import clientCvars from '../../ClientCvars.ts';
import rendererCvars from '../resources/RendererCvars.ts';
import Camera from './Camera.ts';
import { WorldRenderState } from '../../../common/model/WorldRenderState.ts';

/** A marking of the view kept aside while a view of its own marks what it sees ({@link Visibility.SaveMarking}). */
export interface VisibilityMarking {
  /** The leafs it lists, front to back. */
  readonly leafs: number[];

  /** Whether one of them has sky surfaces. */
  skyVisible: boolean;

  /** The view leaf it was made for; `null` when it was not to be kept, so the next `MarkLeafs` marks again. */
  viewleaf: number | null;
}

/**
 * What of the map the view can see: the leaf the view origin is in, and which leafs and nodes the PVS reveals
 * from there. The model renderers compare a leaf's `visframe` with `visframecount` to know whether to draw it.
 *
 * The marking is cached per view leaf. Anything that changes what a leaf reveals (area portals opening, `r_novis`,
 * `cl_areaportals`) invalidates the cache through the subscriptions at the bottom of this file; losing one of them
 * makes the PVS go stale silently.
 */
class Visibility {
  /** Counter that marks nodes and leafs as revealed in the current marking; bumped by every `MarkLeafs`. */
  static visframecount = 0;

  /** Index of the leaf the view origin is in. `null` before the first frame and after a map change. */
  static viewleaf: number | null = null;

  /** The view leaf the nodes were last marked for. `null` forces the next `MarkLeafs` to mark again. */
  static oldviewleaf: number | null = null;

  /** Whether any revealed leaf has sky surfaces, so the sky needs drawing. */
  static skyVisible = true;

  /**
   * Finds the leaf the view origin is in and makes it the view leaf. Runs once per frame after the refdef is
   * final and before anything asks for the view contents (the blend color, the sound listener, fog).
   * @returns Index of the view leaf.
   */
  static UpdateViewLeaf(): number {
    const worldmodel = clientRuntimeState.worldmodel!;
    console.assert(worldmodel !== null, 'worldmodel required');

    const leaf = worldmodel.getLeafIndexForPoint(Camera.refdef.vieworg);
    Visibility.viewleaf = leaf;

    return leaf;
  }

  /**
   * What the eye is in: the contents of the view leaf.
   * @returns `CONTENT_EMPTY` before there is a view.
   */
  static get viewContents(): content {
    const worldmodel = clientRuntimeState.worldmodel;

    if (worldmodel === null || Visibility.viewleaf === null) {
      return content.CONTENT_EMPTY;
    }

    return worldmodel.leafTable.contents[Visibility.viewleaf];
  }

  /**
   * Forgets the view leaf and the marking, so the next frame calculates them again.
   */
  static Reset(): void {
    Visibility.viewleaf = null;
    Visibility.oldviewleaf = null;
  }

  /**
   * Marks the nodes on the path from every revealed leaf to the root, then walks the tree once to see whether
   * any revealed leaf shows sky. Does nothing while the view leaf has not changed.
   */
  static MarkLeafs(): void {
    const worldmodel = clientRuntimeState.worldmodel!;
    console.assert(worldmodel !== null, 'worldmodel required');

    const novis = rendererCvars.novis;

    if ((Visibility.oldviewleaf === Visibility.viewleaf) && (novis.value === 0)) {
      return;
    }
    Visibility.visframecount++;
    Visibility.oldviewleaf = Visibility.viewleaf;

    const state = WorldRenderState.of(worldmodel);
    const viewleaf = Visibility.viewleaf;
    const vis = (novis.value === 1 || viewleaf === null || viewleaf === 0) ? revealedVisibility : (
      novis.value === 2 ?
        worldmodel.getPhsByLeaf(viewleaf) :
        worldmodel.getPvsByLeaf(viewleaf)
    );

    Visibility.#markRevealed(worldmodel, state, vis, viewleaf);

    do {
      if (novis.value !== 0 || viewleaf === null) {
        break;
      }
      const p = Camera.refdef.vieworg.copy();
      let leaf: number;
      if (worldmodel.leafTable.contents[viewleaf] <= content.CONTENT_WATER) {
        leaf = worldmodel.getLeafIndexForPoint(p.add(new Vector(0, 0, 16.0)));
        if (worldmodel.leafTable.contents[leaf] <= content.CONTENT_WATER) {
          break;
        }
      } else {
        leaf = worldmodel.getLeafIndexForPoint(p.add(new Vector(0, 0, -16.0)));
        if (worldmodel.leafTable.contents[leaf] > content.CONTENT_WATER) {
          break;
        }
      }
      if (leaf === viewleaf) {
        break;
      }
      Visibility.#markRevealed(worldmodel, state, worldmodel.getPvsByLeaf(leaf), viewleaf);
    // eslint-disable-next-line no-constant-condition
    } while (false);
    Visibility.skyVisible = false;
    state.visibleLeafs.length = 0;
    Visibility.#walkMarkedNodes(worldmodel, state, 0);
  }

  /**
   * Marks what a view of its own sees, when that is not what the view leaf's PVS says: a mirrored view
   * (`PlanarReflections`) sees what the mirror's surface sees. The leafs are listed front to back from the eye as it
   * is now (`Camera.refdef.vieworg`, the mirrored one); area portals are checked against the view leaf, the real eye's.
   * The marking of the view leaf is gone afterwards: the next {@link Visibility.MarkLeafs} marks it again, unless
   * {@link Visibility.RestoreMarking} gives it back.
   * @param vis What the view reveals; with `r_novis` every leaf.
   */
  static MarkRevealed(vis: VisibilityData): void {
    const worldmodel = clientRuntimeState.worldmodel!;
    console.assert(worldmodel !== null, 'worldmodel required');

    const state = WorldRenderState.of(worldmodel);

    Visibility.visframecount++;
    Visibility.oldviewleaf = null;
    Visibility.#markRevealed(worldmodel, state, rendererCvars.novis.value !== 0 ? revealedVisibility : vis, Visibility.viewleaf);
    Visibility.skyVisible = false;
    state.visibleLeafs.length = 0;
    Visibility.#walkMarkedNodes(worldmodel, state, 0);
  }

  /**
   * Keeps the current marking aside, for {@link Visibility.RestoreMarking} to give back after the markings of views of
   * their own ({@link Visibility.MarkRevealed}).
   * @param marking Receives the marking; its list is reused.
   */
  static SaveMarking(marking: VisibilityMarking): void {
    const state = WorldRenderState.of(clientRuntimeState.worldmodel!);

    marking.leafs.length = 0;

    for (const leaf of state.visibleLeafs) {
      marking.leafs.push(leaf);
    }

    marking.skyVisible = Visibility.skyVisible;
    marking.viewleaf = Visibility.oldviewleaf;
  }

  /**
   * Makes a marking kept aside by {@link Visibility.SaveMarking} the current one again, without marking the map anew:
   * marking it again after the mirrored views took 0.4 to 0.6 ms on hw_doom (`plans/reflections-rework.md`, R9b).
   * @param marking The marking.
   */
  static RestoreMarking(marking: VisibilityMarking): void {
    const state = WorldRenderState.of(clientRuntimeState.worldmodel!);
    const count = ++Visibility.visframecount;

    // the leafs listed are those stamped with the current marking (WorldRenderState.visibleLeafs)
    state.visibleLeafs.length = 0;

    for (const leaf of marking.leafs) {
      state.visframes[leaf] = count;
      state.visibleLeafs.push(leaf);
    }

    Visibility.skyVisible = marking.skyVisible;
    Visibility.oldviewleaf = marking.viewleaf;
  }

  /**
   * Marks every revealed leaf and the nodes on its path to the root.
   * @param worldmodel The map.
   * @param state The marks of the map.
   * @param vis What the view reveals.
   * @param viewleaf The leaf of the view, which area portals are measured from; they are not checked without one.
   */
  static #markRevealed(worldmodel: BrushModel, state: WorldRenderState, vis: VisibilityData, viewleaf: number | null): void {
    const leafs = worldmodel.leafTable;
    const nodes = worldmodel.nodeTable;
    const marks = state.markframes;
    const count = Visibility.visframecount;
    const checkPortals = clientCvars.areaportals.value > 0;

    for (let leaf = 1; leaf < leafs.count; leaf++) {
      if (!vis.isRevealed(leaf)) {
        continue;
      }

      if (checkPortals && viewleaf !== null && !worldmodel.leafsConnected(viewleaf, leaf)) {
        continue;
      }

      const slot = state.nodeCount + leaf;

      if (marks[slot] === count) {
        continue;
      }

      marks[slot] = count;

      for (let node = leafs.parents[leaf]; node >= 0; node = nodes.parents[node]) {
        if (marks[node] === count) {
          break;
        }

        marks[node] = count;
      }
    }
  }

  /**
   * Stamps the leafs that were marked in this marking with the current frame count, lists them in `visibleLeafs`
   * and notes whether one of them has sky surfaces. The child on the side of the view origin comes first, so the list
   * runs front to back and the depth test rejects most of what is hidden before its fragments shade (the screen-space
   * march of a reflecting surface is the expensive part). The order is that of the origin at marking time, which is
   * all the depth rejection needs. A node this marking left alone holds no marked leaf and is not entered: the whole
   * tree took 0.6 to 1.4 ms on hw_e1m2 and hw_doom, once more for every mirrored view (`plans/reflections-rework.md`,
   * R9b).
   */
  static #walkMarkedNodes(worldmodel: BrushModel, state: WorldRenderState, reference: number): void {
    if (reference >= 0 && state.markframes[reference] !== Visibility.visframecount) {
      return;
    }

    if (reference < 0) {
      const leaf = ~reference;

      if (worldmodel.leafTable.contents[leaf] === content.CONTENT_SOLID) {
        return;
      }

      if (state.markframes[state.nodeCount + leaf] !== Visibility.visframecount) {
        return;
      }

      state.visframes[leaf] = Visibility.visframecount;
      state.visibleLeafs.push(leaf);

      if (state.skychains[leaf] !== state.waterchains[leaf]) {
        Visibility.skyVisible = true;
      }

      return;
    }

    const plane = worldmodel.planes[worldmodel.nodeTable.planeNums[reference]];
    const near = Camera.refdef.vieworg.dot(plane.normal) - plane.dist > 0 ? 0 : 1;

    Visibility.#walkMarkedNodes(worldmodel, state, worldmodel.nodeTable.children[reference * 2 + near]);
    Visibility.#walkMarkedNodes(worldmodel, state, worldmodel.nodeTable.children[reference * 2 + 1 - near]);
  }
}

export default Visibility;

eventBus.subscribe('areaportals.changed', () => {
  Visibility.oldviewleaf = null;
});

eventBus.subscribe('cvar.changed', (cvarName) => {
  switch (cvarName) {
    case 'r_novis':
    case 'cl_areaportals':
      Visibility.oldviewleaf = null;
      break;
  }
});
