// SPDX-License-Identifier: GPL-3.0-only
// A disk: the image of the server, which nobody writes, and over it the
// blocks that were written, kept in a file of this browser (OPFS) if asked.
//
// The file: a block with MAGIC and the SHA-256 of the image it goes over, a
// bit for each block of the disk, and the blocks, each in its place.
// A small image is held whole. A large one is read by pieces with HTTP
// Range (tools/serve.py already answers them): host_disk_read is
// synchronous, so the worker uses a synchronous request.

export const BLOCK = 4096;
const MAGIC = 'IR0 disk 1 ';
const FILE = 'disk0';
/* A worker that was just ended may still hold the file. */
const OPEN_TRIES = 100;
const OPEN_WAIT_MS = 100;
/* Keep at most this many image blocks in the piece cache. */
const CACHE_BLOCKS = 8192;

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

function rangeGet(url, offset, len) {
	const xhr = new XMLHttpRequest();

	xhr.open('GET', url, false);
	xhr.responseType = 'arraybuffer';
	xhr.setRequestHeader('Range', `bytes=${offset}-${offset + len - 1}`);
	xhr.send();
	if (xhr.status !== 206 && xhr.status !== 200)
		throw new Error(`${url}: ${xhr.status}`);
	return new Uint8Array(xhr.response);
}

export class Disk {
	/* @forget: begin from the image even if there are changes. */
	static async open({ image, id, keep, forget }) {
		const disk = new Disk();

		disk.notice = '';
		disk.file = null;
		disk.overlay = new Map();
		if (image && image.url) {
			disk.url = image.url;
			disk.nbytes = image.size;
			disk.bytes = null;
			disk.cache = new Map();
		} else {
			disk.bytes = new Uint8Array(image);
			disk.nbytes = disk.bytes.length;
			disk.url = null;
			disk.cache = null;
		}
		if (keep)
			disk.attach(await openFile(), id, forget);
		return disk;
	}

	get size() {
		return this.nbytes;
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
				const piece = new Uint8Array(BLOCK);

				this.file.read(piece, { at: this.data + n * BLOCK });
				this.overlay.set(n, piece);
				count++;
			}
		}
		if (count)
			this.notice = `${count * BLOCK / 1024} KiB of changes kept in this browser`;
	}

	imageBlock(n) {
		if (this.bytes)
			return this.bytes.subarray(n * BLOCK, Math.min(this.nbytes, (n + 1) * BLOCK));
		if (this.cache.has(n))
			return this.cache.get(n);
		const offset = n * BLOCK;
		const len = Math.min(BLOCK, this.nbytes - offset);
		const got = rangeGet(this.url, offset, len);
		const piece = new Uint8Array(BLOCK);

		piece.set(got);
		if (this.cache.size >= CACHE_BLOCKS) {
			const first = this.cache.keys().next().value;

			this.cache.delete(first);
		}
		this.cache.set(n, piece);
		return piece;
	}

	block(n) {
		return this.overlay.get(n) ?? this.imageBlock(n);
	}

	has(offset, len) {
		return offset >= 0 && len >= 0 && offset + len <= this.size;
	}

	read(offset, len) {
		const out = new Uint8Array(len);
		let done = 0;

		while (done < len) {
			const n = Math.floor((offset + done) / BLOCK);
			const skip = (offset + done) % BLOCK;
			const take = Math.min(BLOCK - skip, len - done);

			out.set(this.block(n).subarray(skip, skip + take), done);
			done += take;
		}
		return out;
	}

	/* A block, and then the bit that says it is there. */
	write(offset, from) {
		if (!from.length)
			return;
		let done = 0;

		while (done < from.length) {
			const n = Math.floor((offset + done) / BLOCK);
			const skip = (offset + done) % BLOCK;
			const take = Math.min(BLOCK - skip, from.length - done);
			let piece = this.overlay.get(n);

			if (!piece) {
				piece = new Uint8Array(this.block(n));
				this.overlay.set(n, piece);
			}
			piece.set(from.subarray(done, done + take), skip);
			if (this.bytes)
				this.bytes.set(from.subarray(done, done + take), offset + done);
			done += take;
			if (!this.file)
				continue;
			writeAll(this.file, piece, this.data + n * BLOCK);
			if (this.map[n >> 3] & (1 << (n & 7)))
				continue;
			this.map[n >> 3] |= 1 << (n & 7);
			writeAll(this.file, this.map.subarray(n >> 3, (n >> 3) + 1),
				 BLOCK + (n >> 3));
		}
		this.flush();
	}

	flush() {
		this.file?.flush();
	}

	close() {
		this.file?.close();
		this.file = null;
	}
}
