# IR0 on the web

A page that boots [IR0](https://github.com/IRodriguez13/IR0) in a browser tab:
the kernel compiled to WebAssembly, running unmodified arm64 programs from a
Debian image, with a console and, by default, an Xfce desktop.

**Status: in development.** The kernel boots in the page, mounts its disk and
loads `/sbin/init`, and stops there: the arm64 emulator that runs programs is
not linked in yet. One CPU, output only. The controls of the bar that do
nothing yet are disabled. The kernel side (`arch/wasm`) lives in the IR0 tree,
for now in its branch `feat/wasm-cont`.

This repository holds the browser's half: the page, the machine it gives the
kernel (CPUs as workers, a disk that keeps its changes in the browser, a
display, a network) and the scripts that publish it.

| Path | What it is |
|---|---|
| `web/` | What the server gives: the page and its scripts |
| `tools/install.py` | Puts the kernel of an IR0 tree and a disk image in `web/` |
| `tools/serve.py` | A local server with the headers shared memory needs |
| `tests/page.mjs` | Opens the page in a headless Chrome and uses it |

```sh
make -C ../IR0 wasm
tools/install.py --ir0 ../IR0
tools/serve.py        # then open http://127.0.0.1:8080/
```

It needs a Chrome with JSPI and 64-bit WebAssembly memory; the page says what
is missing. Options also go in the URL: `?keep=0` does not keep changes,
`empty=1` forgets those kept, `mem=MIB`, `cmdline=TEXT`, `boot=0` waits for the
button.

Branches: work goes to `dev`; `master` is what is published.

The page follows [meta-unkernel](https://github.com/thomas-roos/meta-unkernel),
and programs run on kwemu, the CPU emulator of
[unkernel](https://github.com/pithings/unkernel) (GPL-2.0-or-later).

License: GPL-3.0-only.
