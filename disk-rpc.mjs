// SPDX-License-Identifier: GPL-3.0-only
// The disk lives on its own worker: OPFS gives the file to one of them.
// A CPU asks, then waits on this buffer until that worker answers.
//
// Word 0 lock, 1 state, 2 op, 3 unit, 4 length, 5 result.
// Then 64-bit offset, buffer address, and the disk size once it is open.

export const RPC_BYTES = 64;
export const RPC_LOCK = 0;
export const RPC_STATE = 1;
export const RPC_OP = 2;
export const RPC_UNIT = 3;
export const RPC_LEN = 4;
export const RPC_RESULT = 5;
export const RPC_OFFSET = 4;	/* BigInt64 */
export const RPC_BUF = 5;
export const RPC_SIZE = 6;
export const OP_READ = 1;
export const OP_WRITE = 2;
export const OP_FLUSH = 3;
const EIO = 5;

function views(sab) {
	return {
		i32: new Int32Array(sab),
		i64: new BigInt64Array(sab),
	};
}

function lock(i32) {
	for (;;) {
		if (Atomics.compareExchange(i32, RPC_LOCK, 0, 1) === 0)
			return;
		Atomics.wait(i32, RPC_LOCK, 1);
	}
}

function unlock(i32) {
	Atomics.store(i32, RPC_LOCK, 0);
	Atomics.notify(i32, RPC_LOCK);
}

/* @memory is the kernel's, @op one of the three above. */
export function diskCall(sab, memory, op, unit, offset, buf, len) {
	const { i32, i64 } = views(sab);

	lock(i32);
	Atomics.store(i32, RPC_OP, op);
	Atomics.store(i32, RPC_UNIT, unit);
	Atomics.store(i32, RPC_LEN, len);
	i64[RPC_OFFSET] = BigInt(offset);
	i64[RPC_BUF] = BigInt(buf);
	Atomics.store(i32, RPC_STATE, 1);
	Atomics.notify(i32, RPC_STATE);
	while (Atomics.load(i32, RPC_STATE) !== 2)
		Atomics.wait(i32, RPC_STATE, Atomics.load(i32, RPC_STATE));
	const result = Atomics.load(i32, RPC_RESULT);

	Atomics.store(i32, RPC_STATE, 0);
	Atomics.notify(i32, RPC_STATE);
	unlock(i32);
	return result;
}

export function diskSize(sab, unit) {
	if (unit !== 0)
		return 0n;
	return views(sab).i64[RPC_SIZE];
}

export function serveDisk(sab, memory, disk) {
	const { i32, i64 } = views(sab);
	const bytes = () => new Uint8Array(memory.buffer);

	i64[RPC_SIZE] = BigInt(disk.size);
	Atomics.store(i32, RPC_STATE, 0);
	for (;;) {
		while (Atomics.load(i32, RPC_STATE) === 0)
			Atomics.wait(i32, RPC_STATE, 0);
		if (Atomics.load(i32, RPC_STATE) !== 1)
			continue;
		const op = Atomics.load(i32, RPC_OP);
		const unit = Atomics.load(i32, RPC_UNIT);
		const len = Atomics.load(i32, RPC_LEN);
		const offset = Number(i64[RPC_OFFSET]);
		const buf = Number(i64[RPC_BUF]);
		let result = 0;

		try {
			if (unit !== 0 || (op !== OP_FLUSH && !disk.has(offset, len)))
				result = -EIO;
			else if (op === OP_READ)
				bytes().set(disk.read(offset, len), buf);
			else if (op === OP_WRITE)
				disk.write(offset, bytes().slice(buf, buf + len));
			else if (op === OP_FLUSH)
				disk.flush();
			else
				result = -EIO;
		} catch {
			result = -EIO;
		}
		Atomics.store(i32, RPC_RESULT, result);
		Atomics.store(i32, RPC_STATE, 2);
		Atomics.notify(i32, RPC_STATE);
		while (Atomics.load(i32, RPC_STATE) === 2)
			Atomics.wait(i32, RPC_STATE, 2);
	}
}
