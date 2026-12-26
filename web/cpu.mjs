// SPDX-License-Identifier: GPL-3.0-only
// The CPU of the machine: the imports that IR0's arch/wasm/host.h declares.

import { Disk } from './disk.mjs';

const EIO = 5;

let ex;			/* the exports of the kernel */
let bytes, words;	/* its memory */
let disk, epoch, cmdline;
let taskStart, userLoop;
let over = false;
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

/* 0, or -EIO if it is not on the disk or the browser refuses it. */
function diskDo(unit, offset, len, what) {
	if (unit !== 0 || !disk.has(Number(offset), Number(len)))
		return -EIO;
	try {
		what(Number(offset), Number(len));
		return 0;
	} catch (e) {
		postMessage({ notice: `disk: ${e.message}` });
		return -EIO;
	}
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
	console_read: () => -1,
	disk_size: (unit) => BigInt(unit === 0 ? disk.size : 0),
	disk_read: (unit, offset, buf, len) => diskDo(unit, offset, len,
		(at, n) => bytes.set(disk.bytes.subarray(at, at + n), Number(buf))),
	disk_write: (unit, offset, buf, len) => diskDo(unit, offset, len,
		(at) => disk.write(at, copyOut(buf, len))),
	disk_flush: (unit) => diskDo(unit, 0, 0, () => disk.flush()),
	exit: (status) => {
		over = true;
		disk.close();
		postMessage({ exit: status });
		throw new Error('the machine is off');
	},
};

async function prepare(data) {
	({ epoch, cmdline } = data);
	disk = await Disk.open(data.disk);
	if (disk.notice)
		postMessage({ notice: disk.notice });
	bytes = new Uint8Array(data.memory.buffer);
	words = new Int32Array(data.memory.buffer);
	const instance = await WebAssembly.instantiate(data.module,
		{ env: { memory: data.memory }, ir0: imports });

	ex = instance.exports;
	taskStart = WebAssembly.promising(ex.ir0_task_start);
	userLoop = WebAssembly.promising(ex.ir0_user_loop);
	postMessage({ shared: ex.ir0_cpu_shared(0) });
}

onmessage = ({ data }) => {
	if (data.start)
		WebAssembly.promising(ex.ir0_start)().catch(fail);
	else
		prepare(data).catch(fail);
};
