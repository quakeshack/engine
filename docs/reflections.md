# Reflections

Surfaces that reflect their surroundings. This page describes what exists so far: **the probe set** (where the
reflections are baked from), **baking**, **reflections on world surfaces and brush entities**, **reflections on models**,
re-baking when a light is switched, **liquid reflections**, **planar reflections** of liquids, glass and mirrors and
**screen-space reflections**. It grows with the phases of `plans/reflections-rework.md`. The roughness and reflectivity
of a material, which the reflections are scaled by, are in [qsmat-format.md](qsmat-format.md).

## Reflection probes

A probe is a point in a map. Later, the surroundings are rendered from there into a cube map that nearby surfaces
reflect. Every map has a set of them, made when the map loads (`EnvProbes.NewMap`, called from `R.NewMap` after the
display lists exist), and every leaf of the map, every translucent or liquid batch and every entity is given the probes
it weighs per pixel and the one it falls back to.

### Where probes are placed

- **`env_cubemap` entities.** A map editor places one in the middle of each room or area with reflective surfaces, about
  eye height and away from walls. The only key used is `origin`; `size` (which other engines read as the resolution of the
  cube map) is ignored, the engine uses its own resolution. A map with at least one `env_cubemap` gets exactly these
  probes. The game module needs no code for it: an entity class the game does not know is dropped by the server, and the
  client reads the lump. id1 defines the entity (`QUAKED env_cubemap`), so editors that read the comments offer it.
- **Automatic placement**, for a map without any. A grid over the map, `r_envprobe_spacing` units apart (512), keeps the
  points that are in the open (air or water) and have 24 units of free space to the six walls around them. When that
  makes more than `r_envprobe_max` (128), the grid grows 25% at a time, up to ten times, and then the first points are
  kept. Finally every leaf with surfaces that no probe sees along a clear line (the PVS alone is not enough: a room next
to another is in its PVS through a door or window) gets one, in leaf order, while the budget lasts. The probe is moved to
the middle of its room, and a gap narrower than 48 units (a vent, a slot between panels) gets none: its leafs take the
probe of the room they open into. The same map always gets the same probes. The worldspawn key `_qs_envprobe_spacing`
overrides the spacing for one map. A detailed map can use the whole budget (`hw_doom` would make 129 at the spacing of
512, the default keeps 128); raise `r_envprobe_max` if rooms still share a probe.

### What a probe knows

- **Projection box:** the room around the probe, found by traces in 26 directions (6 axes, 12 edges, 8 corners) of up to
  4096 units: each side lies as far out as the farthest of the nine directions pointing that way got along that axis, plus
  1 unit, so the surfaces the traces hit are inside it (a client trace stops just short of what it hits). Then it is grown
  to every leaf the probe serves with a clear line, so an alcove or the far end of an L-shaped room is inside too. It is the
  first guess of the parallax correction below, and a shading approximation: nothing in the game asks the box where
  something is.
- **Style mask:** 64 bits, one for every lightstyle on the surfaces the probe's leaf can see. A probe is baked again when
  one of them changes (a switched light).
- **Its leaf, its layer of the atlas (the layer's index is the probe's) and whether what the layer shows is the current
  bake.**

### Parallax correction

A reflection in a mirror changes with where you stand: walk along a glossy floor and the reflected wall stays attached to
the real wall. A cube map is a picture from one point, so the shader has to ask where, along the reflected ray, the probe
saw something, and read the picture in the direction of that point as seen from the probe.

1. **The box** gives the first guess: the ray from the surface leaves the box at a point, and the direction from the probe
   to that point is read. (A fragment outside the box starts from the plain direction.)
