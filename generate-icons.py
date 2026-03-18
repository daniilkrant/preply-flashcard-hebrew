#!/usr/bin/env python3
"""Generate simple PNG icons for the Chrome extension using only stdlib."""
import struct, zlib, io

def png(size, color=(79, 70, 229)):
    """Create a minimal solid-color PNG."""
    w, h = size, size
    r, g, b = color

    def chunk(name, data):
        c = struct.pack(">I", len(data)) + name + data
        return c + struct.pack(">I", zlib.crc32(c[4:]) & 0xFFFFFFFF)

    signature = b"\x89PNG\r\n\x1a\n"
    ihdr_data = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    raw = b""
    for _ in range(h):
        raw += b"\x00" + bytes([r, g, b] * w)
    idat_data = zlib.compress(raw)
    return (
        signature
        + chunk(b"IHDR", ihdr_data)
        + chunk(b"IDAT", idat_data)
        + chunk(b"IEND", b"")
    )

import os
os.makedirs("icons", exist_ok=True)
for size in [16, 48, 128]:
    with open(f"icons/icon{size}.png", "wb") as f:
        f.write(png(size))
    print(f"Created icons/icon{size}.png")
