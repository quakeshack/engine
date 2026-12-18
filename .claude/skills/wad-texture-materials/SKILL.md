---
name: wad-texture-materials
description: Use when making a normal, specular or reflection-mask map (or a redone diffuse) for a WAD texture (Doom, Quake or Half-Life WAD) for a .qsmat.json material, or when working through a WAD's textures to give them materials. Covers the engine's normal encoding (red is mirrored against OpenGL), finding the most used textures without one, exporting, reading what the painter baked in, tileable maps from one relief field, offline checks and the qsmat entry.
---

# WAD texture materials

Turns a palette texture from a WAD into a material: a normal map, a specular map (on a reflective material also its
reflection mask) and, only when asked, a redone diffuse. The scripts are in `scripts/` next to this file (`python3`
with numpy, Pillow and scipy; each has `--help`, and `python3 -I` works). Work in the scratchpad and install into the
game's data at the end.

Example used below (hellwave, a game): the WAD is `data/hellwave/doom.wad`, the maps `data/hellwave/maps/*.map`, the
materials `data/hellwave/materials/doom.qsmat.json`, the images `data/hellwave/textures/doom/`. `data/hellwave` is a
git repository of its own.

## What the engine does with the maps

Written against `include/brush-shading.glsl`, `QSMatLoader.ts` and `docs/qsmat-format.md` (December 2026): check them
when the shader has changed since.

- **Normal encoding**: a higher red tilts the normal towards the image's left edge, a higher green towards its top
  (OpenGL's green), blue points out. Red is mirrored against OpenGL and DirectX: a map from another tool needs its red
  inverted (`magick in.png -channel R -negate +channel out.png`), a DirectX one its green too. `check_material.py`
  says which encoding a map has; `material_maps.height_to_normal` writes the engine's.
- **Specular**: its red channel scales the highlights of lights. A material with `reflectivity` above 0 shapes its
  highlights like its reflection instead, and the specular map counts only where no reflection probe is bound: give a
  reflective material the same gray image as `reflectmask` too (by luminance: where and how much it reflects).
- **The reflection is added on top of diffuse times light, untinted.** A shiny material whose diffuse has a painted
  sheen shows the sheen twice: the painted one stays put while the real one moves.
- **Size**: the maps are stretched over the texture's own size, so any power-of-two size works; keep the aspect, 4x
  the WAD size is the default. BSP29/BSP2 maps take the tiling size from the miptex; `width`/`height` matter only
  without a base texture (Quake 2 without `.wal`). Setting them to the WAD size does no harm.
- **The material key is the texture's name**, case-sensitive, in one of the files the map's worldspawn `_qs_mat` lists.

## Checklist

1. **Pick the texture**: the most used ones without a normal map first.
   ```bash
   SCRIPTS=.claude/skills/wad-texture-materials/scripts SCRATCH=<the session's scratchpad>
   python3 -I $SCRIPTS/wad_textures.py list data/hellwave/doom.wad --maps data/hellwave/maps/*.map \
     --qsmat data/hellwave/materials/*.qsmat.json --used --missing
   ```
2. **Export it** at its own size and look at it enlarged (Read the zoom):
   ```bash
   python3 -I $SCRIPTS/wad_textures.py export data/hellwave/doom.wad SHAWN2 --out $SCRATCH/export
   python3 -I $SCRIPTS/analyze_texture.py $SCRATCH/export/shawn2.png --zoom $SCRATCH/export/shawn2_zoom.png
   ```
3. **Read what the painter baked in** (next section) and decide what is relief, what is shine and what is color.
   **Keep the WAD's diffuse by default**: a redone diffuse is an offer, not part of the job (SHAWN2's redo was dropped
   for the original).
4. **Generate** with a recipe, or write one for a new class (below), into the scratchpad.
5. **Check offline**, then Read the preview; tune the recipe's parameters, never pixels by hand:
   ```bash
   python3 -I $SCRIPTS/check_material.py --diffuse $SCRATCH/export/shawn2.png --normal $SCRATCH/maps/shawn2_n.png \
     --specular $SCRATCH/maps/shawn2_s.png --reflectivity 0.5 --roughness 0.2 --out $SCRATCH/check.png
   ```
6. **Install** as `<name>_n.png`, `<name>_s.png` (`<name>_d.png`, `<name>_l.png`) next to the WAD's other images. Back
   up a file you replace that git does not track (a WAD export comes back with `export`). Add the material entry,
   keeping what is there; validate the JSON (`python3 -c 'import json,sys; json.load(open(sys.argv[1]))' FILE`).
7. **Look in the game** only after asking: real-GPU browser runs overheat the developer's notebook, so one short run
   through `browser-ui-verification`, naming the map and where the texture is. Without it, say the maps were checked
   offline only.
