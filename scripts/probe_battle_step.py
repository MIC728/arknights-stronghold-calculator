"""Read the initialized AutoChessBattleConst and contrast the three Q32 conversion paths."""

import argparse
import ctypes as ct
from pathlib import Path

from native_probe import FP_ONE, NativeProbe


def boss_step(probe):
    ptr = ct.c_void_p
    domain = probe.bind("domain_get", ptr)()
    assembly = probe.bind("domain_assembly_open", ptr, ptr, ct.c_char_p)(domain, b"Assembly-CSharp")
    image = probe.bind("assembly_get_image", ptr, ptr)(assembly)
    # BuffContainer.NewBuff reads this byte on the owner before calling Buff.OnStart.
    owner = probe.bind("class_from_name", ptr, ptr, ct.c_char_p, ct.c_char_p)(
        image, b"Torappu.Battle", b"Entity")
    if not owner:
        raise RuntimeError("Entity not found")
    initialized = probe.bind("class_get_field_from_name", ptr, ptr, ct.c_char_p)(
        owner, b"<inited>k__BackingField")
    if not initialized or probe.bind("field_get_offset", ct.c_int, ptr)(initialized) != 0x24:
        raise RuntimeError("Unexpected Entity.inited offset")
    print("Entity.inited", hex(0x24))
    klass = probe.bind("class_from_name", ptr, ptr, ct.c_char_p, ct.c_char_p)(
        image, b"Torappu.Battle", b"AutoChessBattleConst")
    if not klass:
        raise RuntimeError("AutoChessBattleConst not found")
    probe.bind("runtime_class_init", None, ptr)(klass)
    field = probe.bind("class_get_field_from_name", ptr, ptr, ct.c_char_p)(
        klass, b"DELTA_TIME_FP_IN_STEPMODE")
    if not field:
        raise RuntimeError("Step constant not found")
    value = ct.c_int64()
    probe.bind("field_static_get_value", None, ptr, ptr)(field, ct.byref(value))
    return value.value


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--client-root", type=Path, required=True)
    probe = NativeProbe(parser.parse_args().client_root.resolve(strict=True))
    raw = boss_step(probe)
    print("DELTA_TIME_FP_IN_STEPMODE", raw, hex(raw))
    print("double", probe.from_double(0.05, None), "float", probe.from_float(0.05, None),
          "FP division", probe.divide(FP_ONE, 20 * FP_ONE, None))
    if raw != probe.from_double(0.05, None):
        raise RuntimeError("Boss step differs from the replay input")
    for seconds in (15, 16, 20, 30, 32):
        ticks = (seconds * FP_ONE + raw - 1) // raw
        print(seconds, "seconds", ticks, "deductions", "end relative to mount", ticks - 1, "or", ticks)
