# Reflections

Surfaces that reflect their surroundings. This page describes what exists so far: **the probe set**, the places the
reflections will be baked from. Nothing is drawn with it yet; baking and shading follow in later phases of
`plans/reflections.md`, and this page grows with them. The roughness and reflectivity of a material, which the
reflections will be scaled by, are in [qsmat-format.md](qsmat-format.md).

## Reflection probes

A probe is a point in a map. Later, the surroundings are rendered from there into a cube map that nearby surfaces
reflect. Every map has a set of them, made when the map loads (`EnvProbes.NewMap`, called from `R.NewMap` after the
display lists exist), and every leaf of the map, every translucent or liquid batch and every entity is assigned the
probe it will take its reflection from.

### Where probes are placed

- **`env_cubemap` entities.** A map editor places one in the middle of each room or area with reflective surfaces, about
  eye height and away from walls. The only key used is `origin`; `size` (which other engines read as the resolution of the
  cube map) is ignored, the engine uses its own resolution. A map with at least one `env_cubemap` gets exactly these
  probes. The game module needs no code for it: an entity class the game does not know is dropped by the server, and the
  client reads the lump. id1 defines the entity (`QUAKED env_cubemap`), so editors that read the comments offer it.
- **Automatic placement**, for a map without any. A grid over the map, `r_envprobe_spacing` units apart (512), keeps the
  points that are in the open (air or water) and have 24 units of free space to the six walls around them. When that
  makes more than `r_envprobe_max` (64), the grid grows 25% at a time, up to ten times, and then the first points are
  kept. Finally every leaf with surfaces that no probe can see (its PVS) gets one at a point inside it, in leaf order,
  while the budget lasts. The same map always gets the same probes. The worldspawn key `_qs_envprobe_spacing` overrides
  the spacing for one map.

### What a probe knows

- **Projection box:** the walls found by six traces of up to 4096 units from the probe. A reflection is projected onto this
  box, so a floor reflects the room where it is and not a room at infinity (parallax correction). It is a shading
  approximation, nothing in the game asks the box where something is.
- **Style mask:** 64 bits, one for every lightstyle on the surfaces the probe's leaf can see. A probe is baked again when
  one of them changes (a switched light).
- **Its leaf, and whether it is baked** (not before the baking phase).

### Which probe a surface takes

One probe per leaf, no blending: the probes whose leaf the surface's leaf is in the PVS of, nearest first, and the first
with a clear line to the leaf wins. Distance only ranks what the PVS and a trace did not already rule out, so a probe
behind a wall is not taken just because it is near. Without a probe in the PVS the nearest one with a clear line wins,
then the nearest. A translucent or liquid batch takes the probe of the lowest leaf that lists it; an entity the one of the
leaf its light is sampled in (`EnvProbes.probeOfEntity`). Rock and sky leafs have none.

### Cvars and commands

| Name | Default | Meaning |
| --- | --- | --- |
| `r_envprobe` | `1` | Place probes; `0` places none. Takes effect on the next map. |
| `r_envprobe_max` | `64` | Most probes the automatic placement makes. Next map. |
| `r_envprobe_spacing` | `512` | Grid step of the automatic placement, in units. Next map. |
| `r_envprobe_list` | | Prints every probe: source (entity or auto), origin, leaf, box size, styles, whether it is baked. |

The load time of the placement is printed with `developer 1`: about 50 to 100 ms on large maps (hw_village, 2630 leafs, 37
probes: 55 ms; hw_doom, 4108 leafs: 90 ms; lqdm1, 1123 leafs: 40 ms).

### Known limits

- No blending between the probes of neighboring leafs: a large floor can show a seam where the probe changes. The box
  projection softens it.
- Probes do not move; a probe placed inside a wall or outside the map is baked from where it is.

## Code

- `source/engine/client/renderer/lighting/EnvProbePlacement.ts`: the placement, plain logic over an `EnvProbeWorld`
  (queries on the map), tested without a renderer.
- `source/engine/client/renderer/lighting/EnvProbes.ts`: the probes of the current map, the world adapter over a
  `BrushModel` and the client's collision, `r_envprobe_list`.
