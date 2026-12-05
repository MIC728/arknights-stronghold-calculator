"""Read the serialized payload of this PC client's UnityFS bundles."""

import struct

import lz4.block


def _decode_flag_four(data):
    cursor = 0
    output = bytearray()

    def length(prefix):
        nonlocal cursor
        if prefix == 15:
            while True:
                extra = data[cursor]
                cursor += 1
                prefix += extra
                if extra != 255:
                    break
        return prefix

    while cursor < len(data):
        token = data[cursor]
        cursor += 1
        literals = length(token & 15)
        output.extend(data[cursor:cursor + literals])
        cursor += literals
        if cursor == len(data):
            break
        distance, = struct.unpack_from(">H", data, cursor)
        cursor += 2
        match = length(token >> 4) + 4
        if not 0 < distance <= len(output):
            raise ValueError(f"invalid UnityFS match distance {distance}")
        span = output[-distance:]
        output.extend((span * ((match + distance - 1) // distance))[:match])
    return bytes(output)


def _decompress(data, size, flags):
    mode = flags & 63
    if mode == 0:
        result = data
    elif mode in (2, 3):
        result = lz4.block.decompress(data, uncompressed_size=size)
    elif mode == 4:
        result = _decode_flag_four(data)
    else:
        raise ValueError(f"unexpected UnityFS block mode {mode}")
    if len(result) != size:
        raise ValueError(f"expected {size} bytes in UnityFS block, got {len(result)}")
    return result


def bundle_members(path):
    """Read UnityFS directory names without decompressing the asset payload."""
    with path.open("rb") as stream:
        header = stream.read(128)
        if not header.startswith(b"UnityFS\0"):
            return ()
        try:
            end = header.index(b"\0", header.index(b"\0", 12) + 1) + 1
            _, compressed_size, raw_size, flags = struct.unpack_from(">QIII", header, end)
            if flags & 128:
                stream.seek(-compressed_size, 2)
            else:
                stream.seek((end + 35) & ~15)
            index = _decompress(stream.read(compressed_size), raw_size, flags)
            blocks, = struct.unpack_from(">I", index, 16)
            cursor = 20 + 10 * blocks
            count, = struct.unpack_from(">I", index, cursor)
            cursor += 4
            names = []
            for _ in range(count):
                cursor += 20
                end = index.index(b"\0", cursor)
                names.append(index[cursor:end].decode("utf-8"))
                cursor = end + 1
            return tuple(names)
        except (IndexError, struct.error, lz4.block.LZ4BlockError) as exc:
            raise ValueError(f"cannot read UnityFS directory at {path}: {exc}") from exc


def read_bundle(path):
    """Decode the single serialized-file layout used by the battle bundles."""
    data = path.read_bytes()
    if not data.startswith(b"UnityFS\0"):
        raise ValueError(f"expected UnityFS at {path}")
    try:
        header = data.index(b"\0", data.index(b"\0", 12) + 1) + 1
        _, compressed_size, raw_size, flags = struct.unpack_from(">QIII", data, header)
        cursor = (header + 35) & ~15
        index_start = len(data) - compressed_size if flags & 128 else cursor
        index = _decompress(data[index_start:index_start + compressed_size], raw_size, flags)
        if not flags & 128:
            cursor += compressed_size
        if flags & (0x200 | 0x400):
            cursor = (cursor + 15) & ~15
        count, = struct.unpack_from(">I", index, 16)
        result = bytearray()
        for block in range(count):
            raw, compressed, block_flags = struct.unpack_from(">IIH", index, 20 + 10 * block)
            result.extend(_decompress(data[cursor:cursor + compressed], raw, block_flags))
            cursor += compressed
        return bytes(result)
    except (IndexError, struct.error, lz4.block.LZ4BlockError) as exc:
        raise ValueError(f"cannot decode UnityFS payload at {path}: {exc}") from exc
