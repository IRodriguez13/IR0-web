# IR0 on the web

A page that boots [IR0](https://github.com/IRodriguez13/IR0) in a browser tab:
the kernel compiled to WebAssembly, a BusyBox shell, and Debian `sudo`. The
layout follows the [meta-unkernel](https://thomas-roos.github.io/meta-unkernel/)
demo: a light bar of controls, and a dark console that shows the boot log
until the prompt.

**Status: in development.** The page boots the kernel, autologin starts a
shell as `ir0`. `sudo` asks for the password `ir0` and only runs `id`, or
`ping -c 1` with one address. It does not give a root shell. The disk
has `nano`, `vim`, `less`, `fastfetch`, `tree`, `file`, `htop`, `bc`, `curl` and Doom.
`ll` lists with `ls -la`. The console draws the prompt cursor. The bar
starts 1 to 8 CPUs, sets the size of the terminal letters, can show the 800x600
framebuffer, and can share a host folder or give the guest a network link. GL
stays off. systemd and a desktop are not offered. The console still shows the
boot log. The local server stays on this machine and does not list directories.

The kernel side (`arch/wasm`) lives in the IR0 tree, on `dev`. This
repository holds the browser half.

| Path | What it is |
|---|---|
| `web/` | What the server gives: the page and its scripts |
| `Makefile` | Builds or takes the kernel and the BusyBox image, installs them, serves |
| `docs/usage.md` | Paths, targets, the bar, and the browser the page needs |
| `tools/install.py` | Puts the kernel of an IR0 tree and a disk image in `web/` |
| `tools/serve.py` | A local server with the headers shared memory needs |
| `tools/mkroot.sh` | Builds the BusyBox disk with Debian sudo |
| `tests/buttons.mjs` | Boots, types, reboots and resets in a headless Chrome |
| `tests/share-net.mjs` | Checks the network link and the shared folder |

```sh
make help
make run
# then open http://127.0.0.1:8080/?boot=0 and press Boot
# shell user ir0, password ir0; then: ls -la    sudo id
# sudo does not give a root shell
```

`make run` builds the kernel and the disk when they are missing, then starts
the server. `make clean` removes the wasm kernel build.

`make help` prints the targets and the paths this checkout resolved. By
default the IR0 tree is `../IR0` when this repo sits beside it. Override
with `IR0=`, `KWEMU=`, and `DISK=`. Details are in [docs/usage.md](docs/usage.md).

```sh
make test
# screenshots: make test EVIDENCE=/path/to/dir
```

Branches: work goes to `dev`; `master` is what is published.

The page follows [meta-unkernel](https://github.com/thomas-roos/meta-unkernel),
and programs run on kwemu, the CPU emulator of
[unkernel](https://github.com/pithings/unkernel) (GPL-2.0-or-later).

License: GPL-3.0-only.
