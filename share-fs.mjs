// SPDX-License-Identifier: GPL-3.0-only
// Host folders the 9P server can walk: a picked directory, or the local
// server's share tree.

const ENOENT = 2;
const EIO = 5;
const ENOTDIR = 20;

function fail(errno) {
	throw Object.assign(new Error('share'), { errno });
}

function parts(path) {
	return path ? path.split('/').filter(Boolean) : [];
}

async function walkDir(root, path, create = false) {
	let dir = root;
	for (const name of parts(path))
		dir = await dir.getDirectoryHandle(name, { create });
	return dir;
}

async function parentOf(root, path, create = false) {
	const names = parts(path);
	const base = names.pop();
	let dir = root;
	for (const name of names)
		dir = await dir.getDirectoryHandle(name, { create });
	return { dir, base };
}

export function handleFolder(root) {
	return {
		async stat(path) {
			if (!path) {
				return { dir: true, lnk: false, size: 0 };
			}
			const { dir, base } = await parentOf(root, path);
			try {
				const d = await dir.getDirectoryHandle(base);
				void d;
				return { dir: true, lnk: false, size: 0 };
			} catch {
				try {
					const f = await dir.getFileHandle(base);
					const file = await f.getFile();
					return { dir: false, lnk: false, size: file.size };
				} catch {
					fail(ENOENT);
				}
			}
		},
		async readdir(path) {
			const dir = path ? await walkDir(root, path) : root;
			const out = [];
			for await (const [name, handle] of dir.entries())
				out.push({ name, dir: handle.kind === 'directory' });
			return out;
		},
		async read(path, offset, count) {
			const { dir, base } = await parentOf(root, path);
			const file = await (await dir.getFileHandle(base)).getFile();
			const buf = new Uint8Array(await file.slice(offset, offset + count).arrayBuffer());
			return buf;
		},
		async write(path, offset, data) {
			const { dir, base } = await parentOf(root, path);
			const handle = await dir.getFileHandle(base, { create: true });
			const file = await handle.getFile();
			const prev = new Uint8Array(await file.arrayBuffer());
			const next = new Uint8Array(Math.max(prev.length, offset + data.length));
			next.set(prev);
			next.set(data, offset);
			const w = await handle.createWritable();
			await w.write(next);
			await w.close();
			return data.length;
		},
		async create(path) {
			const { dir, base } = await parentOf(root, path);
			await dir.getFileHandle(base, { create: true });
		},
		async mkdir(path) {
			const { dir, base } = await parentOf(root, path);
			await dir.getDirectoryHandle(base, { create: true });
		},
		async unlink(path) {
			const { dir, base } = await parentOf(root, path);
			await dir.removeEntry(base, { recursive: true });
		},
		async rename(from, to) {
			const data = await this.read(from, 0, (await this.stat(from)).size);
			await this.create(to);
			await this.write(to, 0, data);
			await this.unlink(from);
		},
		async truncate(path, size) {
			const cur = await this.read(path, 0, (await this.stat(path)).size);
			const next = new Uint8Array(size);
			next.set(cur.subarray(0, size));
			const { dir, base } = await parentOf(root, path);
			const handle = await dir.getFileHandle(base, { create: true });
			const w = await handle.createWritable();
			await w.write(next);
			await w.close();
		},
		async symlink() { fail(EIO); },
		async readlink() { fail(EIO); },
	};
}

async function api(origin, op, params, body) {
	const url = new URL('/sharefs', origin);
	url.searchParams.set('op', op);
	for (const [k, v] of Object.entries(params))
		url.searchParams.set(k, v);
	const answer = await fetch(url, {
		method: body ? 'PUT' : 'GET',
		body: body ?? undefined,
	});
	if (answer.status === 404)
		fail(ENOENT);
	if (answer.status === 403)
		fail(30);
	if (!answer.ok)
		fail(EIO);
	return answer;
}

export function serverFolder(origin) {
	return {
		async stat(path) {
			const j = await (await api(origin, 'stat', { path })).json();
			return j;
		},
		async readdir(path) {
			return (await api(origin, 'readdir', { path })).json();
		},
		async read(path, offset, count) {
			const buf = await (await api(origin, 'read',
				{ path, offset: String(offset), count: String(count) })).arrayBuffer();
			return new Uint8Array(buf);
		},
		async write(path, offset, data) {
			await api(origin, 'write', { path, offset: String(offset) }, data);
			return data.length;
		},
		async create(path) { await api(origin, 'create', { path }); },
		async mkdir(path) { await api(origin, 'mkdir', { path }); },
		async unlink(path) { await api(origin, 'unlink', { path }); },
		async rename(from, to) { await api(origin, 'rename', { path: from, to }); },
		async truncate(path, size) {
			await api(origin, 'truncate', { path, size: String(size) });
		},
		async symlink(path, target) {
			await api(origin, 'symlink', { path, target });
		},
		async readlink(path) {
			return (await api(origin, 'readlink', { path })).text();
		},
	};
}
