// SPDX-License-Identifier: GPL-3.0-only
// A disk: the image of the server, which nobody writes, and over it the
// blocks that were written, kept in a file of this browser (OPFS) if asked.
//
// The file: a block with MAGIC and the SHA-256 of the image it goes over, a
// bit for each block of the disk, and the blocks, each in its place. The
// whole disk is in memory; images of hundreds of MiB will need to be read
// by pieces (tools/serve.py already answers ranges).

export const BLOCK = 4096;
const MAGIC = 'IR0 disk 1 ';
const FILE = 'disk0';
/* A worker that was just ended may still hold the file. */
const OPEN_TRIES = 20;
const OPEN_WAIT_MS = 100;

async function openFile() {
	const dir = await navigator.storage.getDirectory();
	const file = await dir.getFileHandle(FILE, { create: true });

	for (let tries = 1; ; tries++) {
		try {
			return await file.createSyncAccessHandle();
		} catch (e) {
			if (e.name !== 'NoModificationAllowedError')
				throw e;
			if (tries === OPEN_TRIES)
				throw new Error('another tab is using the disk of this browser; close it, or do not keep changes');
		}
		await new Promise((resolve) => setTimeout(resolve, OPEN_WAIT_MS));
	}
}

function writeAll(file, data, at) {
	if (file.write(data, { at }) !== data.length)
		throw new Error('short write');
}

export class Disk {
	/* @forget: begin from the image even if there are changes. */
	static async open({ image, id, keep, forget }) {
		const disk = new Disk();

		disk.bytes = new Uint8Array(image);
		disk.notice = '';
		disk.file = null;
		if (keep)
			disk.attach(await openFile(), id, forget);
		return disk;
	}

	get size() {
		return this.bytes.length;
	}

	attach(file, id, forget) {
		const blocks = Math.ceil(this.size / BLOCK);
		const header = new Uint8Array(BLOCK);
		const found = new Uint8Array(BLOCK);

		new TextEncoder().encodeInto(MAGIC + id, header);
		this.file = file;
		this.map = new Uint8Array(Math.ceil(blocks / 8));
		this.data = BLOCK + Math.ceil(this.map.length / BLOCK) * BLOCK;
		file.read(found, { at: 0 });
		if (!forget && found.every((b, i) => b === header[i])) {
			this.restore(blocks);
			return;
		}
		if (!forget && file.getSize())
			this.notice = 'the disk image is a new one: the changes to the old one were dropped';
		file.truncate(0);
		file.truncate(this.data);
		writeAll(file, header, 0);
		file.flush();
	}

	restore(blocks) {
		let count = 0;

		this.file.read(this.map, { at: BLOCK });
		for (let n = 0; n < blocks; n++) {
			if (this.map[n >> 3] & (1 << (n & 7))) {
				this.file.read(this.block(n), { at: this.data + n * BLOCK });
				count++;
			}
		}
		if (count)
			this.notice = `${count * BLOCK / 1024} KiB of changes kept in this browser`;
	}

	block(n) {
		return this.bytes.subarray(n * BLOCK, (n + 1) * BLOCK);
	}

	has(offset, len) {
		return offset >= 0 && len >= 0 && offset + len <= this.size;
	}

	/* A block, and then the bit that says it is there. */
	write(offset, from) {
		this.bytes.set(from, offset);
		if (!this.file || !from.length)
			return;
		const last = Math.floor((offset + from.length - 1) / BLOCK);

		for (let n = Math.floor(offset / BLOCK); n <= last; n++) {
			writeAll(this.file, this.block(n), this.data + n * BLOCK);
			if (this.map[n >> 3] & (1 << (n & 7)))
				continue;
			this.map[n >> 3] |= 1 << (n & 7);
			writeAll(this.file, this.map.subarray(n >> 3, (n >> 3) + 1),
				 BLOCK + (n >> 3));
		}
	}

	flush() {
		this.file?.flush();
	}

	close() {
		this.file?.close();
		this.file = null;
	}
}
