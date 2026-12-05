"""Baked muzzle-clip event reader shared by the attack-cycle tools.

The client stores the battle-baked animation events as a FlatBuffer TextAsset
(`dyn/gamedata/bakemuzzledata/character/<skin>.bytes`). The schema is the same
for every character: per face, per clip, parallel arrays of event names and
times.
"""

import struct
from hashlib import sha256


class BakedClipEvents:
    def __init__(self, data):
        self.data = data

    def _u32(self, offset):
        return struct.unpack_from("<I", self.data, offset)[0]

    def _reference(self, address):
        return address + self._u32(address)

    def _field(self, table, index):
        vtable = table - struct.unpack_from("<i", self.data, table)[0]
        vtable_size = struct.unpack_from("<H", self.data, vtable)[0]
        slot = 4 + index * 2
        if slot >= vtable_size:
            return None
        offset = struct.unpack_from("<H", self.data, vtable + slot)[0]
        return table + offset if offset else None

    def _string(self, address):
        position = self._reference(address)
        start = position + 4
        return self.data[start:start + self._u32(position)].decode("utf-8")

    def _values(self, address):
        position = self._reference(address)
        return range(position + 4, position + 4 + self._u32(position) * 4, 4)

    def _pairs(self, address):
        for item in self._values(address):
            table = self._reference(item)
            yield self._string(self._field(table, 0)), self._reference(self._field(table, 1))

    def get(self, key):
        result = {}
        # The uint32-prefixed version string precedes the FlatBuffer.
        root = self._reference(4 + self._u32(0))
        for face, face_data in self._pairs(self._field(root, 0)):
            animations = dict(self._pairs(self._field(face_data, 3)))
            event_data = animations.get(key)
            if event_data is None:
                continue  # a clip may exist on one facing only
            times = [struct.unpack_from("<f", self.data, address)[0]
                     for address in self._values(self._field(event_data, 0))]
            names = [self._string(address) for address in self._values(self._field(event_data, 1))]
            if len(names) != len(times):
                raise ValueError(f"Inconsistent baked events for {face} {key}")
            skip_zero = self._field(face_data, 1)
            result[face] = {"skipZeroFrameUpdate": bool(skip_zero and self.data[skip_zero]),
                            "events": [{"name": name, "seconds": time}
                                       for name, time in zip(names, times)]}
        return result

    def clips(self):
        """Return {clipKey: {face: faces}} for every clip in the asset."""
        result = {}
        root = self._reference(4 + self._u32(0))
        for face, face_data in self._pairs(self._field(root, 0)):
            for key in dict(self._pairs(self._field(face_data, 3))):
                result.setdefault(key, {})
        return result


def read_faces(data, key):
    return BakedClipEvents(data).get(key)


def payload(entry):
    """Return (bytes, sha256) for a TextAsset entry."""
    data = entry.read().m_Script.encode("utf-8", "surrogateescape")
    return data, sha256(data).hexdigest()
