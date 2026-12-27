#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Network and Share a folder: guest commands, not just the bar labels.
// node tests/share-net.mjs [EVIDENCE_DIR]

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WAIT_MS = 90000;
const SHELL = `/ir0:~\\$ /.test(document.getElementById('console').textContent)`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stroke = `(ch) => {
	const codes = {
		' ': 'Space', '\\n': 'Enter', '-': 'Minus', '/': 'Slash', '.': 'Period',
		'>': 'Period', '=': 'Equal',
	};
	const shifted = ch === '>' || (ch >= 'A' && ch <= 'Z');
	const code = codes[ch] ||
		(ch >= 'a' && ch <= 'z' ? 'Key' + ch.toUpperCase() :
		 ch >= 'A' && ch <= 'Z' ? 'Key' + ch :
		 ch >= '0' && ch <= '9' ? 'Digit' + ch : '');
	const send = (type, key, code, shift) => window.dispatchEvent(
		new KeyboardEvent(type, { key, code, shiftKey: !!shift,
			bubbles: true, cancelable: true }));
	if (shifted)
		send('keydown', 'Shift', 'ShiftLeft', true);
	send('keydown', ch === '\\n' ? 'Enter' : ch, code, shifted);
	send('keyup', ch === '\\n' ? 'Enter' : ch, code, shifted);
	if (shifted)
		send('keyup', 'Shift', 'ShiftLeft', false);
}`;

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
			{ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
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

	async until(expression, what, wait = WAIT_MS) {
		for (const end = Date.now() + wait; Date.now() < end; await sleep(50)) {
			if (await this.run(expression).catch(() => false))
				return;
		}
		throw new Error(`${what}: not in ${wait / 1000} s; the page says:\n` +
			await this.run('document.body.innerText.slice(-2500)'));
	}

	async type(text) {
		await this.run(`(document.getElementById('screen').hidden
			? document.getElementById('console')
			: document.getElementById('screen')).focus()`);
		for (const ch of text) {
			await this.run(`(${stroke})(${JSON.stringify(ch)})`);
			await sleep(40);
		}
	}

	consoleText() {
		return this.run("document.getElementById('console').textContent");
	}

	async shot(dir, name) {
		if (!dir)
			return;
		const { data } = await this.call('Page.captureScreenshot');
		writeFileSync(join(dir, name), Buffer.from(data, 'base64'));
	}
}

async function boot(page, url, query) {
	await page.call('Page.navigate', { url: `${url}?boot=0&mem=256&keep=0&${query}` });
	await page.until("document.readyState === 'complete'", 'the page');
	await page.call('Runtime.enable');
	await page.run("document.getElementById('boot').click()");
	await page.until(SHELL, 'shell');
}

async function cmd(page, line, needle) {
	const before = (await page.consoleText()).length;
	await page.type(`${line}\n`);
	await page.until(
		`document.getElementById('console').textContent.slice(${before}).includes(${JSON.stringify(needle)})`,
		`${line} -> ${needle}`);
}

async function withChrome(fn) {
	const profile = mkdtempSync(join(tmpdir(), 'ir0-web.'));
	const children = [];
	try {
		const chrome = spawn(process.env.CHROME ?? 'google-chrome', ['--headless=new',
			'--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`,
			'--remote-debugging-port=0', 'about:blank'], { detached: true });
		children.push(chrome);
		const page = await Page.open(await said(chrome, 'stderr', /DevTools listening on (\S+)/));
		await fn(page);
		page.socket.close();
	} finally {
		await Promise.all(children.map((c) => new Promise((resolve) => {
			c.removeAllListeners('exit');
			c.on('exit', resolve);
			c.spawnargs.includes('--headless=new') ? process.kill(-c.pid, 'SIGKILL') : c.kill();
		})));
		rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
	}
}

const evidence = process.argv[2];
if (evidence)
	mkdirSync(evidence, { recursive: true });

const shareDir = mkdtempSync(join(tmpdir(), 'ir0-share.'));
writeFileSync(join(shareDir, 'from-host.txt'), 'hello-from-host\n');
const children = [];
let status = 1;

