"""Persistent index of client bundle container paths.

The 26-11 client ships baked battle data only inside anonymous bundles
(`PersistentData/Bundles/anon` and `StreamingAssets/AB/Windows/anon`), whose
container paths cannot be recovered from the UnityFS header alone.  Building
the index loads each anonymous bundle once and stores

    assetPath -> {bundle, pathId}

keyed by a hash of `hot_update_list.json`, so later lookups are O(1) and do not
touch the multi-gigabyte bundle tree.

Usage:
    python -X utf8 scripts/client_index.py build   --client-root <dir>
    python -X utf8 scripts/client_index.py lookup  --client-root <dir> <path-suffix>
    python -X utf8 scripts/client_index.py status  --client-root <dir>
"""

import argparse
from hashlib import file_digest
import json
from pathlib import Path
import sys

from trace_operator import read_tools

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "_scratch/client-index"
ANON_DIRS = ("Arknights_Data/PersistentData/Bundles/anon",
             "Arknights_Data/StreamingAssets/AB/Windows/anon")


def version_key(client):
    manifest = client / "Arknights_Data/PersistentData/Bundles/hot_update_list.json"
    if manifest.exists():
        with manifest.open("rb") as stream:
            return file_digest(stream, "sha256").hexdigest()[:16]
    raise FileNotFoundError(f"missing {manifest}; cannot key the index by resource version")


def index_path(client):
    return CACHE / f"{version_key(client)}.json"


def load_index(client):
    path = index_path(client)
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def build(client, force=False):
    target = index_path(client)
    if target.exists() and not force:
        return json.loads(target.read_text(encoding="utf-8"))

    load = read_tools(ROOT / "_scratch/ark-il2cpp/unitypy")
    assets = {}
    sources = []
    for relative in ANON_DIRS:
        directory = client / relative
        if not directory.is_dir():
            continue
        sources.append(relative)
        for number, path in enumerate(sorted(directory.glob("*.bin"))):
            try:
                container = load(path).container
            except Exception:  # noqa: BLE001 - non-UnityFS payloads
                continue
            for asset in container:
                assets[asset] = {"bundle": path.relative_to(client).as_posix(),
                                 "pathId": str(container[asset].path_id)}
            if number % 25 == 0:
                print(f"  {relative}: {number} bundles, {len(assets)} assets", flush=True)

    CACHE.mkdir(parents=True, exist_ok=True)
    document = {"versionKey": version_key(client), "clientRoot": client.as_posix(),
                "sources": sources, "assets": assets}
    target.write_text(json.dumps(document, separators=(",", ":"), sort_keys=True), encoding="utf-8")
    return document


def lookup(document, suffix):
    if suffix in document["assets"]:
        return [suffix]
    return sorted(path for path in document["assets"] if path.endswith(suffix))


def open_baked(client, asset_path, load=None):
    """Return the TextAsset entry for an indexed asset path."""
    document = load_index(client)
    if document is None:
        raise RuntimeError("client index missing; run `python scripts/client_index.py build`")
    record = document["assets"].get(asset_path)
    if record is None:
        raise KeyError(asset_path)
    if load is None:
        load = read_tools(ROOT / "_scratch/ark-il2cpp/unitypy")
    bundle = load(client / record["bundle"])
    return bundle.container[asset_path]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("build", "lookup", "status"):
        command = sub.add_parser(name)
        command.add_argument("--client-root", type=Path, required=True)
        if name == "build":
            command.add_argument("--force", action="store_true")
        if name == "lookup":
            command.add_argument("suffix")
    args = parser.parse_args()

    client = args.client_root.resolve(strict=True)
    if args.command == "build":
        document = build(client, force=args.force)
        print(f"{len(document['assets'])} assets from {len(document['sources'])} source trees "
              f"-> {index_path(client)}")
    elif args.command == "status":
        document = load_index(client)
        if document is None:
            print(f"no index for {version_key(client)}")
            return
        print(f"{len(document['assets'])} assets, version {document['versionKey']}")
    else:
        document = load_index(client) or build(client)
        hits = lookup(document, args.suffix)
        for hit in hits:
            print(hit, "->", document["assets"][hit]["bundle"])
        if not hits:
            print("no match")
            raise SystemExit(1)


if __name__ == "__main__":
    sys.exit(main())
