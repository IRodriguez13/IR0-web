// SPDX-License-Identifier: GPL-3.0-only
// One CPU of the machine: the imports that IR0's arch/wasm/host.h declares.

import { diskCall, diskSize, OP_FLUSH, OP_READ, OP_WRITE } from './disk-rpc.mjs';
import { jitImports } from './jit.mjs';
import { createLink } from './net.mjs';
import { p9Call } from './share-rpc.mjs';

const EIO = 5;

let ex;			/* the exports of the kernel */
let bytes, words;	/* its memory */
let diskRpc, shareRpc, epoch, cmdline, selfCpu, cpuCount;
let link = null;
let taskStart, userLoop;
let over = false;
/*
 * The page writes typed bytes here: this worker is often inside Atomics.wait
 * and cannot take a message until that wait ends.
 * Word 0: bytes written. Word 1: bytes read. Then the bytes.
 */
let keys, keyBytes;
/* Rows and columns of the page's terminal, written by the page. */
let winsize;
/* Linux input packets: two counters, then 12-byte records (type, code, value). */
let input, inputRecs;
let sharedAt = 0n;
/*
 * By address of the task: its shadow stack pointer, and what resumes it. A
 * dead one stays until its address is of another.
 */
const tasks = new Map();
/*
 * Thrown through a stack that nobody goes back to, so that the engine has it
 * again at once: left suspended, some thousands of them stop the machine.
 */
const DROPPED = new Error('a dropped kernel stack');

function fail(e) {
	if (over || e === DROPPED)
		return;
	over = true;
	postMessage({ error: String(e.stack || e) });
}

/* Not from inside the import: that would nest a stack in another's. */
function begin(entry, sp, arg) {
	queueMicrotask(() => {
		ex.__stack_pointer.value = sp;
		entry(arg).then(() => fail(new Error('a kernel stack returned')), fail);
	});
}

function hostSwitch(prev, next, sp) {
	const from = { sp: ex.__stack_pointer.value };
	const stopped = new Promise((resolve, reject) => {
		from.resume = resolve;
		from.drop = reject;
	});

	/* 0 is the boot stack, that nobody goes back to. */
	if (prev)
		tasks.set(prev, from);
	if (sp) {
		tasks.get(next)?.drop(DROPPED);
		tasks.delete(next);
		begin(taskStart, sp, prev);
	} else {
		const to = tasks.get(next);

		if (!to)
			throw new Error(`switch to a task that never ran: ${next.toString(16)}`);
		tasks.delete(next);
		to.resume(prev);
	}
	return stopped.then((last) => {
		ex.__stack_pointer.value = from.sp;
		return last;
	});
}

function hostUser(task, sp) {
	begin(userLoop, sp);
	throw DROPPED;
}

function clockNs() {
	return BigInt(Math.floor((performance.timeOrigin - epoch + performance.now()) * 1e6));
}

/* What takes no shared memory gets a copy. */
function copyOut(at, len) {
	return bytes.slice(Number(at), Number(at) + Number(len));
}

const decoder = new TextDecoder('utf-8', { fatal: false });

