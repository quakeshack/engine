import Vector from '../../../../shared/Vector.ts';
import type { BrushTexInfo, BrushTexVec } from '../../../common/model/BSP.ts';
import type { Face } from '../../../common/model/BaseModel.ts';
import { clientRuntimeState } from '../../ClientState.ts';
import Interpolation from '../scene/Interpolation.ts';
import LightStyles from './LightStyles.ts';

/** Light color (0-255 per channel) and the point lighting seems to come from, as the shaders take them. */
export type LightPointResult = [Vector, Vector];

/**
 * Samples the baked light of the world at a point: the lightmap of the surface below it, the BSPX lightgrid and
 * the deluxemap direction, with the current lightstyles applied.
 */
export class LightSampler {
  /** Offsets in the grid data of the corner points of the sample in progress. */
  static readonly #gridPointOffsets = new Int32Array(8);

  /** Weights of the corner points of the sample in progress. */
  static readonly #gridPointWeights = new Float64Array(8);

  /** Where the last trace ended: the surface, the point on it, and that point in the surface's lightmap, in texture units. */
  static readonly #hit: { surface: Face | null; readonly point: Vector; s: number; t: number } = { surface: null, point: new Vector(), s: 0, t: 0 };

  /**
   * Converts a texture axis of a surface (s or t) to a vector.
   * @returns The axis as a vector, the offset in `[3]` is not part of it.
   */
  static TextureAxisToVector(texVec: BrushTexVec): Vector {
    return new Vector(texVec[0], texVec[1], texVec[2]);
  }

  /**
   * Traces a line down the BSP tree to the first lit surface and reads its light.
   * @param reference The node to start at (its index), or a leaf (`~index`), which has no surfaces.
   * @param start Start of the line.
   * @param end End of the line.
   * @returns The light and where it was found, or null when the line hits no lit surface.
   */
  static RecursiveLightPoint(reference: number, start: Vector, end: Vector): LightPointResult | null {
    if (!LightSampler.#findSurface(reference, start[0], start[1], start[2], end[0], end[1], end[2])) {
      return null;
    }

    return [LightSampler.#surfaceLight(), LightSampler.#surfaceLightOrigin()];
  }

  /**
   * Finds the first surface with a lightmap position under a line and leaves it in {@link LightSampler.#hit}. Runs for
   * every entity and frame, so it works on numbers: a vector per crossed node would be most of its cost.
   * @param reference The node to start at (its index), or a leaf (`~index`), which has no surfaces.
   * @param startX Start of the line.
   * @param startY Start of the line.
   * @param startZ Start of the line.
   * @param endX End of the line.
   * @param endY End of the line.
   * @param endZ End of the line.
   * @returns False when the line hits no such surface.
   */
  static #findSurface(reference: number, startX: number, startY: number, startZ: number, endX: number, endY: number, endZ: number): boolean {
    const worldmodel = clientRuntimeState.worldmodel!;
    console.assert(worldmodel !== null, 'worldmodel required');
    const nodes = worldmodel.nodeTable;
    let node = reference;
    let fromX = startX;
    let fromY = startY;
    let fromZ = startZ;

    while (node >= 0) {
      const plane = worldmodel.planes[nodes.planeNums[node]];
      const normal = plane.normal;
      const front = fromX * normal[0] + fromY * normal[1] + fromZ * normal[2] - plane.dist;
      const back = endX * normal[0] + endY * normal[1] + endZ * normal[2] - plane.dist;
      const side = front < 0;
      const frontChild = nodes.children[node * 2 + (side ? 1 : 0)];

      if ((back < 0) === side) {
        node = frontChild;
        continue;
      }

      const frac = front / (front - back);
      const midX = Math.fround(fromX + (endX - fromX) * frac);
      const midY = Math.fround(fromY + (endY - fromY) * frac);
      const midZ = Math.fround(fromZ + (endZ - fromZ) * frac);

      if (
        LightSampler.#findSurface(frontChild, fromX, fromY, fromZ, midX, midY, midZ)
        || LightSampler.#findSurfaceOfNode(node, midX, midY, midZ)
      ) {
        return true;
      }

      node = nodes.children[node * 2 + (side ? 0 : 1)];
      fromX = midX;
      fromY = midY;
      fromZ = midZ;
    }

    return false;
  }

