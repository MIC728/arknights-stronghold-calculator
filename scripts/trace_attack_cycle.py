"""Export attack components, animation events and native branches for a client attack cycle."""

import argparse
from hashlib import file_digest
import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

from il2cpp_attack_code import NativeCode
from trace_operator import (
    ROOT, TABLES, bundle_path, character_roots, indexed_table, key_for, named_prefabs, operator_config,
    projectile_keys, read_tools, template_catalog, trace_prefabs, trace_projectiles,
)
import baked_events
import client_index


SHARED = {
    "BattleController": r"^(OnTick|ManualFrameTick)$",
    "AutoChessGameManager": r"StartBattle|^ManualFrameTick$",
    "AutoChessStepModeManager": r"^NextFrame$",
    "AutoChessBattleConst": r"^\.cctor$",
    "ObjectManager": r"^OnFixedUpdate$",
    "Entity": r"^OnTick$",
    "CoroutineSimulator": r"^(StartCoroutine|SimulateTick)$",
    "AttackState": r"StartAttack|NextAttackOrExit",
    "BakeMuzzleController": r"CheckBakedEvent|^OnTick$",
    "PeriodicTimer": r"^(_?Update|Reset)$",
    "BattleFormula": r"^CalculateAttackInterval$",
    "AsyncUtil": r"WaitForFixedSeconds|WaitWhileForFixedSeconds",
    "MathUtil": r"^(RoundToInt|IsInHalfFrame|IsInOneFrame)$",
    "MultiEventListener": r"^ConsumeNext$",
}
TIMING = re.compile(
    r"WaitFor|^get_(?:cooldown|postDelay|duration|remainingTime|isReady)$|"
    r"^_?(?:CastToTarget|DoCast|OnCastStart|OnCastEnd|CheckAnotherSpell|CheckNeedResetCooldown|"
    r"OnTick|Init|DealHitTarget|UpdatePlaybackSpeed)$"
)
GENERATED = re.compile(r"<([^<>]+)>(?:d__|b__|g__)\w*")
ANIM_KEYS = ("_animKey", "_upAnimKey", "_downAnimKey", "_endAnimKey", "_upEndAnimKey", "_downEndAnimKey")
ATTACK_HINTS = ("MeleeAttack", "RangedAttack", "MultiMeleeAttack", "MultiHit")


def is_attack_script(script):
    return any(token in (script or "") for token in ATTACK_HINTS)


def method_origin(method):
    generated = GENERATED.search(method.owner) or GENERATED.search(method.name)
    return generated[1] if generated else method.name


def provenance(path, client):
    with path.open("rb") as stream:
        return {"path": path.relative_to(client).as_posix() if path.is_relative_to(client) else path.as_posix(),
                "sha256": file_digest(stream, "sha256").hexdigest()}


class Resources:
    def __init__(self, client, load, bundle_members, explicit):
        self.client = client
        self.load = load
        self.bundle_members = bundle_members
        self.explicit = explicit
        self.loaded = {}
        self.members = None
        self.scripts = {}
        self.paths = set()

    def bundle(self, name):
        return self.open(bundle_path(self.client, name))

    def open(self, path):
        if path not in self.loaded:
            self.loaded[path] = self.load(path)
            self.paths.add(path)
        return self.loaded[path]

    def member_bundle(self, name):
        if self.members is None:
            self.members = {}
            root = self.client / "Arknights_Data"
            paths = [*self.explicit, *sorted((root / "PersistentData/Bundles/anon").glob("*.bin")),
                     *sorted((root / "StreamingAssets/AB/Windows/anon").glob("*.bin"))]
            for path in paths:
                for member in self.bundle_members(path):
                    self.members.setdefault(Path(member).name.lower(), path)
        return self.members.get(name.lower())

    def script(self, obj, tree):
        pointer = tree.get("m_Script")
        if not pointer or not pointer["m_PathID"]:
            return None
        path_id, file_id = pointer["m_PathID"], pointer["m_FileID"]
        if file_id != 0:
            if not 1 <= file_id <= len(obj.assets_file.externals):
                return None
            external = obj.assets_file.externals[file_id - 1].name
            path = self.member_bundle(external)
            if path is None:
                return None
            if path not in self.scripts:
                self.scripts[path] = {item.path_id: item.read_typetree()
                                      for item in self.open(path).objects if item.type.name == "MonoScript"}
            script = self.scripts[path].get(path_id)
        else:
            local = obj.assets_file.objects.get(path_id)
            script = local.read_typetree() if local and local.type.name == "MonoScript" else None
        if script:
            return {"type": ".".join(filter(None, (script.get("m_Namespace"), script["m_ClassName"]))),
                    "assembly": script.get("m_AssemblyName"), "pathId": str(path_id)}
        return None