const imports = {
	switch: new WebAssembly.Suspending(hostSwitch),
	user: hostUser,
	clock_ns: clockNs,
	realtime_ns: () => BigInt(Date.now()) * 1000000n,
	wait: (any) => { Atomics.wait(words, Number(any) / 4, 0); },
	timer_kick: (change) => { Atomics.notify(words, Number(change) / 4); },
	cmdline: (buf, size) => {
		const text = new TextEncoder().encode(cmdline).subarray(0, Number(size) - 1);

		bytes.set(text, Number(buf));
		bytes[Number(buf) + text.length] = 0;
		return BigInt(text.length);
	},
	random: (buf, len) => {
		for (let at = 0; at < Number(len); at += 65536)
			bytes.set(crypto.getRandomValues(new Uint8Array(
				Math.min(65536, Number(len) - at))), Number(buf) + at);
	},
	console_write: (buf, len) => {
		postMessage({ console: decoder.decode(copyOut(buf, len), { stream: true }) });
	},
	winsize: () => {
		if (!winsize)
			return 0;
		return ((Atomics.load(winsize, 0) & 0xffff) << 16) |
			(Atomics.load(winsize, 1) & 0xffff);
	},
	console_read: () => {
		if (!keys)
			return -1;
		const wrote = Atomics.load(keys, 0);
		const read = Atomics.load(keys, 1);

		if (read === wrote)
			return -1;
		const b = keyBytes[read % keyBytes.length];

		Atomics.store(keys, 1, read + 1);
		return b;
	},
	input_read: () => {
		if (!input)
			return -1n;
		const wrote = Atomics.load(input, 0);
		const read = Atomics.load(input, 1);

		if (read === wrote)
			return -1n;
		const at = (read % (inputRecs.length / 12)) * 12;
		const type = inputRecs[at] | (inputRecs[at + 1] << 8);
		const code = inputRecs[at + 2] | (inputRecs[at + 3] << 8);
		const value = inputRecs[at + 4] | (inputRecs[at + 5] << 8) |
			(inputRecs[at + 6] << 16) | (inputRecs[at + 7] << 24);

		Atomics.store(input, 1, read + 1);
		return BigInt(type) | (BigInt(code) << 16n) |
			(BigInt(value >>> 0) << 32n);
	},
	cpu_count: () => cpuCount,
	cpu_self: () => selfCpu,
	cpu_start: (cpu) => {
		if (cpu <= 0 || cpu >= cpuCount)
			return -1;
		postMessage({ startCpu: cpu });
		return 0;
	},
	disk_size: (unit) => diskSize(diskRpc, unit),
	disk_read: (unit, offset, buf, len) =>
		diskCall(diskRpc, null, OP_READ, unit, offset, buf, Number(len)),
	disk_write: (unit, offset, buf, len) =>
		diskCall(diskRpc, null, OP_WRITE, unit, offset, buf, Number(len)),
	disk_flush: (unit) =>
		diskCall(diskRpc, null, OP_FLUSH, unit, 0, 0, 0),
	share_present: () => shareRpc ? 1 : 0,
	p9_exchange: (inn, inLen, out, outLen) =>
		p9Call(shareRpc, null, inn, inLen, out, outLen),
	net_present: () => link ? 1 : 0,
	net_mac: (mac) => {
		bytes.set(link.mac, Number(mac));
	},
	net_send: (frame, len) => {
		if (!link)
			return -5;
		link.send(bytes.slice(Number(frame), Number(frame) + Number(len)));
		return 0;
	},
	net_recv: (frame, cap) => {
		if (!link)
			return 0;
		const got = link.recv();
		if (!got)
			return 0;
		const n = Math.min(got.length, Number(cap));
		bytes.set(got.subarray(0, n), Number(frame));
		return n;
	},
	exit: (status) => {
		over = true;
		postMessage({ exit: status });
		throw new Error('the machine is off');
	},
};

async function prepare(data) {
	({ epoch, cmdline } = data);
	selfCpu = data.cpu ?? 0;
	cpuCount = data.ncpu ?? 1;
	diskRpc = data.diskRpc;
	shareRpc = data.shareRpc ?? null;
	link = data.net ? createLink() : null;
	keys = new Int32Array(data.keyboard);
	keyBytes = new Uint8Array(data.keyboard, 8);
	if (data.input) {
		input = new Int32Array(data.input);
		inputRecs = new Uint8Array(data.input, 8);
	}
	if (data.winsize)
		winsize = new Int32Array(data.winsize);
	bytes = new Uint8Array(data.memory.buffer);
	words = new Int32Array(data.memory.buffer);
	const instance = await WebAssembly.instantiate(data.module,
		{ env: { memory: data.memory }, ir0: imports,
		  unkernel: jitImports(data.memory, () => ex) });

	ex = instance.exports;
	taskStart = WebAssembly.promising(ex.ir0_task_start);
	userLoop = WebAssembly.promising(ex.ir0_user_loop);
	if (selfCpu !== 0 && ex.ir0_cpu_stack_top)
		ex.__stack_pointer.value = ex.ir0_cpu_stack_top(selfCpu);
	sharedAt = ex.ir0_cpu_shared(selfCpu);
	const fb = selfCpu === 0 && ex.wasm_fb_info ? Number(ex.wasm_fb_info()) : 0;
	let screen;

	if (fb) {
		const info = new DataView(data.memory.buffer, fb, 24);

		screen = {
			base: Number(info.getBigUint64(0, true)),
			width: info.getUint32(8, true),
			height: info.getUint32(12, true),
			pitch: info.getUint32(16, true),
			bpp: info.getUint32(20, true),
		};
	}
	postMessage({ shared: sharedAt, fb: screen, cpu: selfCpu });
}

onmessage = ({ data }) => {
	if (data.start)
		WebAssembly.promising(ex.ir0_start)().catch(fail);
	else if (data.secondary)
		WebAssembly.promising(ex.ir0_secondary_start)().catch(fail);
	else
		prepare(data).catch(fail);
};
