"""Checks a material's maps offline and renders a preview to look at before anything goes in the game.

Prints sizes, the normal map's encoding (judged against the diffuse's brightness), its tilt statistics, how the maps
wrap, the specular level and the recipe each map was made with. Writes a strip of 2x2-tiled panels (seams show at the
panel's middle): [original,] diffuse, normal, specular, and the material lit from the upper left and from the right
with the shader's normal decoding, a GGX highlight and a crude room reflection.

Usage: check_material.py --diffuse D.png --normal N.png [--specular S.png] [--original WAD.png]
                         [--reflectivity 0.5] [--roughness 0.2] --out preview.png
--diffuse is the WAD export when the material keeps the WAD's diffuse.
"""
import argparse
import sys
from pathlib import Path

import numpy as np
from PIL import Image

# The shared module sits next to this script; no __pycache__ in the skill
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from material_maps import LUMINANCE_WEIGHTS, decode_normal, load_rgb, read_provenance, tilt_degrees, wrap_upscale  # noqa: E402

CONVENTION_THRESHOLD = 0.3
SEAM_RATIO = 2.0
GAP = 8


def fit(image: np.ndarray, height: int, width: int) -> np.ndarray:
    """Nearest-neighbor upscale to the given size (the WAD texture next to 4x maps)."""
    scale = height // image.shape[0]

    if scale <= 1:
        return image

    if image.ndim == 2:
        return wrap_upscale(image, scale, order=0)

    return np.stack([wrap_upscale(image[..., channel], scale, order=0) for channel in range(image.shape[2])], -1)


def correlation(first: np.ndarray, second: np.ndarray) -> float:
    return float(np.corrcoef(first.ravel(), second.ravel())[0, 1])


def report_convention(normal: np.ndarray, brightness: np.ndarray) -> None:
    """Red and green of the engine's encoding rise with +dh/dx and +dh/dy (x right, y down)."""
    slope_x = np.roll(brightness, -1, 1) - np.roll(brightness, 1, 1)
    slope_y = np.roll(brightness, -1, 0) - np.roll(brightness, 1, 0)
    red = correlation(normal[..., 0], slope_x)
    green = correlation(normal[..., 1], slope_y)
    print(f'encoding: red vs brightness slope right {red:+.2f}, green vs brightness slope down {green:+.2f}')

    if min(abs(red), abs(green)) < CONVENTION_THRESHOLD:
        print('  inconclusive (relief not tied to brightness on one axis): judge by the lit panels')
    elif red > 0 and green > 0:
        print('  engine encoding, bright parts raised')
    elif red < 0 < green:
        print('  OpenGL encoding: invert red (magick IN -channel R -negate +channel OUT)')
    elif green < 0 < red:
        print('  green is flipped: invert green')
    else:
        print('  DirectX encoding (invert red and green), or engine encoding with dark parts raised: check the lit panels')


def report_seams(name: str, field: np.ndarray) -> None:
    flat = field if field.ndim == 2 else field.mean(axis=2)
    ratios = []

    for axis in (1, 0):
        steps = np.abs(np.diff(flat, axis=axis)).mean()
        edge = np.abs(np.take(flat, 0, axis=axis) - np.take(flat, -1, axis=axis)).mean()
        ratios.append(edge / max(steps, 1e-6))

    status = 'SEAM' if max(ratios) > SEAM_RATIO else 'wraps'
    print(f'{name}: wrap left/right {ratios[0]:.1f}, top/bottom {ratios[1]:.1f} ({status})')


