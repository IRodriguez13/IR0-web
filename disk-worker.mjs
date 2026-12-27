// SPDX-License-Identifier: GPL-3.0-only
// The worker that holds the disk. CPUs talk to it through disk-rpc.mjs.

import { Disk } from './disk.mjs';
import { serveDisk } from './disk-rpc.mjs';

onmessage = async ({ data }) => {
	try {
		const disk = await Disk.open(data.disk);

		if (disk.notice)
			postMessage({ notice: disk.notice });
		postMessage({ ready: true, size: disk.size });
		serveDisk(data.rpc, data.memory, disk);
	} catch (e) {
		postMessage({ error: e.message || String(e) });
	}
};