try {
	const server = spawn('python3', [join(ROOT, 'tools/serve.py'), '--port', '0',
		'--share', shareDir]);
	children.push(server);
	const url = await said(server, 'stdout', /(http:\S+)/);

	await withChrome(async (page) => {
		await boot(page, url, '');
		await page.shot(evidence, '28-default-shell.png');
		console.log('ok 1 - default boot reaches the ir0 shell');
	});

	await withChrome(async (page) => {
		await page.call('Page.navigate', { url: `${url}?boot=0&keep=0` });
		await page.until("document.readyState === 'complete'", 'the page');
		await page.call('Runtime.enable');
		await page.run("document.getElementById('network').checked = true");
		await page.run("document.getElementById('boot').click()");
		await page.until(SHELL, 'Network checkbox reached a shell prompt');
		await cmd(page, 'ifconfig eth0', '10.0.2.15');
		console.log('ok 2 - the Network checkbox gave the guest eth0');
	});

	await withChrome(async (page) => {
		await boot(page, url, 'network=1');
		await cmd(page, 'ifconfig eth0', '10.0.2.15');
		await page.shot(evidence, '29-network-ifconfig.png');
		await page.type('sudo ping -c 1 10.0.2.2\n');
		await page.until(
			`/password|Password/.test(document.getElementById('console').textContent)`,
			'sudo password prompt');
		await page.type('ir0\n');
		await page.until(
			`document.getElementById('console').textContent.includes('1 packets received') ||
			 document.getElementById('console').textContent.includes('100% packet loss')`,
			'ping finished');
		const pingText = await page.consoleText();
		if (!pingText.includes('1 packets received'))
			throw new Error('ping did not receive a reply:\n' + pingText.slice(-800));
		await page.shot(evidence, '30-network-ping.png');
		if (evidence)
			writeFileSync(join(evidence, '30-network-ping.txt'), await page.consoleText());
		console.log('ok 3 - Network: eth0 has 10.0.2.15 and ping to 10.0.2.2 answered');
	});

	await withChrome(async (page) => {
		await boot(page, url, 'share=1');
		await cmd(page, 'ls /mnt/host', 'from-host.txt');
		await cmd(page, 'cat /mnt/host/from-host.txt', 'hello-from-host');
		writeFileSync(join(shareDir, 'from-host-again.txt'), 'later-from-host\n');
		await cmd(page, 'cat /mnt/host/from-host-again.txt', 'later-from-host');
		const beforeWrite = (await page.consoleText()).length;
		await page.type('echo hello-from-guest > /mnt/host/from-guest.txt\n');
		await page.until(
			`document.getElementById('console').textContent.slice(${beforeWrite}).includes('ir0:')`,
			'write finished');
		const afterWrite = (await page.consoleText()).slice(beforeWrite);
		if (/Permission denied|Read-only|can't create/.test(afterWrite))
			throw new Error('guest write to the share failed:\n' + afterWrite);
		await sleep(300);
		const hostSaw = readFileSync(join(shareDir, 'from-guest.txt'), 'utf8');
		if (!hostSaw.includes('hello-from-guest'))
			throw new Error(`host folder missing guest write: ${JSON.stringify(hostSaw)}`);
		await cmd(page, 'cat /mnt/host/from-guest.txt', 'hello-from-guest');
		await page.shot(evidence, '31-share-rw.png');
		if (evidence)
			writeFileSync(join(evidence, '31-share-rw.txt'), await page.consoleText());
		console.log('ok 4 - Share: host and guest see each other\'s files');
	});

	await withChrome(async (page) => {
		await boot(page, url, 'share=1&share_ro=1');
		await cmd(page, 'cat /mnt/host/from-host.txt', 'hello-from-host');
		const before = (await page.consoleText()).length;
		await page.type('echo nope > /mnt/host/ro-write.txt\n');
		await page.until(
			`/Read-only|read-only|Permission denied|cannot create/.test(
				document.getElementById('console').textContent.slice(${before}))`,
			'read-only write refused');
		await sleep(300);
		try {
			readFileSync(join(shareDir, 'ro-write.txt'));
			throw new Error('read-only share accepted a guest write');
		} catch (e) {
			if (e.code !== 'ENOENT')
				throw e;
		}
		await page.shot(evidence, '32-share-ro.png');
		if (evidence)
			writeFileSync(join(evidence, '32-share-ro.txt'), await page.consoleText());
		console.log('ok 5 - read-only share refused the guest write');
	});

	status = 0;
} catch (e) {
	console.log(`not ok - ${e.message}`);
} finally {
	await Promise.all(children.map((c) => new Promise((resolve) => {
		c.removeAllListeners('exit');
		c.on('exit', resolve);
		c.kill();
	})));
	rmSync(shareDir, { recursive: true, force: true });
}
process.exit(status);
