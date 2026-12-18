"""Lists and exports the textures of a WAD2 (Quake) or WAD3 (Half-Life, and Doom textures converted to it).

list:   every texture with its size, how many brush faces of the given .map files use it, and which maps its material
        in the given .qsmat.json files has (d diffuse, n normal, s specular, r reflectmask, l luminance), the most
        used first. A texture's material key is its name, matched exactly ('~' marks a key that differs in case).
export: writes NAME.png (lowercase) at the texture's own size; RGBA for '{' textures, whose index 255 is transparent.

WAD3 textures carry their own palette; a WAD2 needs --palette, a palette.lmp or a .pak holding gfx/palette.lmp.

Usage:
  wad_textures.py list doom.wad --maps maps/*.map --qsmat materials/doom.qsmat.json [--used] [--missing]
  wad_textures.py export doom.wad SHAWN2 STARTAN3 --out /tmp/textures
  wad_textures.py export quake.wad --all --out /tmp/textures --palette id1/pak0.pak
"""
import argparse
import json
import re
import struct
import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

MIPTEX_TYPES = {b'WAD2': 0x44, b'WAD3': 0x43}
LUMP_ENTRY = struct.Struct('<3i2b2x16s')
MIPTEX_HEADER = struct.Struct('<16s2I4I')
PACK_ENTRY = struct.Struct('<56s2i')
MAP_FACE = re.compile(r'^\s*\([^)]*\)\s*\([^)]*\)\s*\([^)]*\)\s*(\S+)')
MATERIAL_LETTERS = {'diffuse': 'd', 'normal': 'n', 'specular': 's', 'reflectmask': 'r', 'luminance': 'l'}
TRANSPARENT_INDEX = 255


@dataclass
class Texture:
    name: str
    width: int
    height: int
    indices: np.ndarray
    palette: np.ndarray | None


def read_cstring(raw: bytes) -> str:
    return raw.split(b'\0', 1)[0].decode('latin-1')


