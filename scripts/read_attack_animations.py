"""Read selected Spine timelines in a standalone IL2CPP process."""

import argparse
import ctypes as ct
import json
import os
from pathlib import Path


def read_spine(client, paths, names):
    ptr, cstr = ct.c_void_p, ct.c_char_p
    ct.windll.kernel32.SetErrorMode(0x8003)
    with os.add_dll_directory(str(client)):
        native = ct.CDLL(str(client / "GameAssembly.dll"))

    def bind(name, result, *parameters):
        fn = getattr(native, f"il2cpp_{name}")
        fn.restype, fn.argtypes = result, parameters
        return fn

    bind("set_data_dir", None, cstr)(os.fsencode(client / "Arknights_Data/il2cpp_data"))
    bind("init", None, cstr)(b"AttackAnimationReader")
    domain = bind("domain_get", ptr)()
    if not domain:
        raise RuntimeError("IL2CPP domain did not initialize")
    assembly_open = bind("domain_assembly_open", ptr, ptr, cstr)
    image_of = bind("assembly_get_image", ptr, ptr)
    find_class = bind("class_from_name", ptr, ptr, cstr, cstr)
    get_methods = bind("class_get_methods", ptr, ptr, ct.POINTER(ptr))
    get_name = bind("method_get_name", cstr, ptr)
    get_count = bind("method_get_param_count", ct.c_uint32, ptr)
    get_param = bind("method_get_param", ptr, ptr, ct.c_uint32)
    type_name = bind("type_get_name", cstr, ptr)
    object_new = bind("object_new", ptr, ptr)
    object_class = bind("object_get_class", ptr, ptr)
    class_name = bind("class_get_name", cstr, ptr)
    invoke = bind("runtime_invoke", ptr, ptr, ptr, ct.POINTER(ptr), ct.POINTER(ptr))
    unbox = bind("object_unbox", ptr, ptr)
    string_new = bind("string_new", ptr, cstr)
    string_length = bind("string_length", ct.c_int32, ptr)
    string_chars = bind("string_chars", ptr, ptr)
    get_field = bind("class_get_field_from_name", ptr, ptr, cstr)
    get_value = bind("field_get_value", None, ptr, ptr, ptr)
    set_value = bind("field_set_value", None, ptr, ptr, ptr)
    set_static = bind("field_static_set_value", None, ptr, ptr)
    array_length = bind("array_length", ct.c_size_t, ptr)
    array_header = bind("array_object_header_size", ct.c_uint32)()
    format_error = bind("format_exception", None, ptr, ptr, ct.c_int)
    keep_alive = bind("gchandle_new", ct.c_uint32, ptr, ct.c_bool)

    def klass(assembly, namespace, name):
        module = assembly_open(domain, assembly)
        result = find_class(image_of(module), namespace, name) if module else None
        if not result:
            raise RuntimeError(f"IL2CPP class missing: {assembly}/{namespace}.{name}")
        return result

    def call(cls, name, receiver=None, *arguments, signature=None):
        cursor = ptr()
        while method := get_methods(cls, ct.byref(cursor)):
            if get_name(method) != name or get_count(method) != len(arguments):
                continue
            if signature is not None and tuple(type_name(get_param(method, i)) for i in range(len(arguments))) != signature:
                continue
            args = (ptr * len(arguments))(*arguments) if arguments else None
            error = ptr()
            result = invoke(method, receiver, args, ct.byref(error))
            if error.value:
                message = ct.create_string_buffer(2048)
                format_error(error, message, len(message))
                raise RuntimeError(f"{name.decode()}: {message.value.decode(errors='replace')}")
            return result
        raise RuntimeError(f"IL2CPP method missing: {class_name(cls)}/{name}")

    def construct(cls, *args, signature=None):
        obj = object_new(cls)
        if not obj:
            raise RuntimeError(f"Cannot create {class_name(cls)}")
        keep_alive(obj, False)
        call(cls, b".ctor", obj, *args, signature=signature)
        return obj

    def field(obj, name, field_type):
        target = get_field(object_class(obj), name)
        if not target:
            raise RuntimeError(f"IL2CPP field missing: {name}")
        value = field_type()
        get_value(obj, target, ct.byref(value))
        return value.value

    def references(array):
        return (ptr * array_length(array)).from_address(array + array_header) if array else ()

    spine = b"spine-unity"
    loader_class = klass(spine, b"Spine.Unity", b"RegionlessAttachmentLoader")
    loader = construct(loader_class)
    # The parser only needs timeline data. A material-free placeholder avoids Unity rendering initialization.
    region = construct(klass(spine, b"Spine", b"AtlasRegion"))
    page = construct(klass(spine, b"Spine", b"AtlasPage"))
    set_value(region, get_field(object_class(region), b"page"), page)
    set_static(get_field(loader_class, b"emptyRegion"), region)
    parser_class = klass(spine, b"Spine", b"SkeletonBinary")
    parser = construct(parser_class, loader, signature=(b"Spine.AttachmentLoader",))
    file_class = klass(b"mscorlib", b"System.IO", b"File")
    stream_class = klass(b"mscorlib", b"System.IO", b"MemoryStream")
    skeletons = {}
    for path in paths:
        data = call(file_class, b"ReadAllBytes", None, string_new(os.fsencode(path.resolve(strict=True))))
        keep_alive(data, False)
        stream = construct(stream_class, data, signature=(b"System.Byte[]",))
        skeleton = call(parser_class, b"ReadSkeletonData", parser, stream, signature=(b"System.IO.Stream",))
        keep_alive(skeleton, False)
        animations = {}
        for name in names:
            animation = call(object_class(skeleton), b"FindAnimation", skeleton, string_new(name.encode("utf-8")))
            if not animation:
                continue
            animation_class = object_class(animation)
            duration = ct.c_float.from_address(unbox(call(animation_class, b"get_Duration", animation))).value
            events = []
            timelines = call(animation_class, b"get_Timelines", animation)
            for timeline in references(field(timelines, b"Items", ptr))[:field(timelines, b"Count", ct.c_int32)]:
                timeline_class = object_class(timeline)
                if class_name(timeline_class) != b"EventTimeline":
                    continue
                for event in references(call(timeline_class, b"get_Events", timeline)):
                    event_class = object_class(event)
                    event_data = call(event_class, b"get_Data", event)
                    string = call(object_class(event_data), b"get_Name", event_data)
                    event_name = ct.wstring_at(string_chars(string), string_length(string))
                    seconds = ct.c_float.from_address(unbox(call(event_class, b"get_Time", event))).value
                    events.append({"name": event_name, "seconds": seconds})
            animations[name] = {"durationSeconds": duration, "events": sorted(events, key=lambda event: event["seconds"])}
        skeletons[path.stem] = animations
    return skeletons


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("client", type=Path)
    parser.add_argument("skeletons", type=Path, nargs="+")
    parser.add_argument("--animation", nargs="+", required=True)
    args = parser.parse_args()
    print(json.dumps(read_spine(args.client, args.skeletons, args.animation)))


if __name__ == "__main__":
    main()
