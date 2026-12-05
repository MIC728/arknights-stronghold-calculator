"""Rebuild IL2CPP metadata for Il2CppDumper v6.7.46 on this client.

The 26-11 client ships metadata v29 whose `Il2CppTypeDefinition` record is 92 bytes
(9 start-like ints, an extra int at +64, counts at +68). Il2CppDumper v6.7.46 assumes
88 bytes, so it derives the wrong typeDef count, fails to find MetadataRegistration,
and drops into the interactive manual mode.

This writes a patched *copy* (the original is never modified): every typeDef record is
compacted to `rec[:64] + rec[68:92]`, and the table header is rebuilt with 4-byte
aligned offsets. The dumper then resolves both registrations automatically.

    python -X utf8 scripts/il2cpp_metadata_patch.py \
        --source "<client>/Arknights_Data/il2cpp_data/Metadata/global-metadata.dat" \
        --out "$env:TEMP/global-metadata-fixed.dat"

Verified on resource version 26-11-27-15-08-30-14016618:
    CodeRegistration     = 0x187430950
    MetadataRegistration = 0x188008920
    52,271 type definitions, dump.cs 84.5 MB, il2cpp.h 147 MB
"""

import argparse
import struct
from pathlib import Path

NAMES = [
    "stringLiteral", "stringLiteralData", "string", "events", "properties", "methods",
    "parameterDefaultValues", "fieldDefaultValues", "fieldAndParameterDefaultValueData",
    "fieldMarshaledSizes", "parameters", "fields", "genericParameters",
    "genericParameterConstraints", "genericContainers", "nestedTypes", "interfaces",
    "vtableMethods", "interfaceOffsets", "typeDefinitions", "images", "assemblies",
    "fieldRefs", "referencedAssemblies", "attributeData", "attributeDataRange",
    "unresolvedVirtualCallParameterTypes", "unresolvedVirtualCallParameterRanges",
    "windowsRuntimeTypeNames", "windowsRuntimeStrings", "exportedTypeDefinitions",
]
TDEF = NAMES.index("typeDefinitions")


def rebuild(source):
    data = source.read_bytes()
    magic, version = struct.unpack_from("<II", data, 0)
    if magic != 0xFAB11BAF or version != 29:
        raise SystemExit(f"expected metadata v29, got magic={magic:#x} version={version}")

    tables = []
    for index, name in enumerate(NAMES):
        offset, size = struct.unpack_from("<Ii", data, 8 + index * 8)
        tables.append([name, offset, size])

    table_offset, table_size = tables[TDEF][1], tables[TDEF][2]
    if table_size % 92:
        raise SystemExit(f"typeDefinitions size {table_size} is not a multiple of 92")
    count = table_size // 92
    compact = bytearray(count * 88)
    for index in range(count):
        record = data[table_offset + index * 92: table_offset + (index + 1) * 92]
        compact[index * 88: index * 88 + 88] = record[:64] + record[68:92]

    header_end = 8 + len(NAMES) * 8
    body = bytearray()
    offsets = []
    cursor = header_end
    for index, (name, offset, size) in enumerate(tables):
        payload = bytes(compact) if index == TDEF else data[offset:offset + size]
        pad = (-cursor) % 4
        if pad:
            body.extend(b"\0" * pad)
            cursor += pad
        offsets.append((cursor, len(payload)))
        body.extend(payload)
        cursor += len(payload)

    out = bytearray(struct.pack("<II", magic, version))
    for (_, _, _), (offset, size) in zip(tables, offsets):
        out.extend(struct.pack("<Ii", offset, size))
    if len(out) != header_end:
        raise SystemExit("table header size mismatch")
    out.extend(body)
    return bytes(out), count


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source", type=Path, required=True, help="original global-metadata.dat")
    parser.add_argument("--out", type=Path, required=True, help="patched copy to write")
    args = parser.parse_args()

    source = args.source.resolve(strict=True)
    patched, count = rebuild(source)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(patched)
    print(f"wrote {args.out} ({len(patched)} bytes), {count} typeDefs x 88")


if __name__ == "__main__":
    main()
