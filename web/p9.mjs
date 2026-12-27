// SPDX-License-Identifier: GPL-3.0-only
// A 9P2000.L server for one host folder. Message ids and layouts: Linux
// include/net/9p/9p.h and Documentation/filesystems/9p.rst; diod protocol.md.

const P9_RLERROR = 7;
const P9_TSTATFS = 8;
const P9_RSTATFS = 9;
const P9_TLOPEN = 12;
const P9_RLOPEN = 13;
const P9_TLCREATE = 14;
const P9_RLCREATE = 15;
const P9_TSYMLINK = 16;
const P9_RSYMLINK = 17;
const P9_TRENAME = 20;
const P9_RRENAME = 21;
const P9_TREADLINK = 22;
const P9_RREADLINK = 23;
const P9_TGETATTR = 24;
const P9_RGETATTR = 25;
const P9_TSETATTR = 26;
const P9_RSETATTR = 27;
const P9_TREADDIR = 40;
const P9_RREADDIR = 41;
const P9_TLINK = 70;
const P9_RLINK = 71;
const P9_TMKDIR = 72;
const P9_RMKDIR = 73;
const P9_TRENAMEAT = 74;
const P9_RRENAMEAT = 75;
const P9_TUNLINKAT = 76;
const P9_RUNLINKAT = 77;
const P9_TVERSION = 100;
const P9_RVERSION = 101;
const P9_TATTACH = 104;
const P9_RATTACH = 105;
const P9_TWALK = 110;
const P9_RWALK = 111;
const P9_TREAD = 116;
const P9_RREAD = 117;
const P9_TWRITE = 118;
const P9_RWRITE = 119;
const P9_TCLUNK = 120;
const P9_RCLUNK = 121;
const P9_TFLUSH = 108;
const P9_RFLUSH = 109;

const QTDIR = 0x80;
const QTSYMLINK = 0x02;
const QTFILE = 0x00;
const EPERM = 1;
const ENOENT = 2;
const EIO = 5;
const EBADF = 9;
const EACCES = 13;
const EEXIST = 17;
const ENOTDIR = 20;
const EISDIR = 21;
const EINVAL = 22;
const EROFS = 30;
const ENOSYS = 38;
const ENOTEMPTY = 39;

const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;

class Cursor {
	constructor(buf) {
		this.u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
		this.view = new DataView(this.u8.buffer, this.u8.byteOffset, this.u8.byteLength);
		this.at = 0;
	}
	left() { return this.u8.length - this.at; }
	u8v() { return this.u8[this.at++]; }
	u16() { const v = this.view.getUint16(this.at, true); this.at += 2; return v; }
	u32() { const v = this.view.getUint32(this.at, true); this.at += 4; return v; }
	u64() { const v = this.view.getBigUint64(this.at, true); this.at += 8; return v; }
	str() {
		const n = this.u16();
		const s = new TextDecoder().decode(this.u8.subarray(this.at, this.at + n));
		this.at += n;
		return s;
	}
	bytes(n) {
		const s = this.u8.subarray(this.at, this.at + n);
		this.at += n;
		return s;
	}
}

class Out {
	constructor() { this.parts = []; this.n = 0; }
	push(u8) { this.parts.push(u8); this.n += u8.length; }
	u8v(v) { this.push(Uint8Array.of(v)); }
	u16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); this.push(b); }
	u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); this.push(b); }
	u64(v) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); this.push(b); }
	str(s) {
		const b = new TextEncoder().encode(s);
		this.u16(b.length);
		this.push(b);
	}
	qid(q) { this.u8v(q.type); this.u32(q.version); this.u64(q.path); }
	bytes() {
		const out = new Uint8Array(this.n);
		let at = 0;
		for (const p of this.parts) {
			out.set(p, at);
			at += p.length;
		}
		return out;
	}
}

function reply(tag, type, body) {
	const out = new Out();
	out.u32(7 + body.length);
	out.u8v(type);
	out.u16(tag);
	out.push(body);
	return out.bytes();
}

function lerror(tag, errno) {
	const body = new Out();
	body.u32(errno);
	return reply(tag, P9_RLERROR, body.bytes());
}

function join(base, name) {
	if (!name || name === '.' || name.includes('/') || name.includes('\0'))
		return null;
	if (name === '..')
		return null;
	return base ? `${base}/${name}` : name;
}

function errnoOf(e) {
	if (e && typeof e.errno === 'number')
		return e.errno;
	const name = e && e.name;
	if (name === 'NotFoundError')
		return ENOENT;
	if (name === 'TypeMismatchError')
		return ENOTDIR;
	if (name === 'InvalidModificationError')
		return ENOTEMPTY;
	if (name === 'NoModificationAllowedError')
		return EROFS;
	return EIO;
}

