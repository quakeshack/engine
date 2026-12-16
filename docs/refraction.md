# Refraction

Translucent liquids and glass can refract what is behind them: instead of blending over the scene, the surface shows
a copy of it, shifted. Liquids shift it along the slope of the waves that warp their texture, glass along its normal
map. Both work in the world and in brush entities (`func_door`, `func_wall`, ...).

## Liquids

Refraction is opt-in per map. Set `_qs_waterrefraction` on `worldspawn` to a strength:

```
{
"classname" "worldspawn"
"_wateralpha" "0.5"
"_qs_waterrefraction" "1"
}
```

- `1` is the default strength, `0.5` half of it, `2` twice as much. `0`, a negative value, anything that is not a
  number or no key at all turns it off.
- Only a liquid drawn translucent refracts: the map has to make it so with `_wateralpha`, `_slimealpha`, `_lavaalpha`
  or `_telealpha`, the material with its `alpha` (see below), or a brush entity with `alpha` below 1. On a Quake 2 map
  the surface flags `SURF_TRANS33` and `SURF_TRANS66` set that alpha to 0.33 and 0.66. An opaque liquid shows nothing
  behind it and is drawn as it always was.
- A material can ask for refraction without the map: with the flag `MF_REFRACT` (strength 1) or its own `refraction`
  strength. Either one replaces the map's strength for that liquid, so the flag alone means strength 1 even on a map
  that sets `"_qs_waterrefraction" "2"`. `"refraction": 0` keeps one liquid from refracting on a map that asks for it.
  The worldspawn alpha keys still win over a liquid's material `alpha`.

```json
"*slime0": {
  "flags": ["MF_TURBULENT"],
  "alpha": 0.7,
  "refraction": 0.6
}
```
- A liquid can also reflect its surroundings with `_qs_waterreflection` (see [reflections.md](reflections.md)); the
  reflection is weighted by Fresnel and mixed over the refracted view: `mix(refracted, reflection, F)`.
- It works seen from above and from inside the liquid. Together with `_qs_waterfog` (see
  [Volumetric Fog](volumetric-fog.md)) the depth absorption follows the shifted bottom.

## Glass

A material refracts when its `.qsmat.json` entry has the flag `MF_REFRACT` (see [QSMAT](qsmat-format.md)):

```json
"WINDOW1": {
  "diffuse": "textures/windows/window1_d.png",
  "normal": "textures/windows/window1_n.png",
  "flags": ["MF_TRANSPARENT", "MF_REFRACT"]
}
```

- The surface has to be translucent: `MF_TRANSPARENT` and an alpha channel in the `diffuse` image (its alpha is how
  much of the glass covers what is behind it), the material's `alpha` below 1, or a brush entity with `alpha` below 1.
- `refraction` sets the strength (default 1), e.g. `"refraction": 0.5` for a gentler bend; it makes the material
  `MF_REFRACT`.
- The normal map bends the view; without one the glass is flat and bends nothing, which is what flat glass does.
- Glass receives no shadows, it lets the light through. Dynamic lights still light it.
- It needs no worldspawn key; `r_refraction` turns it off.

## For players

`r_refraction` (saved, default `1`) scales every strength: the map's, a material's `refraction` and the 1 of
`MF_REFRACT`. `0` turns refraction off and liquids and glass are blended as without it.

`r_refraction_distance` (saved, default `1024`) is how far away liquids and glass still refract. The strength fades
out over the last quarter of it, so nothing snaps; farther surfaces are blended, which saves a copy of the scene.
At 1024 units the shift is a pixel or two at 1080p. `0` means no limit.

## How it works

