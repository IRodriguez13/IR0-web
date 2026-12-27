# IR0 on the web

A page that boots [IR0](https://github.com/IRodriguez13/IR0) in a browser tab:
the kernel compiled to WebAssembly, a BusyBox shell, and Debian `sudo`. The
layout follows the [meta-unkernel](https://thomas-roos.github.io/meta-unkernel/)
demo: a light bar of controls, and a dark console that shows the boot log
until the prompt.

**Status: in development.** The page boots the kwemu kernel, autologin starts
a shell as `ir0`, and `sudo` can raise privileges (password `ir0`). LXQt and
systemd are not ready; the page does not offer them. One CPU. Controls that
do nothing yet stay disabled and say why.

The kernel side (`arch/wasm`) lives in the IR0 tree, branch `feat/wasm-web`
(from `feat/wasm-kwemu`). This repository holds the browser's half.

| Path | What it is |
|---|---|
| `web/` | What the server gives: the page and its scripts |
| `Makefile` | Builds or takes the kernel and the BusyBox image, installs them, serves |
| `tools/install.py` | Puts the kernel of an IR0 tree and a disk image in `web/` |
| `tools/serve.py` | A local server with the headers shared memory needs |
| `tests/buttons.mjs` | Boots, types, reboots and resets in a headless Chrome |

The IR0 tree this page uses by default is `../../IR0-wt/wasm-web`. Override
with `IR0=`. The emulator library is `KWEMU=` (`libkwemu.a`). The BusyBox
disk is `DISK=`.

```sh
# Kernel, once (needs the kwemu JIT library). Defaults:
#   IR0=../../IR0-wt/wasm-web
#   KWEMU=../../wasm-tools/out/jit/lib/libkwemu.a
#   DISK=../../web-userland-work/images/busybox.img
make kernel
make kernel-debug   # optional: boot suite, then open ?debug=1
make image

# After that, install and serve:
make serve
# then open http://127.0.0.1:8080/?boot=0 and press Boot
# shell user ir0, password ir0; then: ls -la    sudo id
```

`make serve` copies `build/wasm/ir0.wasm` and the BusyBox image into `web/`
and starts `tools/serve.py` with Cross-Origin-Opener-Policy and
Cross-Origin-Embedder-Policy, which shared memory needs. `PORT=8080` by
default. The shipped kernel does not run the boot KTM suite. For that
log: `make kernel-debug`, `make serve`, then `?debug=1`.

```sh
make test
# screenshots: make test EVIDENCE=/path/to/dir
```

It needs a Chrome with JSPI and 64-bit WebAssembly memory; the page says what
is missing. Options also go in the URL: `?keep=0` does not keep changes,
`empty=1` forgets those kept, `mem=MIB`, `cmdline=TEXT`, `boot=0` waits for
the Boot button, `debug=1` loads the kernel with the boot KTM suite.

Enabled controls:

- **Boot** starts the machine.
- **Reboot** starts it again on the same disk.
- **Reset** forgets the changes kept in this browser and boots again.
- **Keep changes in this browser** stores writes in OPFS; uncheck it to lose
  them when the machine stops.
- **Start from an empty disk** ignores those kept changes on the next boot.
- The console takes the keyboard. The framebuffer canvas stays hidden: this
  step is the serial session.

Branches: work goes to `dev`; `master` is what is published.

The page follows [meta-unkernel](https://github.com/thomas-roos/meta-unkernel),
and programs run on kwemu, the CPU emulator of
[unkernel](https://github.com/pithings/unkernel) (GPL-2.0-or-later).

License: GPL-3.0-only.
