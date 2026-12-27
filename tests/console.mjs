// SPDX-License-Identifier: GPL-3.0-only
// Tab, Ctrl+L and clear redraw the serial console instead of repeating the prompt.
// node tests/console.mjs

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WAIT_MS = 90000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
		const { targetId } = await page.call('Target.createTarget', { url: 'about:blank' });
		page.session = (await page.call('Target.attachToTarget',
			{ targetId, flatten: true })).sessionId;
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
			await this.run('document.getElementById("console").textContent.slice(-1500)'));
	}

	async key(code, key, down = true) {
		await this.call('Input.dispatchKeyEvent', {
			type: down ? 'keyDown' : 'keyUp', code, key,
		});
	}

	async tap(code, key) {
		await this.key(code, key, true);
		await this.key(code, key, false);
		await sleep(40);
	}

	async type(text) {
		for (const ch of text) {
			if (ch === '\n')
				await this.tap('Enter', 'Enter');
			else if (ch === ' ')
				await this.tap('Space', ' ');
			else
				await this.tap('Key' + ch.toUpperCase(), ch);
		}
	}

	text() {
		return this.run("document.getElementById('console').textContent");
	}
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
	await page.call('Page.navigate', { url: `${url}?boot=0&keep=0&mem=256` });
	await page.until("document.readyState === 'complete'", 'the page');
	await page.call('Runtime.enable');
	await page.run("document.getElementById('boot').click()");
	await page.until(`/ir0:~\\$ /.test(document.getElementById('console').textContent)`,
		'the shell prompt');

	await page.type('echo keepme\n');
	await page.until(`document.getElementById('console').textContent.includes('keepme')`,
		'echo output');
	await page.type('ech');
	await page.tap('Tab', 'Tab');
	await sleep(500);
	let text = await page.text();
	if (/echir0:~\$/.test(text))
		throw new Error('Tab printed the prompt again:\n' + text.slice(-300));
	if (!/ir0:~\$ echo $/.test(text) && !text.endsWith('ir0:~$ echo '))
		throw new Error('Tab did not complete echo:\n' + text.slice(-300));
	console.log('ok 1 - Tab completes the command on the same prompt');

	await page.key('ControlLeft', 'Control', true);
	await page.tap('KeyL', 'l');
	await page.key('ControlLeft', 'Control', false);
	await sleep(500);
	text = await page.text();
	if (text.includes('keepme') || text.includes('BusyBox'))
		throw new Error('Ctrl+L left the old text:\n' + text.slice(-300));
	if (!/ir0:~\$ echo /.test(text))
		throw new Error('Ctrl+L did not redraw the prompt:\n' + text.slice(-300));
	console.log('ok 2 - Ctrl+L clears the console and redraws the prompt');

	await page.tap('Enter', 'Enter');
	await page.until(`document.getElementById('console').textContent.trimEnd().endsWith('ir0:~$')`,
		'the command after Ctrl+L');
	await page.type('echo gone\n');
	await page.until(`document.getElementById('console').textContent.includes('gone')`,
		'text before clear');
	await page.type('clear\n');
	await sleep(600);
	text = await page.text();
	if (text.includes('gone') || text.includes('keepme') || text.includes('BusyBox'))
		throw new Error('clear left the old text:\n' + text.slice(-300));
	if (!text.includes('ir0:~$'))
		throw new Error('clear did not leave a prompt:\n' + text.slice(-300));
	console.log('ok 3 - clear removes the old text');
	page.socket.close();
	status = 0;
} catch (e) {
	console.log(`not ok - ${e.message}`);
} finally {
	await Promise.all(children.map((c) => new Promise((resolve) => {
		c.removeAllListeners('exit');
		c.on('exit', resolve);
		c.spawnargs.includes('--headless=new') ? process.kill(-c.pid, 'SIGKILL') : c.kill();
	})));
	rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
process.exit(status);