def attach_scripts(records, objects, resources):
    for key, record in records.items():
        if record["kind"] == "MonoBehaviour" and key in objects:
            record["script"] = resources.script(objects[key], record["tree"])


def timing_routes(tree):
    routes = {}
    if "_waitForAttackEvent" in tree:
        routes["preDelay"] = "animation_event" if tree["_waitForAttackEvent"] else "configured_wait"
    if "_waitAttackEventForAllAttacks" in tree:
        routes["additionalAttacks"] = "per_hit_animation_event" if tree["_waitAttackEventForAllAttacks"] else "trigger_delta"
    if "_waitForProjectileInvalid" in tree:
        routes["projectileGate"] = bool(tree["_waitForProjectileInvalid"])
    return routes


def read_animations(resources, operator, keys):
    if not keys:
        return {}
    art = resources.bundle(f"chararts/{operator}.ab")
    skeletons = {}
    for obj in art.objects:
        if obj.type.name != "MonoBehaviour":
            continue
        tree = obj.read_typetree()
        pointer = tree.get("skeletonJSON")
        # Building and battle skeletons may have different actions.
        if not pointer or pointer["m_FileID"] != 0 or not tree.get("m_Name", "").startswith(operator):
            continue
        skeleton = obj.assets_file.objects.get(pointer["m_PathID"])
        if skeleton and skeleton.type.name == "TextAsset":
            skeletons[skeleton.path_id] = skeleton
    aliases = {}
    for obj in art.objects:
        if obj.type.name == "MonoBehaviour":
            for item in obj.read_typetree().get("_animations", []):
                if item.get("animKey") in keys and item.get("animName"):
                    aliases[item["animKey"]] = item["animName"]
    names = sorted({aliases.get(key, key) for key in keys})
    with TemporaryDirectory(prefix="attack-spine-") as directory:
        inputs = []
        for identifier, skeleton in skeletons.items():
            path = Path(directory) / f"{identifier}.skel"
            path.write_bytes(skeleton.read().m_Script.encode("utf-8", "surrogateescape"))
            inputs.append(str(path))
        if not inputs:
            return {"keyToName": aliases, "skeletons": {}, "missing": names}
        worker = Path(__file__).with_name("read_attack_animations.py")
        ran = subprocess.run(
            [sys.executable, "-X", "utf8", str(worker), str(resources.client), *inputs, "--animation", *names],
            capture_output=True, text=True, encoding="utf-8", check=True,
        )
        result = json.loads(ran.stdout)
    found = {name for skeleton in result.values() for name in skeleton}
    return {"keyToName": aliases, "skeletons": result, "missing": sorted(set(names) - found)}


def baked_clips(resources, operator, animation_keys, skin, warnings, aliases=None):
    """Load the battle-baked event table for the requested clips via the asset index."""
    if not animation_keys:
        return None
    asset = f"dyn/gamedata/bakemuzzledata/character/{operator}_{skin}.bytes"
    document = client_index.load_index(resources.client)
    if document is None:
        warnings.append("Client index missing: run scripts/client_index.py build to embed baked events")
        return None
    hits = client_index.lookup(document, asset)
    if not hits:
        warnings.append(f"Baked clip missing: {asset}")
        return {"missing": asset}
    record = document["assets"][hits[0]]
    entry = client_index.open_baked(resources.client, hits[0], resources.load)
    data, digest = baked_events.payload(entry)
    reader = baked_events.BakedClipEvents(data)
    available = reader.clips()
    aliases = aliases or {}
    keys = {aliases.get(key, key) for key in animation_keys}
    clips = {key: reader.get(key) for key in sorted(keys & set(available))}
    return {"bundle": record["bundle"], "path": hits[0], "pathId": record["pathId"],
            "bytes": len(data), "payloadSha256": digest, "clips": clips,
            "missingClips": sorted(keys - set(available))}