export function createP9(folder, { readOnly = false } = {}) {
	const fids = new Map();
	let nextQid = 1n;
	const qids = new Map();

	function qidOf(path, st) {
		let pathId = qids.get(path);
		if (!pathId) {
			pathId = nextQid++;
			qids.set(path, pathId);
		}
		const type = st.dir ? QTDIR : st.lnk ? QTSYMLINK : QTFILE;
		return { type, version: 0, path: pathId };
	}

	function needWrite() {
		if (readOnly)
			throw Object.assign(new Error('read-only'), { errno: EROFS });
	}

	async function handle(req) {
		if (req.length < 7)
			return lerror(0, EINVAL);
		const cur = new Cursor(req);
		const size = cur.u32();
		const type = cur.u8v();
		const tag = cur.u16();
		if (size !== req.length)
			return lerror(tag, EINVAL);
		try {
			return await dispatch(type, tag, cur);
		} catch (e) {
			return lerror(tag, errnoOf(e));
		}
	}

	async function dispatch(type, tag, cur) {
		if (type === P9_TVERSION) {
			const msize = cur.u32();
			const body = new Out();
			body.u32(Math.min(msize, 8192));
			body.str('9P2000.L');
			return reply(tag, P9_RVERSION, body.bytes());
		}
		if (type === P9_TFLUSH) {
			cur.u16();
			return reply(tag, P9_RFLUSH, new Uint8Array());
		}
		if (type === P9_TATTACH) {
			const fid = cur.u32();
			cur.u32();
			cur.str();
			cur.str();
			cur.u32();
			const st = await folder.stat('');
			fids.set(fid, { path: '', opened: false });
			const body = new Out();
			body.qid(qidOf('', st));
			return reply(tag, P9_RATTACH, body.bytes());
		}
		if (type === P9_TWALK) {
			const fid = cur.u32();
			const newfid = cur.u32();
			const nw = cur.u16();
			const from = fids.get(fid);
			if (!from)
				return lerror(tag, EBADF);
			let path = from.path;
			const wqids = [];
			for (let i = 0; i < nw; i++) {
				const name = cur.str();
				const next = join(path, name);
				if (next === null)
					return lerror(tag, EINVAL);
				const st = await folder.stat(next);
				path = next;
				wqids.push(qidOf(path, st));
			}
			fids.set(newfid, { path, opened: false });
			const body = new Out();
			body.u16(wqids.length);
			for (const q of wqids)
				body.qid(q);
			return reply(tag, P9_RWALK, body.bytes());
		}
		if (type === P9_TCLUNK) {
			fids.delete(cur.u32());
			return reply(tag, P9_RCLUNK, new Uint8Array());
		}
		if (type === P9_TLOPEN) {
			const fid = cur.u32();
			const flags = cur.u32();
			const f = fids.get(fid);
			if (!f)
				return lerror(tag, EBADF);
			if (readOnly && (flags & 3) !== 0)
				return lerror(tag, EROFS);
			if ((flags & 0x200) !== 0) {
				needWrite();
				await folder.truncate(f.path, 0);
			}
			const st = await folder.stat(f.path);
			f.opened = true;
			const body = new Out();
			body.qid(qidOf(f.path, st));
			body.u32(0);
			return reply(tag, P9_RLOPEN, body.bytes());
		}
		if (type === P9_TLCREATE) {
			needWrite();
			const fid = cur.u32();
			const name = cur.str();
			cur.u32();
			cur.u32();
			cur.u32();
			const f = fids.get(fid);
			if (!f)
				return lerror(tag, EBADF);
			const path = join(f.path, name);
			if (path === null)
				return lerror(tag, EINVAL);
			await folder.create(path);
			f.path = path;
			f.opened = true;
			const st = await folder.stat(path);
			const body = new Out();
			body.qid(qidOf(path, st));
			body.u32(0);
			return reply(tag, P9_RLCREATE, body.bytes());
		}
		if (type === P9_TREAD) {
			const fid = cur.u32();
			const offset = Number(cur.u64());
			const count = cur.u32();
			const f = fids.get(fid);
			if (!f)
				return lerror(tag, EBADF);
			const data = await folder.read(f.path, offset, count);
			const body = new Out();
			body.u32(data.length);
			body.push(data);
			return reply(tag, P9_RREAD, body.bytes());
		}
		if (type === P9_TWRITE) {
			needWrite();
			const fid = cur.u32();
			const offset = Number(cur.u64());
			const count = cur.u32();
			const data = cur.bytes(count);
			const f = fids.get(fid);
			if (!f)
				return lerror(tag, EBADF);
			const n = await folder.write(f.path, offset, data);
			const body = new Out();
			body.u32(n);
			return reply(tag, P9_RWRITE, body.bytes());
		}
		if (type === P9_TGETATTR) {
			const fid = cur.u32();
			cur.u64();
			const f = fids.get(fid);
			if (!f)
				return lerror(tag, EBADF);
			const st = await folder.stat(f.path);
			/* The VFS keeps file mode bits and uid 0. Other-write lets
			 * the logged-in user write the share; read-only still
			 * refuses the 9P write itself. */
			const mode = (st.dir ? S_IFDIR | 0o777 :
				st.lnk ? S_IFLNK | 0o777 : S_IFREG | 0o666);
			const body = new Out();
			body.u64(0x000007ffn);
			body.qid(qidOf(f.path, st));
			body.u32(mode);
			body.u32(0);
			body.u32(0);
			body.u64(st.dir ? 2n : 1n);
			body.u64(0n);
			body.u64(BigInt(st.size));
			body.u64(4096n);
			body.u64(BigInt(Math.ceil(st.size / 512)));
			for (let i = 0; i < 8; i++)
				body.u64(0n);
			body.u64(0n);
			body.u64(0n);
			return reply(tag, P9_RGETATTR, body.bytes());
		}
		if (type === P9_TSETATTR) {
			needWrite();
			const fid = cur.u32();
			const valid = cur.u32();
			cur.u32();
			cur.u32();
			cur.u32();
			const size = cur.u64();
			const f = fids.get(fid);
			if (!f)
				return lerror(tag, EBADF);
			if (valid & 8)
				await folder.truncate(f.path, Number(size));
			return reply(tag, P9_RSETATTR, new Uint8Array());
		}
		if (type === P9_TSTATFS) {
			cur.u32();
			const body = new Out();
			body.u32(0x01021997);
			body.u32(4096);
			body.u64(1024n);
			body.u64(512n);
			body.u64(512n);
			body.u64(128n);
			body.u64(64n);
			body.u64(1n);
			body.u32(255);
			return reply(tag, P9_RSTATFS, body.bytes());
		}
		if (type === P9_TMKDIR) {
			needWrite();
			const dfid = cur.u32();
			const name = cur.str();
			cur.u32();
			cur.u32();
			const f = fids.get(dfid);
			if (!f)
				return lerror(tag, EBADF);
			const path = join(f.path, name);
			if (path === null)
				return lerror(tag, EINVAL);
			await folder.mkdir(path);
			const st = await folder.stat(path);
			const body = new Out();
			body.qid(qidOf(path, st));
			return reply(tag, P9_RMKDIR, body.bytes());
		}
		if (type === P9_TUNLINKAT) {
			needWrite();
			const dfid = cur.u32();
			const name = cur.str();
			const flags = cur.u32();
			const f = fids.get(dfid);
			if (!f)
				return lerror(tag, EBADF);
			const path = join(f.path, name);
			if (path === null)
				return lerror(tag, EINVAL);
			await folder.unlink(path, Boolean(flags & 0x200));
			return reply(tag, P9_RUNLINKAT, new Uint8Array());
		}
		if (type === P9_TRENAMEAT) {
			needWrite();
			const oldfid = cur.u32();
			const oldname = cur.str();
			const newfid = cur.u32();
			const newname = cur.str();
			const a = fids.get(oldfid);
			const b = fids.get(newfid);
			if (!a || !b)
				return lerror(tag, EBADF);
			const from = join(a.path, oldname);
			const to = join(b.path, newname);
			if (from === null || to === null)
				return lerror(tag, EINVAL);
			await folder.rename(from, to);
			return reply(tag, P9_RRENAMEAT, new Uint8Array());
		}
		if (type === P9_TRENAME) {
			needWrite();
			const fid = cur.u32();
			const dfid = cur.u32();
			const name = cur.str();
			const f = fids.get(fid);
			const d = fids.get(dfid);
			if (!f || !d)
				return lerror(tag, EBADF);
			const to = join(d.path, name);
			if (to === null)
				return lerror(tag, EINVAL);
			await folder.rename(f.path, to);
			f.path = to;
			return reply(tag, P9_RRENAME, new Uint8Array());
		}
		if (type === P9_TLINK) {
			needWrite();
			return lerror(tag, EPERM);
		}
		if (type === P9_TSYMLINK) {
			needWrite();
			const dfid = cur.u32();
			const name = cur.str();
			const target = cur.str();
			cur.u32();
			const f = fids.get(dfid);
			if (!f)
				return lerror(tag, EBADF);
			const path = join(f.path, name);
			if (path === null)
				return lerror(tag, EINVAL);
			await folder.symlink(path, target);
			const st = await folder.stat(path);
			const body = new Out();
			body.qid(qidOf(path, st));
			return reply(tag, P9_RSYMLINK, body.bytes());
		}
		if (type === P9_TREADLINK) {
			const fid = cur.u32();
			const f = fids.get(fid);
			if (!f)
				return lerror(tag, EBADF);
			const target = await folder.readlink(f.path);
			const body = new Out();
			body.str(target);
			return reply(tag, P9_RREADLINK, body.bytes());
		}
		if (type === P9_TREADDIR) {
			const fid = cur.u32();
			const offset = Number(cur.u64());
			const count = cur.u32();
			const f = fids.get(fid);
			if (!f)
				return lerror(tag, EBADF);
			const ents = await folder.readdir(f.path);
			const packed = new Out();
			for (let i = offset; i < ents.length; i++) {
				const st = await folder.stat(join(f.path, ents[i].name) ?? ents[i].name);
				const one = new Out();
				one.qid(qidOf(join(f.path, ents[i].name) || ents[i].name, st));
				one.u64(BigInt(i + 1));
				one.u8v(ents[i].dir ? 4 : 8);
				one.str(ents[i].name);
				const chunk = one.bytes();
				if (packed.n + chunk.length > count)
					break;
				packed.push(chunk);
			}
			const body = new Out();
			body.u32(packed.n);
			body.push(packed.bytes());
			return reply(tag, P9_RREADDIR, body.bytes());
		}
		return lerror(tag, ENOSYS);
	}

	return { handle };
}

