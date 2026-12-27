# Using the local page

The page boots IR0 in a browser tab. `make help` lists the targets and the
paths this checkout resolved.

## What has to be beside this repo

| Variable | Default, if that path exists |
|---|---|
| `IR0` | `../IR0`, or `../../IR0` from a worktree |
| `KWEMU` | `../wasm-tools/out/jit/lib/libkwemu.a` |
| `DISK` | `../web-userland-work/images/busybox.img` |
| `BUSYBOX` | the static BusyBox binary used to build that disk |
| `DEB_CACHE` | extracted Debian arm64 packages for the disk |
| `SUDO_DEB` | the Debian `sudo` package |
| `PORT` | `8080` |
| `SHARE` | host folder offered by Share |

Override any of them on the `make` line. The kernel tree needs the `wasm`
target, which is on IR0 `dev`.

## Build and serve

```sh
make run
```

`make run` builds the wasm kernel if `build/wasm/ir0.wasm` is missing, builds
the BusyBox disk if that image is missing, then serves the page. The separate
steps are still there: `make kernel`, `make image`, `make serve`.

Then open `http://127.0.0.1:8080/?boot=0` and press Boot. The shell user is
`ir0`, password `ir0`. `ls -la` and `sudo id` should work. `sudo` only runs
`id`, and `ping -c 1` with one address. It does not give a root shell.

`make serve` copies `build/wasm/ir0.wasm` and the disk into `web/` and starts
`tools/serve.py`. `make clean` removes the wasm kernel build and the kernel
copied into `web/`. It leaves the disk image and the other IR0 builds. That server sends the Cross-Origin-Opener-Policy and
Cross-Origin-Embedder-Policy headers shared memory needs. `web/*.wasm` and
`web/images/` are not committed.

The quiet kernel does not run the boot KTM suite. For that log:

```sh
make kernel-debug
make serve
```

and open the page with `?debug=1`.

## Test

```sh
make test
make test EVIDENCE=/path/to/dir
```

`make test` boots the page in a headless Chrome. It checks the bar, one key
at a time, CPUs 1 to 8, the 800x600 framebuffer, the network link, and the
shared folder.

## The bar

- **Boot**, **Reboot**, and **Reset**.
- **CPUs**, from 1 to 8.
- **Text** sets how large the terminal letters are. The guest is told how many rows and columns fit.
- **Keep changes in this browser** stores writes in OPFS.
- **Start from an empty disk** ignores those kept changes on the next boot.
- **Display** is the serial console, or the 800x600 framebuffer.
- **Share a folder** mounts a host folder at `/mnt/host`. Read-only refuses
  guest writes.
- **Network** gives the guest an Ethernet link. Its checkbox is to the right of the name.
- **GL** stays off. This kernel has no OpenGL.

The disk has BusyBox, `nano`, `vim`, `less`, `fastfetch`, `tcc` and Doom.
`ll` is `ls -la` and `llh` is `ls -lah`. `fastfetch` uses the ISD logo and
shows the kernel as `IR0 0.0.1 generic`. The CPU line is the `model name`
in `/proc/cpuinfo`. `SMP` says online or offline and how many vCPUs
`nproc` would count. `Scheduling strategy` is CFS, RR or PRIOR.
`tcc` compiles a C file: `tcc hello.c -o hello`.
Doom draws on the 800x600 display: choose that display, run `doom`, and use the
arrow keys. The user `ir0` can open the framebuffer and the keyboard device. The shareware WAD is on the disk. There is no sound in this page.
The console draws a block on the prompt cursor and keeps the boot log before
the prompt. systemd and a desktop are not offered.

`tools/serve.py` listens on 127.0.0.1 only. It does not list directories, does
not serve files outside `web/`, and keeps `--share` inside that folder, with a
limit on each read and write. Do not publish this server.

## Browser

Chrome with JSPI and 64-bit WebAssembly memory. The page says what is
missing. Other URL options: `keep=0`, `empty=1`, `mem=MIB`, `cmdline=TEXT`,
`boot=0`, `debug=1`.

A static host, including GitHub Pages, does not send the headers shared
memory needs. `coi.js` adds them with a service worker and reloads once.
The published page is only the files in `web/`. Do not publish `serve.py`.
`?share=1` uses the local server share, and only on localhost. A shared
folder starts read-only.
