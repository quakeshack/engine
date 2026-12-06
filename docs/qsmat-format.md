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
| `specular` | `string` | Path to the specular map texture. |
| `luminance` | `string` | Path to the luminance (emissive) texture, layered on top of the lightmap. |
| `flags` | `string[]` | An array of material flags. |
| `alpha` | `number` | Optional, 0..1. How opaque the surface is, on top of the alpha channel of the `diffuse` image. Below 1 it makes a surface that is not a liquid `MF_TRANSPARENT`. For a liquid it is the default alpha: a worldspawn alpha key (`_wateralpha`, `_slimealpha`, ...) overrides it. Without it, a surface of a Quake 2 map keeps the alpha of its `SURF_TRANS33` or `SURF_TRANS66` flag (0.33 or 0.66). A material is per texture, so when the faces of a texture differ, the most translucent one decides for all of them. |
| `refraction` | `number` | Optional, 0 or more. How strongly the surface refracts what is behind it (see [Refraction](refraction.md)); it implies `MF_REFRACT`. On a liquid it replaces the map's `_qs_waterrefraction`, `0` turns refraction off for it. |
| `roughness` | `number` | Optional, 0.05 to 1 (clamped). GGX roughness: how wide the specular highlight of a material with a `specular` map is. Small is a tight, bright highlight, large a wide, dim one. Default 0.577, which peaks as bright as the Blinn-Phong highlight the engine used before, so existing spec maps look the same. |
| `reflectivity` | `number` | Optional, 0 to 1 (clamped). Reflectance at normal incidence (Fresnel F0), how much of the surroundings the surface mirrors when looked at head-on; it grows towards grazing angles. Default 0.04, a dielectric. `0` turns reflections off for the material. A world surface reflects the probe of its room with the strength of its `specular` map or its `reflectionFloor`, whichever is larger (models always do); on a liquid material it is the F0 of the liquid's reflection and replaces the map's `_qs_waterreflection`, so a liquid reflects without the key (see [reflections.md](reflections.md)). |
| `environmentLight` | `number` | Optional, 0 to 1 (clamped). Adds the light around the surface to it: the surface's color times what a white surface with its (bumped) normal would receive from the picture of its room's reflection probe (the "ambient cube", see [reflections.md](reflections.md#light-from-the-surroundings)), dimmed by specular occlusion. The lightmap already holds the light the level was compiled with, so this counts it a second time: it is opt-in, and 0 is nothing added. Without the key the cvar `r_envprobe_environment` (default 0) gives the value; a key of 0 always wins over the cvar. World surfaces only (models take it from `r_envprobe_ambient`). |
| `reflectionFloor` | `number` | Optional, 0 to 1 (clamped). The least a world surface reflects its surroundings: its reflection weight is the larger of its `specular` map and this, so a surface without a specular map can reflect. `reflectivity` stays the Fresnel F0 and the two multiply. Without the key the cvar `r_envprobe_reflection_floor` (default 0) gives the value; a key of 0 always wins over the cvar. A floor above 0 makes screen-space reflections march on the surface, a cost (see [reflections.md](reflections.md#screen-space-reflections)). |
| `lightSpecular` | `number` | Optional, 0 to 1 (clamped). How much the highlights of lights (baked lightstyles and dynamic lights, shaped by the `specular` map and `roughness`) contribute on a world surface. Default 1, `0` removes them. It does not touch the reflection of the surroundings (see `reflectivity` and `reflectionFloor`). |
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
    "LIGHT01": {
      "diffuse": "textures/lights/light01_d.png",
      "luminance": "textures/lights/light01_l.png"
    },
    "GLASS": {
      "diffuse": "textures/windows/glass_d.png",
      "normal": "textures/windows/glass_n.png",
      "flags": ["MF_TRANSPARENT", "MF_REFRACT"]
    }
  }
}
```

## Notes

1. Texture paths are relative to the game directory (e.g., `id1/`).
2. The engine uses `GLTexture.FromImageFile` to load these textures, so standard image formats supported by the browser (PNG, JPG, etc.) are acceptable. Make sure the dimensions are each a power of two, e.g. 512x512.
3. If a `diffuse` map is not provided in the `.qsmat.json`, the engine will use the original diffuse texture data from the BSP file, allowing you to add only normal or specular maps to existing textures.

## In-game example

See [video showing support of PBR materials](./img/pbr-support.mp4).

![PBR materials](./img/pbr-support.jpg)


