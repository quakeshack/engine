"""Recipe: polished, brushed metal (normal, specular, optionally a redone diffuse) from a WAD texture.

For textures that are streaks along one axis plus painted bands across it (Doom's SHAWN2, for example). All maps come
from one height field: the source's streak profile (its column means, for vertical brushing) upsampled, plus fine
brushing grooves and a few scratches. The source's bands across the brushing are a painted-in reflection: the redone
diffuse keeps only a faint echo of them, since the engine's reflection probes now reflect for real.

The specular map doubles as the reflection mask (bright, duller in grooves, scratches and soft smudges).

Usage: brushed_metal.py SOURCE.png OUTPUT_DIRECTORY [--name shawn2] [--diffuse] [--direction vertical] ...
Writes NAME_n.png and NAME_s.png (and NAME_d.png with --diffuse) at --scale times the source's size.
"""
import argparse
import sys
from pathlib import Path

import numpy as np
from scipy.ndimage import gaussian_filter1d

# The shared module sits next to this script; no __pycache__ in the skill
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from material_maps import height_to_normal, load_luminance, normalize, periodic_noise, periodic_resample, save_png  # noqa: E402

RECIPE = 'brushed_metal'
STREAK_WEIGHT = 1.0 / 6.0
GROOVE_WEIGHT = 0.55
FINE_GROOVE_WEIGHT = 0.25
SCRATCH_DEPTH = 1.6
DIFFUSE_STREAKS = 7.0
DIFFUSE_SMUDGE_DARKENING = 2.5
SPECULAR_STREAKS = 0.035
SPECULAR_SMUDGE_DULLING = 0.03
SPECULAR_SCRATCH_DULLING = 0.12


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('source', type=Path, help='the WAD texture, exported at its own size')
    parser.add_argument('output', type=Path, help='directory for the maps')
    parser.add_argument('--name', help='base name of the maps (default: the source file name, lowercase)')
    parser.add_argument('--direction', choices=['vertical', 'horizontal'], default='vertical',
                        help='direction of the brushing streaks in the image')
    parser.add_argument('--diffuse', action='store_true', help='also write a redone diffuse (NAME_d.png)')
    parser.add_argument('--scale', type=int, default=4, help='output size as a multiple of the source size')
    parser.add_argument('--seed', type=int, default=2)
    parser.add_argument('--band-keep', type=float, default=0.2,
                        help='share of the painted bands across the brushing the redone diffuse keeps')
    parser.add_argument('--diffuse-mean', type=float, default=78.0, help='mean gray of the redone diffuse, 0 to 255')
    parser.add_argument('--tint', type=float, nargs=3, default=[-2.0, 0.0, 3.0], metavar=('R', 'G', 'B'),
                        help='added to the redone diffuse per channel (slightly cool steel by default)')
    parser.add_argument('--normal-strength', type=float, default=0.75,
                        help='slope per source texel of the unit-deviation height field')
    parser.add_argument('--specular-base', type=float, default=0.86, help='specular and reflection mask level, 0 to 1')
    parser.add_argument('--scratches', type=int, default=6, help='number of deeper scratches along the brushing')
    return parser.parse_args()


def build(source: np.ndarray, arguments: argparse.Namespace) -> dict:
    """The scalar fields of the material, in a space where the brushing runs down the image (columns)."""
    random = np.random.default_rng(arguments.seed)
    source_height, source_width = source.shape
    height, width = source_height * arguments.scale, source_width * arguments.scale
    rows = source.mean(axis=1)
    columns = source.mean(axis=0)
    band_profile = periodic_resample(rows - rows.mean(), height)
    streak_profile = periodic_resample(columns - columns.mean(), width)

    # Brushing: long grooves (blurred far along the brushing, barely across it) whose depth drifts along their length
    grooves = periodic_noise(random, (height, width), 40.0, 0.7)
    groove_drift = 0.6 + 0.4 * periodic_noise(random, (height, width), 90.0, 6.0)
    fine_grooves = periodic_noise(random, (height, width), 12.0, 0.5)
    scratch_columns = np.zeros(width)
    scratch_columns[random.choice(width, arguments.scratches, replace=False)] = 1.0
    scratch_fade = np.clip(0.6 + 0.4 * periodic_noise(random, (height, width), 60.0, 0.0), 0.0, None)
    scratches = gaussian_filter1d(scratch_columns, 0.8, mode='wrap')[None, :] * scratch_fade

    relief = (STREAK_WEIGHT * streak_profile[None, :] + GROOVE_WEIGHT * grooves * groove_drift
              + FINE_GROOVE_WEIGHT * fine_grooves - SCRATCH_DEPTH * scratches)
    relief = normalize(relief)

    # Soft smudges along the brushing: polished metal reflects unevenly where it was handled
    smudges = np.clip(periodic_noise(random, (height, width), 48.0, 12.0), 0.0, None)

    diffuse = (arguments.diffuse_mean + DIFFUSE_STREAKS * relief + arguments.band_keep * band_profile[:, None]
               - DIFFUSE_SMUDGE_DARKENING * smudges)
    specular = (arguments.specular_base + SPECULAR_STREAKS * relief - SPECULAR_SMUDGE_DULLING * smudges
                - SPECULAR_SCRATCH_DULLING * scratches)
    return {'relief': relief, 'diffuse': diffuse, 'specular': specular}


def main() -> None:
    arguments = parse_arguments()
    name = arguments.name or arguments.source.stem.lower()
    source = load_luminance(arguments.source)
    horizontal = arguments.direction == 'horizontal'
    fields = build(source.T if horizontal else source, arguments)

    if horizontal:
        fields = {key: field.T for key, field in fields.items()}

    parameters = {key: value for key, value in vars(arguments).items() if key not in ('source', 'output', 'name')}
    parameters['source'] = arguments.source.name
    arguments.output.mkdir(parents=True, exist_ok=True)
    normal = height_to_normal(fields['relief'], arguments.normal_strength / arguments.scale)
    save_png(arguments.output / f'{name}_n.png', normal, RECIPE, parameters)
    save_png(arguments.output / f'{name}_s.png', np.clip(fields['specular'], 0.0, 1.0) * 255.0, RECIPE, parameters)
    written = [f'{name}_n.png', f'{name}_s.png']

    if arguments.diffuse:
        diffuse = fields['diffuse'][..., None] + np.array(arguments.tint)
        save_png(arguments.output / f'{name}_d.png', diffuse, RECIPE, parameters)
        written.append(f'{name}_d.png')

    print(f'wrote {", ".join(written)} to {arguments.output}')


if __name__ == '__main__':
    main()
