#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Boot the page, type at BusyBox, then Reboot, Keep, empty disk and Reset.
// node tests/buttons.mjs [EVIDENCE_DIR]
// Needs `make install` with a kwemu kernel that reads the keyboard.

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WAIT_MS = 90000;
const SHELL = `/ir0:~\\$ /.test(document.getElementById('console').textContent)`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/* A real key: KeyboardEvent has both key and code, and a keyup follows. */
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

	async click(id) {
		await this.run(`document.getElementById('${id}').click()`);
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

	async restart(what) {
		await this.until(
			`document.getElementById('status').textContent === 'Loading...' ||
			 document.getElementById('console').textContent === ''`,
			`${what}: the machine stopped`, 15000);
		await this.shell(what);
	}

	async shell(what) {
		await this.until(`(${SHELL})`, what);
	}
}

async function test(page, url, evidence) {
	await page.call('Page.navigate', { url: `${url}?boot=0&mem=256` });
	await page.until("document.readyState === 'complete'", 'the page');
	await page.call('Runtime.enable');
	const claims = await page.run(`document.body.innerText`);
	if (/LXQt|Desktop/.test(claims))
		throw new Error('the page claims a desktop it cannot show');
	const live = await page.run(`['cpus','display','keep','empty','boot','reset']
		.every((id) => !document.getElementById(id).disabled)`);
	if (!live)
		throw new Error('a control that should work is disabled');
	const glOff = await page.run(`document.getElementById('gl').disabled &&
		document.getElementById('gl').title`);
	if (!glOff)
		throw new Error('GL must stay disabled: this demo has no GPU path');
	const liveShare = await page.run(`['share','share-path','share-ro','network']
		.every((id) => !document.getElementById(id).disabled)`);
	if (!liveShare)
		throw new Error('Share and Network should be usable');
	const networkBox = await page.run(`(() => {
		const box = document.getElementById('network');
		const label = box.parentElement;
		const text = [...label.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.includes('Network'));
		if (!text)
			return null;
		const range = document.createRange();
		range.selectNodeContents(text);
		const word = range.getBoundingClientRect();
		const tick = box.getBoundingClientRect();
		return { wordRight: word.right, tickLeft: tick.left, tickWidth: tick.width };
	})()`);
	if (!networkBox || networkBox.tickLeft < networkBox.wordRight || networkBox.tickWidth > 24)
		throw new Error('the Network checkbox should sit just to the right of Network');
	console.log('ok 1 - the page offers a shell; GL stays off');

	await page.click('boot');
	await page.until(
		`document.getElementById('console').textContent.length > 80 &&
		 !document.getElementById('console').textContent.startsWith('Click Boot')`,
		'boot text in the console');
	await page.shell('Boot reached a shell prompt');
	const boot = await page.consoleText();
	if (/ASSERT_PASS|KTM_SUITE_OK|SUITE_END|TEST_BEGIN|kernel\.ktest/.test(boot))
		throw new Error('the default kernel printed the test suite');
	const serialOnly = await page.run(`document.getElementById('screen').hidden &&
		!document.getElementById('console').hidden`);
	if (!serialOnly)
		throw new Error('the default session is not the serial console');
	await page.shot(evidence, '14-boot-prompt.png');
	console.log('ok 2 - Boot showed boot text, then a shell prompt');

	await page.type('x');
	await page.until(
		`/ir0:~\\$ x(?!x)/.test(document.getElementById('console').textContent)`,
		'one x after the prompt');
	const once = await page.consoleText();
	if (/ir0:~\$ xx/.test(once))
		throw new Error('the guest saw the key twice');
	await page.shot(evidence, '20-one-key.png');
	console.log('ok 3 - one key reached the guest once');
	await page.type('\n');

	await page.type('ls -la\n');
	await page.until(
		`/drwx/.test(document.getElementById('console').textContent)`,
		'the ls -la listing');
	await page.shot(evidence, '15-ls-la.png');
	console.log('ok 4 - ls -la printed a listing');

	await page.type('sudo id\n');
	await page.until(
		`/password for ir0/.test(document.getElementById('console').textContent)`,
		'the sudo password prompt');
	await page.type('ir0\n');
	await page.until(
		`document.getElementById('console').textContent.includes('uid=0(root)')`,
		'sudo id as root');
	await page.shot(evidence, '16-sudo-id.png');
	console.log('ok 5 - sudo id raised privileges');

	await page.type('echo kept-on-disk > /home/ir0/ir0-keep\n');
	await sleep(400);
	await page.type('cat /home/ir0/ir0-keep\n');
	await page.until(
		`document.getElementById('console').textContent.includes('kept-on-disk')`,
		'the file written on the kept disk');
	console.log('ok 6 - Keep changes: a file was written');

	await page.click('reboot');
	await page.restart('Reboot reached a shell prompt');
	await page.type('cat /home/ir0/ir0-keep\n');
	await page.until(
		`document.getElementById('console').textContent.includes('kept-on-disk')`,
		'the kept file after Reboot');
	await page.shot(evidence, '08-reboot-keep.png');
	console.log('ok 7 - Reboot kept the file in this browser');

	await page.run("document.getElementById('empty').checked = true");
	await page.click('reboot');
	await page.restart('empty disk reached a shell prompt');
	await page.type('cat /home/ir0/ir0-keep\n');
	await sleep(800);
	const afterEmpty = await page.consoleText();
	if (afterEmpty.includes('kept-on-disk'))
		throw new Error('Start from an empty disk still showed the kept file');
	await page.shot(evidence, '09-empty-disk.png');
	console.log('ok 8 - Start from an empty disk dropped the kept file');

	await page.run("document.getElementById('empty').checked = false");
	await page.type('echo reset-marker > /home/ir0/ir0-keep\n');
	await sleep(400);
	await page.click('reset');
	await page.restart('Reset reached a shell prompt');
	await page.type('cat /home/ir0/ir0-keep\n');
	await sleep(800);
	const afterReset = await page.consoleText();
	if (afterReset.includes('reset-marker') || afterReset.includes('kept-on-disk'))
		throw new Error('Reset still showed a kept file');
	await page.shot(evidence, '10-reset.png');
	console.log('ok 9 - Reset forgot the changes kept in this browser');

	await page.run("document.getElementById('keep').checked = false");
	await page.type('echo lost-without-keep > /home/ir0/ir0-keep\n');
	await sleep(400);
	await page.click('reboot');
	await page.restart('reboot without Keep reached a shell prompt');
	await page.type('cat /home/ir0/ir0-keep\n');
	await sleep(800);
	const afterNoKeep = await page.consoleText();
	if (afterNoKeep.includes('lost-without-keep'))
		throw new Error('Keep changes was off and the file was still there');
	await page.run("document.getElementById('keep').checked = true");
	await page.shot(evidence, '24-keep-off.png');
	console.log('ok 10 - Keep changes off dropped the file on Reboot');

	await page.run("document.getElementById('cpus').value = 8");
	await page.click('reboot');
	await page.restart('eight CPUs reached a shell prompt');
	await page.type('cat /proc/cpuinfo\n');
	await page.until(
		`/processor\\s*:\\s*7/.test(document.getElementById('console').textContent)`,
		'/proc/cpuinfo processor 7');
	const cpuinfo = await page.consoleText();
	const processors = [...cpuinfo.matchAll(/processor\s*:\s*(\d+)/g)]
		.map((m) => m[1]);
	for (let i = 0; i < 8; i++) {
		if (!processors.includes(String(i)))
			throw new Error(`CPUs=8 did not bring processor ${i} online: ${processors}`);
	}
	await page.type('nproc\n');
	await page.until(
		`/ir0:~\\$ nproc\\n8\\n/.test(document.getElementById('console').textContent)`,
		'nproc printed 8');
	await page.shot(evidence, '8-cpus.png');
	console.log('ok 11 - CPUs=8: the guest saw processors 0 through 7, and nproc printed 8');

	await page.run(`document.getElementById('display').value = '800x600';
		document.getElementById('display').dispatchEvent(new Event('change'));`);
	const fbOn = await page.run(`!document.getElementById('screen').hidden &&
		document.getElementById('console').hidden`);
	if (!fbOn)
		throw new Error('Display 800x600 did not switch to the framebuffer');
	const box = await page.run(`(() => {
		const r = document.getElementById('screen').getBoundingClientRect();
		return { w: Math.round(r.width), h: Math.round(r.height) };
	})()`);
	if (box.w < 790 || box.h < 590)
		throw new Error(`Display canvas was scaled down to ${box.w}x${box.h}`);
	await page.type('clear\n');
	await sleep(300);
	await page.type('cat /proc/cpuinfo\n');
	await sleep(800);
	await page.shot(evidence, '25-display-cpuinfo.png');
	console.log('ok 12 - Display 800x600 showed the framebuffer session');
}

const evidence = process.argv[2];
if (evidence)
	mkdirSync(evidence, { recursive: true });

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
	await test(page, url, evidence);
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
