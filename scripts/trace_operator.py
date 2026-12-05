"""Trace skill prefabs, combat components, and Buff templates in local client assets."""

import argparse
from collections import deque
import hashlib
import json
from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parents[1]
TABLES = ROOT / "data" / "raw"
COMBAT_POINTERS = {
    "_attack", "_attackTrigger", "_combat", "_traitAbility", "_commonAbilities",
    "_mainAbility", "_abilities", "_abilityConfigs", "_generalAbilities",
    "_extraAbilities", "_selector", "_actionController", "m_Component",
    "_animatorHooker", "_funnelActions",
}
COMBAT_FIELDS = re.compile(
    r"(?i)attack|damage|atk|cooldown|duration|interval|target|trigger|buff|blackboard|"
    r"ability|projectile|mode|split|additionaltimes|^_.*(?:scale|Event|Rounds|Source|Selector)$"
)
MODE_INDEX = re.compile(r"^_(?:extra)?(?:default|attackBlackboard|rangeId)ModeInd(?:ex|ices)$", re.I)


def walk(value, path="$"):
    yield path, value
    if isinstance(value, dict):
        for key, child in value.items():
            yield from walk(child, f"{path}.{key}")
    elif isinstance(value, list):
        for index, child in enumerate(value):
            yield from walk(child, f"{path}[{index}]")


def template_refs(value):
    for path, entry in walk(value):
        if isinstance(entry, dict):
            for key in ("templateKey", "_templateKey"):
                template = entry.get(key)
                if isinstance(template, str) and template and template != "empty":
                    yield f"{path}.{key}", template


def projectile_keys(value):
    for path, entry in walk(value):
        if isinstance(entry, str) and entry and re.search(r"(?i)\.\w*projectileKeys?(?:\[\d+\])?$", path):
            yield entry


def bundle_path(client, name):
    data = client / "Arknights_Data"
    relative = Path(name)
    for folder in ("PersistentData/Bundles", "StreamingAssets/AB/Windows"):
        candidate = data / folder / relative
        if candidate.is_file():
            return candidate
        if candidate.parent.is_dir():
            versioned = [path for path in candidate.parent.iterdir()
                         if path.suffix == relative.suffix
                         and re.fullmatch(re.escape(relative.stem) + r"\.[0-9a-f]{6,64}", path.stem, re.I)]
            if len(versioned) == 1:
                return versioned[0]
            if versioned:
                raise ValueError(f"资源 {name} 存在多个版本：{', '.join(sorted(p.name for p in versioned))}")
    raise FileNotFoundError(f"找不到客户端资源 {name}")


def read_tools(tools_dir):
    if tools_dir is not None and tools_dir.is_dir():
        sys.path.insert(0, str(tools_dir))
    try:
        import UnityPy
        from ark_bundle import read_bundle
    except ImportError as exc:
        raise ValueError(f"需要 UnityPy 和 lz4（python -m pip install UnityPy lz4）。依赖目录：{tools_dir}（{exc}）") from exc

    def load(path):
        env = UnityPy.load()
        env.load_file(read_bundle(path), name=path.name)
        return env

    return load


def asset_path(path, client_root, tables):
    for base in (client_root, tables):
        if path.is_relative_to(base):
            return path.relative_to(base).as_posix()
    return path.name


def pointer_entries(value, path):
    for field, ptr in walk(value, path):
        if isinstance(ptr, dict) and ptr.get("m_PathID") and "m_FileID" in ptr:
            yield field, ptr


def key_for(obj):
    # Unity path IDs are signed 64-bit values. Strings preserve them in JSON readers.
    return f"{obj.assets_file.name}/{obj.path_id}"


def decode_actions(value, location, warnings):
    try:
        return json.loads(value)
    except (json.JSONDecodeError, TypeError) as exc:
        warnings.append(f"{location} 无法读取 SerializedState（{exc}）")
        return []