def read_wad(path: Path) -> list[Texture]:
    data = path.read_bytes()
    magic = data[:4]

    if magic not in MIPTEX_TYPES:
        sys.exit(f'{path}: not a WAD2 or WAD3 file')

    count, directory = struct.unpack_from('<2i', data, 4)
    textures = []

    for index in range(count):
        offset, _disk_size, _size, lump_type, compression, raw_name = LUMP_ENTRY.unpack_from(data, directory + index * LUMP_ENTRY.size)

        if lump_type != MIPTEX_TYPES[magic] or compression != 0:
            continue

        _raw, width, height, *mip_offsets = MIPTEX_HEADER.unpack_from(data, offset)
        start = offset + mip_offsets[0]
        indices = np.frombuffer(data, np.uint8, width * height, start).reshape(height, width)
        palette = None

        if magic == b'WAD3':
            palette_offset = offset + mip_offsets[3] + (width // 8) * (height // 8)
            colors = struct.unpack_from('<H', data, palette_offset)[0]
            palette = np.frombuffer(data, np.uint8, colors * 3, palette_offset + 2).reshape(colors, 3)

        textures.append(Texture(read_cstring(raw_name), width, height, indices, palette))

    return textures


def read_palette(path: Path) -> np.ndarray:
    data = path.read_bytes()

    if data[:4] == b'PACK':
        directory, length = struct.unpack_from('<2i', data, 4)

        for index in range(length // PACK_ENTRY.size):
            raw_name, offset, size = PACK_ENTRY.unpack_from(data, directory + index * PACK_ENTRY.size)

            if read_cstring(raw_name).lower() == 'gfx/palette.lmp':
                return np.frombuffer(data, np.uint8, size, offset).reshape(-1, 3)

        sys.exit(f'{path}: no gfx/palette.lmp in this pak')

    return np.frombuffer(data, np.uint8, 768).reshape(256, 3)


def count_faces(map_paths: list[Path]) -> dict[str, int]:
    """Brush faces per texture (upper case), across the maps; autosaves are skipped."""
    counts: dict[str, int] = {}

    for map_path in map_paths:
        if '.autosave.' in map_path.name or 'autosave' in map_path.parent.name:
            continue

        for line in map_path.read_text(errors='replace').splitlines():
            match = MAP_FACE.match(line)

            if match:
                name = match.group(1).rsplit('/', 1)[-1].upper()
                counts[name] = counts.get(name, 0) + 1

    return counts


def read_materials(qsmat_paths: list[Path]) -> dict[str, dict]:
    materials: dict[str, dict] = {}

    for qsmat_path in qsmat_paths:
        materials.update(json.loads(qsmat_path.read_text())['materials'])

    return materials


def describe_material(name: str, materials: dict[str, dict], folded: dict[str, str]) -> str:
    key = name if name in materials else folded.get(name.upper())

    if key is None:
        return ''

    letters = ''.join(letter for field, letter in MATERIAL_LETTERS.items() if field in materials[key])
    return f'{letters or "-"}{"" if key == name else " ~" + key}'


def command_list(arguments: argparse.Namespace) -> None:
    textures = read_wad(arguments.wad)
    counts = count_faces(arguments.maps)
    materials = read_materials(arguments.qsmat)
    folded = {key.upper(): key for key in materials}
    rows = []

    for texture in textures:
        faces = counts.get(texture.name.upper(), 0)
        material = describe_material(texture.name, materials, folded)

        if arguments.used and faces == 0:
            continue

        if arguments.missing and 'n' in material.split(' ')[0]:
            continue

        rows.append((faces, texture.name, f'{texture.width}x{texture.height}', material))

    rows.sort(key=lambda row: (-row[0], row[1]))
    print(f'{"FACES":>6}  {"NAME":<16} {"SIZE":<9} MATERIAL')

    for faces, name, size, material in rows:
        print(f'{faces:>6}  {name:<16} {size:<9} {material}')

    print(f'{len(rows)} of {len(textures)} textures')


def command_export(arguments: argparse.Namespace) -> None:
    textures = read_wad(arguments.wad)
    shared_palette = read_palette(arguments.palette) if arguments.palette else None
    wanted = {name.upper() for name in arguments.names}
    arguments.out.mkdir(parents=True, exist_ok=True)
    exported = set()

    for texture in textures:
        if not arguments.all and texture.name.upper() not in wanted:
            continue

        palette = texture.palette if texture.palette is not None else shared_palette

        if palette is None:
            sys.exit(f'{texture.name}: a WAD2 texture needs --palette')

        rgb = palette[texture.indices]

        if texture.name.startswith('{'):
            alpha = np.where(texture.indices == TRANSPARENT_INDEX, 0, 255).astype(np.uint8)
            image = Image.fromarray(np.dstack([rgb, alpha]))
        else:
            image = Image.fromarray(rgb)

        path = arguments.out / f'{texture.name.lower()}.png'
        image.save(path)
        exported.add(texture.name.upper())
        print(f'{path} {texture.width}x{texture.height}')

    for missing in sorted(wanted - exported):
        print(f'{missing}: not in {arguments.wad}', file=sys.stderr)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    list_parser = commands.add_parser('list', help='textures by use, with their materials')
    list_parser.add_argument('wad', type=Path)
    list_parser.add_argument('--maps', type=Path, nargs='*', default=[], help='.map files to count faces in')
    list_parser.add_argument('--qsmat', type=Path, nargs='*', default=[], help='.qsmat.json files to look up')
    list_parser.add_argument('--used', action='store_true', help='only textures the maps use')
    list_parser.add_argument('--missing', action='store_true', help='only textures without a normal map')
    list_parser.set_defaults(handler=command_list)
    export_parser = commands.add_parser('export', help='write textures as PNG')
    export_parser.add_argument('wad', type=Path)
    export_parser.add_argument('names', nargs='*', help='texture names (case ignored)')
    export_parser.add_argument('--all', action='store_true', help='every texture of the WAD')
    export_parser.add_argument('--out', type=Path, required=True)
    export_parser.add_argument('--palette', type=Path, help='palette.lmp or a .pak with gfx/palette.lmp (WAD2)')
    export_parser.set_defaults(handler=command_export)
    arguments = parser.parse_args()
    arguments.handler(arguments)


if __name__ == '__main__':
    main()