def trace_one(resources, skill_env, operator, skill_slot, tables, rank, spine, skin="defaultskin",
              baked=True):
    warnings = []
    char_table, skill_table = (tables / name for name in ("character_table.json", "skill_table.json"))
    character = indexed_table(char_table, "characters")
    character = character.get("patchChars", character).get(operator)
    if not character:
        raise ValueError(f"Unknown character ID: {operator}")
    skills = operator_config(char_table, skill_table, operator, skill_slot, rank)[0] if skill_slot else []
    names = {skill["prefab"] for skill in skills}
    skill_roots = list(named_prefabs(skill_env, names, "技能预制件")) if names else []
    warnings.extend(f"Missing skill prefab: {name}" for name in names
                    if f"技能预制件 {name}" not in {source for _, source in skill_roots})
    skill_records = trace_prefabs(skill_roots, warnings)
    char_env = resources.bundle(f"charpack/{operator}.ab")
    roots = list(character_roots(char_env, skill_records, True, warnings))
    char_records = trace_prefabs(roots, warnings)
    if not char_records:
        warnings.append("No character mode root found")
    source = skill_records | char_records
    envs = [env for env in (skill_env, char_env) if env is not None]
    projectile_records = {}
    seeds = [(key, f"{obj_id}{location}") for obj_id, record in source.items()
             for location, key in record["templates"].items()]
    if seeds or any(projectile_keys(source)):
        catalog = dict(template_catalog(resources.bundle("config/buff_template_holder.ab"))) if seeds else {}
        paths = {}
        templates, projectile_records = trace_projectiles(
            resources.open, paths, resources.client, catalog, seeds, source, warnings
        )
        if "projectiles" in paths:
            envs.append(resources.loaded[paths["projectiles"]])
    else:
        templates = {}
    records = source | projectile_records
    objects = {key_for(obj): obj for env in envs for obj in env.objects}

    def record_for(object_id):
        """Records normally cover traced GameObjects; container children may be untraced."""
        record = records.get(object_id)
        if record is not None:
            return record
        obj = objects.get(object_id)
        if obj is None:
            return None
        tree = obj.read_typetree()
        record = {"via": (f"{obj.assets_file.name}._abilities",), "kind": obj.type.name, "tree": tree,
                  "fields": {}, "templates": {}, "pointers": {}, "actions": {}}
        record["script"] = resources.script(obj, tree)
        records[object_id] = record
        return record

    attach_scripts(records, objects, resources)
    mode_routes = []
    animation_keys = set()
    for obj, via in roots:
        if "._modes[" not in via:
            continue
        mode = records.get(key_for(obj))
        if not mode:
            continue
        tree = mode["tree"]
        hook = tree.get("_animatorHooker")
        animation_hook = records.get(f"{obj.assets_file.name}/{hook['m_PathID']}", {}) if hook else {}
        overrides = {pair["fromAnimKey"]: pair["toAnimKey"]
                     for pair in animation_hook.get("tree", {}).get("_replaceAnimPairs", [])}
        preferred = []
        for field in ("_attack", "_combat"):
            pointer = tree.get(field)
            if pointer and pointer["m_PathID"]:
                preferred.append({"field": field, "object": f"{obj.assets_file.name}/{pointer['m_PathID']}",
                                  "fileId": pointer["m_FileID"]})
        for entry in preferred:
            parent = record_for(entry["object"]) if entry["fileId"] == 0 else None
            ability = (parent or {}).get("tree", {})
            entry["animationKeys"] = {field: overrides.get(ability[field], ability[field])
                                      for field in ANIM_KEYS if ability.get(field)}
            animation_keys.update(entry["animationKeys"].values())
            # Attack containers (selectors) hide the real clips in their sub-abilities.
            subs = []
            children = list(ability.get("_abilities") or [])
            children.extend(config["_ability"] for config in ability.get("_abilityConfigs") or []
                            if config.get("_ability"))
            for pointer in children:
                if not pointer.get("m_PathID") or pointer.get("m_FileID", 0) != 0:
                    continue
                sub_id = f"{obj.assets_file.name}/{pointer['m_PathID']}"
                sub_record = record_for(sub_id)
                sub_tree = sub_record.get("tree", {}) if sub_record else {}
                keys = {field: overrides.get(sub_tree[field], sub_tree[field])
                        for field in ANIM_KEYS if sub_tree.get(field)}
                if is_attack_script((sub_record or {}).get("script", {}).get("type")) and not keys:
                    keys = {"_animKey": "Attack"}
                if keys:
                    subs.append({"object": sub_id, "animationKeys": keys})
                    animation_keys.update(keys.values())
            if subs:
                entry["subAbilities"] = subs
        mode_index = int(via.split("._modes[", 1)[1].split("]", 1)[0])
        mode_routes.append({"modeIndex": mode_index, "object": key_for(obj), "via": via,
                            "attacks": preferred, "animationOverrides": overrides})
    for object_id, record in records.items():
        tree = record["tree"]
        if record["kind"] == "MonoBehaviour" and tree.get("m_Script", {}).get("m_PathID") and not record.get("script"):
            warnings.append(f"MonoScript not resolved: {record['via'][0]}")
        routes = timing_routes(tree)
        if routes:
            record["timingRoutes"] = routes
            if object_id in skill_records:
                animation_keys.update(tree[key] for key in ANIM_KEYS if tree.get(key))
        if (record.get("script") or {}).get("type") == "Torappu.Battle.Abilities.ThreePartChannelingAnimation":
            for direction in ("_default", "_down", "_up"):
                animation_keys.update(key for key in (tree.get(direction) or {}).values() if isinstance(key, str) and key)
    animations = read_animations(resources, operator, animation_keys) if spine else None
    baked = baked_clips(resources, operator, animation_keys, skin, warnings,
                        aliases=(animations or {}).get("keyToName")) if baked else None
    frames = character["phases"][0]["attributesKeyFrames"]
    return {
        "operator": operator, "skillSlot": skill_slot, "skills": skills,
        "characterBaseAttackSeconds": frames[0]["data"].get("baseAttackTime"),
        "modes": mode_routes, "objects": records, "buffTemplates": templates,
        "animations": animations, "bakedEvents": baked, "warnings": sorted(set(warnings)),
    }