  /**
   * Finds the surface of a node that holds a point of the node's plane and leaves it in {@link LightSampler.#hit}.
   * @param node Index of the node.
   * @param x The point.
   * @param y The point.
   * @param z The point.
   * @returns False when the point is on none of them.
   */
  static #findSurfaceOfNode(node: number, x: number, y: number, z: number): boolean {
    const worldmodel = clientRuntimeState.worldmodel!;
    const nodes = worldmodel.nodeTable;
    const firstFace = nodes.firstFaces[node];
    const endFace = firstFace + nodes.numFaces[node];

    for (let faceIndex = firstFace; faceIndex < endFace; faceIndex++) {
      const surf = worldmodel.faces[faceIndex];

      if (surf.sky) {
        continue;
      }

      const [sAxis, tAxis] = worldmodel.texinfo[surf.texinfo].vecs;
      const ds = x * sAxis[0] + y * sAxis[1] + z * sAxis[2] + sAxis[3] - surf.texturemins[0];
      const dt = x * tAxis[0] + y * tAxis[1] + z * tAxis[2] + tAxis[3] - surf.texturemins[1];

      if (ds < 0 || dt < 0 || ds > surf.extents[0] || dt > surf.extents[1]) {
        continue;
      }

      const hit = LightSampler.#hit;

      hit.surface = surf;
      hit.point.setTo(x, y, z);
      hit.s = ds;
      hit.t = dt;

      return true;
    }

