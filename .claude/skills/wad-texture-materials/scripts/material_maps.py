"""Building blocks for QuakeShack material maps (diffuse, normal, specular) made from a WAD texture.

Every map tiles: filters wrap around the edges (np.roll, mode='wrap', Fourier resampling), never clamp or reflect.

Normal maps use the brush shader's encoding (source/engine/client/shaders/include/brush-shading.glsl, where it
negates red and green before the TBN): red high tilts the normal towards image left (-u), green high towards the
image top (-v), blue points out of the surface. Green is OpenGL's; red is mirrored against both OpenGL and DirectX.
"""
import json
from pathlib import Path

import numpy as np
from PIL import Image, PngImagePlugin
from scipy.ndimage import distance_transform_edt, gaussian_filter, zoom

LUMINANCE_WEIGHTS = np.array([0.299, 0.587, 0.114])
PROVENANCE_KEY = 'qs:recipe'


def load_rgb(path: Path) -> np.ndarray:
    """The image as float RGB, 0 to 255."""
    return np.asarray(Image.open(path).convert('RGB'), dtype=np.float64)


def load_luminance(path: Path) -> np.ndarray:
    """The image's luminance, 0 to 255."""
    return load_rgb(path) @ LUMINANCE_WEIGHTS


def periodic_resample(profile: np.ndarray, size: int) -> np.ndarray:
    """Resamples a periodic 1D profile to size samples through its Fourier series: smooth, and it tiles exactly."""
    spectrum = np.fft.rfft(profile)
    padded = np.zeros(size // 2 + 1, dtype=complex)
    count = min(spectrum.size, padded.size)
    padded[:count] = spectrum[:count]
    return np.fft.irfft(padded, size) * (size / profile.size)


def wrap_upscale(image: np.ndarray, scale: int, order: int = 3) -> np.ndarray:
    """Upscales a 2D field by an integer factor with spline interpolation that wraps around the edges.

    order 3 for smooth gradients, 0 for hard-edged pixel art (masks, panel layouts). Fourier resampling would ring
    around the hard edges palette art is full of, so 2D fields use this instead.
    """
    return zoom(image, scale, order=order, mode='grid-wrap', grid_mode=True)


def periodic_noise(random: np.random.Generator, shape: tuple, sigma_y: float, sigma_x: float) -> np.ndarray:
    """Tileable gaussian noise with unit standard deviation, blurred by sigma_y along rows and sigma_x along columns.

    A long sigma along one axis makes streaks (brushing, grain); equal sigmas make blotches (smudges, stains).
    """
    noise = gaussian_filter(random.standard_normal(shape), (sigma_y, sigma_x), mode='wrap')
    return noise / noise.std()


def high_pass(field: np.ndarray, sigma: float) -> np.ndarray:
    """The field minus its wrap-around gaussian blur: keeps detail, drops painted gradients wider than sigma."""
    return field - gaussian_filter(field, sigma, mode='wrap')


def wrap_distance(mask: np.ndarray) -> np.ndarray:
    """Per texel of the mask, the distance in texels to the nearest texel outside it, across the wrap-around edges."""
    height, width = mask.shape
    tiled = distance_transform_edt(np.tile(mask, (3, 3)))
    return tiled[height:2 * height, width:2 * width]


def bevel(mask: np.ndarray, width: float, rounded: bool = False) -> np.ndarray:
    """Relief of raised regions (the mask): 0 outside, rising over width texels from their edge to 1.

    rounded gives a quarter-circle profile (pillowed panels) instead of a straight chamfer. For painted panels, build
    the mask from the panel layout (grooves, color regions), never from brightness: brightness-as-height raises the
    painted highlight and sinks the painted shadow, which tilts the whole panel.
    """
    ramp = np.clip(wrap_distance(mask) / width, 0.0, 1.0)

    if rounded:
        return np.sqrt(1.0 - (1.0 - ramp) ** 2)

    return ramp


def normalize(field: np.ndarray) -> np.ndarray:
    """Zero mean, unit standard deviation (a constant field stays zero)."""
    centered = field - field.mean()
    deviation = centered.std()
    return centered / deviation if deviation > 0 else centered


def height_to_normal(height: np.ndarray, strength: float) -> np.ndarray:
    """Encodes the normal map of a height field (image x right, y down, height out of the surface) for the engine.

    strength scales the slope per output pixel; tune it by the tilt statistics `check_material.py` prints.
    Returns float RGB, 0 to 255.
    """
    slope_x = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * 0.5 * strength
    slope_y = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * 0.5 * strength
    length = np.sqrt(slope_x * slope_x + slope_y * slope_y + 1.0)
    # The surface normal is (-dh/dx, -dh/dy, 1) in (right, down, out). The shader reads red as minus right and green
    # as minus down, so red follows +dh/dx and green +dh/dy.
    red = 0.5 + 0.5 * slope_x / length
    green = 0.5 + 0.5 * slope_y / length
    blue = 0.5 + 0.5 / length
    return np.stack([red, green, blue], axis=-1) * 255.0


def decode_normal(normal_rgb: np.ndarray) -> np.ndarray:
    """The unit normals of an engine-encoded normal map, in (right, down, out) image space, as the shader sees them."""
    texel = normal_rgb / 255.0
    normal = np.stack([-(2.0 * texel[..., 0] - 1.0), -(2.0 * texel[..., 1] - 1.0), 2.0 * texel[..., 2] - 1.0], -1)
    return normal / np.linalg.norm(normal, axis=-1, keepdims=True)


def tilt_degrees(normal_rgb: np.ndarray) -> np.ndarray:
    """Per texel, how far the normal leans away from the flat surface."""
    return np.degrees(np.arccos(np.clip(decode_normal(normal_rgb)[..., 2], -1.0, 1.0)))


def save_png(path: Path, array: np.ndarray, recipe: str, parameters: dict) -> None:
    """Writes an 8-bit PNG (RGB from height x width x 3, gray from height x width) that records the recipe and its
    parameters in a text chunk.

    The chunk lets a later pass regenerate or retune the map: `check_material.py` prints it.
    """
    pixels = np.clip(np.round(array), 0, 255).astype(np.uint8)
    info = PngImagePlugin.PngInfo()
    info.add_text(PROVENANCE_KEY, f'{recipe} {json.dumps(parameters, sort_keys=True)}')
    Image.fromarray(pixels).save(path, pnginfo=info, optimize=True)


def read_provenance(path: Path) -> str | None:
    """The recipe a map was made with, as `save_png` recorded it, or None."""
    return Image.open(path).text.get(PROVENANCE_KEY)
