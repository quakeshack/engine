"""Tells what a WAD texture is made of, before choosing how to build its maps.

Prints the palette and brightness, how much of the brightness is structure along rows (bands across the image), along
columns (streaks down it), wide painted gradients and fine detail, and whether the edges wrap seamlessly. Writes a
zoomed copy (nearest neighbor) to look at.

Usage: analyze_texture.py TEXTURE.png [--zoom OUT.png] [--zoom-factor 8]
"""
import argparse
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

# The shared module sits next to this script; no __pycache__ in the skill
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from material_maps import LUMINANCE_WEIGHTS  # noqa: E402

SEAM_RATIO = 2.0
TOP_COLORS = 6


def seam_ratio(field: np.ndarray, axis: int) -> float:
    """Mean step across the wrap-around edge, over the mean step between neighbors inside: about 1 tiles cleanly."""
    steps = np.abs(np.diff(field, axis=axis)).mean()
    first = np.take(field, 0, axis=axis)
    last = np.take(field, -1, axis=axis)
    return float(np.abs(first - last).mean() / max(steps, 1e-6))


def describe(path: Path) -> None:
    image = Image.open(path)
    rgba = np.asarray(image.convert('RGBA'), dtype=np.float64)
    rgb = rgba[..., :3]
    luminance = rgb @ LUMINANCE_WEIGHTS
    height, width = luminance.shape
    power_of_two = all(size & (size - 1) == 0 for size in (width, height))
    print(f'{path.name}: {width}x{height}{"" if power_of_two else " (not a power of two)"}, mode {image.mode}')

    colors, counts = np.unique(rgb.reshape(-1, 3).astype(np.uint8), axis=0, return_counts=True)
    order = np.argsort(-counts)[:TOP_COLORS]
    top = ', '.join(f'#{"".join(f"{channel:02x}" for channel in colors[index])} {counts[index] / counts.sum():.0%}' for index in order)
    print(f'colors: {len(colors)} ({top})')

    transparent = (rgba[..., 3] < 128).mean()

    if transparent > 0:
        print(f'transparent: {transparent:.0%} of the texels')

    saturation = (rgb.max(axis=2) - rgb.min(axis=2)).mean()
    print(f'brightness: mean {luminance.mean():.0f}, {luminance.min():.0f}..{luminance.max():.0f}; '
          f'mean saturation {saturation:.0f} (under ~10 reads as gray)')

    rows = luminance.mean(axis=1)
    columns = luminance.mean(axis=0)
    residual = luminance - rows[:, None] - columns[None, :] + luminance.mean()
    wide = gaussian_filter(luminance, max(width, height) / 16.0, mode='wrap')
    total = luminance.std()
    print(f'structure (std of brightness {total:.1f}): bands across rows {rows.std():.1f}, '
          f'streaks down columns {columns.std():.1f}, the rest {residual.std():.1f}; '
          f'wide gradients {wide.std():.1f}, fine detail {(luminance - wide).std():.1f}')

    horizontal = seam_ratio(luminance, 1)
    vertical = seam_ratio(luminance, 0)
    verdict = lambda ratio: 'wraps' if ratio < SEAM_RATIO else 'SEAM'
    print(f'wrap: left/right {horizontal:.1f} ({verdict(horizontal)}), top/bottom {vertical:.1f} ({verdict(vertical)})')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('texture', type=Path)
    parser.add_argument('--zoom', type=Path, help='write a nearest-neighbor enlargement here')
    parser.add_argument('--zoom-factor', type=int, default=8)
    arguments = parser.parse_args()
    describe(arguments.texture)

    if arguments.zoom:
        image = Image.open(arguments.texture)
        size = (image.width * arguments.zoom_factor, image.height * arguments.zoom_factor)
        image.resize(size, Image.NEAREST).save(arguments.zoom)
        print(f'zoomed view: {arguments.zoom}')


if __name__ == '__main__':
    main()
