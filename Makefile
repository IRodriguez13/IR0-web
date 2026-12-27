# SPDX-License-Identifier: GPL-3.0-only
# Local page: install the wasm kernel and the BusyBox disk, then serve.
#
#   make kernel        quiet wasm kernel in $(IR0): no boot KTM suite
#   make kernel-debug  the same, with the boot suite, for ?debug=1
#   make image         BusyBox + Debian sudo + user ir0
#   make install       copy the kernel and the disk image into web/
#   make serve         install, then serve with the COOP/COEP headers
#   make test          install, then boot the page in a headless Chrome
#
# After the kernel is built, `make serve` is enough.

IR0 ?= $(abspath ../../IR0-wt/wasm-web)
KWEMU ?= $(abspath ../../wasm-tools/out/jit/lib/libkwemu.a)
DISK ?= $(abspath ../../web-userland-work/images/busybox.img)
BUSYBOX ?= $(abspath ../../web-userland-work/busybox/usr/bin/busybox)
DEB_CACHE ?= $(abspath ../../web-userland-work/debian/cache)
SUDO_DEB ?= $(abspath ../../web-userland-work/debs/sudo_1.9.16p2-3+deb13u5_arm64.deb)
PORT ?= 8080
JOBS ?= 2
SHARE ?= $(abspath ../../web-userland-work/share)

.PHONY: all kernel kernel-debug image install serve test

all: install

kernel:
	@test -f "$(IR0)/Makefile" || { echo "kernel: set IR0= to the IR0 tree"; exit 1; }
	@test -f "$(KWEMU)" || { echo "kernel: set KWEMU= to libkwemu.a"; exit 1; }
	$(MAKE) -C "$(IR0)" -j$(JOBS) wasm KWEMU="$(KWEMU)"

kernel-debug:
	@test -f "$(IR0)/Makefile" || { echo "kernel-debug: set IR0= to the IR0 tree"; exit 1; }
	@test -f "$(KWEMU)" || { echo "kernel-debug: set KWEMU= to libkwemu.a"; exit 1; }
	$(MAKE) -C "$(IR0)" -j$(JOBS) wasm-debug KWEMU="$(KWEMU)"

image:
	@test -f "$(BUSYBOX)" || { echo "image: set BUSYBOX= to the static busybox binary"; exit 1; }
	@test -d "$(DEB_CACHE)" || { echo "image: set DEB_CACHE= to the Debian arm64 .deb cache"; exit 1; }
	@test -f "$(SUDO_DEB)" || { echo "image: set SUDO_DEB= to the Debian sudo package"; exit 1; }
	mkdir -p "$(dir $(DISK))"
	sh tools/mkroot.sh "$(BUSYBOX)" "$(DEB_CACHE)" "$(SUDO_DEB)" "$(DISK)"

install:
	@test -f "$(IR0)/build/wasm/ir0.wasm" || { \
		echo "install: no $(IR0)/build/wasm/ir0.wasm; run: make kernel IR0=$(IR0)"; \
		exit 1; }
	@test -f "$(DISK)" || { echo "install: no disk image $(DISK)"; exit 1; }
	python3 tools/install.py --ir0 "$(IR0)" --disk "$(DISK)"

serve: install
	mkdir -p "$(SHARE)"
	python3 tools/serve.py --port $(PORT) --share "$(SHARE)"

test: install
	node tests/buttons.mjs $(EVIDENCE)
	node tests/share-net.mjs $(EVIDENCE)
