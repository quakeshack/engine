import Vector from '../../../../shared/Vector.ts';
import { effect } from '../../../../shared/Defs.ts';
import { smoothValue } from '../../../../shared/smoothing.ts';
import * as Def from '../../../common/Def.ts';
import Host from '../../../common/Host.ts';
import { clientRuntimeState } from '../../ClientState.ts';
import type { ClientEdict } from '../../ClientEntities.ts';
import LightSampler from './LightSampler.ts';
import EnvProbeBaker from './EnvProbeBaker.ts';
import ModelPreview from '../scene/ModelPreview.ts';

/** Ambient light, shade light, nearest light origin, dynamic shade light and dynamic light origin of an entity. */
export type EntityLightValues = [Vector, Vector, Vector, Vector, Vector];

/**
 * The lighting of a rendered entity: the baked light at its position, the dynamic lights that reach it, the
 * minimum brightness rules, and the smoothing that hides lightmap boundaries.
 */
export class EntityLighting {
  /**
   * The point an entity samples static light at: its origin. Raising it for alias models (24 units above the bottom of
   * the box, to light a monster at torso height) left a monster standing in lava pitch black (in id1, the boss of E1M7),
   * so it is not done.
   * @returns World position used for static light sampling.
   */
  static GetEntityLightSamplePoint(entity: ClientEdict): Vector {
    return entity.lerp.origin.copy();
  }

  /**
   * Calculates static and dynamic lighting terms for a rendered entity. A model drawn on the screen
   * (`ModelPreview`) is in no world, it gets the fixed light of the previews.
   * @returns Ambient light, shade light, nearest light origin, dynamic shade light, and dynamic light origin.
   */
  static CalculateLightValues(e: ClientEdict): EntityLightValues {
    if (ModelPreview.drawing) {
      return ModelPreview.lightValues;
    }

    const [ambientlight, lightOrigin] = LightSampler.LightPoint(EntityLighting.GetEntityLightSamplePoint(e));
    const shadelight = ambientlight.copy();

    // never have a pitch black view model
    if (e === clientRuntimeState.viewmodelEntity && ambientlight.average() < 24.0) {
      if (ambientlight.average() === 0) {
        ambientlight.setTo(1.0, 1.0, 1.0); // no color, set to white
      }
      ambientlight.multiply(24.0);
      shadelight.set(ambientlight);
    }

    const dynamicShadeLight = new Vector(0.0, 0.0, 0.0);
    const dynamicLightOrigin = new Vector(0.0, 0.0, 0.0);
    let maxAdd = 0.0;

    // a reflection probe is baked with the static light only: a dynamic light would stay in it until the next bake
    const dynamicLightCount = EnvProbeBaker.baking ? 0 : Def.limits.dlights;

    // add dynamic lights
    for (let i = 0; i < dynamicLightCount; i++) {
      const dl = clientRuntimeState.clientEntities.dlights[i];

      if (dl.isFree()) {
        continue;
      }

      const add = dl.radius - e.lerp.origin.distanceTo(dl.origin);

      if (add > 0.0) {
        const color = dl.color.copy();
        const vadd = color.multiply(add);
        dynamicShadeLight.add(vadd);

        if (add > maxAdd) {
          maxAdd = add;
          dynamicLightOrigin.set(dl.origin);
        }
      }
    }

    // do not overbright
    const alavg = ambientlight.greatest();
    if (alavg > 128.0) {
      ambientlight.multiply(128.0 / alavg);
    }

    const slavg = shadelight.greatest();
    if (slavg > 128.0) {
      shadelight.multiply(128.0 / slavg);
    }

    const dlavg = dynamicShadeLight.greatest();
    if (dlavg > 128.0) {
      dynamicShadeLight.multiply(128.0 / dlavg);
    }

    if (e.effects & (effect.EF_FULLBRIGHT | effect.EF_MUZZLEFLASH)) {
      ambientlight.setTo(255.0, 255.0, 255.0);
      shadelight.set(ambientlight);
    } else if ((e.num >= 1 && e.num <= clientRuntimeState.maxclients && shadelight.greatest() < 8.0) || (e.effects & effect.EF_MINLIGHT)) {
      // never let players go totally dark either
      if (ambientlight.average() === 0) {
        ambientlight.setTo(1.0, 1.0, 1.0); // no color, set to white
      }
      ambientlight.multiply(8.0);
      shadelight[0] = Math.max(shadelight[0], ambientlight[0]);
      shadelight[1] = Math.max(shadelight[1], ambientlight[1]);
      shadelight[2] = Math.max(shadelight[2], ambientlight[2]);
    }

    ambientlight.multiply(0.0078125); // / 128.0
    shadelight.multiply(0.0078125); // / 128.0
    dynamicShadeLight.multiply(0.0078125);

    // the smoothing is advanced once per frame and entity; a bake must not advance it a second time
    if (EnvProbeBaker.baking) {
      return [ambientlight, shadelight, lightOrigin, dynamicShadeLight, dynamicLightOrigin];
    }

    return EntityLighting.SmoothLightValues(e, ambientlight, shadelight, lightOrigin, dynamicShadeLight, dynamicLightOrigin);
  }

