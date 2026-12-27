// SPDX-License-Identifier: GPL-3.0-only
// 9P messages between a CPU and the share worker. Same wait as the disk.

export const P9_RPC_BYTES = 64;
export const P9_MSG_MAX = 8192;
const LOCK = 0;
const STATE = 1;
const IN_LEN = 2;
const OUT_CAP = 3;
const RESULT = 4;
const IN_BUF = 4;	/* BigInt64 */
const OUT_BUF = 5;
const EIO = 5;
const ENODEV = 19;

function views(sab) {
	return { i32: new Int32Array(sab), i64: new BigInt64Array(sab) };
}

function lock(i32) {
	for (;;) {
		if (Atomics.compareExchange(i32, LOCK, 0, 1) === 0)
			return;
		Atomics.wait(i32, LOCK, 1);
	}
}

function unlock(i32) {
	Atomics.store(i32, LOCK, 0);
	Atomics.notify(i32, LOCK);
}

export function p9Call(sab, memory, inn, inLen, out, outLen) {
	if (!sab)
		return -ENODEV;
	const { i32, i64 } = views(sab);

	lock(i32);
	Atomics.store(i32, IN_LEN, Number(inLen));
	Atomics.store(i32, OUT_CAP, Number(outLen));
	i64[IN_BUF] = BigInt(inn);
	i64[OUT_BUF] = BigInt(out);
	Atomics.store(i32, STATE, 1);
	Atomics.notify(i32, STATE);
	while (Atomics.load(i32, STATE) !== 2)
		Atomics.wait(i32, STATE, Atomics.load(i32, STATE));
	const result = Atomics.load(i32, RESULT);
	if (result > 0 && memory) {
		/* The worker already wrote the reply into kernel memory. */
	}
	Atomics.store(i32, STATE, 0);
	Atomics.notify(i32, STATE);
	unlock(i32);
	return result;
}

export async function serveP9(sab, memory, server) {
	const { i32, i64 } = views(sab);
	const bytes = () => new Uint8Array(memory.buffer);

	Atomics.store(i32, STATE, 0);
	for (;;) {
		while (Atomics.load(i32, STATE) === 0)
			Atomics.wait(i32, STATE, 0);
		if (Atomics.load(i32, STATE) !== 1)
			continue;
		const inLen = Atomics.load(i32, IN_LEN);
		const outCap = Atomics.load(i32, OUT_CAP);
		const inn = Number(i64[IN_BUF]);
		const out = Number(i64[OUT_BUF]);
		let result = -EIO;
		try {
			if (inLen <= 0 || inLen > P9_MSG_MAX || outCap <= 0)
				result = -EIO;
			else {
				const reply = await server.handle(bytes().slice(inn, inn + inLen));
				const n = Math.min(reply.length, outCap, P9_MSG_MAX);
				bytes().set(reply.subarray(0, n), out);
				result = reply.length;
			}
		} catch {
			result = -EIO;
		}
		Atomics.store(i32, RESULT, result);
		Atomics.store(i32, STATE, 2);
		Atomics.notify(i32, STATE);
		while (Atomics.load(i32, STATE) === 2)
			Atomics.wait(i32, STATE, 2);
	}
}