def trace_prefabs(roots, warnings):
    records = {}
    queue = deque(roots)
    while queue:
        obj, source = queue.popleft()
        obj_id = key_for(obj)
        if obj_id in records:
            records[obj_id]["via"].append(source)
            continue
        try:
            tree = obj.read_typetree()
        except (ValueError, TypeError, AttributeError, EOFError) as exc:
            warnings.append(f"{obj_id} 无法读取 TypeTree（{exc}）")
            continue
        fields = {k: v for k, v in tree.items() if COMBAT_FIELDS.search(k) and k not in COMBAT_POINTERS}
        actions = {path: decode_actions(value, f"{obj_id} {path}", warnings)
                   for path, value in walk(tree) if path.endswith(".SerializedState") and value}
        references = dict(template_refs(tree))
        for path, action in actions.items():
            references.update((path + subpath[1:], key) for subpath, key in template_refs(action))
        records[obj_id] = {"via": [source], "kind": obj.type.name, "fields": fields,
                           "templates": references, "pointers": [], "actions": actions, "tree": tree}
        for key in sorted(COMBAT_POINTERS & tree.keys()):
            for field, ptr in pointer_entries(tree[key], key):
                child = obj.assets_file.objects.get(ptr["m_PathID"]) if ptr["m_FileID"] == 0 else None
                entry = {"field": field, "fileId": ptr["m_FileID"], "pathId": str(ptr["m_PathID"])}
                if child is None:
                    warnings.append(f"{obj_id}.{field} → 外部或缺失对象 {entry['fileId']}/{entry['pathId']}")
                elif child.type.name in ("GameObject", "MonoBehaviour"):
                    queue.append((child, f"{obj_id}.{field}"))
                records[obj_id]["pointers"].append(entry)
    return records


def named_prefabs(env, prefab_names, label):
    names = {name.encode() for name in prefab_names}
    for obj in env.objects:
        if obj.type.name != "GameObject" or not any(name in obj.get_raw_data() for name in names):
            continue
        name = obj.read_typetree().get("m_Name")
        if name in prefab_names:
            yield obj, f"{label} {name}"


def talent_prefabs(env, prefab_names):
    for group, _ in named_prefabs(env, {"Talents"}, "天赋容器"):
        objects = group.assets_file.objects
        for _, ptr in pointer_entries(group.read_typetree()["m_Component"], "m_Component"):
            transform = objects.get(ptr["m_PathID"]) if ptr["m_FileID"] == 0 else None
            if transform is None or transform.type.name not in ("Transform", "RectTransform"):
                continue
            for _, child in pointer_entries(transform.read_typetree().get("m_Children", []), "m_Children"):
                nested = objects.get(child["m_PathID"]) if child["m_FileID"] == 0 else None
                if nested is None:
                    continue
                owner = nested.read_typetree()["m_GameObject"]
                obj = objects.get(owner["m_PathID"]) if owner["m_FileID"] == 0 else None
                if obj is not None:
                    name = obj.read_typetree().get("m_Name")
                    if name in prefab_names:
                        yield obj, f"{key_for(group)}/Talents/{name}（候选）"


def character_roots(env, skill_records, selected, warnings):
    mode_indices = {0: {"常态入口"}}
    for obj_id, record in skill_records.items():
        for key, value in record["tree"].items():
            if MODE_INDEX.fullmatch(key):
                for index in value if isinstance(value, list) else [value]:
                    if type(index) is int and index >= 0:
                        mode_indices.setdefault(index, set()).add(f"{obj_id}.{key}")
        for path, value in walk(record["tree"]):
            if not isinstance(value, dict) or value.get("templateKey") not in (
                "switch_mode", "switch_mode_restart_fsm"
            ):
                continue
            for entry in value.get("blackboard", []):
                index = entry.get("value")
                if entry.get("key") == "mode" and isinstance(index, (int, float)) and index >= 0 and int(index) == index:
                    mode_indices.setdefault(int(index), set()).add(f"{obj_id}{path[1:]}.blackboard.mode")

    for obj in env.objects:
        if obj.type.name != "MonoBehaviour":
            continue
        tree = obj.read_typetree()
        if "_modes" not in tree:
            continue
        yield obj, "角色预制件根"
        for index, ptr in enumerate(tree["_modes"]):
            if selected and index not in mode_indices:
                continue
            if ptr["m_FileID"] == 0 and ptr["m_PathID"] in obj.assets_file.objects:
                via = "; ".join(sorted(mode_indices.get(index, ())))
                yield obj.assets_file.objects[ptr["m_PathID"]], f"{key_for(obj)}._modes[{index}] {via}".rstrip()
        for index in sorted(mode_indices):
            if index >= len(tree["_modes"]):
                warnings.append(f"{key_for(obj)} 缺少引用的模式 {index}")


def template_catalog(env):
    for obj in env.objects:
        if obj.type.name != "MonoBehaviour":
            continue
        for template in obj.read_typetree().get("_templates", []):
            yield template["templateKey"], (key_for(obj), template)


