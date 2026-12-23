"""Tiny column charts as PNG files. A capability test sends one to prove that an agent can read an image."""
import struct
import zlib

COL, HIGH = 24, 200   # pixels per column (half of it blank) and chart height


def columns(heights: list[int]) -> bytes:
    """Dark columns on white, one per value from 0 to HIGH, left to right."""
    lines = []
    for y in range(HIGH):
        lines.append(b"\0" + b"".join((b"\xff" * 6 + (b"\x30" if HIGH - y <= h else b"\xff") * 12 + b"\xff" * 6) for h in heights))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    head = struct.pack(">IIBBBBB", COL * len(heights), HIGH, 8, 0, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(b"".join(lines))) + chunk(b"IEND", b"")


def read_columns(png: bytes) -> list[int]:
    """The heights drawn by `columns`, measured from the pixels. Used by the synthetic agents, which have no other way to know them."""
    at, data, width = 8, b"", 0
    while at < len(png):
        n, kind = struct.unpack(">I4s", png[at:at + 8])
        body = png[at + 8:at + 8 + n]
        if kind == b"IHDR":
            width = struct.unpack(">I", body[:4])[0]
        elif kind == b"IDAT":
            data += body
        at += 12 + n
    raw, row = zlib.decompress(data), width + 1
    return [sum(raw[y * row + 1 + x * COL + COL // 2] < 128 for y in range(HIGH)) for x in range(width // COL)]
