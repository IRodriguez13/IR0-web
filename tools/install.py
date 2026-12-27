#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Put a kernel and a disk image where the page looks for them.

--ir0 is an IR0 tree where `make wasm` has run (or IR0_ROOT). Without --disk
the image is a small ext2 one with the test program of that tree as
/sbin/init; that needs aarch64-linux-gnu-gcc and mke2fs.
"""
import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

WEB = Path(__file__).resolve().parent.parent / "web"
CUSTOM = 0
IMAGE_KIB = 4096


def uleb(data, at):
    value = shift = 0
    while True:
        byte = data[at]
        value |= (byte & 0x7F) << shift
        at, shift = at + 1, shift + 7
        if not byte & 0x80:
            return value, at


def without_debug(module):
    """The module without its custom sections, but for the functions' names."""
    out, at = [module[:8]], 8
    while at < len(module):
        size, body = uleb(module, at + 1)
        end = body + size
        name_len, name = uleb(module, body)
        if module[at] != CUSTOM or module[name:name + name_len] == b"name":
            out.append(module[at:end])
        at = end
    return b"".join(out)


def tool(name):
    path = shutil.which(name, path=os.environ["PATH"] + ":/sbin:/usr/sbin")
    if not path:
        sys.exit(f"install: {name} is missing (or give an image with --disk)")
    return path


def make_image(ir0, out):
    with tempfile.TemporaryDirectory(prefix="ir0-web.") as tmp:
        root = Path(tmp)
        for name in ("sbin", "proc", "sys", "dev", "tmp"):
            (root / name).mkdir()
        subprocess.run([tool("aarch64-linux-gnu-gcc"), "-nostdlib", "-static",
                        "-Wl,--build-id=none", "-o", root / "sbin/init",
                        ir0 / "tests/wasm/init.S"], check=True)
        out.unlink(missing_ok=True)
        subprocess.run([tool("mke2fs"), "-q", "-F", "-t", "ext2", "-b", "1024",
                        "-d", root, out, str(IMAGE_KIB)], check=True)


def main():
    args = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    args.add_argument("--ir0", type=Path, default=os.environ.get("IR0_ROOT"))
    args.add_argument("--disk", type=Path)
    args = args.parse_args()
    if not args.ir0:
        sys.exit("install: say where IR0 is: --ir0 PATH")
    kernel = args.ir0 / "build/wasm/ir0.wasm"
    if not kernel.is_file():
        sys.exit(f"install: no {kernel}; run: make -C {args.ir0} wasm")
    (WEB / "images").mkdir(exist_ok=True)
    small = without_debug(kernel.read_bytes())
    (WEB / "ir0.wasm").write_bytes(small)
    debug = args.ir0 / "build/wasm-debug/ir0.wasm"
    if debug.is_file():
        (WEB / "ir0-debug.wasm").write_bytes(without_debug(debug.read_bytes()))
    image = WEB / "images/root.img"
    if args.disk:
        shutil.copyfile(args.disk, image)
    else:
        make_image(args.ir0, image)
    print(f"web/ir0.wasm {len(small) >> 10} KiB, "
          f"web/images/root.img {image.stat().st_size >> 10} KiB")


if __name__ == "__main__":
    main()
