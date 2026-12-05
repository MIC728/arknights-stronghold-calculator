"""Resolve version-29 IL2CPP method tokens and export native control flow from a PC client."""

from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass
from functools import lru_cache
import mmap
import re
import struct
import subprocess


@dataclass(frozen=True)
class Method:
    owner: str
    name: str
    arity: int
    rva: int
    parameter_types: tuple[str, ...]

    @property
    def label(self):
        return f"{self.owner}::{self.name}/{self.arity}"


class NativeCode:
    def __init__(self, dll, metadata, objdump):
        self.dll = dll
        self.objdump = objdump
        self.metadata = metadata.read_bytes()
        if struct.unpack_from("<II", self.metadata) != (0xFAB11BAF, 29):
            raise ValueError("Expected IL2CPP metadata version 29")
        with dll.open("rb") as file, mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as image:
            self._resolve(image)

    def _table(self, index, fmt):
        offset, size = struct.unpack_from("<II", self.metadata, 8 + index * 8)
        return list(struct.iter_unpack(fmt, self.metadata[offset:offset + size]))

    def _resolve(self, image):
        pe, = struct.unpack_from("<I", image, 0x3C)
        if image[pe:pe + 6] != b"PE\0\0\x64\x86":
            raise ValueError("Expected an x64 Windows GameAssembly.dll")
        count, = struct.unpack_from("<H", image, pe + 6)
        header_size, = struct.unpack_from("<H", image, pe + 20)
        self.base, = struct.unpack_from("<Q", image, pe + 48)
        sections = {}
        for index in range(count):
            offset = pe + 24 + header_size + index * 40
            name = image[offset:offset + 8].split(b"\0", 1)[0]
            _, rva, size, start = struct.unpack_from("<IIII", image, offset + 8)
            sections[name] = (rva, start, size)
        self.sections = sections

        def address_to_offset(address):
            rva = address - self.base
            for base, raw, size in sections.values():
                if base <= rva < base + size:
                    return raw + rva - base
            raise ValueError(f"Invalid PE address {address:#x}")

        strings, = struct.unpack_from("<I", self.metadata, 24)

        @lru_cache(maxsize=None)
        def string(index):
            start = strings + index
            return self.metadata[start:self.metadata.index(b"\0", start)].decode("utf-8")

        types = self._table(19, "<IIiiiiiIiiiiiiiii8HII")
        by_value = {row[2]: index for index, row in enumerate(types)}

        @lru_cache(maxsize=None)
        def type_name(index):
            name, namespace, _, declaring, *_ = types[index]
            parent = by_value.get(declaring)
            if parent is not None and parent != index:
                return f"{type_name(parent)}.{string(name)}"
            return ".".join(filter(None, (string(namespace), string(name))))

        self.parents = {type_name(index): type_name(by_value[row[4]])
                        for index, row in enumerate(types) if row[4] in by_value and by_value[row[4]] != index}
        modules = {}
        # These modules hold the game and its fixed-point scheduler.
        names = {"Assembly-CSharp.dll", "Torappu.Common.dll", "ThirdPartyAssembly.dll"}
        for row in self._table(20, "<IIiIiIiiII"):
            name = string(row[0])
            if name not in names:
                continue
            string_offset = image.find(name.encode() + b"\0")
            if string_offset < 0:
                raise ValueError(f"IL2CPP code module name missing in DLL: {name}")
            string_rva = next((base + string_offset - raw for base, raw, size in sections.values()
                               if raw <= string_offset < raw + size), None)
            if string_rva is None:
                raise ValueError(f"IL2CPP code module name is outside PE sections: {name}")
            module = image.find(struct.pack("<Q", self.base + string_rva))
            if module < 0:
                raise ValueError(f"IL2CPP code module is missing: {name}")
            total, table = struct.unpack_from("<QQ", image, module + 8)
            if not 0 < total < 0x100000:
                raise ValueError(f"Invalid IL2CPP method pointer count for {name}")
            start, count = row[2:4]
            pointer_table = address_to_offset(table)
            for index in range(start, start + count):
                modules[index] = total, pointer_table

        self.by_rva = defaultdict(list)
        self.by_owner = defaultdict(list)
        parameters = self._table(10, "<IIi")
        for name, owner, _, parameter_start, _, token, _, _, _, arity in self._table(5, "<IiiiiI4H"):
            if owner not in modules:
                continue
            count, table = modules[owner]
            slot = (token & 0xFFFFFF) - 1
            if token >> 24 != 6 or not 0 <= slot < count:
                raise ValueError(f"Invalid IL2CPP method token {token:#x}")
            va, = struct.unpack_from("<Q", image, table + slot * 8)
            if va:
                parameter_types = tuple(type_name(by_value[row[2]]) if row[2] in by_value else f"type[{row[2]}]"
                                        for row in parameters[parameter_start:parameter_start + arity])
                method = Method(type_name(owner), string(name), arity, va - self.base, parameter_types)
                self.by_rva[method.rva].append(method)
                self.by_owner[method.owner].append(method)
        self.rvas = sorted(self.by_rva)
        _, start, size = sections[b".pdata"]
        spans = []
        for offset in range(start, start + size - 11, 12):
            begin, end, unwind = struct.unpack_from("<III", image, offset)
            if begin < end:
                spans.append((begin, end, unwind))
        self.function_spans = defaultdict(list)
        for begin, end, unwind in sorted(spans):
            parent = begin
            while unwind:
                offset = address_to_offset(self.base + unwind)
                if not image[offset] >> 3 & 4:  # UNW_FLAG_CHAININFO
                    break
                codes = image[offset + 2]
                parent, _, unwind = struct.unpack_from("<III", image, offset + 4 + 2 * (codes + (codes & 1)))
            combined = self.function_spans[parent]
            if combined and combined[-1][1] == begin:
                combined[-1] = combined[-1][0], end
            else:
                combined.append((begin, end))

    def read_constant_double(self, rva):
        start, offset, size = self.sections[b".rdata"]
        if not start <= rva <= start + size - 8:
            raise ValueError(f"Constant is outside .rdata: {rva:#x}")
        with self.dll.open("rb") as stream:
            stream.seek(offset + rva - start)
            return struct.unpack("<d", stream.read(8))[0]

    def types_with_bases(self, owner):
        family = []
        while owner and owner not in family:
            family.append(owner)
            owner = self.parents.get(owner)
        return family

    def extract(self, rva):
        ranges = self.function_spans.get(rva)
        end_source = "pe_exception_directory"
        if not ranges:
            next_index = bisect_right(self.rvas, rva)
            if next_index == len(self.rvas):
                raise ValueError(f"Cannot determine end of method {rva:#x}")
            ranges = [(rva, self.rvas[next_index])]
            end_source = "next_managed_method"
        instructions = [instruction for begin, end in ranges for instruction in self.disassemble(begin, end)]
        return {
            "rva": hex(rva), "endSource": end_source,
            "ranges": [{"start": hex(begin), "endExclusive": hex(end)} for begin, end in ranges],
            "methods": [method.label for method in self.by_rva[rva]],
            "signatures": [{"method": m.label, "parameterTypes": m.parameter_types} for m in self.by_rva[rva]],
            "blocks": self.blocks(instructions, {begin for begin, _ in ranges}),
        }

    def disassemble(self, start, end):
        completed = subprocess.run(
            [self.objdump, "-d", "-M", "intel", "--no-show-raw-insn",
             f"--start-address={self.base + start:#x}", f"--stop-address={self.base + end:#x}", str(self.dll)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", check=True,
        )
        instructions = []
        for line in completed.stdout.splitlines():
            match = re.match(r"\s*([a-f0-9]+):\s+([\w.]+)(?:\s+(.*))?$", line)
            if match:
                va, op, args = match.groups()
                instructions.append((int(va, 16) - self.base, op, args or ""))
        if not instructions or instructions[0][0] != start:
            raise ValueError(f"No disassembly at {start:#x}")
        return instructions

    def blocks(self, instructions, range_starts):
        addresses = {address for address, _, _ in instructions}
        leaders = range_starts.copy()
        targets = {}
        for index, (address, op, args) in enumerate(instructions):
            if op.startswith(("j", "call", "loop")):
                match = re.match(r"(?:0x)?([a-f0-9]{6,})(?=\s|$)", args)
                targets[address] = int(match[1], 16) - self.base if match else None
            if op.startswith(("j", "ret", "loop")):
                if targets.get(address) in addresses:
                    leaders.add(targets[address])
                if index + 1 < len(instructions):
                    leaders.add(instructions[index + 1][0])

        def edge(kind, target):
            return {"kind": kind, "rva": hex(target) if target is not None else None,
                    "methods": [method.label for method in self.by_rva.get(target, [])]}

        groups = []
        for address, op, args in instructions:
            if address in leaders:
                groups.append([])
            groups[-1].append((address, op, args))
        blocks = []
        for index, group in enumerate(groups):
            site, op, _ = group[-1]
            fallthrough = groups[index + 1][0][0] if index + 1 < len(groups) else None
            edges = []
            if op.startswith(("j", "loop")):
                target = targets[site]
                edges.append(edge("taken" if target is not None else "indirect_jump", target))
            if op != "jmp" and not op.startswith("ret") and fallthrough is not None and fallthrough not in range_starts:
                edges.append(edge("fallthrough", fallthrough))
            calls = []
            for address, instruction, args in group:
                if instruction.startswith("call"):
                    target = targets[address]
                    calls.append({"site": hex(address), "operand": args,
                                  **edge("direct_call" if target is not None else "indirect_call", target)})
            blocks.append({
                "rva": hex(group[0][0]), "edges": edges, "calls": calls,
                "instructions": [{"rva": hex(a), "op": i, "operands": o} for a, i, o in group],
            })
        return blocks