def lit(diffuse: np.ndarray, normal: np.ndarray, specular: np.ndarray, light: np.ndarray, arguments: argparse.Namespace) -> np.ndarray:
    """A rough stand-in for the brush shader: lightmap-like diffuse, GGX highlight, a room mirrored in the normal."""
    normals = decode_normal(normal)
    light = light / np.linalg.norm(light)
    view = np.array([0.0, 0.0, 1.0])
    halfway = (light + view) / np.linalg.norm(light + view)
    n_dot_l = np.clip(normals @ light, 0.0, None)
    n_dot_h = np.clip(normals @ halfway, 0.0, None)
    alpha_squared = max(arguments.roughness, 0.05) ** 4
    ggx = alpha_squared / (np.pi * (n_dot_h ** 2 * (alpha_squared - 1.0) + 1.0) ** 2)
    # A bright ceiling and a dark floor, seen in the reflection as the normal leans up or down
    room = 0.35 - 0.3 * np.clip(normals[..., 1] * 6.0, -1.0, 1.0)
    reflection = arguments.reflectivity * specular * room
    highlight = 0.08 * specular * ggx * n_dot_l
    return diffuse / 255.0 * (0.35 + 0.8 * n_dot_l)[..., None] + (reflection + highlight)[..., None]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--diffuse', type=Path, required=True)
    parser.add_argument('--normal', type=Path, required=True)
    parser.add_argument('--specular', type=Path)
    parser.add_argument('--original', type=Path, help='the WAD texture, shown first when the diffuse is redone')
    parser.add_argument('--reflectivity', type=float, default=0.0, help='the material\'s reflectivity, for the preview')
    parser.add_argument('--roughness', type=float, default=0.577, help='the material\'s roughness, for the preview')
    parser.add_argument('--out', type=Path, required=True)
    arguments = parser.parse_args()

    normal = load_rgb(arguments.normal)
    height, width = normal.shape[:2]
    diffuse = load_rgb(arguments.diffuse)

    if diffuse.shape[0] * width != diffuse.shape[1] * height:
        print(f'WARNING: diffuse {diffuse.shape[1]}x{diffuse.shape[0]} and normal {width}x{height} differ in aspect')

    for path in [arguments.diffuse, arguments.normal, arguments.specular]:
        if path is None:
            continue

        size = Image.open(path).size
        power_of_two = all(side & (side - 1) == 0 for side in size)
        print(f'{path.name}: {size[0]}x{size[1]}{"" if power_of_two else " NOT A POWER OF TWO"}; recipe: {read_provenance(path)}')

    specular = load_rgb(arguments.specular)[..., 0] / 255.0 if arguments.specular else np.ones((height, width))

    # At their own sizes: a nearest-neighbor upscale makes most inner steps zero and every edge look like a seam
    for name, field in [('diffuse', diffuse), ('normal', normal), ('specular', specular)]:
        report_seams(name, field)

    diffuse = fit(diffuse, height, width)
    specular = fit(specular, height, width)
    report_convention(normal, diffuse @ LUMINANCE_WEIGHTS)
    tilt = tilt_degrees(normal)
    print(f'tilt: mean {tilt.mean():.1f} deg, 99th percentile {np.percentile(tilt, 99):.1f} deg, max {tilt.max():.1f} deg')
    inward = (normal[..., 2] < 128.0).mean()

    if inward > 0:
        print(f'WARNING: {inward:.2%} of the normals point into the surface (blue under 128)')

    print(f'diffuse mean {diffuse.mean():.0f}; specular mean {specular.mean():.2f}, {specular.min():.2f}..{specular.max():.2f}')

    tile = lambda image: np.tile(image, (2, 2, 1) if image.ndim == 3 else (2, 2))
    tiled_diffuse, tiled_normal, tiled_specular = tile(diffuse), tile(normal), tile(specular)
    panels = []

    if arguments.original:
        panels.append(tile(fit(load_rgb(arguments.original), height, width)) / 255.0)

    panels += [
        tiled_diffuse / 255.0,
        tiled_normal / 255.0,
        np.repeat(tiled_specular[..., None], 3, -1),
        lit(tiled_diffuse, tiled_normal, tiled_specular, np.array([-0.6, -0.35, 0.72]), arguments),
        lit(tiled_diffuse, tiled_normal, tiled_specular, np.array([0.8, 0.0, 0.6]), arguments),
    ]
    gap = np.full((height * 2, GAP, 3), 0.12)
    strip = np.concatenate([part for panel in panels for part in (panel, gap)][:-1], axis=1)
    Image.fromarray((np.clip(strip, 0.0, 1.0) * 255.0).round().astype(np.uint8)).save(arguments.out)
    print(f'preview: {arguments.out}')


if __name__ == '__main__':
    main()
