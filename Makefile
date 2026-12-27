# SPDX-License-Identifier: GPL-3.0-only
# Local page: build or take the wasm kernel and the BusyBox disk, then serve.
#
#   make help

# A checkout beside IR0 uses ../. A worktree one directory deeper uses ../../.
first_existing = $(firstword $(wildcard $(1)) $(2))

IR0 ?= $(call first_existing,../IR0 ../../IR0 ../IR0-wt/wasm-web ../../IR0-wt/wasm-web,../IR0)
KWEMU ?= $(call first_existing,../wasm-tools/out/jit/lib/libkwemu.a ../../wasm-tools/out/jit/lib/libkwemu.a,../wasm-tools/out/jit/lib/libkwemu.a)
DISK ?= $(call first_existing,../web-userland-work/images/busybox.img ../../web-userland-work/images/busybox.img,../web-userland-work/images/busybox.img)
BUSYBOX ?= $(call first_existing,../web-userland-work/busybox/usr/bin/busybox ../../web-userland-work/busybox/usr/bin/busybox,../web-userland-work/busybox/usr/bin/busybox)
DEB_CACHE ?= $(call first_existing,../web-userland-work/debian/cache ../../web-userland-work/debian/cache,../web-userland-work/debian/cache)
SUDO_DEB ?= $(call first_existing,../web-userland-work/debs/sudo_1.9.16p2-3+deb13u5_arm64.deb ../../web-userland-work/debs/sudo_1.9.16p2-3+deb13u5_arm64.deb,../web-userland-work/debs/sudo_1.9.16p2-3+deb13u5_arm64.deb)
SHARE ?= $(call first_existing,../web-userland-work/share ../../web-userland-work/share,../web-userland-work/share)
PORT ?= 8080
JOBS ?= 2

.DEFAULT_GOAL := help
.PHONY: help all kernel kernel-debug image install serve run test clean

help:
	@echo "IR0 on the web. Details: docs/usage.md"
	@echo
	@echo "  make help          this list"
	@echo "  make kernel        quiet wasm kernel in IR0, able to run programs"
	@echo "  make kernel-debug  the same kernel with the boot KTM suite, for ?debug=1"
	@echo "  make image         BusyBox disk with Debian sudo and user ir0"
	@echo "  make install       copy the kernel and the disk into web/"
	@echo "  make serve         install, then serve on PORT with the COOP/COEP headers"
	@echo "  make run           build the kernel and the disk if missing, then serve"
	@echo "  make clean         remove the wasm kernel build and the installed kernel"
	@echo "  make test          install, then boot the page in a headless Chrome"
	@echo
	@echo "  IR0=$(IR0)"
	@echo "  KWEMU=$(KWEMU)"
	@echo "  DISK=$(DISK)"
	@echo "  PORT=$(PORT)"
	@echo
	@echo "make run builds whatever is missing and starts the server."
	@echo "Shell: user ir0, password ir0. Then: ls -la    sudo id"

all: install

kernel:
	@test -f "$(IR0)/Makefile" || { echo "kernel: no IR0 tree at $(IR0); set IR0="; exit 1; }
	@test -f "$(KWEMU)" || { echo "kernel: no $(KWEMU); set KWEMU= to libkwemu.a"; exit 1; }
	$(MAKE) -C "$(IR0)" -j$(JOBS) wasm KWEMU="$(KWEMU)"

kernel-debug:
	@test -f "$(IR0)/Makefile" || { echo "kernel-debug: no IR0 tree at $(IR0); set IR0="; exit 1; }
	@test -f "$(KWEMU)" || { echo "kernel-debug: no $(KWEMU); set KWEMU= to libkwemu.a"; exit 1; }
	$(MAKE) -C "$(IR0)" -j$(JOBS) wasm-debug KWEMU="$(KWEMU)"

image:
	@test -f "$(BUSYBOX)" || { echo "image: no $(BUSYBOX); set BUSYBOX= to the static busybox binary"; exit 1; }
	@test -d "$(DEB_CACHE)" || { echo "image: no $(DEB_CACHE); set DEB_CACHE= to the Debian arm64 .deb cache"; exit 1; }
	@test -f "$(SUDO_DEB)" || { echo "image: no $(SUDO_DEB); set SUDO_DEB= to the Debian sudo package"; exit 1; }
	mkdir -p "$(dir $(DISK))"
	sh tools/mkroot.sh "$(BUSYBOX)" "$(DEB_CACHE)" "$(SUDO_DEB)" "$(DISK)"

install:
	@test -f "$(IR0)/build/wasm/ir0.wasm" || { \
		echo "install: no $(IR0)/build/wasm/ir0.wasm; run: make kernel"; \
		exit 1; }
	@test -f "$(DISK)" || { echo "install: no disk image $(DISK); run: make image"; exit 1; }
	python3 tools/install.py --ir0 "$(IR0)" --disk "$(DISK)"

serve: install
	mkdir -p "$(SHARE)"
	python3 tools/serve.py --port $(PORT) --share "$(SHARE)"

# The kernel and the disk are built only when they are not already there.
run:
	@test -f "$(IR0)/build/wasm/ir0.wasm" || $(MAKE) kernel
	@test -f "$(DISK)" || $(MAKE) image
	$(MAKE) serve

# The wasm kernel of this page, not the other IR0 builds in the same tree.
clean:
	@test -n "$(IR0)" && test "$(IR0)" != / || { echo "clean: no IR0 tree"; exit 1; }
	rm -rf "$(IR0)/build/wasm" "$(IR0)/build/wasm-debug" "$(IR0)/build/wasm-test" \
		"$(IR0)/build/wasm-mini" "$(IR0)/build/rust/wasm"
	rm -f web/ir0.wasm web/ir0-debug.wasm

test: install
	node tests/terminal.mjs
	node tests/console.mjs
	node tests/buttons.mjs $(EVIDENCE)
	node tests/share-net.mjs $(EVIDENCE)