def trace_templates(templates, seeds, warnings):
    output = {}
    queue = deque(seeds)
    while queue:
        key, via = queue.popleft()
        if key in output:
            output[key]["via"].append(via)
            continue
        if key not in templates:
            warnings.append(f"模板 {key} 未在当前模板包找到（引用 {via}）")
            continue
        obj_id, entry = templates[key]
        events = []
        for row in entry.get("eventToActions", {}).get("_items", []):
            event = row["key"]
            actions = decode_actions(row["value"].get("SerializedState") or "[]", f"{key} 事件 {event}", warnings)
            events.append({"event": event, "actions": actions})
            queue.extend((child, f"{key} / event {event} / {path}") for path, child in template_refs(actions))
        output[key] = {"object": obj_id, "via": [via], "events": events}
    return output


def trace_projectiles(load, paths, client, catalog, seeds, records, warnings):
    projectiles = {}
    tried = set()
    env = None
    while True:
        templates = trace_templates(catalog, seeds, warnings)
        keys = set(projectile_keys(templates)) | set(projectile_keys(records | projectiles))
        pending = keys - tried
        if not pending:
            return templates, projectiles
        tried.update(pending)
        if env is None:
            paths["projectiles"] = bundle_path(client, "battle/prefabs/[uc]projectiles.ab")
            env = load(paths["projectiles"])
        roots = list(named_prefabs(env, pending, "投射物预制件"))
        found = {label.removeprefix("投射物预制件 ") for _, label in roots}
        warnings.extend(f"投射物预制件未找到：{key}" for key in sorted(pending - found))
        traced = trace_prefabs(roots, warnings)
        for obj_id, record in traced.items():
            seeds.extend((key, f"{obj_id}{path[1:]}") for path, key in record["templates"].items())
        projectiles.update(traced)


def indexed_table(path, key):
    table = json.loads(path.read_text(encoding="utf-8-sig"))
    rows = table.get(key)
    return {item["key"]: item["value"] for item in rows} if isinstance(rows, list) else table


def operator_config(character_path, skill_path, operator, skill_index, rank):
    chars = indexed_table(character_path, "characters")
    chars = chars.get("patchChars", chars)
    if operator not in chars:
        raise ValueError(f"干员表没有 {operator}，请使用完整干员 ID")
    character = chars[operator]
    skills = indexed_table(skill_path, "skills")
    rows = character.get("skills", [])
    if skill_index is not None and skill_index > len(rows):
        raise ValueError(f"{operator} 没有 S{skill_index}")
    result = []
    for index, row in enumerate(rows, start=1):
        if skill_index is not None and index != skill_index:
            continue
        skill_id = row["skillId"]
        levels = skills.get(skill_id, {}).get("levels", [])
        if rank > len(levels):
            raise ValueError(f"{skill_id} 不存在 Rank {rank}")
        level = levels[rank - 1]
        result.append({"slot": index, "id": skill_id, "rank": rank,
                       "name": level["name"], "prefab": row.get("overridePrefabKey") or level.get("prefabId") or skill_id,
                       "duration": level["duration"], "spData": level["spData"], "blackboard": level["blackboard"]})
    talents = [{key: entry.get(key) for key in ("name", "prefabKey", "unlockCondition", "blackboard")}
               for talent in character.get("talents") or [] for entry in talent.get("candidates") or []
               if entry.get("prefabKey") and entry.get("requiredPotentialRank") == 0]
    return result, talents