def native_roots(native, reports):
    all_roots = set()
    for report in reports:
        for record in report["objects"].values():
            if record.get("script"):
                family = native.types_with_bases(record["script"]["type"])
                wanted = {owner for owner in family if owner.startswith("Torappu.Battle")
                          and not owner.endswith((".Entity", ".Unit", ".Character"))}
                methods = [method for owner in wanted for method in native.by_owner.get(owner, [])
                           if TIMING.search(method.name)]
                for owner, candidates in native.by_owner.items():
                    if owner.partition(".<")[0] in wanted and ".<" in owner:
                        methods.extend(method for method in candidates if TIMING.search(method_origin(method)))
                if methods:
                    record["nativeTiming"] = sorted({hex(method.rva) for method in methods}, key=lambda rva: int(rva, 16))
                    all_roots.update(method.rva for method in methods)
    shared = {}
    for owner, methods in native.by_owner.items():
        name = owner.partition(".<")[0].rsplit(".", 1)[-1]
        if name in SHARED:
            matches = [method.rva for method in methods if re.search(SHARED[name], method_origin(method))]
            if matches:
                shared.setdefault(name, set()).update(matches)
                all_roots.update(matches)
    return all_roots, {name: [hex(rva) for rva in sorted(rvas)] for name, rvas in sorted(shared.items())}


