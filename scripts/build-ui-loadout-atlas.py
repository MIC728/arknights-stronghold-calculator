#!/usr/bin/env python3
"""Build the local UI atlas for operator modules and skills from the PC client.

The PC client stores the icons in UnityFS bundles whose LZHAM blocks use the
custom flag-4 stream that ``ark_bundle`` already decodes.  UnityPy does not
decode that stream on its own, so this script patches its LZHAM entry to the
same decoder used by the combat tooling.

Outputs (all local assets, matching the existing ``ui-art`` policy):
  ui-v2/public/ui-art/modules.webp
  ui-v2/public/ui-art/skills.webp
  ui-v2/src/art/loadout-tiles.json

Usage:
  python -X utf8 scripts/build-ui-loadout-atlas.py \
    --client-root "D:/Program Files/Hypergryph Launcher/games/Arknights Game"
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "_scratch" / "ark-il2cpp" / "unitypy"))

import ark_bundle  # noqa: E402
from UnityPy.helpers import CompressionHelper  # noqa: E402
from UnityPy.enums import CompressionFlags  # noqa: E402

CompressionHelper.DECOMPRESSION_MAP[CompressionFlags.LZHAM] = (
    lambda data, size: ark_bundle._decode_flag_four(data)
)

import UnityPy  # noqa: E402

KITS = ROOT / "src" / "data" / "json" / "operator-kits.json"
OUT_ART = ROOT / "ui-v2" / "public" / "ui-art"
OUT_JSON = ROOT / "ui-v2" / "src" / "art" / "loadout-tiles.json"
CELL = 64
MODULE_COLUMNS = 12
SKILL_COLUMNS = 16
SKILL_FALLBACK = "skcom_powerstrike[2]"


def collect_ids():
    kits = json.loads(KITS.read_text(encoding="utf-8"))
    modules: set[str] = set()
    skills: set[str] = set()
    module_types: dict[str, str] = {}
    for kit in kits["operators"].values():
        if kit.get("defaultModule"):
            modules.add(kit["defaultModule"])
        for module_id, module in (kit.get("modules") or {}).items():
            modules.add(module_id)
            if module.get("type"):
                module_types[module_id] = str(module["type"])
        for group in kit.get("skills") or []:
            for skill in group:
                skill_id = skill.get("skillId")
                if skill_id:
                    skills.add(skill_id)
    return modules, skills, module_types


def read_textures(bundle: Path, wanted: set[str]) -> dict[str, Image.Image]:
    """Return resized RGBA images keyed by Texture2D name."""
    env = UnityPy.load(str(bundle))
    images: dict[str, Image.Image] = {}
    for obj in env.objects:
        if obj.type.name != "Texture2D":
            continue
        try:
            texture = obj.read()
            name = getattr(texture, "m_Name", "")
            if name not in wanted:
                continue
            image = texture.image
            if image is None:
                continue
            images[name] = image.convert("RGBA").resize((CELL, CELL), Image.Resampling.LANCZOS)
        except Exception:
            continue
    return images


def read_sprites(bundle: Path, wanted: set[str]) -> dict[str, Image.Image]:
    """Read type symbols, preferring the cropped Sprite over its Texture2D."""
    env = UnityPy.load(str(bundle))
    images: dict[str, Image.Image] = {}
    for kind in ("Sprite", "Texture2D"):
        for obj in env.objects:
            if obj.type.name != kind:
                continue
            try:
                texture = obj.read()
                name = getattr(texture, "m_Name", "").lower()
                if name not in wanted or name in images:
                    continue
                image = texture.image
                if image is None:
                    continue
                image = image.convert("RGBA")
                bounds = image.getbbox()
                if bounds:
                    image = image.crop(bounds)
                # Fill the tile: the client's type sprites have large transparent
                # margins, which made the symbol look tiny and off-centre.
                image.thumbnail((58, 58), Image.Resampling.LANCZOS)
                cell = Image.new("RGBA", (CELL, CELL), (0, 0, 0, 0))
                cell.alpha_composite(image, ((CELL - image.width) // 2, (CELL - image.height) // 2))
                images[name] = cell
            except Exception:
                continue
    return images


def build_atlas(images: dict[str, Image.Image], columns: int) -> tuple[Image.Image, list[str]]:
    names = sorted(images)
    rows = max(1, math.ceil(len(names) / columns))
    atlas = Image.new("RGBA", (columns * CELL, rows * CELL), (0, 0, 0, 0))
    for index, name in enumerate(names):
        x = (index % columns) * CELL
        y = (index // columns) * CELL
        atlas.alpha_composite(images[name], (x, y))
    return atlas, names


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--client-root", type=Path, required=True,
                        help="Arknights PC client root (contains Arknights_Data)")
    parser.add_argument("--uniequip-table", type=Path,
                        help="optional uniequip_table.json for module type icons / colors")
    args = parser.parse_args()
    client = args.client_root.resolve(strict=True)
    spritepack = client / "Arknights_Data" / "StreamingAssets" / "AB" / "Windows" / "spritepack"
    if not spritepack.is_dir():
        raise SystemExit(f"missing spritepack directory: {spritepack}")

    modules, skills, module_types = collect_ids()
    module_textures: dict[str, Image.Image] = {}
    skill_textures: dict[str, Image.Image] = {}

    # Module *type* symbols (the square shown in the in-game loadout card) live
    # in the type hubs; the big/small image hubs contain the full module art and
    # are not what the card uses.
    module_table: dict[str, dict] = {}
    if args.uniequip_table:
        table = json.loads(args.uniequip_table.read_text(encoding="utf-8"))
        equip = table.get("equipDict") or {}
        if isinstance(equip, list):
            module_table = {entry["key"]: entry["value"] for entry in equip if entry.get("key")}
        else:
            module_table = equip
    module_meta: dict[str, dict] = {}
    type_icon_names: set[str] = set()
    type_colors = {"x": "blue", "y": "yellow", "a": "purple", "d": "red"}
    for module_id in sorted(modules):
        entry = module_table.get(module_id) or {}
        module_type = str(entry.get("typeName2") or module_types.get(module_id) or "").upper()
        icon = str(entry.get("typeIcon") or "").lower()
        if not icon and module_type.lower() in type_colors:
            icon = module_type.lower()
        if icon:
            type_icon_names.add(icon)
        module_meta[module_id] = {
            "icon": icon,
            "color": str(entry.get("equipShiningColor") or type_colors.get(module_type.lower(), "grey")),
            "type": module_type,
        }
    type_icon_names.update({"x", "y", "a", "b", "d"})

    type_textures: dict[str, Image.Image] = {}
    for pattern in ("ui_equip_type_hub_h2_0*.ab", "ui_equip_type_direction_hub_h2_0*.ab",
                    "ui_equip_extra_type_hub_h2_0*.ab"):
        for bundle in sorted(spritepack.glob(pattern)):
            found = read_sprites(bundle, type_icon_names)
            for name, image in found.items():
                type_textures.setdefault(name, image)
            print(f"type   {bundle.name}: {len(type_textures)}/{len(type_icon_names)}", flush=True)

    # Module art is kept for future hover/preview use but is not used by the
    # card picker (the card shows the type symbol, not the full illustration).
    for bundle in sorted(spritepack.glob("ui_equip_small_img_hub_*.ab")):
        module_textures.update(read_textures(bundle, modules | {"default"}))
        print(f"module {bundle.name}: {len(module_textures)}/{len(modules)}", flush=True)
    default_icon = module_textures.pop("default", None)
    if default_icon is not None:
        module_textures["__default__"] = default_icon

    # Skills all live under skill_icon_<skillId>; common skills use skcom_*.
    skill_assets = {"skill_icon_" + skill for skill in skills}
    skill_assets.add("skill_icon_" + SKILL_FALLBACK)
    for bundle in sorted(spritepack.glob("skill_icons_*.ab")):
        found = read_textures(bundle, skill_assets)
        skill_textures.update({name.removeprefix("skill_icon_"): image for name, image in found.items()})
        print(f"skill  {bundle.name}: {len(skill_textures)}/{len(skills)}", flush=True)

    # The only known gap is 雪猎 S1 (强力击·β型), a generic skill whose icon is
    # stored as skcom_powerstrike[2].  Any future gap gets the same fallback.
    skill_aliases = {skill: SKILL_FALLBACK for skill in skills if skill not in skill_textures}
    module_aliases = {module: "__default__" for module in modules if module not in module_textures}

    OUT_ART.mkdir(parents=True, exist_ok=True)
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)

    module_atlas, module_names = build_atlas(module_textures, MODULE_COLUMNS)
    module_type_atlas, module_type_names = build_atlas(type_textures, MODULE_COLUMNS)
    skill_atlas, skill_names = build_atlas(skill_textures, SKILL_COLUMNS)
    # 有损 q82：卡片按 34-64px 显示，体积约为无损的 1/3，肉眼几乎无差。
    module_atlas.save(OUT_ART / "modules.webp", "WEBP", quality=82, method=6)
    module_type_atlas.save(OUT_ART / "module-types.webp", "WEBP", lossless=True, method=6)
    skill_atlas.save(OUT_ART / "skills.webp", "WEBP", quality=82, method=6)

    document = {
        "modules": {
            "columns": MODULE_COLUMNS,
            "rows": module_atlas.height // CELL,
            "names": module_names,
            "aliases": module_aliases,
        },
        "moduleTypes": {
            "columns": MODULE_COLUMNS,
            "rows": module_type_atlas.height // CELL,
            "names": module_type_names,
        },
        "moduleMeta": module_meta,
        "skills": {
            "columns": SKILL_COLUMNS,
            "rows": skill_atlas.height // CELL,
            "names": skill_names,
            "aliases": skill_aliases,
        },
    }
    OUT_JSON.write_text(json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(f"module atlas {module_atlas.width}x{module_atlas.height}, {len(module_names)} tiles, "
          f"{len(module_aliases)} fallbacks")
    print(f"type atlas   {module_type_atlas.width}x{module_type_atlas.height}, {len(module_type_names)} tiles")
    print(f"skill atlas  {skill_atlas.width}x{skill_atlas.height}, {len(skill_names)} tiles, "
          f"{len(skill_aliases)} fallbacks")
    if module_aliases:
        print("module fallbacks:", ", ".join(sorted(module_aliases)))
    if skill_aliases:
        print("skill fallbacks:", ", ".join(sorted(skill_aliases)))
    print(f"wrote {OUT_ART / 'modules.webp'}")
    print(f"wrote {OUT_ART / 'module-types.webp'}")
    print(f"wrote {OUT_ART / 'skills.webp'}")
    print(f"wrote {OUT_JSON}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