def print_report(report):
    def line(value):
        return json.dumps(value, ensure_ascii=False, separators=(", ", ": "))

    def print_actions(label, actions):
        for path, node in walk(actions):
            if isinstance(node, dict) and "$type" in node:
                fields = {k: v for k, v in node.items() if k != "$type" and not isinstance(v, (dict, list))}
                print(f"- {label} `{path}` `{node['$type']}` {line(fields)}")

    print(f"# {report['operator']} 客户端静态追踪")
    for name, source in report["assets"].items():
        print(f"- {name} `{source['path']}`（SHA-256 `{source['sha256']}`）")
    for skill in report["skills"]:
        print(f"\n## S{skill['slot']} {skill['name']}（Rank {skill['rank']}）\n{line(skill)}")
    if report["talents"]:
        print("\n## 天赋参数（零潜）")
        for talent in report["talents"]:
            print(f"- {line(talent)}")
    for section, title in (("skillObjects", "技能预制件"), ("characterObjects", "角色与攻击模式"),
                           ("projectileObjects", "投射物预制件")):
        if not report[section]:
            continue
        print(f"\n## {title}")
        for obj_id, record in report[section].items():
            if record["fields"] or record["pointers"] or record["templates"] or record["actions"]:
                print(f"- `{obj_id}` {', '.join(record['via'])}\n  {line(record['fields'])}")
                for pointer in record["pointers"]:
                    print(f"  - {pointer['field']} → {pointer['fileId']}/{pointer['pathId']}")
                for path, action in record["actions"].items():
                    print_actions(f"`{path}`", action)
    print("\n## Buff 模板与动作")
    for key, value in report["templates"].items():
        print(f"\n### {key}（{value['object']}）\n- 引用 {'; '.join(value['via'])}")
        for event in value["events"]:
            print_actions(f"事件 {event['event']}", event["actions"])
    if report["templateCandidates"]:
        print("\n## 同名前缀候选（尚未由已追踪对象引用）")
        print(", ".join(report["templateCandidates"]))
    if report["warnings"]:
        print("\n## 待核对")
        for warning in report["warnings"]:
            print(f"- {warning}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operator", help="完整干员 ID，例如 char_1013_chen2")
    parser.add_argument("--skill", type=int, choices=range(1, 4))
    parser.add_argument("--rank", type=int, choices=range(1, 11), default=7)
    parser.add_argument("--client-root", type=Path, required=True, help="游戏客户端安装目录")
    parser.add_argument("--tables", type=Path, default=TABLES)
    parser.add_argument("--deps-dir", type=Path,
                        help="UnityPy 和 lz4 的可选本地依赖目录")
    parser.add_argument("--template", action="append", default=[], help="额外追踪的模板键，可重复")
    parser.add_argument("--json", action="store_true", help="输出含完整参数与分支的 JSON")
    args = parser.parse_args()
    warnings = []
    try:
        if not re.fullmatch(r"char_\d+_\w+", args.operator):
            raise ValueError("需要完整 char_... 干员 ID")
        load = read_tools(args.deps_dir)
        paths = {"characterTable": args.tables / "character_table.json", "skillTable": args.tables / "skill_table.json",
                 "skills": bundle_path(args.client_root, "battle/prefabs/[uc]skills.ab"),
                 "character": bundle_path(args.client_root, f"charpack/{args.operator}.ab"),
                 "buffs": bundle_path(args.client_root, "config/buff_template_holder.ab")}
        patch_table = args.tables / "char_patch_table.json"
        if patch_table.is_file() and args.operator not in json.loads(paths["characterTable"].read_text(encoding="utf-8-sig")):
            paths["characterTable"] = patch_table
        skills, talents = operator_config(paths["characterTable"], paths["skillTable"], args.operator, args.skill, args.rank)
        skill_env = load(paths["skills"])
        prefabs = list(named_prefabs(skill_env, {skill["prefab"] for skill in skills}, "技能预制件"))
        found = {source.removeprefix("技能预制件 ") for _, source in prefabs}
        warnings.extend(f"未在技能包找到 {skill['prefab']}" for skill in skills if skill["prefab"] not in found)
        skill_records = trace_prefabs(prefabs, warnings)
        char_env = load(paths["character"])
        roots = list(character_roots(char_env, skill_records, args.skill, warnings))
        roots.extend(talent_prefabs(char_env, {t["prefabKey"] for t in talents}))
        character = trace_prefabs(roots, warnings)
        if not character:
            warnings.append("角色包没有找到含 _modes 的根组件")
        seeds = [(key, "命令行指定") for key in args.template]
        for obj_id, record in (skill_records | character).items():
            seeds.extend((key, f"{obj_id}{path[1:]}") for path, key in record["templates"].items())
        catalog = dict(template_catalog(load(paths["buffs"])))
        templates, projectiles = trace_projectiles(load, paths, args.client_root, catalog, seeds,
                                                   skill_records | character, warnings)
        short = args.operator.rsplit("_", 1)[-1]
        candidates = sorted(key for key in catalog.keys() - templates.keys() if key.startswith((short + "_", short + "[")))
    except (OSError, KeyError, ValueError) as exc:
        parser.exit(1, f"追踪失败：{exc}\n")
    for source in (skill_records, character, projectiles):
        for record in source.values():
            del record["tree"]
    report = {"operator": args.operator, "skills": skills, "talents": talents,
              "templates": templates, "templateCandidates": candidates, "projectileObjects": projectiles,
              "assets": {key: {"path": asset_path(path, args.client_root, args.tables),
                               "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
                         for key, path in paths.items()},
              "skillObjects": skill_records, "characterObjects": character, "warnings": sorted(set(warnings))}
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print_report(report)


if __name__ == "__main__":
    main()