2. **The distances** refine it. Every bake stores in the alpha of each texel how far from the probe its surface is. The
   shader reads the distance in the guess's direction, moves along the reflected ray to the point that is that far from the
   probe, and reads again (`PARALLAX_STEPS` = 2, a fixed-point iteration, the distance impostors of Szirmay-Kalos et al.
   2005). This lines up rooms the box does not fit (pillars, steps, alcoves) and fragments outside the box. The distance is
   read at the mip level the color is read at, so a rough surface sees smooth distances (at the sharpest level they step
   with the texels of the probe and a bumpy floor's reflection zigzags); the filter writes the lobe's mean distance into
   every level.
3. **The sky is infinitely far.** A bake draws the sky as the frame does (its surfaces write their depth, so the dome shows
   there and the world behind them stays hidden), then marks every texel in the alpha of its color, which the world and
   the entities draw over (`R.RenderProbeScene`). The texels still marked, the sky's and the void's, get the largest
   distance (`envprobe-compose.frag`), which the shader takes as "no correction": the sky does not shift with the camera.
   Until R9b2 of `plans/reflections-rework.md` the sky wrote no depth in a bake, so its dome was never drawn and the
   probes showed black where the sky is.

What it cannot do: a surface that the probe cannot see (behind a pillar) reflects what the probe sees in that direction.
LDR probes (no `EXT_color_buffer_float`) have no
distances and keep the box only. `r_envprobe_parallax 0` turns the distances off (box only); `r_envprobe_debug 3` turns off
both; mode 5 shows the distances as bands.

### Influence: which probes a pixel takes

A probe **influences** the space around it: its weight is 1 inside its projection box (the room its traces found, see
"What a probe knows") and falls smoothly to 0 over `r_envprobe_blend_distance` units (64) outside it, the product of a
`smoothstep` per axis (`EnvProbePlacement.InfluenceWeight`, `probeInfluence` in `include/envprobe.glsl`). The box's sides
lie on the room's walls, so the walls, the floor and the ceiling weigh the probe fully, and the margin reaches into the
next room, where the two probes blend.

A draw gets a **list** of up to eight probes (`uProbeList`, two `ivec4`) and a **fallback** (`uProbeFallback`). Per pixel
the shader walks the list smallest box first; each probe takes its weight times what the probes before it left, and what
the list leaves goes to the fallback (`envProbeBlend`, after Unreal's reflection captures). A small room's probe so covers
its room alone, and a hall's probe fills around it. A probe weighed less than 0.004 is not read; the others are scaled up
to make up for it. The reflection, the specular occlusion, the ambient cube and the irradiance all take the same weights,
computed once per fragment.

The lists are made when the map loads (`EnvProbePlacement.InfluenceLists`):

- **Candidates of a leaf:** every probe whose influence (box plus margin) reaches into the leaf, found by walking the BSP
  tree with that box against the node planes, that the leaf is in the PVS of, and that one of the leaf's sample points
  (a central one and points in front of its faces) has a clear line to. A box that reaches through a wall into the next
  room does not bring its probe there.
- **Agreement on shared faces:** Quake lists a face in every leaf it touches, and it is drawn from whichever of them the
  walk reaches first. Every probe one of those leafs takes that reaches the face is added to the others, until no list
  changes, so the face gets the same weights whichever copy is drawn: no probe switches with the camera.
- **Order and length:** smallest projection box (by volume) first, then by index. A list ends at the first probe whose box
  holds everything the leaf draws (its bounds and its faces): that probe takes all the weight there, which keeps the many
  grid probes of a hall, which share one box, out of the list. More than eight candidates are cut, the largest boxes
  first; a cut can break the agreement, and the `developer 1` line counts the leafs it happened to.
- **Fallback:** the nearest probe the leaf sees with a clear line to the most of its sample points
  (`EnvProbePlacement.AssignLeafs`; distance only ranks what the PVS and the traces did not rule out). Where the fallbacks
  of two leafs that list one face differ and the list leaves weight there, that part of the face can still switch.
- A translucent or liquid batch takes the probes of all the leafs that list it and the fallback of the lowest; a model
  takes the probes that see it, not a leaf's list ("Reflections on models"). A brush entity's surfaces on a
  plane of their own (its liquids, and those whose material has the `mirrorDistort` key: "Planar reflections" below) take the
  probes of the leafs their faces on that plane lie in, at most eight, the smallest boxes first, and the fallback of the
  lowest of those leafs that has one (`EnvProbes.probesOfLeafs`, found again when the entity moves or turns). Its other
  surfaces take those of the leaf at the middle of its bounds (`EnvProbes.leafOfBrushEntity`), not at its origin, which
  is 0 0 0 for a door or a wall that has not moved, often inside rock. Rock and sky leafs have none, and the middle of a
  brush entity can be in rock: a `func_wall` holding two windows has it in the wall between them.

`scripts/measure-probe-influence.mts` runs the same steps on a BSP in Node and prints the list sizes, the cut leafs, the
shared faces whose leafs weigh a probe differently (0 where no list is cut), and the face area the fallback weighs on. On
hw_doom at the defaults (128 probes, margin 64): 3851 leafs with faces, 373 of them with an empty list, 68 cut; 1910
faces listed by two or more leafs, 25 of them weighed differently (all next to a cut list); the fallback weighs on 14.7%
of the face area (mostly fully, mean 0.93), and on 0.9% of it the fallbacks of the listing leafs differ. With
`r_envprobe_max 64` (the default before): 809 empty lists, 34 cut, 24.4% and 1.6%.

### Specular occlusion

A probe is baked at its origin, so a dark corner or the underside of a ledge would reflect the lit room as brightly as the
middle of it. Each bake stores the luminance of the static light at the probe (`EnvProbe.light`, measured at the baked
lightstyle values and kept with the bake). The reflection of the probe is multiplied by
`mix(1, clamp(surfaceLight / probeLight, 0, 1), r_envprobe_occlusion)`: surfaces on brush models use the luminance of their
lightmap at the current lightstyles, models the luminance of their static light; both without dynamic lights. It only
dims. Screen-space hits and liquids are not occluded. `r_envprobe_occlusion 0` turns it off.

## Baking

`EnvProbeBaker` renders the map around each probe at runtime, in the browser; there is no tool step and nothing to ship
with the map. It runs at the start of the frame's 3D view (`R.RenderView`, the `env probes` section of `r_speeds 2`), and
is time-sliced: a new map bakes **one probe per frame** (its six faces), so a map with 30 probes has all its reflections
about half a second after it loaded, nearest probes (and the ones the view can see) first. A later bake of a probe
renders `r_envprobe_faces` faces a frame. The probe the shaders read is only replaced when its last face is done, so a
half-baked probe is never seen.

### Re-baking

A probe is baked again when a lightstyle it sees (`probe.styleMask`, see `r_envprobe_list`) changes its **baked
brightness**, the mean of the style string. So a switched light (`START_OFF`, a button) re-bakes the probes that see it, a
flickering light that keeps its string does not, and neither does a new string with the same mean. `EnvProbeSchedule`
(plain logic, no GL) compares the styles every frame and tells which probes are dirty.

- **Settle time:** a probe waits 0.25 s after its last style change, so a mod that animates a light by sending new
  strings bakes once the light is still, not at every step.
- **One face a frame** (`r_envprobe_faces`), the probe being baked is chosen like the first bake (in view first, then
  nearest), and the old reflection stays until the new one is complete: a switch shows up about a quarter second plus six
  frames later, with no frame spike beyond one face.
- **Kept bakes:** each probe keeps the last `r_envprobe_variants` light states it was baked for
  (`EnvProbeVariantCache`, least recently used first out). A bake is held once: the one shown is in the probe's layer of
  the atlas, every other kept one in a 2D octahedral texture of its own. When the styles go back to a state that is kept
  (a lamp that is toggled, a light that cycles through a few strings), the probe shows that bake **in the frame the style
  changed**, with no settle time and no rendering: the bake in the layer is copied out into a texture, the kept one copied
  in (a blit per level). A finished bake that is to be shown is filtered straight into the layer, after the bake there
  was copied out if it is kept. Only probes that actually changed state hold more than one bake, so the memory of the
  extra variants is small (`r_envprobe_list` counts them). With `r_envprobe_variants 1` nothing is copied.
- A change of `r_envprobe_size`, `r_envprobe_emissive` or `r_fullbright` makes every kept bake unusable; they are baked
  again and their textures reused. `r_envprobe_rebake` does the same by hand.
- Styles the probe does not see do not matter for its state; they are baked at whatever they are when its faces are
  rendered. Doors and platforms are baked where they are then and do not trigger a re-bake.

**What is in a probe:** the sky, the opaque world, the decorations that do not move (torches, flames: static entities
with `MOVETYPE_NONE`) and the brush entities (doors, platforms) where they are at the time of the bake. **Not:** monsters,
players, items, sprites, particles, decals, coronas, glass, liquids (a liquid does not reflect another liquid), the view
model.

**How it is lit:** no dynamic lights, no shadows, no fog, gamma 1 (the reflection is added to the lit color before the
frame's gamma). Every lightstyle is baked at the average of its string (`LightStyles.BakedValue`), so a flickering lamp is
baked once at its mean brightness. `EnvProbeBaker.baking` is true while a face is rendered and is read in these places:
`EntityLighting.CalculateLightValues` (no dynamic lights, no smoothing), `BrushModelRenderer._setupBrushShaderCommon` (no
dynamic lightmap), `brushBloomDlightScale`/`brushBloomSpecularScale` (no highlight or dynamic light in the emissive
output, which the bake adds back as glow; without this a baked highlight would reflect about twice as bright as it is)
and `EnvProbes.bind` (no probe, so no probe reflects another). The highlights of static light are off too
(`FrameUniformOverrides.staticHighlight` in `ENV_PROBE_BAKE_UNIFORMS`, `uStaticHighlight` 0 in the brush and model
programs): a highlight depends on where it is seen from, and one baked into a probe would show from the probe's origin to
every viewer.

**HDR:** with `EXT_color_buffer_float` the faces are rendered as RGBA16F and a probe is stored as `RGBA16F`: color in RGB and,
in alpha, the distance from the probe to the surface each texel shows (see "Parallax correction"). Each
face is written as the lit color plus the glow of the surface again, `r_envprobe_emissive` times (3), so a lamp reflects
brighter than the wall next to it, and what a reflection adds above 1 goes to the bloom like the specular highlights do.
Without the extension everything is RGBA8 and lamps clip at 1; the console says so once.

**Prefiltering:** the six faces are joined into a scratch cube, whose mip chain is then convolved with a GGX lobe into the
mip levels of an octahedral map, 32 importance-sampled reads per texel, one roughness per level: level 0 is the sharp
image, the last level (8×8 at a face size of 64) roughness 1. A surface of roughness `r` reads level `r × (levels − 1)`.

**Storage: the atlas** (`EnvProbeAtlas`). WebGL 2 has no cube map arrays and a shader picks a cube map only with a constant
index, so the probes are the layers of one `TEXTURE_2D_ARRAY` of **octahedral maps** (`include/octahedral.glsl`): a layer
is `2 × r_envprobe_size` texels wide (about as many texels as the cube's six faces), with the levels of the cube (down to
8 × 8), the probe format (`RGBA16F` with the distance in alpha, `RGBA8` without float targets), trilinear and clamped. The
map is in Quake axes with the fold on −Z: the upper hemisphere fills the inner diamond, so a floor, which reflects upward,
never reads near the fold; a ceiling does, where bilinear filtering across the fold is off by up to half a texel
(`r_envprobe_debug 1` on a smooth ceiling shows whether that is visible). What the shaders know of a probe is a row of an
`RGBA32F` **data texture**, read with `texelFetch` by index: origin and last level, box and light, whether it is shown,
the six colors of the ambient cube, and the influence (the projection box and the blend distance). A row is written when
its probe's bake, light or ambient cube changes, never per draw. A draw names its probes in `uProbeList` and
`uProbeFallback` (indices, −1 for none, see "Influence"); the atlas is on unit 15 (`tEnvProbes`) and the data on 16
(`tEnvProbeData`) of every program that reflects.

**Memory:** an HDR layer is (2 × size)² × 8 bytes × about 4/3 (an LDR one 4 bytes): at size 64, 175 KB per probe (a cube
was 262 KB), the default 128 probes about 22 MB, about 90 MB at size 128, plus each kept bake not shown the same again and 176 bytes of data
per probe. `r_envprobe_list` prints the total with the bake resources, and the atlas's size, levels and layers. The number
of probes is capped by `MAX_ARRAY_TEXTURE_LAYERS` (at least 256).

## Reflections on surfaces

**The cube map is the specular.** World surfaces, brush entities and glass reflect their probe when their material asks
for it: a `reflectivity` above 0 in its `.qsmat.json` ([qsmat-format.md](qsmat-format.md)); a material without the key,
stock Quake textures included, does not reflect. On a
lightmapped surface the reflection of the surroundings is its specular, as in FTE (`reflectcube` with `reflectmask`),
DarkPlaces and Source (`$envmap` with `$envmapmask`): where a probe is bound, the lamps show in the reflection at their
place and shaped by roughness, and the lightmap draws no highlight of its own. In the `brush` and `brush-refract` shaders
(`include/brush-shading.glsl`, `include/envprobe.glsl`):

| Term | A probe is bound | No probe bound (`r_envprobe 0`, a leaf without one, before the first bake) | In a bake |
| --- | --- | --- | --- |
| Highlight of the baked lights (each lightstyle along the deluxemap) | none | `specular map × GGX lobe × specularFactor` | none |
| Reflection (probe and SSR) | when `reflectivity` > 0, below | none (a planar picture still shows, see "Planar reflections") | none |
| Highlight of dynamic lights (brush entities; the world has none) | `mask × ggxSpecular(F0) × specularFactor` | the same | none (no dynamic lights) |

```
reflection = probe(parallaxCorrected(reflect(-V, N)), lod = roughness × maxLod) × occlusion
           × fresnelSchlickRoughness(N·V, reflectivity, roughness) × reflectmask × r_envprobe_strength × horizon
```

- **`reflectivity`** is the F0 of the material, so the reflection is faint head-on and strong at grazing angles; `0`
  turns it off (the shader skips the reflection: the roughness-limited Fresnel alone would still rise at grazing angles).
  The reflection is added to the lit color, so a dark surface in front of a lit room shows the room.
- **`reflectmask`** is a gray image, counted by its luminance, that says where the surface reflects; without one it
  reflects evenly. The specular map is not a mask: specular maps were painted as the intensity of a highlight and are
  mostly dark (for example, the averages of the maps of Hellwave's Doom pack lie between 0.05 and 0.5), which cut the reflection to a few percent. The mask
  takes the specular map's texture unit (`brush` samples 16 textures, WebGL2's guaranteed minimum) and `uReflectMask`
  tells the shader which of the two it got, so a material with both keys shapes its highlights with the mask too.
- **`roughness`** (default 0.577 without the key) picks the probe's mip level: at the default probe size of 64
  a reflection shows a recognizable picture only at 0.25 and below; above, the room becomes a wash of its colors.
- **The highlight of the baked lights** (a GGX lobe per lightstyle along the deluxemap's direction, scaled so the default
  roughness peaks as bright as the old Blinn-Phong highlight, without Fresnel) is only the fallback where no probe is
  bound: it grows with smoothness and slides with the view where no lamp is. `uProbeOrigin.w` (the index of the probe plus
  one, 0 where none is bound) and `uStaticHighlight` (0 in a bake) choose it. `r_envprobe 0` gives the old picture back.
- **Dynamic lights keep a highlight**, they are not in the probes: `ggxSpecular` (`include/specular.glsl`), GGX with
  height-correlated Smith visibility and Schlick Fresnel, in the units of the diffuse light, times the light's color;
  head-on it peaks at F0 / (4 α²), 0.09 of the light at the default roughness and F0 0.04. A material that reflects uses
  its `reflectivity` and mask, any other is a dielectric (F0 0.04) shaped by its specular map. World draws carry no
  direction of a dynamic light (only the dynamic lightmap), so the world has no such highlight.

**Horizon:** a normal map can tilt N so far that `reflect(-V, N)` points below the face's own plane at grazing views; the
probe would then show what lies under the floor, and SSR would hit the surface itself. The reflection fades by Russell's
horizon occlusion (Marmoset, 2015), `clamp(1 + 1.3 × dot(R, faceNormal), 0, 1)²` (`horizonOcclusion` in
`include/specular.glsl`): untouched above the plane, gone about 50° below it. SSR marches along R bent just above the plane
(`HORIZON_MARCH_LIFT`). Liquids need none (their wave normal tilts 0.15 at most) and models have no normal maps. `uProbeOrigin.w` is the index of the probe plus one, 0 where none is bound.

## Reflections on liquids

Liquids (water, slime, lava, teleporters; in the world and in brush entities) reflect their probe when the map or the
material asks for it, the way refraction is opt-in (see [refraction.md](refraction.md)). Set `_qs_waterreflection` on
`worldspawn` to a strength:

```
{
"classname" "worldspawn"
"_qs_waterreflection" "1"
}
```

- The strength scales the Fresnel F0 of water, 0.02: `1` is the default, `2` doubles it. `0`, a negative value,
  anything that is not a number or no key at all turns it off.
- A liquid material can set its own `reflectivity` in a `.qsmat.json` (the F0 itself, 0 to 1). It replaces the map's
  choice for that liquid and works on a map without the key; `"reflectivity": 0` keeps one liquid from reflecting.
  Materials without one take the map's strength.
- Opaque liquids reflect too, translucent and refracting ones as well. `r_envprobe 0` turns every liquid reflection off.

The `turbulent` shader weights the probe with Fresnel, so looking straight down shows the bottom and a grazing angle shows
the room. The face normal (the bitangent slot of the vertex, which liquids do not otherwise use) is tilted by the slope
of the waves that warp the texture (`WAVE_NORMAL_TILT` 0.15), and the probe is read at a roughness of 0.2, slightly soft.
With `F = fresnelSchlickRoughness(N·V, F0, 0.2)` the surface becomes more opaque and mirrors:

```
alpha' = 1 - (1 - alpha) × (1 - F)
color' = (color × alpha × (1 - F) + reflection × F) / alpha'
```

Blended over what is behind it, or composed with the refraction copy, this is `mix(behind, reflection, F)` for the water
column. With bloom on, the reflection also goes to the emissive output (`r_bloom_specular_strength`), like the
highlights (see "Glow and bloom" under "Screen-space reflections" for why not with bloom off). A liquid in a
leaf without a baked probe reflects only where its plane has a mirrored picture (next section), and is drawn as before
everywhere else.

## Planar reflections

Liquids, and brush surfaces whose material has the `mirrorDistort` key (glass, mirrors, polished floors:
[qsmat-format.md](qsmat-format.md)), reflect a picture of the scene mirrored about their plane, rendered each frame,
instead of their probe (`plans/reflections-rework.md`, Phases R7 and R8; modeled on FTE's portals and DarkPlaces'
`dp_reflect`). Per pixel, in lit units before the Fresnel weight:

1. **The probe**, as above: the base everywhere.
2. **The planar picture** replaces it where the mirrored view drew something (`include/planar-reflection.glsl`),
   weighed by how far it has faded in and by the distance (below).
3. **Screen-space reflections** refine only the probe's share: where the plane has no picture this frame, where its
   picture has nothing, and where it fades or the distance fades it, they replace the probe where their ray meets what
   is on screen and is confident (the forward march for liquids and glass, the screen pass for an opaque mirror,
   below). Under a picture they do not run: the picture is the mirror image the screen can only approximate, and at a
   grazing pane the march put stretched streaks over it (`plans/reflections-rework.md`, R9a). The transparent pass
   makes the forward march's picture only for surfaces whose plane's picture is not all of their reflection
   (`PlanarReflections.pictureCovers`: it has faded in, and none of the plane's surfaces reaches to where the distance
   fade starts).

Without a probe (a leaf with none, or none baked yet), a surface reflects only its picture, where the picture has
something; the probe's share is black, and the screen, which only ever refines the probe, adds nothing to it. A plane
the budget leaves out reflects as a surface without the key: its probe, the screen on top. `r_envprobe 0` turns planar
reflections off with the rest. `r_envprobe_strength` scales the whole reflection, the probe, the picture and the
screen alike, on brush surfaces and liquids (it is the Fresnel weight's factor; with or without a probe).

- **Planes.** The surfaces that can have a picture are split by plane when the display lists are built: by the BSP
  plane and its side (`Face.plane`, `Face.planeBack`), so the top and the underside of a water surface, or the two
  sides of a pane, are two, and the surfaces on one plane share one picture. The world's liquids and its glass with the
  key are batched per plane (`WorldSurfaceBatch.plane`), its opaque mirrors get a chain per plane and leaf and a batch
  beside it to be found by (`WorldRenderState.mirrorBatches`); a brush entity's liquids and its surfaces with the key
  get a chain per plane (`BrushModel.chainPlanes`, which the chain's fourth entry indexes). Other surfaces are not
  split.
- **Brush entities.** A brush entity's planes are in its model's space; each frame, and for each draw, they are moved
  to where the entity is: turned with its angles, moved with its origin (`BrushModelRenderer.EntityPlane`). Planes are
  matched by their equation (`PlanarReflections.SamePlane`: normals within 1e-4, distances within a quarter unit), so a
  `func_wall`'s pane shares its picture with the world's surfaces on the same plane, and a door's window keeps its
  picture as the door moves. (An example: all of hellwave's hw_doom glass is in `func_wall`s and a `func_door`.)
- **Which planes.** Each frame, the reflecting surfaces the view shows are grouped by plane: the world's batches in
  the visible leafs and the frustum, and the chains of the brush entities the view draws whose faces on the plane are
  in the frustum (`BrushModelRenderer.collectPlanarSurfaces`; the entity's box being in view is not enough: one
  `func_wall` can hold panes far apart, and a box with a corner behind the eye counts as the whole screen). The eye has to be more than a unit in front of the plane. From under
  a liquid, liquids keep their probe (the underside's plane faces the eye there, and the mirrored view would show the
  water's inside without its fog); glass and mirrors are still chosen. The planes whose surfaces cover the most screen
  times their reflectance (F0) get the pictures, as many as `r_planar_reflections` allows
  (`PlanarReflections.GatherCandidates`, `SelectPlanes`), but none the opaque scene hides. A plane that has a picture
  keeps it until another outscores it 1.5 times (`PLANAR_HOLD_ADVANTAGE`), so two planes about as strong do not swap it
  back and forth as the eye moves.
- **The distance** (`r_planar_reflections_distance`, 512 units; 0 for no limit). A surface reflects its probe beyond
  it: the picture fades to the probe over the last quarter before it, per pixel by the distance from the eye
  (`uPlanarReflectionFade`, from 384 to 512 units at the default). A surface whose box lies entirely beyond it adds
  nothing to its plane (no area, no leafs for the mirrored view, no box for the occlusion query), and a plane all of
  whose surfaces do is no candidate: it leaves the budget to the planes nearby (`plans/reflections-rework.md`, R9b2).
- **Fades** (`PlanarReflections.AdvanceFades`). A picture fades in over 0.3 s when its plane gets it
  (`PLANAR_FADE_SECONDS`), the probe showing through meanwhile. A plane that loses its picture to another while it is
  still in view keeps it and fades it out over as long, so for that time one mirrored view more than the budget is
  drawn. A plane that leaves the view (the frustum, an occlusion answer, the distance) has nothing on screen to fade
  and loses its picture at once; so does every plane when `r_planar_reflections` goes to 0. The fade is
  `uPlanarReflection`, the weight of the picture against the probe.
- **Hidden planes** (`PlanarOcclusion`). The frustum and the PVS keep water behind a wall and a pane in the next room,
  which took the picture from what is in view. After the opaque pass, the boxes of each candidate plane's surfaces (a
  world batch's bounds, or the box of a brush entity's faces on the plane where the entity puts it), 2 units larger,
  are drawn against its depth in one occlusion query per plane and frame (`ANY_SAMPLES_PASSED_CONSERVATIVE`, no color
  or depth written). The answers arrive a frame or more later (25 to 31 frames in headless Chromium with the GPU behind
  the frames), so a plane counts as in view until one says it is hidden, and the newest answer read counts: a plane
  that comes into view shows its probe until the answer to a query drawn after it did arrives. A plane whose box is
  around the eye (within 8 units, where the near plane would cut the box's sides off) counts as in view without a
  query, and one whose answers have not come for 240 frames counts as in view again. `r_speeds 2` shows the queries as
  `planar occlusion`.
- **The mirrored view** (`PlanarReflections.Render`, before the opaque pass): the camera reflected about the plane, with
  the plane as the near plane of the projection (Lengyel's oblique near plane; WebGL 2 has no clip planes) and as a
  fifth culling plane, so nothing behind the mirror is drawn (`Camera.BeginMirror`). It sees what the leafs the plane's
  visible surfaces lie in see (the union of their PVS; for a brush entity the leafs around its faces on the plane, found
  down the map's tree, since the client links no static brush entity into it), and draws the sky, the opaque world, the
  entities the view draws and the player's own body with what hangs on it, a held weapon (left out of a first-person
  view, `ClientEntities.getHiddenBodyEntities`), with this frame's shadows and
  dynamic lights, in the probes' units: gamma 1, no fog, the glow added again at `r_envprobe_emissive`
  (`planar-compose.frag`). Then the sprites among those entities, blended back to front from the mirrored eye
  (`TransparentPass.RenderSprites`); each is built for a viewer at the mirrored eye looking along the mirrored forward
  without roll, so it faces the mirrored eye and stands in the world as it does in the view (a flame hangs upside down
  in the water below it). No liquids, glass, translucent models, decals, particles or view model, and no picture in it:
  a mirror seen in a mirror shows its probe. The picture is `r_refractreflect_scale` of the scene's size.
- **The lookup.** A flat surface reads the picture at its own pixel. A liquid's waves tilt the reflected ray, and the
  picture is read where the tilted ray is 64 units from the surface (`PLANAR_REFLECTION_LOOKUP_DISTANCE`): the picture
  has no distances. A brush surface's normal map does the same, that distance scaled by the material's `mirrorDistort` value
  (0: its own pixel whatever the normal map). A lookup beyond the picture's edge reads the edge. A tilt can carry the
  lookup above a waterline, where the mirrored view drew nothing; the picture at the surface's own pixel fills in what
  the tilted lookup lacks there (the surface lies on the mirror, so the mirrored view drew something at its pixel), so
  the probe does not show through in spots.
- **The blur** (`r_planar_reflections_blur`, on by default). While it is on, the picture is mipmapped after its
  compose, and a surface reads the level of its roughness; off, every surface reads level 0, a sharp mirror, and the
  picture has no mips. Every level is made from the one below with the bloom's 13-tap downsample
  (`planar-downsample.frag`, as `bloom-extract.frag`: five overlapping 2 × 2 boxes of bilinear taps, about 6 × 6
  texels of the level below), level 1's boxes weighted by 1 / (1 + luminance) (Karis, as SSR's picture is made) so
  one bright texel does not own a texel of every level above it. Neighboring texels share most of their taps, so a
  line of light sliding across the grid brightens them gradually. `generateMipmap`'s 2 × 2 box, which made the levels
  until 2026-12-18, handed it from one texel to the next in a step: walking toward a pane whose normal map folds the
  picture (`docs/qsmat-format.md`, "Tuning reflections"), the blurred caustics pulsed, and the blur was off by default for that. Each level is drawn into a
  scratch target, reading the one below at its LOD, and blitted in (`PlanarReflections.#downsampleLevels`): drawing
  into the picture while sampling it is a feedback loop, and narrowing the levels it samples (`TEXTURE_BASE_LEVEL`,
  `TEXTURE_MAX_LEVEL`) makes ANGLE's Vulkan backend rebuild the texture at every change, which cost several
  milliseconds a frame. The level is the cone
  the forward march blurs what it hits with (`REFLECTION_CONE_SPREAD`, `include/reflection-cone.glsl`), so there is no
  seam where the march fades. The picture has no distances: what it shows is taken to be as far behind the mirror as
  the eye is in front, and then the level does not depend on the distance, `log2(roughness × 0.5 × P[1][1] × picture
  height / 4)` (`planarReflectionLevel`). At 1080p and a field of view of 90 (a picture 540 high): level 0 below a
  roughness of 0.01, about 3.6 for glass at 0.1, 4.6 for liquids at their fixed 0.2 (`LIQUID_ROUGHNESS`).
  The picture is premultiplied by what was drawn, so a level averages only that, and where it reaches past the edge of
  what was drawn the probe shows through in proportion.
- **Who draws it.** Liquids (`turbulent`), glass within `r_refraction_distance` (`brush-refract`) and opaque mirrors
  (`brush`) read it; none of them takes a screen-space reflection over it (`shadeBrushSurface` leaves the screen only
  the probe's share to swap, the liquid weighs its march by that share). Translucent surfaces that do not refract, and
  glass beyond the refraction distance, are drawn by `brush` with the picture and without a march.
- **Cost:** a plane is a second view of the scene: on the developer's notebook (Radeon 890M, 1080p) about 1 ms of GPU
  for its picture at half the scene's size (0.9 to 1.0 ms for hellwave's hw_e1m2 water, 1.1 to 1.4 ms for a hw_doom
  pane), and about 2 ms of CPU for the water and 4 to 4.6 ms for a hw_doom pane, whose mirrored view draws more
  (`plans/reflections-rework.md`, R9b: the draw calls and the uniforms of every program written for the mirrored view;
  its visibility is about 0.5 ms). A plane that fades out after losing its picture costs its mirrored view until it has
  faded, 0.3 s. A hidden plane costs no mirrored view, only its occlusion query (about 0.1 ms of GPU and 0.05 ms of
  CPU). `r_planar_reflections 0` gives the probe back; `r_refractreflect_scale` sizes the picture.
  `r_speeds 2` shows the render as its own section, and `gpu-bench` times it apart (`docs/frame-profiling.md`).

## Screen-space reflections

Every surface that reflects (see above: world and brush entity surfaces whose `reflectivity` is above 0, liquids, glass and models)
shows what is on screen where its reflected ray meets it, and the probe where it does not. `r_ssr 0` gives the probe alone.
Two mechanisms do it, both over this frame (`plans/reflections-rework.md`, Phases R5 and R6):

- **Opaque surfaces** (the world, brush entities, models): a **screen pass**, right after the opaque pass and before
  anything blended (`postprocess/ScreenSpaceReflections.ts`, below).
- **Liquids and glass**, which are drawn after it, blended: their shader **traces its own rays** through the screen
  pass's depth pyramid and reads a picture of the opaque scene as the screen pass left it (`include/ssr.glsl`, further
  below).

### The screen pass (opaque surfaces)

The opaque pass draws its probe reflections into the color as before and writes beside it what it reflected (the
reflection and surface outputs, below). `ScreenSpaceReflections.Run()` (from `R.RenderScene`, after
`PostProcess.endSurfaceOutputs()`) then works on this frame, in five full-screen draws. A multisampled scene is resolved
first (`PostProcess.resolveSurfaceOutputs()`: color, emissive, the two outputs and depth; the outputs are not resolved
again at the end of the frame, nothing draws into them after the opaque pass).

- **Depth pyramid** (`ssr-hiz.frag`): an R32F texture with every mip level, level 0 the scene's window depth at full
  resolution, each level above the nearest of the 2 × 2 texels below (and of a third row or column where the level below
  has an odd size). The view model (depth below 0.3, `gl.depthRange(0, 0.3)`) counts as far. A level is drawn while the
  texture's base and top level are the one below, so no draw samples the level it writes.
- **March** (`ssr-march.frag`, half resolution): of each 2 × 2 block the pixel that reflects the most (the largest
  weight in the reflection output; not the view model, not what nothing drew) traces one ray. A smooth surface traces its
  mirror direction, a rough one a direction drawn from its GGX lobe (visible normals, Heitz 2018; the lobe's tail past
  70% left out, Stachowiak 2015), another one each frame (interleaved gradient noise stepped by the golden ratio). The
  stored normal is the bumped one; the ray starts off the face's own plane, whose normal comes from the depth around
  the pixel, and is lifted above it as the probe's reflection is (`HORIZON_MARCH_LIFT`). It is traced through the
  pyramid (min-Z, Uludag 2014: a texel whose nearest depth stays behind the ray is skipped at once and the next one
  looked at a level up, else a level down), up to 64 steps and 2048 units. At level 0 it hits where it reaches the
  depth, unless it is more than `SSR_THICKNESS` (32 units) behind it (it passed behind something thin) or the point lies
  on the plane it left (within two texels). The light at the hit is this frame's opaque color with gamma and fog taken
  out (`include/display-color.glsl`) and the glow added again at `r_envprobe_emissive`, as a probe holds it.
  **Confidence** fades toward the screen's edges (the last 10%), toward the end of the ray, for rays toward the eye,
  with how deep behind the depth the hit was and with the fog at the hit; a miss has none.
- **Temporal pass** (`ssr-resolve.frag`, half resolution, two targets that take turns): the march's light × confidence
  and confidence are blended with the last result, which keeps 95% (about twenty frames). The last result is read where the
  reflection appeared last frame: the point a reflection shows lies the hit's distance beyond the surface along the line
  of sight (its mirror image), projected with last frame's camera, so a camera that only turns reads exactly the same
  reflection. The old value is clipped to the mean ± 1.25 deviations of this frame's 3 × 3 neighborhood (Salvi 2016), so
  what moved or was uncovered does not linger, and both are weighted by 1 / (1 + luminance) (Karis 2014). A pixel whose
  ray hits half the time ends with half the confidence: a hit that comes and goes is averaged, not switched (the flicker
  of the old march while turning). Nothing is kept after a map change, a resize or a frame the pass did not run.
- **Composite** (`ssr-composite.frag`, full resolution, into a texture of its own): the half-resolution result is
  upsampled bilinearly from the texels of the same surface (depth within 5%). Where a pixel reflects, the color's gamma
  and fog are taken out, the probe's part (the reflection output) is swapped for the screen's at the same weight in
  proportion to the confidence, `lit + confidence × (screen × weight − reflection)`, and gamma and fog put back. Pixels
  that reflect nothing, the view model (it keeps its probe: it is drawn with a projection of its own) and what nothing
  drew stay as they are; so does a pixel that is all but fog.
- **Write-back** (`ssr-writeback.frag`): the changed pixels go into the scene's color, multisampled or not, in place;
  the emissive output and alpha keep what the opaque pass wrote (the screen's reflection does not glow, where the
  probe's did through `r_bloom_specular_strength`). Everything blended is drawn after it, multisampled as before.
- **Debug** (`r_ssr_debug`, cheat): `1` the confidence (white: the screen replaces all of the probe), `2` the screen's
  reflection alone, `3` where the rays hit, as screen coordinates in red and green. Only reflecting opaque pixels show it.
- **Glow and bloom:** the glow added back comes from the emissive output. With bloom off (`r_bloom 0`, the default) the
  brush programs write only glow there (`brushBloomSpecularScale` and `brushBloomDlightScale` are 0), so what is on
  screen reflects as a probe holds it. With bloom on, the emissive output also carries highlights, reflections and
  dynamic light (`r_bloom_specular_strength`, `r_bloom_dlight_strength`, 0.33 each): in a screen-space reflection those
  are about 1 + 0.33 × `r_envprobe_emissive` times too bright, where a probe has them right. Telling glow from highlight
  would need a third scene attachment, so with bloom on it stays. The picture liquids and glass read (below) adds the
  glow back the same way.
- **Cost:** `r_speeds 2` shows the pass's sections under `screen-space reflections` (`resolve`, `depth pyramid`,
  `march`, `temporal`, `composite`, `write-back`). Measured at 1080p on an integrated GPU (Radeon 890M, 2026-12-15),
  the five draws take 1.6 to 3.4 ms (the march up to 1.5 ms of it); a multisampled scene adds the resolve before them,
  2.5 to 4.1 ms at `gl_msaa 4`, on top of what the outputs cost the opaque pass (below).
- **What the opaque pass writes for the screen pass** (the rework's Phase R4, `plans/reflections-rework.md`): while SSR is on (`r_ssr`, `r_envprobe`, float
  targets), the scene has two more color attachments, `PostProcess.reflectionTexture` (RGBA8 as the color: the
  reflection the color holds, as the shader added it before gamma and fog, so already weighted; in alpha that weight,
  0 where nothing reflects) and `PostProcess.surfaceTexture` (RGBA8: the normal the reflection was taken along, world space,
  octahedral, stored around 128/255 so an untilted floor and an upright wall are exact (`encodeSurfaceNormal`); the
  roughness; the fog factor, 1 without fog). The color keeps its reflection: these say what it holds, so a later pass
  can swap the probe's part for the screen's where the screen has an answer, undoing gamma and fog only there. Only the
  sky and the opaque pass draw into them (`PostProcess.beginSurfaceOutputs`: the sky with a weight of 0, the view
  model, the world, brush entities, models; every program drawn then writes them through
  `include/reflection-outputs.glsl`); coronas and the blended pass draw into color and emissive only, since WebGL 2
  cannot switch blending off for some attachments. They are **not cleared**: where nothing drew (the depth at the far
  plane, the void outside the map) they hold an earlier frame's values, so a pass that reads them skips those pixels.
  They are multisampled with the scene and resolved with it (an MSAA edge pixel holds the average of its samples;
  WebGL 2 cannot read one sample of a multisampled buffer). **Cost:** with MSAA 4 at 1920 × 1080 on an integrated
  GPU (Radeon 890M) every pass over them is milliseconds: the first version (`reflection` in RGBA16F, both cleared
  every frame) added about 10.5 ms of GPU time a frame, split about evenly between the clear, the writes of the
  opaque pass and the resolve; with RGBA8 and no clear they add about 5 ms there (the writes and the resolve), and
  0.25 to 0.45 ms without MSAA (`gpu-bench.mjs`, numbers in the plan's R4 log). With `r_ssr 0` they are released and
  nothing is drawn into them.

### The forward march (liquids and glass)

Liquids and glass are drawn after the screen pass, blended over the scene, so it cannot change them: their own shader
traces the ray (`include/ssr.glsl`), the same trace as the screen pass's (`include/ssr-trace.glsl`), through the same
depth pyramid of this frame.

- **The picture** (`ssr-source.frag`, `ScreenSpaceReflections.PrepareForwardMarch()`): what their rays read where they
  hit. The transparent pass makes it before it draws anything, only when one of its items may march
  (`TransparentPass.MayMarchScreen`: a liquid that reflects, glass that refracts at its distance, a brush entity with
  either, unless the planar reflection of the plane it lies on is all of its reflection this frame), at most once a
  frame and only in a frame the
  screen pass ran. It is the opaque scene after the screen pass's composite (without MSAA the scene's color holds it
  already; under MSAA the composite's own texture is read too), halved into an RGBA16F texture with every mip level,
  in the units of the probes (gamma and fog taken out, the glow added again at `r_envprobe_emissive`, so a lamp reflects
  as bright as in a probe). The four pixels are averaged weighted by 1 / (1 + luminance) (Karis), so one bright speck (a
  lamp's texel, a highlight) cannot own its texel and every level above it, and its reflection does not blink with each
  sub-pixel move of the camera. In alpha, how far a texel can be trusted: the share of its pixels that something drew
  (not the view model, not the void) and that fog does not hide. The color is premultiplied by it, so a level above
  averages only what can be trusted; a hit reads `rgb / a` and takes `a` into its confidence.
- **The march** (`marchScreenReflection`): one ray per fragment and frame, traced as the screen pass traces it (min-Z
  through the pyramid, up to 64 steps and 2048 units, `SSR_THICKNESS`, and the plane test against the surface's own
  face). Glass lifts its mirror direction above its face as its probe reflection does (`HORIZON_MARCH_LIFT`), liquids
  reflect about their waves' normal. No temporal pass follows: what is drawn blended over the scene is in no target a
  later pass could blend. A ray toward the eye is not traced: its hit would have no confidence (below), and a pane seen
  head-on traced every fragment for nothing.
- **Confidence:** as in the screen pass (`screenHitConfidence`: the screen's edges, the end of the ray, rays toward the
  eye, how deep behind the depth the hit was), times the picture's trust at the hit; a miss has none. The probe's part
  is swapped for the screen's in proportion to it, in lit units before gamma and fog: glass as the composite does,
  `lit + confidence × (screen × weight − reflection)` (`brush-refract.frag`), liquids `mix(probe, screen, confidence)`
  before their Fresnel (`turbulent.frag`).
- **Blur:** a rough surface reads a blurrier level of the picture instead of drawing rays from its lobe: a cone by
  roughness and travelled distance (`REFLECTION_CONE_SPREAD`, which the planar picture's blur shares) picks the level,
  a texel of the picture being two pixels. The
  cone is never narrower than the pixel's own footprint (`ssrPixelSpread`, how far the reflected directions of
  neighboring pixels point apart, from derivatives): on a wavy liquid one pixel's rays cover a wide area, and a sharp
  read there picks a different spot with every move of the camera. `marchScreenReflection` takes it before it branches,
  where derivatives are still defined, so its callers call it outside any branch of their own.
- **Where it runs:** `brush-refract.frag` (glass that refracts, within `r_refraction_distance`) and `turbulent.frag`
  (liquids); nothing else marches. Glass fades its march out with its refraction, over the last quarter of that
  distance (`uRefractionFade`, `BrushModelRenderer.RefractionFade`), so its reflection goes over to the probe without
  a step. Translucent surfaces that do not refract, and glass beyond the refraction distance, are drawn by `brush`,
  which does not march: they keep the probe alone (see "Known limits"). A fragment marches only where
  `ssrWeightFade` is above 0: its reflection weight (glass: Fresnel × reflection mask × strength × horizon, liquids:
  their Fresnel) must exceed `SSR_MIN_WEIGHT` (0.02), and the hit's confidence rises from 0 there to full at twice it.
  A hard switch made a fragment whose weight sits near the threshold jump between the probe and the screen, which
  rarely agree. Roughness does not stop the march, it only blurs it. The programs take the pyramid and the picture on
  units 17 and 18 (`tScreenReflection`, `tHiZ`; `ScreenSpaceReflections.bindForwardMarch`); `uSSR` 0 (no picture this
  frame, `r_ssr 0`) leaves them the probe.
- **Without a probe** (a leaf with none, not baked yet, `r_envprobe 0`) nothing reflects but a liquid or a pane where
  its plane has a picture (see "Planar reflections"): the screen is only ever the refinement of the probe.
- **What the picture holds:** this frame's opaque scene with the screen pass's reflections in it, moving things where
  they are. Nothing blended is in it: a liquid does not reflect glass, another liquid, sprites or particles (the last
  frame's picture, before Phase R6, held them). The coronas are drawn into the scene's color before the transparent
  pass, so they are in it without MSAA and not with it (the picture then reads the copy resolved before them), except
  where the screen pass changed a pixel. The reflecting surface is not in it; the view model counts as nothing drawn.
- **Cost:** in a frame that draws something that marches, the picture (a half-resolution full-screen draw that reads
  four full-resolution textures, five under MSAA, and its mip chain; `r_speeds 2`, section `reflected picture` under
  `transparent`), its target (about 5.5 MB with mips at 1080p), and the march of the reflecting fragments at full
  resolution: up to 64 reads of the pyramid, one of the picture. Measured at 1080p on a Radeon 890M without MSAA
  (`gpu-bench`, Phases R6 and R9a of `plans/reflections-rework.md`): about 0.7 ms for the picture's draw since it no
  longer reads the composite there (1.7 ms before), 0.3 ms for its mips, 0.7 ms for the march of a glass pane seen at a
  grazing angle; with MSAA 4 the whole was 1.1 to 1.8 ms.

## Reflections on models

Alias, mesh, skeletal and player models take the **nearest three probes that see their lighting point** (the point their
light is sampled at), weighed by inverse squared distance and the same over the whole model (`EnvProbes.bindEntity`,
`EnvProbePlacement.NearestVisible`, `uEntityProbeWeights`). Probes are tried nearest first, those whose leaf's PVS does
not hold the point's leaf without a trace, at most 16 traces; the choice is kept until the model moves 8 units
(`EnvProbeEntityChoices`, built per map). A lighting point in a solid leaf (an item whose origin lies on the floor) is
lifted 16 units; where no probe sees the point, the leaf's fallback takes it all. Not the leaf's list: it is made for
the leaf's surfaces, and a probe whose box holds a leaf takes all its weight there even where it cannot see a point of it
(on hw_doom, a probe in a slime trench whose box reached up through the walkway beside it lit the walkway's models green;
`plans/reflections-rework.md`, Phase R9e). Their ambient light takes its shape from these probes, not its color ("Light
from the surroundings").

Models have no specular map, so every model reflects, like a
dielectric: Fresnel F0 0.04 at the roughness the program already uses for its highlight (`include/entity-lighting.glsl`):

```
static highlight = probe(parallaxCorrected(reflect(-V, N)), lod = roughness × maxLod)
                 × fresnelSchlickRoughness(N·V, 0.04, roughness) × shadow × r_envprobe_strength × r_envprobe_entities
```

With a probe this **replaces** the highlight of the one nearest static light: the model shines with the light of every
lamp the probe saw, not just one. The strongest dynamic light keeps a highlight of its own, `ggxSpecular` with F0 0.04 (see
"Reflections on surfaces"), on the side of the model that faces it. Without a probe (not baked yet, no probe in the leaf,
`r_envprobe 0`) or with `r_envprobe_entities 0` the old highlight of the nearest light is used, so those cases look as
before probes, except in a bake, which draws no such highlight (`uStaticHighlight` 0). Monsters, players and items are not in a probe's picture; the static entities that are (torches) are drawn without a probe, so no probe reflects another.
`r_envprobe_debug` 1 and 2 only affect surfaces of the world; 3 (no box projection, no parallax) and 5 also apply to models.

## Glint sources

A lamp is hundreds of times brighter than the wall around it, but a probe holds it at about 4 against 0.5, and the
prefilter spreads a small lamp over the whole roughness lobe. So the glowing things of a map are also found as **glint
sources**: small spheres (center, radius, emission, lightstyle, brightness factor) that models can reflect with a GGX
lobe, sharp on smooth surfaces and wide on rough ones. This section is what finds them; how models show them is "Glints".

- **What glows:** world faces whose material has a luminance map or `MF_FULLBRIGHT` (fullbright texels), and static
  decorations (`svc_spawnstatic`) that are alias models and glow: `EF_FULLBRIGHT` makes the whole skin glow (the id1 torch
  flames), any other model glows through the luminance layer of its skin. Not sky, not liquids, not brush entities, not
  dynamic lights.
- **How much:** `EmissionMeter` draws the texture exactly as the lit programs write their emissive output
  (`diffuse × clamp(luminance + bias)`) into a 32 × 32 target and reads it back, once per texture pair
  (`EmissionMeter.Measure`). It returns the **coverage**, the share of texels whose emission luminance is above 0.02, and
  the **emission per glowing texel** (everything the texture emits divided by the glowing count, so emission × coverage
  is the texture's average). Quake palette textures, qsmat images and skins all work the same
  way. Below an emission of 0.004 a thing is no source.
- **Merging:** faces of one material that face about the same way (dot at least 0.7) and lie within 48 units merge into
  one source (radius at most 64), so a lamp built from six faces is one source. A source is a sphere with the **glowing**
  area of its faces, `radius = √(area × coverage / π)`, and their emission weighted by that area: a lamp where a tenth of
  the texels glow is a small bright sphere, not a big dim one of the same power. A decoration's sphere shrinks the same
  way, its radius times √coverage (at least 2 units).
- **Light entities:** a `_surface` light (ericw-tools) whose texture matches gives the source its lightstyle and its
  brightness (`light / 300`, clamped to 0.25 to 4); else the nearest light entity within 96 units with a clear line does.
  A light entity alone never makes a source: a fill light in mid-air must not reflect as a floating orb.
- **Per probe:** each probe lists the sources it can see (PVS, then a trace from its origin), the strongest 32. A model
  takes the lists of its probes (see "Reflections on models"). Without probes (`r_envprobe 0`) there are no sources.
- **When:** the faces are found when the map loads (`Glints.NewMap`, at the end of `EnvProbes.NewMap`); decorations arrive
  with the server's static entities, so `Glints.Update` adds them once the signon is complete and again when their number
  changes.

`r_envprobe_glint_list` prints every source with its kind, name, center, radius, emission, coverage, style, factor and the number of
probes that list it; `r_envprobe_list` adds the number of sources per probe. `developer 1` prints the time it took.

## Glints

**Parked: off by default** (`r_envprobe_glints 0`). Once the cube map became the specular of the world, a glint on a model
read as the analytic highlight it had replaced; the code stays, and `r_envprobe_glints 8` shows them. The sources are still
found when a map loads (`r_envprobe_glint_list`).

Models (alias, mesh, player and skeletal, the view model included) add the glints of the sources their probes list
to their specular. Per draw the CPU picks the 8 strongest for the entity's lighting point (brighter, nearer, bigger and
facing the entity score higher; a face lights only its front side) and uploads their centers, radii and radiance
(`GlintSources.Select`, `Glints.bind`, called from `EnvProbes.bindEntity`). The fragment shader
(`shaders/include/glints.glsl`) treats each as a sphere light (Karis 2013: the representative point on the sphere, and the
GGX lobe at the model's fixed roughness renormalized by `(α / α')²` for the sphere's size) with a
reflectance of 0.04: a mirror-like surface looking straight at a lamp reflects its radiance, a rough one smears it wide.

- **Flicker:** a glint follows the current value of its lightstyle every frame, so a flickering lamp flickers in the
  reflection and a switched-off lamp has none (a baked probe cannot do that).
- **Not shadowed:** a glint is not dimmed by the top-down shadow, specular occlusion or `r_envprobe_entities`: a lamp the
  probe sees is a lamp. `r_envprobe_glints` scales it (0 = off).
- **Cost:** up to 8 sphere lights per model fragment, the view model being the largest; it is 17 more fragment uniform
  vectors per model program (a test keeps every program under WebGL2's guaranteed 224).
- **Limits:** visibility comes from the probes, so an entity the probe's origin sees past a pillar gets the glint
  anyway; models only (not world surfaces, liquids or glass); static sources only (no dynamic lights, sky or sun); no glints
  without probes (`r_envprobe 0`) or while a probe bakes.

## Light from the surroundings

Everything above reflects along the mirror direction. A probe also tells a surface how much light comes from each side.

- **The ambient cube.** Right after a probe is baked, a small pass (`envprobe-ambient`, `EnvProbeAmbient`) integrates the
  picture over the hemisphere around each of +X, -X, +Y, -Y, +Z and -Z and gets six colors: the light a white surface
  facing that way receives. They are in the units of the probe, so lamps count at their `r_envprobe_emissive` boost. The
  GPU result is read back without waiting, so a probe's cube appears a few frames after its bake; until then the surface
  looks as it did before probes (the ratio below is 1, the add-on 0). `r_envprobe_list` prints the six colors of each probe,
  or "ambient not measured".
- **Evaluated** along a normal as `N.x² · cube(x side) + N.y² · cube(y side) + N.z² · cube(z side)`, mixed between the
  probes of a surface by the same weights as the reflection; a probe whose cube is not measured yet is left out.
- **Models** (alias, mesh, player, skeletal, the view model) multiply their flat ambient light by the luminance of the
  cube in the direction of the normal over the luminance of the cube's average (at most 4 times,
  `envProbeAmbientRatio`): the side facing light is brighter, the side facing away darker, the average stays the model's
  own ambient light. **Brightness only**: the color is the light grid's, which the light compiler made with the colored
  lights, the surface lights and the bounce, all of which the probe's picture holds again. The cube's color on top
  counted that light twice: under a white grid, a model in a green-lit place turned green (hw_doom, the slime trench
  beside a walkway), and on hw_e1m2 99% of the floor was tinted more than 2 times. Adding the probe's light on top of the
  grid would count it twice too (on hw_doom, lit with one bounce, the ambient up to 2.6 times brighter). As in other
  engines (Unity's and Unreal's light probes, Source's ambient cube, the light grids of Quake 3 and DarkPlaces), the
  light of a model comes from the baked light, and a probe's picture gives its reflection and the shape.
  `r_envprobe_ambient` (0 to 1) blends it in; `0` is the flat ambient light. Their highlight, glints and roughness stay
  as they were (`plans/reflections-rework.md`, Phase R9e).
- **World surfaces** add `texel color × cube(normal) × specular occlusion × probeLight × r_envprobe_strength`, with
  `probeLight` a qsmat key ([qsmat-format.md](qsmat-format.md)) or `r_envprobe_environment`. It is opt-in because the
  lightmap already holds the light of the compiled level: the add-on is for materials that should pick up the
  colors of the room, such as a glossy floor under a colored lamp.
- **`r_envprobe_debug 4`** shows the light a white surface would get at each pixel's normal, to check the cube: a floor shows
  the color of the ceiling, a wall the color of the opposite wall.
- **Cost and memory:** six pixels once per bake, 384 texture reads each; 72 bytes per kept bake; the six colors are in
  the probe's row of the data texture (see "Storage: the atlas"), so nothing per draw.

## Cvars and commands

| Name | Default | Meaning |
| --- | --- | --- |
| `r_envprobe` | `1` | Reflection probes; `0` places and bakes none and nothing reflects. Takes effect on the next map. |
| `r_envprobe_max` | `128` | Most probes the automatic placement makes. Next map. |
| `r_envprobe_spacing` | `512` | Grid step of the automatic placement, in units. Next map. |
| `r_envprobe_size` | `64` | Edge of a probe face in texels, 32 to 256, rounded to a power of two. Bakes everything again. |
| `r_envprobe_strength` | `1` | Scales every reflection: the probe's, the planar picture's and the screen's, on surfaces and liquids. |
| `r_envprobe_emissive` | `3` | How many times brighter glowing surfaces are in a probe. Bakes everything again. |
| `r_ssr` | `1` | Screen-space reflections on everything that reflects: opaque surfaces by the screen pass, liquids and glass by their own rays through its depth pyramid, both over this frame; `0` = probe only. |
| `r_planar_reflections` | `1` | How many planes get a mirrored picture each frame, 0 to 4, among liquids and the surfaces whose material has the `mirrorDistort` key: those that cover the most screen times their reflectance. `0` = the probe and screen-space reflections only. |
| `r_refractreflect_scale` | `0.5` | Size of the mirrored pictures as a share of the scene's, 0.125 to 1 (FTE's name). |
| `r_planar_reflections_debug` | `0` | Cheat. `1`: liquids, glass and mirrors with a picture show it alone, without Fresnel or their own color, black where it has nothing (and dimmed by its fades: in time, and with the distance). |
| `r_planar_reflections_blur` | `1` | `1`: a surface reads the mirrored picture blurred by its roughness, as the screen march blurs (the picture gets mip levels, each from the one below with the bloom's 13-tap downsample, the first weighted against bright specks); `0`: always the sharp picture. |
| `r_planar_reflections_distance` | `512` | Units from the eye at which a surface reflects its probe instead of the mirrored picture, fading over the last quarter before it; a plane all of whose surfaces are farther gets no picture. `0` = no limit. |
| `r_ssr_debug` | `0` | Cheat. The screen pass over opaque surfaces: `1` its confidence (white: the screen replaces all of the probe), `2` the screen's reflection alone, `3` where the rays hit (screen coordinates in red and green). |
| `r_envprobe_entities` | `1` | Scales the probe reflection on models; `0` gives them the highlight of the nearest static light again. |
| `r_envprobe_faces` | `1` | Faces per frame of a bake that is not the first one of a probe. |
| `r_envprobe_variants` | `4` | Bakes of different light states kept per probe, 1 to 8 (see "Re-baking"). `1` keeps none: a switched light bakes into the shown layer again. |
| `r_envprobe_blend_distance` | `64` | How far outside its box (its room) a probe's influence falls from 1 to 0, in units: where the rooms of two probes meet, their reflections blend over this distance. Takes effect on the next map. |
| `r_envprobe_occlusion` | `1` | Strength of specular occlusion, 0 to 1. `0` = off. |
| `r_envprobe_glints` | `0` | Brightness scale of the glints of glowing things on models, `8` for a start. `0` = off (parked, see "Glints"). |
| `r_envprobe_ambient` | `1` | How much the ambient cube shapes how bright each side of a model is, 0 to 1; the color stays the light grid's. `0` = flat, the same from every side. |
| `r_envprobe_environment` | `0` | `probeLight` of world materials without the key, 0 to 1. |
| `r_envprobe_parallax` | `1` | Reflections follow the camera: the probe's picture is fitted to the room with its baked distances. `0` = the box projection only (also the case without float render targets). |
| `r_envprobe_rebake` | | Command: bakes every probe again. What is shown stays until the new bake of a probe is done. |
| `r_envprobe_debug` | `0` | Cheat. `1`: every surface with a probe is a mirror (checks the orientation of the faces and the box projection). `2`: every surface is tinted by its probes, mixed by their weights (checks the lists and shows where probes blend). `3`: a mirror without box projection or parallax correction. `4`: the light around each surface (the ambient cube along its normal). `5`: the distance the strongest probe saw along the corrected direction, as gray bands 128 units wide; they stay on the reflected walls while the camera moves when the correction is right. |
| `r_envprobe_glint_list` | | Prints every glint source (see "Glint sources"). |
| `r_envprobe_list` | | Prints every probe: source (entity or auto), origin, leaf, box size, styles, its layer and whether it is baked, how many glint sources it sees; the six colors of the ambient cube; the texture memory and the atlas's size, levels and layers. |

The load time of the placement is printed with `developer 1`: about 50 to 100 ms on large maps before the influence lists
(hw_village, 2630 leafs, 37 probes: 55 ms; hw_doom, 4108 leafs: 90 ms; lqdm1, 1123 leafs: 40 ms). The lists trace from
every leaf to the probes that reach it: in Node on hw_doom 26 000 traces, about 300 ms on top of the 600 ms Node takes
for the placement and assignment before them (the browser has not been measured since).

### Known limits

- Eight probes per draw at most; a leaf with more candidates drops the largest boxes, and a face it shares with another
  leaf can then switch. Where the list leaves weight, the fallback takes it, and the fallbacks of two leafs that list one
  face can differ. A re-baked probe still swaps instantly.
- Specular occlusion compares the static light only; a surface lit by a dynamic light still reflects dimmed.
- A brush material that does not reflect has no highlight of the baked lights where a probe is bound: it is matte until it
  gets a `reflectivity`. The world has no highlight of dynamic lights (brush entities and models do).
- Probes do not move; a probe placed inside a wall or outside the map is baked from where it is.
- A flickering light is baked at the mean of its string; the reflection does not flicker with it.
- Screen-space reflections show only what is on screen: nothing behind the camera or off screen (the probe takes over
  there). With `r_bloom 1` highlights, reflections and dynamically lit surfaces over-brighten in them, because the
  emissive output they add back as glow holds those too (see "Glow and bloom"). No SSR in a context without float render
  targets.
- Liquids and glass reflect the opaque scene, and sprites only where their plane has a planar picture (the probes and
  the screen march's picture have none): no other liquid or glass, no translucent models, decals or particles in any
  layer. Translucent
  surfaces that do not refract, and refracting glass beyond `r_refraction_distance`, are drawn without a march; a glass
  pane's march fades out with its refraction over the last quarter of that distance.
- Liquids are not in a probe, so a probe shows no water; the water surface itself reflects the room.
- Planar reflections: the mirrored view draws only what the view's own entity list holds: a monster that only the
  reflection would show is not in it. Where the waves push the lookup past the waterline, the surface's own pixel of
  the picture stands in, so the reflection there does not follow the waves. A mirror seen in a mirror shows its probe.
  Planes compete for the budget by their area on screen; one that loses reflects its probe, and nothing where the leafs
  of its faces have none. A plane hidden behind the opaque scene gets no picture, but the query that tells answers a
  frame or more late: one that comes into view shows its probe for those frames, and one that just went out of view
  keeps its picture for as long. A box larger than its faces (a world batch spans every face of its plane in its leafs)
  can show past a wall that hides the faces themselves. The blur takes what the picture shows to be as far behind the mirror as the eye is in front:
  what touches the mirror blurs as much as what is far behind it.
- A surface weighs only the probes its leaf can see: a reflection of an object that stands in another room's probe is not
  there.

## Code

- `source/engine/client/renderer/lighting/EnvProbePlacement.ts`: the placement, the fallbacks, the boxes and the
  influence lists, plain logic over an `EnvProbeWorld` (queries on the map), tested without a renderer.
  `scripts/measure-probe-influence.mts` runs it on a BSP and measures the lists.
- `source/engine/client/renderer/lighting/EnvProbes.ts`: the probes of the current map, the world adapter over a
  `BrushModel` and the client's collision, `r_envprobe_list`, `EnvProbes.bind`, `bindLeaf`, `bindBatch` and
  `bindEntity` (the probe list, fallback and switches of a draw).
- `source/engine/client/renderer/lighting/EnvProbeAtlas.ts`: the array of octahedral layers and the data texture, the
  rows, the copies of kept bakes in and out of a layer.
- `source/engine/client/renderer/lighting/EnvProbeSchedule.ts` and `EnvProbeVariantCache.ts`: which probe is dirty and
  when, and the kept bakes by light state; plain logic, tested without GL.
- `source/engine/client/renderer/lighting/EnvProbeBaker.ts`: the time-sliced bake, the face orientations
  (`ENV_PROBE_FACE_ANGLES`), `EnvProbeBaker.baking`.
- `source/engine/client/renderer/lighting/GlintSources.ts`: merging, linking and per-probe lists of glint sources and the
  per-draw selection, plain logic over a small world interface. `Glints.ts` reads the map into it; `EmissionMeter.ts` and
  `shaders/emission-measure.*` measure how much a texture glows. `Glints.bind` uploads the selection, `shaders/include/glints.glsl` shades it.
- `source/engine/client/renderer/postprocess/ScreenSpaceReflections.ts` and `shaders/ssr-*`: the screen pass (depth
  pyramid, march, temporal pass, composite, write-back) and the picture liquids and glass read (`PrepareForwardMarch`,
  `bindForwardMarch`); `TransparentPass.MayMarchScreen` decides whether a frame needs that picture.
- `source/engine/client/shaders/include/ssr-trace.glsl`: the trace through the depth pyramid, for `ssr-march.frag` and
  `include/ssr.glsl`; `include/ssr.glsl`: the forward march, which `brush-refract.frag` and `turbulent.frag` use.
- `source/engine/client/shaders/turbulent.frag`: the liquid reflection; `BrushModelRenderer.ResolveLiquidReflection` and
  `LiquidReflectance` resolve its strength.
- `source/engine/client/renderer/scene/PlanarReflections.ts`: the planes of a frame, the mirrored views and their
  pictures; `PlanarOcclusion.ts` and `shaders/occlusion-box.*` (the occlusion queries of the planes' boxes);
  `Camera.BeginMirror`/`EndMirror` (the mirrored camera and the oblique near plane), `Visibility.MarkRevealed`,
  `R.RenderMirroredScene`; `shaders/planar-compose.*` and `include/planar-reflection.glsl` (the lookup and its level),
  `include/reflection-cone.glsl` (the cone it shares with the forward march), `RenderTarget.generateMipmaps`;
  `BrushModelRenderer.collectPlanarSurfaces` and `EntityPlane` (the surfaces that may have a picture, the planes of brush
  entities, the leafs and probes of their faces on each plane); the `mirrorDistort` key: `BaseMaterial.mirrorDistort`, `QSMatLoader`, `uReflectDistort` (`MaterialBinder`).
- `source/engine/client/renderer/lighting/EnvProbeAmbient.ts` and `shaders/envprobe-ambient.*`: the ambient cube of a bake and
  its read-back without a stall; `shaders/include/cube-face.glsl`: the cube face table of the scratch cube.
- `source/engine/client/shaders/envprobe-compose.*` and `envprobe-filter.*`: joining a face with its glow, and the GGX
  prefilter into an octahedral level; `include/envprobe.glsl`: the weights of a draw's probes per pixel (`envProbeBlend`) and the lookup by index with
  parallax correction;
  `include/octahedral.glsl`: the octahedral mapping.
