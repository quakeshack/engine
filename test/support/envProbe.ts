import Vector from '../../source/shared/Vector.ts';
import type { EnvProbe } from '../../source/engine/client/renderer/lighting/EnvProbes.ts';

/**
 * A reflection probe as `EnvProbes.NewMap` places one, not baked yet: at the origin, in leaf 1, a unit box, no lightstyles.
 * @param overrides What the test needs different.
 * @returns The probe.
 */
export function createEnvProbe(overrides: Partial<EnvProbe> = {}): EnvProbe {
  return {
    origin: new Vector(0, 0, 0),
    leaf: 1,
    boxMins: new Vector(0, 0, 0),
    boxMaxs: new Vector(1, 1, 1),
    styleMask: new Uint32Array(2),
    fromEntity: true,
    bake: null,
    maxLod: 0,
    light: 0,
    baked: false,
    ambient: new Float32Array(18),
    ...overrides,
  };
}