    return false;
  }

  /**
   * Reads the lightmap where the last trace ended.
   * @returns The light, black for a surface without a lightmap.
   */
  static #surfaceLight(): Vector {
    const worldmodel = clientRuntimeState.worldmodel!;
    const { surface, s, t } = LightSampler.#hit;
    const surf = surface!;
    const light = new Vector();

    if (surf.styles.length === 0 || surf.lightofs < 0) {
      return light;
    }

    const lmshift = surf.lmshift!;
    console.assert(lmshift !== null, 'face lightmap shift required');

    const smax = (surf.extents[0] >> lmshift) + 1;
    const tmax = (surf.extents[1] >> lmshift) + 1;
    const haveRGB = worldmodel.lightdata_rgb !== null;
    const lightdata = (haveRGB ? worldmodel.lightdata_rgb : worldmodel.lightdata)!;
    console.assert(lightdata !== null, 'world lightdata required');
    const channels = haveRGB ? 3 : 1;
    const uInterpolation = Interpolation.Lightstyle();

    for (let k = 0; k < channels; k++) {
      let lightmap = surf.lightofs + (t >> lmshift) * smax + (s >> lmshift);

      for (let maps = 0; maps < surf.styles.length; maps++) {
        const scale = (
          LightStyles.lightstylevalue_a[surf.styles[maps]] * (1 - uInterpolation) +
          LightStyles.lightstylevalue_b[surf.styles[maps]] * uInterpolation
        ) * 22.0;

        light[k] += lightdata[lightmap * channels + k] * scale;

        lightmap += tmax * smax;
      }
    }

    if (!haveRGB) {
      // replicate for green and blue
      light[1] = light[0];
      light[2] = light[0];
    }

    light[0] = light[0] >> 8;
    light[1] = light[1] >> 8;
    light[2] = light[2] >> 8;

    return light;
  }

  /**
   * Where the light of the surface the last trace ended on seems to come from.
   *
   * Without a deluxemap, assume the light comes mostly from directly above rather than trusting the hit surface's own
   * normal: a downward trace grazing a slanted ramp or wall ledge can return a tilted normal that doesn't represent the
   * area's general lighting, and top-down is what classic Quake always assumed here anyway. Uses
   * #topDownFallbackDirection (a slight tilt) rather than a pure (0, 0, 1): entities only ever yaw about world Z, and a
   * perfectly vertical light direction is invariant to rotation about that same axis, so an entity spinning in place
   * keeps an entirely unchanged relationship between its own normals and a light directly overhead — the
   * diffuse/specular response would never change while it turns, reading as the highlight being stuck to the mesh. The
   * slight tilt breaks that symmetry.
   * @returns The point; the end of the trace itself for a surface without a lightmap.
   */
  static #surfaceLightOrigin(): Vector {
    const { surface, s, t, point } = LightSampler.#hit;
    const surf = surface!;
    const origin = point.copy();

    if (surf.styles.length === 0 || surf.lightofs < 0) {
      return origin;
    }

    const lmshift = surf.lmshift!;
    const tex = clientRuntimeState.worldmodel!.texinfo[surf.texinfo];
    const smax = (surf.extents[0] >> lmshift) + 1;
    const tmax = (surf.extents[1] >> lmshift) + 1;
    const direction = LightSampler.SampleDeluxemapDirection(surf, tex, smax, tmax, s >> lmshift, t >> lmshift, Interpolation.Lightstyle())
      ?? LightSampler.#topDownFallbackDirection.copy();

    return origin.add(direction.multiply(LightSampler.#lightOriginProxyDistance));
  }

  /**
   * Distance used to project a light direction — either deluxemap-derived or
   * the top-down fallback used when no deluxemap texel is available — into a
   * proxy light-origin point. Must dominate the sampled entity's height above
   * the surface (tens of units) so the true direction isn't swamped by that
   * gap; otherwise the proxy origin sits close enough to the model that the
   * light-to-vertex direction is driven by the model's own local geometry
   * instead of a consistent world-space direction, leaving specular
   * highlights fixed to the mesh instead of sweeping as the camera orbits.
   */
  static readonly #lightOriginProxyDistance = 512.0;

  /**
   * Unit direction toward the assumed light source when a face has no
   * deluxemap texel (see the fallback branch above). 30° off vertical at an
   * arbitrary azimuth: entities only ever rotate (yaw) about world Z, and a
   * direction with no horizontal component at all is invariant to that
   * rotation, so it can never be told apart from an entity-attached light —
   * an entity spinning in place would show no change whatsoever in its
   * diffuse or specular response. The tilt keeps this reading as mostly an
   * overhead light while still varying with an entity's facing.
   */
  static readonly #topDownFallbackDirection = new Vector(
    Math.sin(30.0 * Math.PI / 180.0) * Math.cos(45.0 * Math.PI / 180.0),
    Math.sin(30.0 * Math.PI / 180.0) * Math.sin(45.0 * Math.PI / 180.0),
    Math.cos(30.0 * Math.PI / 180.0),
  );

  /**
   * Samples the BSPX deluxemap (dominant light direction per lightmap texel,
   * written by ericw-tools' `LIGHTINGDIR` lump) at the given face texel and
   * decodes it into a world-space, entity-independent light direction.
   * Mirrors the RGB lightdata sampling loop above, blending across active
   * lightstyles with the same intensity weighting, and reconstructs the
   * tangent-space-encoded direction into world space via the face's texture
   * axes and normal, matching the encoding in ericw-tools' `WriteSingleLightmap`.
   * @returns Normalized world-space direction pointing from the surface
   * toward the light, or null when no deluxemap data is available for this face.
   */
  static SampleDeluxemapDirection(surf: Face, tex: BrushTexInfo, smax: number, tmax: number, ds: number, dt: number, uInterpolation: number): Vector | null {
    const worldmodel = clientRuntimeState.worldmodel!;
    console.assert(worldmodel !== null, 'worldmodel required');

    if (worldmodel.deluxemap === null) {
      return null;
    }

    const deluxemap = worldmodel.deluxemap;
    const tangentDir = new Vector();
    let totalWeight = 0.0;

    for (let k = 0; k < 3; k++) {
      let lightmap = surf.lightofs + dt * smax + ds;

      for (let maps = 0; maps < surf.styles.length; maps++) {
        const scale = (
          LightStyles.lightstylevalue_a[surf.styles[maps]] * (1 - uInterpolation) +
          LightStyles.lightstylevalue_b[surf.styles[maps]] * uInterpolation
        ) * 22.0;

        tangentDir[k] += (deluxemap[lightmap * 3 + k] / 128.0 - 1.0) * scale;

        if (k === 0) {
          totalWeight += scale;
        }

        lightmap += tmax * smax;
      }
    }

    if (totalWeight <= 0.0) {
      return null;
    }

    tangentDir.multiply(1.0 / totalWeight);

    const sAxis = LightSampler.TextureAxisToVector(tex.vecs[0]);
    sAxis.normalize();
    const tAxis = LightSampler.TextureAxisToVector(tex.vecs[1]);
    tAxis.normalize();
    tAxis.multiply(-1.0);

    const worldDir = new Vector(
      tangentDir[0] * sAxis[0] + tangentDir[1] * tAxis[0] + tangentDir[2] * surf.normal[0],
      tangentDir[0] * sAxis[1] + tangentDir[1] * tAxis[1] + tangentDir[2] * surf.normal[1],
      tangentDir[0] * sAxis[2] + tangentDir[1] * tAxis[2] + tangentDir[2] * surf.normal[2],
    );

    return worldDir.normalize() > 0.0001 ? worldDir : null;
  }

  static LightPoint(p: Vector): LightPointResult {
    const worldmodel = clientRuntimeState.worldmodel!;
    console.assert(worldmodel !== null, 'worldmodel required');

    if (worldmodel.lightdata === null && worldmodel.lightdata_rgb === null) {
      return [new Vector(255, 255, 255), new Vector(0, 0, 0)];
    }

    // Try lightgrid first if available
    if (worldmodel.lightgrid !== null) {
      const gridResult = LightSampler.LightPointFromGrid(p);
      if (gridResult !== null) {
        // Get a proper light origin from surface trace for directional shading.
        // The lightgrid provides correct color but has no surface information,
        // so we trace downward to find the surface below the entity.
        if (LightSampler.#findSurface(0, p[0], p[1], p[2], p[0], p[1], Math.fround(p[2] - 2048.0))) {
          gridResult[1] = LightSampler.#surfaceLightOrigin();
        }
        return gridResult;
      }
    }

    const r = LightSampler.RecursiveLightPoint(0, p, new Vector(p[0], p[1], p[2] - 2048.0));

    if (r === null) {
      return [new Vector(0, 0, 0), new Vector(0, 0, 0)];
    }

    return r;
  }

  /**
   * Samples lighting from the lightgrid octree with trilinear interpolation.
   * @returns Interpolated RGB light and origin, or null when no grid sample is available.
   */
  static LightPointFromGrid(pos: Vector): LightPointResult | null {
    const worldmodel = clientRuntimeState.worldmodel!;
    console.assert(worldmodel !== null, 'worldmodel required');
    const grid = worldmodel.lightgrid;

    if (grid === null) {
      return null;
    }

    // Convert world position to grid space
    const gridX = (pos[0] - grid.mins[0]) / grid.step[0];
    const gridY = (pos[1] - grid.mins[1]) / grid.step[1];
    const gridZ = (pos[2] - grid.mins[2]) / grid.step[2];

    // Get the 8 surrounding grid points
    const baseX = Math.floor(gridX);
    const baseY = Math.floor(gridY);
    const baseZ = Math.floor(gridZ);

    // Calculate fractional part for interpolation
    const fracX = gridX - baseX;
    const fracY = gridY - baseY;
    const fracZ = gridZ - baseZ;

    // Sample the 8 corner points: the offsets of the points in the grid data, and the weights of their corners
    const offsets = LightSampler.#gridPointOffsets;
    const weights = LightSampler.#gridPointWeights;
    let corner = 0;
    let sampleCount = 0;
    let totalWeight = 0;

    grid.findCellInto(offsets, baseX, baseY, baseZ);

    for (let dz = 0; dz <= 1; dz++) {
      for (let dy = 0; dy <= 1; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          const offset = offsets[corner++];

          // Calculate trilinear weight
          const wx = dx === 0 ? (1 - fracX) : fracX;
          const wy = dy === 0 ? (1 - fracY) : fracY;
          const wz = dz === 0 ? (1 - fracZ) : fracZ;
          const weight = wx * wy * wz;

          if (offset >= 0) {
            offsets[sampleCount] = offset;
            weights[sampleCount] = weight;
            sampleCount++;
            totalWeight += weight;
          }
        }
      }
    }

    // If no samples found, return null
    if (sampleCount === 0) {
      return null;
    }

    // Compensate for missing samples by renormalizing weights
    if (totalWeight > 0) {
      for (let i = 0; i < sampleCount; i++) {
        weights[i] /= totalWeight;
      }
    }

    // Accumulate weighted RGB values
    const r3 = new Vector(0, 0, 0);
    const uInterpolation = Interpolation.Lightstyle();
    const data = grid.points;

    for (let i = 0; i < sampleCount; i++) {
      const weight = weights[i];
      const offset = offsets[i];
      const stylecount = data[offset];

      for (let s = 0; s < stylecount; s++) {
        const style = offset + 1 + s * 4;
        const stylenum = data[style];

        // Apply lightstyle animation (matches RecursiveLightPoint: lightstyle * 22.0 / 256.0)
        const scale = (
          LightStyles.lightstylevalue_a[stylenum] * (1 - uInterpolation) +
          LightStyles.lightstylevalue_b[stylenum] * uInterpolation
        ) * 0.0859375; // 22.0 / 256.0

        r3[0] += data[style + 1] * scale * weight;
        r3[1] += data[style + 2] * scale * weight;
        r3[2] += data[style + 3] * scale * weight;
      }
    }

    return [r3, pos.copy()];
  }
}

export default LightSampler;