export function memoryFolder(seed = {}) {
	const nodes = new Map([['', { dir: true, data: null, lnk: false }]]);

	function fail(errno) {
		throw Object.assign(new Error('fs'), { errno });
	}
	function get(path) {
		const n = nodes.get(path);
		if (!n)
			fail(ENOENT);
		return n;
	}

	for (const [name, text] of Object.entries(seed)) {
		nodes.set(name, { dir: false, lnk: false,
			data: new TextEncoder().encode(text) });
	}

	return {
		async stat(path) {
			const n = get(path);
			return { dir: n.dir, lnk: n.lnk, size: n.data ? n.data.length : 0 };
		},
		async readdir(path) {
			const n = get(path);
			if (!n.dir)
				fail(ENOTDIR);
			const prefix = path ? `${path}/` : '';
			const out = [];
			for (const key of nodes.keys()) {
				if (!key.startsWith(prefix) || key === path)
					continue;
				const rest = key.slice(prefix.length);
				if (rest && !rest.includes('/'))
					out.push({ name: rest, dir: nodes.get(key).dir });
			}
			return out;
		},
		async read(path, offset, count) {
			const n = get(path);
			if (n.dir)
				fail(EISDIR);
			const data = n.data ?? new Uint8Array();
			return data.subarray(offset, offset + count);
		},
		async write(path, offset, data) {
			const n = get(path);
			if (n.dir)
				fail(EISDIR);
			const next = new Uint8Array(Math.max(n.data.length, offset + data.length));
			next.set(n.data);
			next.set(data, offset);
			n.data = next;
			return data.length;
		},
		async create(path) {
			if (nodes.has(path))
				fail(EEXIST);
			const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
			if (!get(parent).dir)
				fail(ENOTDIR);
			nodes.set(path, { dir: false, lnk: false, data: new Uint8Array() });
		},
		async mkdir(path) {
			if (nodes.has(path))
				fail(EEXIST);
			nodes.set(path, { dir: true, lnk: false, data: null });
		},
		async unlink(path) {
			if (!nodes.has(path))
				fail(ENOENT);
			nodes.delete(path);
		},
		async rename(from, to) {
			const n = get(from);
			nodes.delete(from);
			nodes.set(to, n);
		},
		async truncate(path, size) {
			const n = get(path);
			const next = new Uint8Array(size);
			if (n.data)
				next.set(n.data.subarray(0, size));
			n.data = next;
		},
		async symlink(path, target) {
			nodes.set(path, { dir: false, lnk: true,
				data: new TextEncoder().encode(target) });
		},
		async readlink(path) {
			const n = get(path);
			if (!n.lnk)
				fail(EINVAL);
			return new TextDecoder().decode(n.data);
		},
		dump() {
			const out = {};
			for (const [k, n] of nodes) {
				if (k && !n.dir && !n.lnk)
					out[k] = new TextDecoder().decode(n.data);
			}
			return out;
		},
	};
}
