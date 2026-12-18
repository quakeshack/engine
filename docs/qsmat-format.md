# QSMAT (QuakeShack Material) Format

The `.qsmat.json` file format is used to define PBR (Physically Based Rendering) materials for Quake BSP maps in the QuakeShack engine. It allows replacing or augmenting standard Quake textures with high-resolution diffuse, normal, specular, and luminance maps.

## Referencing Material Files

Material files are referenced via the `_qs_mat` key in the map's **worldspawn** entity. The value is one or more file paths (relative to the game directory), separated by semicolons. The engine loads all listed files in parallel and merges their material definitions.

**Example worldspawn entry (in your `.map` source):**
```
"_qs_mat" "materials/example.qsmat.json"
```

**Multiple files** (useful for shared material libraries):
```
"_qs_mat" "materials/shared.qsmat.json; materials/example.qsmat.json"
```

## Format Structure

The file is a standard JSON object with the following top-level properties:

| Property | Type | Description |
|----------|------|-------------|
| `version` | `number` | The version of the format. Currently, this must be set to `1`. |
| `materials` | `object` | A dictionary where keys are the texture names used in the BSP file, and values are material definitions. |

### Material Definition

Each entry in the `materials` object defines the properties for a specific texture. The key must match the texture name in the BSP file (case-sensitive, typically uppercase).