- `TransparentPass.Render` decides, with `TransparentPass.PlanSceneCopies`, where in the sorted back-to-front pass the
  scene is copied: once before every run of refracting items, and again within a run before an item that reads where
  an earlier item drawn with the same copy drew (`TransparentPass.SharesCopy`, on the rectangles of
  `TransparentPass.PlanItemRects`): a pane behind a nearer one, a glass wall in front of a pool, the water seen through
  a window. A refracting surface replaces its pixels with the copy, so without that the nearer pane would erase the
  farther one. It copies the color (`PostProcess.copySceneColor`) drawn so far, and the depth when it changed
  (`PostProcess.sceneDepthCopy`), so whatever was drawn before shows through, other translucent things included.
  Items that do not overlap on screen share a copy, and so do the world's batches on one plane, whose shift may read
  across their edges (the faces of one lake do not see each other), which keeps a map full of liquid down to a few
  copies. Two items whose faces each lie behind the other's plane share one too: the faces of one pane meet along an
  edge at most, so neither can be in front of the other. A brush entity out of the frustum is not in the pass at all,
  so glass behind the camera does not get a copy.
- `BrushModelRenderer` decides which items refract (`refractionOfWorldTurbulentChain`, `refractionOfWorldBatch`,
  `refractionOfEntity`, `refractionOfEntityGlassPlane`) with the same alpha the draw uses, so a surface samples a copy only when one was made for it. The
  strengths are set for the pass by `prepareRefraction` and back to 0 after it. Refracting world glass is its own
  item kind (`RefractiveWorldSurface`), drawn by the `brush-refract` program.
- The world's liquids and translucent surfaces are packed once per face, in batches shared by the leafs that list
  them, and handed out once per frame, so a face on a leaf boundary is not blended over itself.
- A brush entity's refracting translucent glass (`MF_TRANSPARENT`, or any refracting material while the entity's alpha
  is below 1) is split by plane when the display lists are built, and each plane is an item of its own
  (`TransparentKind.EntityGlass`, `BrushModelRenderer.collectEntityGlassPlanes`), sorted by its distance like the
  rest: two panes of one `func_wall` are drawn back to front, the farther one in the nearer one's copy. A plane whose
  faces turn away from the eye is no item: culling draws nothing of it. The entity's
  other translucent surfaces stay one item (`TransparentKind.Entity`), sorted and copied for like any other.
- The `turbulent` and `brush-refract` shaders sample the copies through `include/refraction.glsl`. A shifted sample that lands on something
  in front of the surface falls back to the unshifted one, so near geometry does not bleed into the liquid. Only the
  color is copied and refracted: the surface blends its emissive over the unshifted emissive behind it, so bloom of
  what is behind the surface is kept, just not shifted (bloom blurs it anyway).
- A color copy covers only what its items can sample (`TransparentPass.PlanCopyRects`): their bounds on the screen, grown
  by how far each can shift at its strength. Outside of that rectangle the copy holds older pixels, so
  `REFRACTION_MAX_SHIFT` in `TransparentPass.ts` and in `include/refraction.glsl` have to agree, and a shader that shifts
  further has to say so. An item whose bounds are not known on the screen copies everything: a box with a corner behind
  the eye, a turned inline model.
- The depth copy is shared by the whole transparent pass (`PostProcess.sceneDepthCopy`) and made again only after an
  opaque liquid wrote depth. A full-screen copy costs a blit, a resolve when multisampled; on an integrated GPU at
  1080p about 0.2 to 0.5 ms, and copies are most of what refraction costs.
- Reflections on screen (`r_ssr`) do not use these copies: liquids and glass trace their rays through this frame's depth pyramid and read a picture of the opaque scene made for them, see [reflections.md](reflections.md).
- `TransparentPass` tells the brush renderer the distance of each item before it checks or draws it
  (`setRefractionDistance`), so the copy plan and the strength in the shader follow `r_refraction_distance` alike.
- Refraction needs the scene capture; without it nothing refracts. `R.PreRenderScene` requests it for liquids and fog
  volumes, and while `r_refraction` is above 0 for any map with a refracting material
  (`BrushModelRenderer.HasRefractingMaterials`), so glass refracts on a map that has no liquids.
