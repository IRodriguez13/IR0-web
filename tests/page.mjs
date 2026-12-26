#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Open the page in a headless Chrome and use it: node tests/page.mjs [PNG]
// Needs tools/install.py to have run. Nothing outside a temporary profile.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WAIT_MS = 30000;
const FIRST_PROGRAM = '/sbin/init loaded (PID 1)';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* The first match of @what in what @child says. */
function said(child, stream, what) {
	return new Promise((resolve, reject) => {
		let text = '';

		child[stream].on('data', (d) => {
			text += d;
			const m = what.exec(text);
			if (m)
				resolve(m[1]);
		});
		child.on('exit', () => reject(new Error(`ended early: ${text}`)));
		child.on('error', reject);
	});
}

class Page {
	static async open(browser) {
		const page = new Page();

		page.socket = new WebSocket(browser);
		page.calls = new Map();
		page.next = 1;
		await new Promise((resolve, reject) => {
			page.socket.onopen = resolve;
			page.socket.onerror = reject;
		});
		page.socket.onmessage = ({ data }) => {
			const { id, result, error } = JSON.parse(data);
			const call = page.calls.get(id);
			if (call)
				error ? call.reject(new Error(error.message)) : call.resolve(result);
			page.calls.delete(id);
		};
		const { targetId } = await page.call('Target.createTarget',
			{ url: 'about:blank' });
		page.session = (await page.call('Target.attachToTarget',
			{ targetId, flatten: true })).sessionId;
		await page.call('Emulation.setDeviceMetricsOverride',
			{ width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
		return page;
	}

	call(method, params = {}) {
		const id = this.next++;

		this.socket.send(JSON.stringify({ id, method, params, sessionId: this.session }));
		return new Promise((resolve, reject) => this.calls.set(id, { resolve, reject }));
	}

	async run(expression) {
		const { result, exceptionDetails } = await this.call('Runtime.evaluate',
			{ expression, awaitPromise: true, returnByValue: true });

		if (exceptionDetails)
			throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
		return result.value;
	}

	async until(expression, what) {
		for (const end = Date.now() + WAIT_MS; Date.now() < end; await sleep(50)) {
			if (await this.run(expression).catch(() => false))
				return;
		}
		throw new Error(`${what}: not in ${WAIT_MS / 1000} s; the page says:\n` +
			await this.run('document.body.innerText.slice(-1500)'));
	}

	click(id) {
		return this.run(`document.getElementById('${id}').click()`);
	}

	async booted(what) {
		await this.until(`document.getElementById('console').textContent.includes(${JSON.stringify(FIRST_PROGRAM)})`, what);
		await this.until("!document.getElementById('boot').disabled", `${what}, its end`);
	}
}

/* Write, close, open again: as a reload of the page does. */
const DISK_TEST = `(async () => {
	const source = \`
		import { Disk, BLOCK } from '\${location.origin}/disk.mjs';
		const open = (id, forget, keep = true) => Disk.open(
			{ image: new ArrayBuffer(10 * BLOCK + 512), id, keep, forget });
		const bad = [];
		const is = (what, ok) => { if (!ok) bad.push(what); };
		try {
			let d = await open('a', true);
			d.write(BLOCK - 512, new Uint8Array(1024).fill(7));
			d.write(10 * BLOCK, new Uint8Array(512).fill(9));
			d.flush(); d.close();
			d = await open('a', false);
			is('kept', d.bytes[BLOCK - 512] === 7 && d.bytes[BLOCK + 511] === 7);
			is('only that', d.bytes[BLOCK - 513] === 0 && d.bytes[BLOCK + 512] === 0);
			is('last block', d.bytes[10 * BLOCK + 511] === 9);
			is('told', d.notice.includes('12 KiB'));
			let held = '';
			await open('a', false).catch((e) => { held = e.message; });
			is('one user', held.includes('another tab'));
			d.close();
			d = await open('a', false, false);
			is('not asked for', d.bytes[BLOCK] === 0);
			d = await open('b', false);
			is('another image', d.bytes[BLOCK] === 0 && d.notice.includes('dropped'));
			d.write(0, new Uint8Array(512).fill(5)); d.close();
			d = await open('b', true);
			is('forgotten', d.bytes[0] === 0 && d.notice === '');
			d.close();
		} catch (e) { bad.push(String(e)); }
		postMessage(bad.join(', '));
	\`;
	const w = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })), { type: 'module' });
	return new Promise((resolve) => {
		w.onmessage = (e) => { w.terminate(); resolve(e.data); };
		w.onerror = (e) => resolve('worker: ' + e.message);
	});
})()`;

async function test(page, url, png) {
	await page.call('Page.navigate', { url: `${url}?boot=0` });
	await page.until("document.readyState === 'complete'", 'the page');
	const bad = await page.run(DISK_TEST);
	if (bad)
		throw new Error(`disk: ${bad}`);
	console.log('ok 1 - the disk keeps its changes');

	await page.call('Page.navigate', { url });
	await page.booted('boot');
	console.log('ok 2 - it boots to the first program');
	if (png) {
		const { data } = await page.call('Page.captureScreenshot');
		writeFileSync(png, Buffer.from(data, 'base64'));
	}

	await page.click('boot');
	await page.booted('Boot');
	await page.click('reset');
	await page.booted('Reset');
	console.log('ok 3 - Boot again, and Reset');

	await page.call('Page.navigate', { url: `${url}?mem=64&keep=0` });
	await page.booted('64 MiB, nothing kept');
	console.log('ok 4 - options in the URL');
}

const profile = mkdtempSync(join(tmpdir(), 'ir0-web.'));
const children = [];
let status = 1;

try {
	const server = spawn('python3', [join(ROOT, 'tools/serve.py'), '--port', '0']);
	children.push(server);
	const url = await said(server, 'stdout', /(http:\S+)/);
	const chrome = spawn(process.env.CHROME ?? 'google-chrome', ['--headless=new',
		'--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`,
		'--remote-debugging-port=0', 'about:blank'], { detached: true });
	children.push(chrome);
	const page = await Page.open(await said(chrome, 'stderr', /DevTools listening on (\S+)/));
	await test(page, url, process.argv[2]);
	page.socket.close();
	status = 0;
} catch (e) {
	console.log(`not ok - ${e.message}`);
} finally {
	await Promise.all(children.map((c) => new Promise((resolve) => {
		c.removeAllListeners('exit');
		c.on('exit', resolve);
		// Chrome is several processes: its group, or some still write.
		c.spawnargs.includes('--headless=new') ? process.kill(-c.pid, 'SIGKILL') : c.kill();
	})));
	rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
process.exit(status);