| Property | Type | Description |
|----------|------|-------------|
| `diffuse` | `string` | Path to the diffuse (albedo) texture. If omitted, the original texture from the BSP/WAD is used. |
| `normal` | `string` | Path to the normal map texture. |
| `specular` | `string` | Path to the specular map texture. Its red channel scales the highlights of lights: the dynamic lights' highlight on a material that does not reflect, and the baked lights' highlight where no reflection probe is bound (`r_envprobe 0`, or before the probes are baked). It never masks the reflection of the surroundings; that is `reflectmask`. |
| `reflectmask` | `string` | Optional. Path to the reflection mask: where and how much the surface reflects its surroundings, counted by the luminance of each texel (a gray image; white reflects fully, black not at all). The name is FTE's `reflectmask`; Source calls it `$envmapmask`. Only a material that reflects (`reflectivity` above 0) uses it; without one it reflects evenly. The mask takes the place of the `specular` map in the shader (the brush shader has no spare texture unit), so a material with both keys also shapes its remaining highlights of lights with the mask. |
| `luminance` | `string` | Path to the luminance (emissive) texture, layered on top of the lightmap. |
| `flags` | `string[]` | An array of material flags. |
| `alpha` | `number` | Optional, 0..1. How opaque the surface is, on top of the alpha channel of the `diffuse` image. Below 1 it makes a surface that is not a liquid `MF_TRANSPARENT`. For a liquid it is the default alpha: a worldspawn alpha key (`_wateralpha`, `_slimealpha`, ...) overrides it. Without it, a surface of a Quake 2 map keeps the alpha of its `SURF_TRANS33` or `SURF_TRANS66` flag (0.33 or 0.66). A material is per texture, so when the faces of a texture differ, the most translucent one decides for all of them. |
| `refraction` | `number` | Optional, 0 or more. How strongly the surface refracts what is behind it (see [Refraction](refraction.md)); it implies `MF_REFRACT`. On a liquid it replaces the map's `_qs_waterrefraction`, `0` turns refraction off for it. |
| `roughness` | `number` | Optional, 0.05 to 1 (clamped). GGX roughness: how sharp the reflection of the surroundings is and how wide the highlights of lights are. At the default probe size (`r_envprobe_size 64`) a reflection shows a recognizable picture only at 0.25 and below; above it the room becomes a soft wash of its colors. Without the key it is 0.577 (the highlight of the old Blinn-Phong exponent 16). |
| `reflectivity` | `number` | Optional, 0 to 1 (clamped). Reflectance at normal incidence (Fresnel F0), how much of the surroundings the surface mirrors when looked at head-on; it grows towards grazing angles. A brush surface reflects only when this is above 0: reflections are opt-in per material, shaped by `reflectmask` and `roughness`. Without the key the surface does not reflect, stock Quake textures included; `0` turns reflections off as well. Guide: 0.02 to 0.05 for stone, plaster, plastic and paint, about 0.04 to 0.08 with a low roughness for wet or polished surfaces, 0.5 to 1 for metals. On a liquid material it is the F0 of the liquid's reflection and replaces the map's `_qs_waterreflection`, so a liquid reflects without the key (see [reflections.md](reflections.md)). Models are not affected (they reflect with a fixed F0 of 0.04). |
| `reflect` | `number` | Optional, 0 or more. Makes a brush surface a planar mirror: instead of its reflection probe alone it reflects a picture of the scene mirrored about its plane, rendered each frame (see [reflections.md](reflections.md#planar-reflections)). For glass, mirrors and polished floors. The key is DarkPlaces' `dp_reflect` (FTE reads it as `reflect`), its first parameter only: having the key opts in, and the number is how far the normal map shifts the picture, `0` a flat mirror whatever the normal map, `1` as much as a liquid's waves shift theirs. DarkPlaces' numbers are a share of the screen and do not carry over one for one. How strong the reflection is stays `reflectivity` (it has to be above 0), with Fresnel and `reflectmask`: the key has no tint and no alpha of its own. Only a few planes get a picture each frame (`r_planar_reflections`, those that cover the most screen times their reflectance); the others keep the probe. World and brush entity surfaces, opaque or translucent; liquids reflect a picture without the key. |
| `environmentLight` | `number` | Optional, 0 to 1 (clamped). Adds the light around the surface to it: the surface's color times what a white surface with its (bumped) normal would receive from the picture of its room's reflection probe (the "ambient cube", see [reflections.md](reflections.md#light-from-the-surroundings)), dimmed by specular occlusion. The lightmap already holds the light the level was compiled with, so this counts it a second time: it is opt-in, and 0 is nothing added. Without the key the cvar `r_envprobe_environment` (default 0) gives the value; a key of 0 always wins over the cvar. World surfaces only (models take it from `r_envprobe_ambient`). |
| `lightSpecular` | `number` | Optional, 0 to 1 (clamped). How much the highlights of lights contribute on a brush surface: the highlight of dynamic lights, and the highlight of the baked lights where no reflection probe is bound (with a probe, the reflection is the surface's specular: the lamps show in it at their place). Default 1, `0` removes them. It does not touch the reflection of the surroundings. |
| `width` | `number` | Optional. Overrides the texel-space tiling scale (see [Width and Height](#width-and-height) below). |
| `height` | `number` | Optional. Overrides the texel-space tiling scale (see [Width and Height](#width-and-height) below). |

### Material Flags

The `flags` array can contain the following strings:

| Flag | Description |
|------|-------------|
| `MF_TRANSPARENT` | Use alpha blending for this material. Useful for glass, grating, etc. Note that textures starting with `{` are automatically marked as transparent by the engine. |
| `MF_SKY` | Marks the surface as a sky surface. |
| `MF_TURBULENT` | Applies turbulent deformation (like water/slime/lava). Textures starting with `*` or `!` are automatically marked as turbulent. |
| `MF_REFRACT` | The surface refracts what is behind it, bent along its `normal` map (see [Refraction](refraction.md)). It needs a translucent surface: `MF_TRANSPARENT` with alpha in the `diffuse` image, the material's `alpha` below 1, or a brush entity with `alpha` below 1. Without a normal map the surface is flat glass and bends nothing. A liquid refracts with this flag too, at strength 1 instead of the map's `_qs_waterrefraction`; without the flag or `refraction` it follows that worldspawn key. Either way it has to be translucent, see `alpha`. |
| `MF_FULLBRIGHT` | Renders the surface unlit, ignoring lightmaps. Useful for emissive/glowing surfaces. Unlike `luminance`, this applies the diffuse texture itself as the emissive layer rather than a separate map. |

### Width and Height

`width`/`height` control the **texel-space tiling scale** the engine uses when mapping a surface's UVs onto your `diffuse` image — not the pixel dimensions of the image file itself. This is the same scale the original map texture was compiled against; if your replacement texture doesn't tile at that same scale, it will tile more or fewer times across the surface than the mapper intended (a common symptom: a swapped-in texture looking "zoomed in" or "zoomed out" compared to the original).

You don't need to set these for a typical Quake 1/Quake 2 (BSP29/BSP2/BSP38) map when your `diffuse` replacement is the same pixel size as the original texture — the engine derives the scale from the original automatically. Set them explicitly when:

- Your `diffuse` replacement is a **different resolution** than the original texture (e.g. a 4x upscaled or hand-painted replacement at a different size). Set `width`/`height` to the **original** texture's dimensions, not the replacement's.
- You're overriding a **BSP38 (Quake II)** map's texture and either haven't opted into `.wal`
  loading (see `_qs_wal` below) or the texture has no `.wal` file to fall back to. Without a
  resolved `.wal` texture, the engine falls back to using your `diffuse` image's own pixel size,
  which only tiles correctly if it happens to match the original — for anything else, set these
  explicitly.

### `.wal` texture loading (BSP38 / Quake II only)

BSP38 maps can load native `.wal` textures (`textures/<name>.wal`) for surfaces that don't have a
qsmat override, but this is **opt-in** — set `"_qs_wal" "1"` on the map's worldspawn entity to
enable it. It defaults to off because a map fully covered by qsmat has no use for `.wal` data, and
loading it anyway would mean a file request per distinct texture in the map, almost all doomed to
fail.

```json
"DOOR03": {
  "diffuse": "textures/doors/door03_d.png",
  "width": 64,
  "height": 128
}
```

## Example

```json
{
  "version": 1,
  "materials": {
    "BRICK1": {
      "diffuse": "textures/walls/brick1_d.png",
      "normal": "textures/walls/brick1_n.png",
      "specular": "textures/walls/brick1_s.png"
    },
    "FLOOR_TILE": {
      "diffuse": "textures/floors/tile_d.png",
      "normal": "textures/floors/tile_n.png",
      "reflectmask": "textures/floors/tile_r.png",
      "reflectivity": 0.06,
      "roughness": 0.2
    },
    "LIGHT01": {
      "diffuse": "textures/lights/light01_d.png",
      "luminance": "textures/lights/light01_l.png"
    },
    "GLASS": {
      "diffuse": "textures/windows/glass_d.png",
      "normal": "textures/windows/glass_n.png",
      "reflectivity": 0.6,
      "roughness": 0.1,
      "reflect": 1.0,
      "flags": ["MF_TRANSPARENT", "MF_REFRACT"]
    }
  }
}
```

## Tuning reflections

Look at a surface from a grazing angle and head-on: Fresnel makes the reflection strong at the one and faint at the
other. The debug views below are cheats (`sv_cheats 1`).

- **How much it reflects** is `reflectivity`, shaped by `reflectmask`. Start low (0.04 for a polished floor) and raise
  it until the reflection shows head-on as much as the material should. `r_envprobe_debug 1` makes every surface with
  a probe a mirror of it, to check that the room it reflects is the right one.
- **How sharp** is `roughness`. At the default probe size only 0.25 and below show a recognizable room. The planar
  picture of a surface with `reflect` blurs by roughness like the probe (`r_planar_reflections_blur`, on by default;
  at 0 it is sharp whatever the roughness).
- **A mirror image** needs `reflect`, and only the planes that cover the most screen get one (`r_planar_reflections`
  sets how many). **Keep `reflect` low on a detailed normal map:** start around 0.1 to 0.25. The picture is read
  64 units × `reflect` along the bent ray, and where the normal map's tilt changes faster than that distance can
  follow, the picture folds over itself: bright things behind the camera (lamps, glowing walls) become thin caustic
  lines that re-form with every step. A detailed glass normal map at 1 texel per unit folded on a fifth to a third of
  the pane at `reflect` 1, on under 1% at 0.25. Liquids' smooth waves stand 1; a normal map rarely does. `r_planar_reflections_debug 1` shows the picture alone, to see which surfaces have one. Beyond
  `r_planar_reflections_distance` they fall back to the probe.
- **Glass**: `MF_TRANSPARENT` with `MF_REFRACT` (or a `refraction` value) makes a pane that shows what is behind it,
  shifted by its normal map. Panes behind panes show through each other, a `func_wall` holding several included.
- **Too much or too little everywhere** is the player's `r_envprobe_strength` (default 1), which scales every
  reflection, not a material key: tune the materials at 1.

## Notes

1. Texture paths are relative to the game directory (e.g., `id1/`).
2. The engine uses `GLTexture.FromImageFile` to load these textures, so standard image formats supported by the browser (PNG, JPG, etc.) are acceptable. Make sure the dimensions are each a power of two, e.g. 512x512.
3. If a `diffuse` map is not provided in the `.qsmat.json`, the engine will use the original diffuse texture data from the BSP file, allowing you to add only normal or specular maps to existing textures.

## In-game example

See [video showing support of PBR materials](./img/pbr-support.mp4).

![PBR materials](./img/pbr-support.jpg)


