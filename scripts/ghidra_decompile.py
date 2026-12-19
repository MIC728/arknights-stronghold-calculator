"""Cached Ghidra decompilation of native functions by RVA.

The first call imports GameAssembly.dll into `_scratch/ghidra-project` (slow, minutes);
later calls reuse the project and only decompile the requested functions. Results are
cached per (DLL hash, RVA) under `_scratch/ghidra-cache/`.

    $env:GHIDRA_HOME = "C:/path/to/ghidra_12.2_PUBLIC"
    $env:JAVA_HOME   = "C:/path/to/jdk-25"
    python -X utf8 scripts/ghidra_decompile.py --client-root "<client>" --rva 0xfc1020 0xfcbd30

    python -X utf8 scripts/ghidra_decompile.py --client-root "<client>" --rva 0xfc1020 --dry-run
"""

import argparse
import ctypes
import json
import os
import subprocess
import sys
from hashlib import sha256
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from il2cpp_attack_code import NativeCode  # noqa: E402

CACHE = ROOT / "_scratch/ghidra-cache"
PROJECT = ROOT / "_scratch/ghidra-project"
SCRIPT_DIR = ROOT / "scripts/ghidra"


def dll_key(dll):
    with dll.open("rb") as stream:
        return sha256(stream.read()).hexdigest()[:16]


def function_range(code, rva):
    info = code.extract(rva)
    ranges = [(int(item["start"], 16), int(item["endExclusive"], 16)) for item in info["ranges"]]
    start = min(item[0] for item in ranges)
    end = max(item[1] for item in ranges)
    return start, end, info["methods"]


def tool(name):
    home = os.environ.get("GHIDRA_HOME")
    if not home:
        raise SystemExit("GHIDRA_HOME is not set (point it at the Ghidra install, e.g. tools/ghidra)")
    path = Path(home) / "support" / name
    if not path.exists():
        raise SystemExit(f"{path} not found")
    return path


def run_ghidra(dll, tokens, out_file, refresh_project=False):
    java = os.environ.get("JAVA_HOME")
    if not java:
        raise SystemExit("Set JAVA_HOME to the JDK required by your Ghidra installation")
    env = dict(os.environ, JAVA_HOME=java, MAXMEM="6G")
    headless = tool("analyzeHeadless.bat" if os.name == "nt" else "analyzeHeadless")
    output = out_file.as_posix()
    project_name = "AttackRanges_" + dll_key(dll)
    PROJECT.mkdir(parents=True, exist_ok=True)
    common = [str(headless), str(PROJECT), project_name, "-noanalysis"]
    if (PROJECT / (project_name + ".gpr")).exists() and not refresh_project:
        mode = ["-process", dll.name]
    else:
        mode = ["-import", str(dll)] + (["-overwrite"] if refresh_project else [])
    command = common + mode + ["-scriptPath", str(SCRIPT_DIR), "-postScript", "DecompTargets.java", output, *tokens]
    print(" ".join(command))
    subprocess.run(command, check=True, env=env)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--client-root", type=Path, required=True)
    parser.add_argument("--rva", required=True, nargs="+", action="extend", help="RVA values, e.g. 0xfc1020")
    parser.add_argument("--out", type=Path, help="Write combined output here instead of stdout")
    parser.add_argument("--dry-run", action="store_true", help="Only resolve function ranges")
    parser.add_argument("--refresh", action="store_true", help="Ignore cached text")
    parser.add_argument("--refresh-project", action="store_true", help="Re-import the DLL into a new project")
    args = parser.parse_args()

    client = args.client_root.resolve(strict=True)
    dll = client / "GameAssembly.dll"
    metadata = client / "Arknights_Data/il2cpp_data/Metadata/global-metadata.dat"
    code = None
    key = dll_key(dll)
    directory = CACHE / key
    directory.mkdir(parents=True, exist_ok=True)

    index = directory / "meta.json"
    entries = json.loads(index.read_text(encoding="utf-8")) if index.exists() else {}
    plan = {}
    for text in args.rva:
        rva = int(text, 16)
        cached = entries.get(f"{rva:x}")
        if cached and not (args.refresh or args.refresh_project or args.dry_run):
            start, end = (int(value, 16) for value in cached["token"].split(":"))
            methods = cached["methods"]
        else:
            if code is None:
                code = NativeCode(dll, metadata, "objdump")
            start, end, methods = function_range(code, rva)
        plan[rva] = {"token": f"{start:x}:{end:x}", "methods": methods,
                     "cache": directory / f"{rva:x}.c"}
        print(f"{rva:#x} -> {start:#x}-{end:#x} {' | '.join(methods) or '(no il2cpp symbol)'}")
    if args.dry_run:
        return

    missing = [rva for rva, item in plan.items()
               if args.refresh or args.refresh_project or not item["cache"].exists()]
    if missing:
        tokens = [plan[rva]["token"] for rva in missing]
        temporary = directory / f"combined-{os.getpid()}.c"
        run_ghidra(dll, tokens, temporary, args.refresh_project)
        if not temporary.exists():
            raise SystemExit("Ghidra did not write output. Check the headless script log.")
        text = temporary.read_text(encoding="utf-8")
        temporary.unlink()
        chunks = text.split("==== ")
        written = set()
        for chunk in chunks[1:]:
            header, _, body = chunk.partition("\n")
            if header.startswith("summary "):
                continue
            if "FAILED" in header or "(no function)" in header or "DECOMPILE FAILED:" in body:
                print(header, file=sys.stderr)
                continue
            start_hex = header.split("-")[0].strip()
            start = int(start_hex, 16)
            for rva, item in plan.items():
                if int(item["token"].split(":")[0], 16) == start:
                    item["cache"].write_text("==== " + chunk.rstrip() + "\n", encoding="utf-8")
                    written.add(rva)
        entries.update({f"{rva:x}": {"token": item["token"], "methods": item["methods"]}
                        for rva, item in plan.items() if item["cache"].exists()})
        index.write_text(json.dumps(entries, indent=2), encoding="utf-8")
        failed = set(missing) - written
        if failed:
            raise SystemExit("Missing decompilation for " + ", ".join(map(hex, sorted(failed))))

    combined = "".join(plan[rva]["cache"].read_text(encoding="utf-8") for rva in plan)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(combined, encoding="utf-8")
        print(f"wrote {args.out} ({len(combined)} bytes)")
    else:
        print(combined)


if __name__ == "__main__":
    main()