  /**
   * How quickly smoothed lighting eases towards a freshly sampled value; see
   * `smoothValue` for the exponential-decay formula this drives. Chosen to
   * be slow enough to hide lightmap-boundary popping but still track normal
   * movement speeds without feeling laggy.
   */
  static readonly #lightSmoothingSharpness = 10.0;

  /**
   * A freshly sampled light origin this far from the entity's previously
   * smoothed origin is treated as a teleport or edict-slot reuse (a
   * `ClientEdict` is recycled by number for unrelated game objects) rather
   * than normal movement, and snaps instead of easing in.
   */
  static readonly #lightTeleportDistance = 500.0;

  /**
   * Blends freshly sampled lighting terms into the entity's persisted
   * smoothed state, easing across lightmap boundaries instead of snapping.
   * Snaps immediately on first sample or when the light origin jumps far
   * enough to indicate a teleport or a recycled edict slot. Advances once per
   * frame: an entity drawn again in the same frame (a mirrored view) gets what
   * the first draw left.
   * @returns The entity's smoothed ambient/shade/dynamic lighting terms.
   */
  static SmoothLightValues(e: ClientEdict, ambientlight: Vector, shadelight: Vector, lightOrigin: Vector, dynamicShadeLight: Vector, dynamicLightOrigin: Vector): EntityLightValues {
    if (e.smoothedAmbientLight !== null && e.smoothedLightFrame === Host.framecount) {
      return [ e.smoothedAmbientLight, e.smoothedShadeLight!, e.smoothedLightOrigin!, e.smoothedDynamicShadeLight!, e.smoothedDynamicLightOrigin! ];
    }

    e.smoothedLightFrame = Host.framecount;

    const teleported = e.smoothedLightOrigin !== null && lightOrigin.distanceTo(e.smoothedLightOrigin) > EntityLighting.#lightTeleportDistance;

    if (e.smoothedAmbientLight === null || teleported) {
      e.smoothedAmbientLight = ambientlight.copy();
      e.smoothedShadeLight = shadelight.copy();
      e.smoothedLightOrigin = lightOrigin.copy();
      e.smoothedDynamicShadeLight = dynamicShadeLight.copy();
      e.smoothedDynamicLightOrigin = dynamicLightOrigin.copy();

      return [ e.smoothedAmbientLight, e.smoothedShadeLight, e.smoothedLightOrigin, e.smoothedDynamicShadeLight, e.smoothedDynamicLightOrigin ];
    }

    // the same for every value of the frame, so the exponential is taken once
    const share = smoothValue(0.0, 1.0, EntityLighting.#lightSmoothingSharpness, Host.frametime);

    EntityLighting.#moveTowards(e.smoothedAmbientLight, ambientlight, share);
    EntityLighting.#moveTowards(e.smoothedShadeLight!, shadelight, share);
    EntityLighting.#moveTowards(e.smoothedLightOrigin!, lightOrigin, share);
    EntityLighting.#moveTowards(e.smoothedDynamicShadeLight!, dynamicShadeLight, share);
    EntityLighting.#moveTowards(e.smoothedDynamicLightOrigin!, dynamicLightOrigin, share);

    return [ e.smoothedAmbientLight, e.smoothedShadeLight!, e.smoothedLightOrigin!, e.smoothedDynamicShadeLight!, e.smoothedDynamicLightOrigin! ];
  }

  /**
   * Moves `current` towards `target` component-wise in place.
   * @param current The vector to move.
   * @param target Where to.
   * @param share How much of the way, 0 to 1.
   */
  static #moveTowards(current: Vector, target: Vector, share: number): void {
    current[0] += (target[0] - current[0]) * share;
    current[1] += (target[1] - current[1]) * share;
    current[2] += (target[2] - current[2]) * share;
  }
}

export default EntityLighting;