8. **Commit** only when asked, from inside the data repository.

## Reading a palette texture

Doom, Quake and Half-Life textures have their lighting painted in. The engine lights and reflects for real now, so
painted light must not become relief, and on shiny materials not stay in the diffuse at full strength either.

| What you see | What it is | What to do |
|---|---|---|
| Bright bands across metal (SHAWN2, SUPPORT2) | a painted reflection | no relief; a redone diffuse keeps a faint echo; the reflection does the rest |
| Light top edge, dark bottom edge on panels (STARTAN3, SLADWALL) | a painted bevel, lit from above | relief from the panel layout (`bevel` of a mask of the panels), never from brightness |
| Speckle, grain, cracks (GRAYBIG, rock) | surface relief | `high_pass(luminance, 2 to 4 texels)` as relief, thin dark lines as grooves |
| Rust, slime, stains (STARTAN3, GRAYBIG) | color | the diffuse has it; a little duller in the specular, no relief |
| Glowing parts (lights, screens) | emission | a luminance map; flat in the normal map |
| `SEAM` in `analyze_texture.py`'s wrap line | a wall texture meant to span the wall once | keep wrapping filters: in the game it repeats, and the step is an edge |

Brightness taken as height raises a painted highlight and sinks a painted shadow, which tilts a whole panel. Build the
panel mask from the layout (the groove lines, color regions, by hand from the zoom if need be), not from a brightness
threshold.

`analyze_texture.py` splits the brightness: `bands across rows` near the total is a painted reflection or gradient
(SHAWN2: 24.1 of 24.5), `wide gradients` is painted lighting to keep out of the relief, `fine detail` is what may go in.

## Making the maps

- **One relief field per texture, every map derived from it**: the normal from its slopes, the specular and a redone
  diffuse modulated by it, so the maps agree.
- **Everything wraps**: `np.roll`, `mode='wrap'`, `periodic_resample`, `wrap_upscale`, `wrap_distance`. A clamping or
  mirroring filter makes a seam.
- **Structure from the source, fine detail made at the target size**: 1D profiles with `periodic_resample`, 2D fields
  and masks with `wrap_upscale` (`order=0` for hard edges), detail from seeded `periodic_noise` (a long sigma along one
  axis makes streaks).
- **The relief lines up with the WAD's diffuse**: an integer scale, the same orientation, features where the source
  has them. That is what lets the material keep the original diffuse.
- **Normalize the relief, then set the strength by the tilt statistics** `check_material.py` prints.
- **Write with `save_png`**: it stores the recipe and its parameters in the PNG (`check_material.py` prints them), so a
  later pass can make it again or retune it.

Starting points (the qsmat values are from hellwave's `doom.qsmat.json`, a game's tuning, not engine defaults):

| Class | Tilt mean / 99th percentile | Specular | qsmat |
|---|---|---|---|
| Polished metal (SHAWN2) | 3 to 6° / up to 15° | 0.8 to 0.9, also `reflectmask` | `reflectivity` 0.5, `roughness` 0.2 |
| Bare metal plates (METAL) | 5 to 10° / up to 30° | 0.4 to 0.6 | `reflectivity` 0.2, `roughness` 0.33 |
| Painted panels (STARTAN3) | 5 to 10° / up to 30° | 0.2 to 0.4 | `reflectivity` 0.02 to 0.03, `roughness` 0.5 to 0.67, `specularFactor` 0.25 to 0.5 |
| Stone, concrete, rock | 8 to 15° / up to 40° | 0.1 to 0.3 | `reflectivity` 0.02 to 0.03, `roughness` 0.5 to 0.67, `specularFactor` 0.25 to 0.5 |

A normal more than 90° from the surface (blue under 128) is broken; `check_material.py` warns about it.

### Recipes

- `scripts/brushed_metal.py`: polished metal brushed along one axis, with painted bands across it. Its relief is the
  source's streak profile plus brushing grooves and a few scratches; the specular is bright with duller grooves and
  smudges. SHAWN2 is `brushed_metal.py shawn2.png OUT` with the defaults (add `--diffuse` for a redone one).

A texture of a new class gets a new recipe next to it: general for the class, the texture's tuning in its command
line, built on `material_maps.py`, saved with `save_png`, the redone diffuse behind `--diffuse`. After refactoring a
recipe, check it still makes its first texture pixel for pixel.

## Pitfalls

- **A normal map from elsewhere** (a texture pack, a generator) is OpenGL or DirectX: check its encoding first.
- **The encoding check needs relief tied to brightness**: with painted bands or bevels it says inconclusive or
  misleads. Then judge by the lit panels: light from the upper left lights the upper-left side of raised parts.
- **`list` matches materials by exact name**; `~` marks a key that differs only in case, which the engine does not
  find.
