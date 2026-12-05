"""Read stock IL2CPP fixed-point arithmetic and cooldown predicates."""

import ctypes as ct
from hashlib import file_digest
import os
import struct


DLL_SHA256 = "814b3bc4344cc46df5d1e0b5817acb41510f46d22e611c509688e9829e660c81"
METADATA_SHA256 = "b441c2bcee7b8fd309894239156ebff019d36cf76180901f45a8a231e99b0084"
FP_ONE = 1 << 32


def fixed_delta_from_asset(path):
    data = path.read_bytes()
    version = struct.unpack_from(">I", data, 8)[0]
    data_offset = struct.unpack_from(">Q", data, 32)[0]
    if version != 22 or data[16] != 0:
        raise ValueError("Expected a v22 little-endian serialized file")
    pos = data.index(0, 48) + 1
    platform, type_tree, type_count = struct.unpack_from("<i?i", data, pos)
    pos += 9
    if type_tree or platform != 19:
        raise ValueError("Expected stripped type trees for the Windows player")
    classes = []
    for _ in range(type_count):
        class_id = struct.unpack_from("<i", data, pos)[0]
        classes.append(class_id)
        pos += 23 + 16 * (class_id == 114)
    count = struct.unpack_from("<I", data, pos)[0]
    pos += 4
    for _ in range(count):
        pos = (pos + 3) & ~3
        _, offset, size, type_index = struct.unpack_from("<qQII", data, pos)
        pos += 24
        if classes[type_index] == 5:  # Unity TimeManager
            if size != 16:
                raise ValueError("Unexpected TimeManager layout")
            return struct.unpack_from("<f", data, data_offset + offset)[0]
    raise ValueError("TimeManager is missing")


class NativeProbe:
    def __init__(self, client):
        dll = client / "GameAssembly.dll"
        metadata = client / "Arknights_Data/il2cpp_data/Metadata/global-metadata.dat"
        for path, expected_digest in ((dll, DLL_SHA256), (metadata, METADATA_SHA256)):
            with path.open("rb") as stream:
                if file_digest(stream, "sha256").hexdigest() != expected_digest:
                    raise ValueError(f"Unexpected client file {path}")

        ct.windll.kernel32.SetErrorMode(0x8003)
        with os.add_dll_directory(str(client)):
            self.dll = ct.CDLL(str(dll))
        ptr, strptr, fp = ct.c_void_p, ct.c_char_p, ct.c_int64
        self.bind("set_data_dir", None, strptr)(os.fsencode(metadata.parent.parent))
        self.bind("init", ptr, strptr)(b"LocalMorphsTimingProbe")
        domain = self.bind("domain_get", ptr)()
        open_assembly = self.bind("domain_assembly_open", ptr, ptr, strptr)
        image_of = self.bind("assembly_get_image", ptr, ptr)
        game_image = image_of(open_assembly(domain, b"Assembly-CSharp"))
        common_image = image_of(open_assembly(domain, b"Torappu.Common"))
        find_class = self.bind("class_from_name", ptr, ptr, strptr, strptr)
        class_init = self.bind("runtime_class_init", None, ptr)

        # Match GlobalConsts without initializing its unrelated Unity engine dependencies.
        self.default_step = fixed_delta_from_asset(client / "Arknights_Data/globalgamemanagers")

        for image, namespace, name in [(common_image, b"Torappu", b"FP"),
                                       (game_image, b"Torappu.Battle", b"BattleFormula"),
                                       (common_image, b"Torappu", b"MathUtil")]:
            klass = find_class(image, namespace, name)
            if not klass:
                raise RuntimeError(f"Missing IL2CPP type {namespace!r}.{name!r}")
            class_init(klass)

        timer_class = find_class(game_image, b"Torappu", b"PeriodicTimer")
        self.timer = self.bind("object_new", ptr, ptr)(timer_class)
        self.bind("gchandle_new", ct.c_uint32, ptr, ct.c_bool)(self.timer, False)
        self.at(0x1E4AEA0, None, ptr, ptr)(self.timer, None)

        self.from_float = self.at(0x6A5C130, fp, ct.c_float, ptr)
        self.from_double = self.at(0x6A5C150, fp, ct.c_double, ptr)
        self.as_float = self.at(0x6A59480, ct.c_float, ct.POINTER(fp), ptr)
        self.divide = self.at(0x6A5BD90, fp, fp, fp, ptr)
        self.round_to_int = self.at(0x6A448F0, ct.c_int32, fp, ptr)
        self.interval = self.at(0x6B9530, fp, fp, fp, ptr)
        self.less_than = self.at(0x6A43A10, ct.c_bool, fp, fp, ptr)
        multiply = self.at(0x6A59ED0, fp, fp, fp, ptr)
        self.half_frame = multiply(self.from_float(self.default_step, None), FP_ONE // 2, None)
        self.equals = self.at(0x6A42950, ct.c_bool, fp, fp, ptr)
        self.reset_timer = self.at(0x1E4A9B0, None, ptr, fp, ct.c_bool, ptr)
        self.tick_timer = self.at(0x1E4AD70, ct.c_bool, ptr, fp, ptr)
        self.is_ready = self.at(0x1E4AF50, ct.c_bool, ptr, ptr)

    def bind(self, name, result, *arg_types):
        method = getattr(self.dll, f"il2cpp_{name}")
        method.restype, method.argtypes = result, arg_types
        return method

    def at(self, rva, result, *arg_types):
        return ct.CFUNCTYPE(result, *arg_types)(self.dll._handle + rva)

    def to_float(self, value):
        return self.as_float(ct.byref(ct.c_int64(value)), None)

    def rounded_wait(self, duration, step):
        ratio = self.divide(duration, self.from_float(self.to_float(step), None), None)
        return max(1, self.round_to_int(ratio, None))

    def in_half_frame(self, remaining):
        return self.less_than(remaining, self.half_frame, None)
