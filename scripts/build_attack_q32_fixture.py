"""Build the Q32 cooldown/duration fixture used by the TypeScript rounding test.

The fixture comes from the phase-1 dense profile tables (5,801 rows per form,
20.0-600.0 at 0.1).  Every pair was produced by the native DLL through
`build_timing` and is stored here so the TS implementation can be compared
bit-for-bit without the client.
"""

import json
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROFILES = ROOT / "out/attack-cycle/profiles"
OUT = ROOT / "tests/fixtures"

FORMS = [
    ("chen3-attack-frames-0.1.json", "normal"),
    ("chen3-attack-frames-0.1.json", "s3"),
    ("morphs-attack-frames-0.1.json", "normal"),
    ("morphs-attack-frames-0.1.json", "s3"),
    ("heyak-s2-attack-frames-0.1.json", "s2"),
    ("angel2-s1-0.1.json", "s1"),
    ("angel2-s3-0.1.json", "s3"),
    ("angel2-wave-s1-0.1.json", "s1"),
    ("angel2-wave-s3-0.1.json", "s3"),
]


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    entries = []
    payload = bytearray()
    for source, form in FORMS:
        document = json.loads((PROFILES / source).read_text(encoding="utf-8"))
        data = document["forms"][form]
        rows = data["rows"]
        if len(rows) != 5801:
            raise ValueError(f"{source}:{form}: {len(rows)} rows")
        offset = len(payload) // 16  # two doubles per row
        for row in rows:
            payload += struct.pack("<dd", row[2], row[3])
        entries.append({
            "name": f"{Path(source).stem}:{form}",
            "baseInterval": data["baseInterval"],
            "baseQ32": data["baseQ32"],
            "clipSeconds": data["clipSeconds"],
            "maxAnimScale": data["maxAnimScale"],
            "affectedBySlowDown": data["affectedBySlowDown"],
            "minimumAspd": document["minimumAspd"],
            "aspdScale": document["aspdScale"],
            "offset": offset,
            "count": len(rows),
        })
    (OUT / "attack-q32.bin").write_bytes(bytes(payload))
    (OUT / "attack-q32.json").write_text(
        json.dumps({"forms": entries}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{len(entries)} forms, {len(payload)//8} pairs, {len(payload)/1024:.1f} KB")


if __name__ == "__main__":
    main()
