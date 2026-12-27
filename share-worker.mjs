// SPDX-License-Identifier: GPL-3.0-only
// Holds the host folder and answers 9P for the CPUs.

import { createP9, memoryFolder } from './p9.mjs';
import { handleFolder, serverFolder } from './share-fs.mjs';
import { serveP9 } from './share-rpc.mjs';

onmessage = async ({ data }) => {
	try {
		let folder;
		if (data.handle)
			folder = handleFolder(data.handle);
		else if (data.origin)
			folder = serverFolder(data.origin);
		else
			folder = memoryFolder(data.seed ?? {});
		const server = createP9(folder, { readOnly: Boolean(data.readOnly) });
		postMessage({ ready: true });
		await serveP9(data.rpc, data.memory, server);
	} catch (e) {
		postMessage({ error: String(e.stack || e) });
	}
};
