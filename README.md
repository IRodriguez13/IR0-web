# IR0 on the web

A page that boots [IR0](https://github.com/IRodriguez13/IR0) in a browser tab:
the kernel compiled to WebAssembly, running unmodified arm64 programs from a
Debian image, with a console and, by default, an Xfce desktop.

**Status: in development.** The kernel side (`arch/wasm`) lives in the IR0
tree; nothing here boots yet.

This repository holds the browser's half: the page, the machine it gives the
kernel (CPUs as workers, a disk that keeps its changes in the browser, a
display, a network) and the scripts that publish it.

| Path | What it is |
|---|---|
| `web/` | What the server gives: the page and its scripts |
| `tools/serve.py` | A local server with the headers shared memory needs |

```sh
tools/serve.py        # then open http://127.0.0.1:8080/
```

Branches: work goes to `dev`; `master` is what is published.

The page follows [meta-unkernel](https://github.com/thomas-roos/meta-unkernel),
and programs run on kwemu, the CPU emulator of
[unkernel](https://github.com/pithings/unkernel) (GPL-2.0-or-later).

License: GPL-3.0-only.