def boss_clock(code, methods, initializers):
    loads = []
    for rva in initializers:
        for block in methods[rva]["blocks"]:
            for instruction in block["instructions"]:
                operand = instruction["operands"]
                if instruction["op"] == "movsd" and operand.startswith("xmm0,"):
                    address = re.search(r"#\s*(0x[0-9a-f]+)", operand)
                    if address:
                        loads.append((rva, instruction["rva"], int(address[1], 16) - code.base))
    if len(loads) != 1:
        return None
    initializer, load, address = loads[0]
    seconds = code.read_constant_double(address)
    return {"secondsPerTick": seconds, "initializerRva": initializer,
            "loadRva": load, "constantRva": hex(address)} if 0 < seconds <= 1 else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operators", nargs="+", help="Full character IDs, e.g. char_1050_chen3")
    parser.add_argument("--skill", type=int, choices=range(4), required=True, help="0 for normal attack")
    parser.add_argument("--rank", type=int, choices=range(1, 11), default=7)
    parser.add_argument("--client-root", type=Path, required=True)
    parser.add_argument("--tables", type=Path, default=TABLES, help="Directory with decoded character and skill tables")
    parser.add_argument("--deps-dir", type=Path, default=ROOT / "_scratch/ark-il2cpp/unitypy")
    parser.add_argument("--script-bundle", type=Path, action="append", default=[], help="Additional bundle containing MonoScripts")
    parser.add_argument("--objdump", default="objdump")
    parser.add_argument("--no-spine", action="store_true")
    parser.add_argument("--no-native", action="store_true", help="Skip IL2CPP method extraction (fast classification pass)")
    parser.add_argument("--no-baked", action="store_true", help="Skip the battle-baked event table")
    parser.add_argument("--baked-skin", default="defaultskin", help="Skin suffix for the baked clip asset")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    client = args.client_root.resolve(strict=True)
    load = read_tools(args.deps_dir)
    from ark_bundle import bundle_members

    resources = Resources(client, load, bundle_members, args.script_bundle)
    dll = client / "GameAssembly.dll"
    data = client / "Arknights_Data"
    metadata = data / "il2cpp_data/Metadata/global-metadata.dat"
    manifest = data / "PersistentData/Bundles/hot_update_list.json"
    if not manifest.is_file():
        manifest = data / "StreamingAssets/AB/Windows/hot_update_list.json"
    version = json.loads(manifest.read_text(encoding="utf-8-sig")).get("versionId")
    skill_env = resources.bundle("battle/prefabs/[uc]skills.ab") if args.skill else None
    reports = [trace_one(resources, skill_env, operator, args.skill, args.tables, args.rank, not args.no_spine)
               for operator in dict.fromkeys(args.operators)]
    if args.no_native:
        native = {"sharedTiming": {}, "methods": {}, "bossStepClock": None, "skipped": True}
    else:
        code = NativeCode(dll, metadata, args.objdump)
        roots, shared = native_roots(code, reports)
        methods = {hex(rva): code.extract(rva) for rva in sorted(roots)}
        native = {"sharedTiming": shared, "methods": methods,
                  "bossStepClock": boss_clock(code, methods, shared.get("AutoChessBattleConst", []))}
    result = {
        "resourceVersion": version, "dll": provenance(dll, client), "metadata": provenance(metadata, client),
        "assets": [provenance(path, client) for path in sorted(resources.paths | {
            manifest, args.tables / "character_table.json", args.tables / "skill_table.json",
        })],
        "operators": reports,
        "native": native,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="attack-cycle-", dir=args.out.parent) as directory:
        temporary = Path(directory) / "report.json"
        with temporary.open("w", encoding="utf-8", newline="\n") as stream:
            json.dump(result, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
        temporary.replace(args.out)
    print(f"{len(reports)} operator(s), {len(native['methods'])} native methods: {args.out}")


if __name__ == "__main__":
    main()
