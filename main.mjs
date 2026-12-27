// SPDX-License-Identifier: GPL-3.0-only
// The page: its bar, its console, its screen, and the workers that are the machine.
// Options are in the URL too: ?keep=0 &empty=1 &mem=MIB &cmdline=TEXT &boot=0
// &debug=1 loads the kernel with the boot KTM suite (make kernel-debug).
// &cpus=N starts that many CPUs.

import {
	KEY, EV_KEY, EV_REL, EV_SYN, REL_X, REL_Y, REL_WHEEL,
	BTN_LEFT, BTN_RIGHT, BTN_MIDDLE,
} from './keymap.mjs';
import { RPC_BYTES } from './disk-rpc.mjs';
import { P9_RPC_BYTES } from './share-rpc.mjs';
import { Terminal } from './terminal.mjs';

const IMAGE = 'images/root.img';
/* Shared with the CPU worker: two counters and a ring of typed bytes. */
const KEY_BYTES = 4096;
/* Linux input packets: two counters and 12-byte records. */
const INPUT_RECORDS = 256;
const INPUT_BYTES = INPUT_RECORDS * 12;
const WASM_PAGE = 65536;
// --max-memory of IR0's scripts/make/platform/wasm-link.mk, in pages.
const MAX_PAGES = 262144n;
const MEM_MIB = { least: 64, usual: 256, most: 2048 };
const MAX_CPUS = 8;
/* Rows in word 0, columns in word 1. The kernel asks while a program runs. */
const sizeBuf = new SharedArrayBuffer(8);
const sizeWords = new Int32Array(sizeBuf);

const $ = (id) => document.getElementById(id);
const options = new URLSearchParams(location.search);

let machine = null;	/* workers while it is on */
let files = null;	/* the kernel and the disk, once loaded */
let shareHandle = null;	/* a picked directory, when the browser can give one */
let cellWidth = 12;

const terminal = new Terminal();

function status(text) {
	$('status').textContent = text;
}

/* How many letters fit in the console, so the guest terminal matches it. */
function publishSize() {
	const el = $('console');
	const px = Number($('text-size').value) || 20;

	el.style.fontSize = `${px}px`;
	const style = getComputedStyle(el);
	const line = parseFloat(style.lineHeight) || px * 1.3;
	const probe = document.createElement('span');
	probe.textContent = 'M'.repeat(40);
	probe.style.cssText = `position:absolute;visibility:hidden;font:${style.font}`;
	document.body.append(probe);
	const cell = probe.getBoundingClientRect().width / 40 || px * 0.6;
	probe.remove();
	cellWidth = cell;
	const cols = Math.max(20, Math.floor((el.clientWidth - 16) / cell));
	const rows = Math.max(8, Math.floor((el.clientHeight - 12) / line));

	Atomics.store(sizeWords, 0, rows);
	Atomics.store(sizeWords, 1, cols);
	placeCursor();
}

/* The block sits on the terminal cursor, which is where the prompt types. */
function placeCursor() {
	const view = $('console');
	const cursor = $('cursor');
	const line = parseFloat(getComputedStyle(view).lineHeight) || 26;

	if (!machine || view.hidden) {
		cursor.hidden = true;
		return;
	}
	cursor.hidden = false;
	cursor.style.width = `${cellWidth}px`;
	cursor.style.height = `${line}px`;
	cursor.style.left = `${8 + terminal.col * cellWidth}px`;
	cursor.style.top = `${6 + terminal.row * line}px`;
}

function queueInput(type, code, value) {
	if (!machine?.input || !code && type === EV_KEY)
		return;
	const i32 = machine.input.i32;
	const recs = machine.input.bytes;
	const wrote = Atomics.load(i32, 0);
	const read = Atomics.load(i32, 1);

	if (wrote - read >= INPUT_RECORDS)
		return;
	const at = (wrote % INPUT_RECORDS) * 12;

	recs[at] = type & 0xff;
	recs[at + 1] = type >> 8;
	recs[at + 2] = code & 0xff;
	recs[at + 3] = code >> 8;
	recs[at + 4] = value & 0xff;
	recs[at + 5] = (value >> 8) & 0xff;
	recs[at + 6] = (value >> 16) & 0xff;
	recs[at + 7] = (value >> 24) & 0xff;
	Atomics.store(i32, 0, wrote + 1);
	wake();
}

function wake() {
	if (!machine?.sharedWords)
		return;
	Atomics.store(machine.sharedWords, machine.sharedIndex, 1);
	Atomics.notify(machine.sharedWords, machine.sharedIndex);
}

function keyHeld(e, down) {
	if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' ||
			 e.target.tagName === 'TEXTAREA' || e.target.tagName === 'BUTTON'))
		return;
	const code = KEY[e.code];

	if (!code)
		return;
	e.preventDefault();
	queueInput(EV_KEY, code, down ? 1 : 0);
}

let pointer = { x: 0, y: 0 };

function onPointer(e) {
	const canvas = $('screen');

	if (canvas.hidden)
		return;
	const box = canvas.getBoundingClientRect();
	const x = Math.round((e.clientX - box.left) * canvas.width / box.width);
	const y = Math.round((e.clientY - box.top) * canvas.height / box.height);
	const dx = x - pointer.x;
	const dy = y - pointer.y;

	pointer = { x, y };
	if (dx)
		queueInput(EV_REL, REL_X, dx);
	if (dy)
		queueInput(EV_REL, REL_Y, dy);
	if (dx || dy)
		queueInput(EV_SYN, 0, 0);
}

function onButton(e, down) {
	const map = { 0: BTN_LEFT, 1: BTN_MIDDLE, 2: BTN_RIGHT };
	const btn = map[e.button];

	if (!btn || $('screen').hidden)
		return;
	e.preventDefault();
	queueInput(EV_KEY, btn, down ? 1 : 0);
}

function blit() {
	if (!machine?.fb || !machine.memory)
		return;
	const { base, width, height, pitch } = machine.fb;
	const canvas = $('screen');
	const ctx = canvas.getContext('2d');
	const img = ctx.createImageData(width, height);
	const src = new Uint8Array(machine.memory.buffer);
	let s, d = 0;

	for (let y = 0; y < height; y++) {
		s = base + y * pitch;
		for (let x = 0; x < width; x++, s += 4, d += 4) {
			img.data[d] = src[s + 2];
			img.data[d + 1] = src[s + 1];
			img.data[d + 2] = src[s];
			img.data[d + 3] = 255;
		}
	}
	ctx.putImageData(img, 0, 0);
	machine.frame = requestAnimationFrame(blit);
}

function print(text) {
	const view = $('console');
	const line = parseFloat(getComputedStyle(view).lineHeight) || 26;

	terminal.write(text);
	$('console-text').innerHTML = terminal.html();
	placeCursor();
	/* A full-screen program moves the cursor; keep that line in view. */
	const top = terminal.row * line;
	const bottom = top + line;
	if (bottom > view.scrollTop + view.clientHeight)
		view.scrollTop = bottom - view.clientHeight;
	else if (top < view.scrollTop)
		view.scrollTop = top;
}

function applyDisplay() {
	const wantFb = Boolean(machine?.fb && $('display').value);

	if (machine?.frame) {
		cancelAnimationFrame(machine.frame);
		machine.frame = 0;
	}
	$('screen').hidden = !wantFb;
	$('console').hidden = wantFb;
	placeCursor();
	if (wantFb) {
		$('screen').focus();
		blit();
	}
}

function turnOff() {
	if (machine?.frame)
		cancelAnimationFrame(machine.frame);
	machine?.cpus.forEach((w) => w.terminate());
	machine?.timers.forEach((w) => w.terminate());
	machine?.disk.terminate();
	machine?.share?.terminate();
	machine = null;
	$('screen').hidden = true;
	$('console').hidden = false;
	$('cursor').hidden = true;
	$('boot').disabled = false;
	$('reboot').disabled = true;
}

/* The ended disk worker may still hold the OPFS disk handle. */
function afterStop() {
	return new Promise((resolve) => setTimeout(resolve, 300));
}

function stopped(why) {
	turnOff();
	status(why);
}

/* What this browser lacks, or nothing. */
function missing() {
	if (!globalThis.crossOriginIsolated)
		return 'shared memory: this page is not cross-origin isolated';
	if (!('Suspending' in WebAssembly))
		return 'JSPI, WebAssembly\'s stack switching: try a current Chrome';
	try {
		new WebAssembly.Memory({ address: 'i64', initial: 1n });
	} catch {
		return '64-bit WebAssembly memory: try a current Chrome';
	}
	return '';
}

async function get(path) {
	const answer = await fetch(path);

	if (!answer.ok)
		throw new Error(`${path}: ${answer.status}; run make install`);
	return answer;
}

async function load() {
	const kernel = await get(options.get('debug') === '1' ?
		'ir0-debug.wasm' : 'ir0.wasm');
	const image = await (await get(IMAGE)).arrayBuffer();
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', image));

	return {
		module: await WebAssembly.compileStreaming(kernel),
		image,
		id: Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join(''),
	};
}

function memorySize() {
	const asked = parseInt(options.get('mem'), 10) || MEM_MIB.usual;

	return Math.min(Math.max(asked, MEM_MIB.least), MEM_MIB.most);
}

function cpuCount() {
	const asked = parseInt($('cpus').value, 10) || 1;

	return Math.min(Math.max(asked, 1), MAX_CPUS);
}

function ready(worker) {
	return new Promise((resolve, reject) => {
		const on = ({ data }) => {
			if (data.error) {
				worker.removeEventListener('message', on);
				reject(new Error(data.error));
			} else if (data.shared !== undefined || data.ready) {
				worker.removeEventListener('message', on);
				resolve(data);
			}
		};

		worker.addEventListener('message', on);
	});
}

async function boot(forget = false) {
	const keep = $('keep').checked;
	const ncpu = cpuCount();

	turnOff();
	$('boot').disabled = true;
	$('console').hidden = false;
	terminal.reset();
	$('console-text').textContent = '';
	$('cursor').hidden = true;
	status('Loading...');
	publishSize();
	await afterStop();
	const lack = missing();
	if (lack)
		return stopped(`This browser cannot run it. It lacks ${lack}.`);
	status('Loading...');
	files ??= await load();
	const memory = new WebAssembly.Memory({
		address: 'i64',
		initial: BigInt(memorySize() * 1024 * 1024 / WASM_PAGE),
		maximum: MAX_PAGES,
		shared: true,
	});
	const local = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
	const wantShare = Boolean(shareHandle) ||
		(local && (options.get('share') === '1' || $('share').dataset.on === '1'));
	const wantNet = $('network').checked || options.get('network') === '1';
	const disk = new Worker('disk-worker.mjs', { type: 'module' });
	const share = wantShare ? new Worker('share-worker.mjs', { type: 'module' }) : null;
	const cpus = Array.from({ length: ncpu },
		() => new Worker('cpu.mjs', { type: 'module' }));
	const timers = Array.from({ length: ncpu },
		() => new Worker('timer.js'));
	const keyboardBuf = new SharedArrayBuffer(8 + KEY_BYTES);
	const inputBuf = new SharedArrayBuffer(8 + INPUT_BYTES);
	const diskRpc = new SharedArrayBuffer(RPC_BYTES);
	const shareRpc = wantShare ? new SharedArrayBuffer(P9_RPC_BYTES) : null;
	// What performance.now() counts from differs between workers.
	const epoch = performance.timeOrigin;
	const mine = { disk, share, cpus, timers, memory, ncpu,
		keyboard: { i32: new Int32Array(keyboardBuf, 0, 2),
			bytes: new Uint8Array(keyboardBuf, 8) },
		input: { i32: new Int32Array(inputBuf, 0, 2),
			bytes: new Uint8Array(inputBuf, 8) },
		sharedWords: null, sharedIndex: 0, fb: null, frame: 0 };

	machine = mine;
	$('reboot').disabled = false;
	for (const w of [disk, share, ...cpus, ...timers].filter(Boolean)) {
		w.onerror = (e) => machine === mine &&
			stopped(`The machine failed: ${e.message}`);
	}
	disk.onmessage = ({ data }) => {
		if (machine !== mine)
			return;
		if (data.notice !== undefined)
			print(`[page] ${data.notice}\n`);
		else if (data.error)
			stopped(`The machine failed: ${data.error}`);
	};
	const diskReady = ready(disk);
	disk.postMessage({
		memory, rpc: diskRpc,
		disk: { image: files.image, id: files.id, keep,
			forget: forget || $('empty').checked },
	});
	await diskReady;
	if (share) {
		const shareReady = ready(share);
		share.postMessage({
			memory, rpc: shareRpc,
			handle: shareHandle ?? undefined,
			origin: shareHandle ? undefined : location.origin,
			readOnly: $('share-ro').checked || options.get('share_ro') === '1',
		});
		await shareReady;
	}
	const prepared = cpus.map((cpu, i) => {
		const wait = ready(cpu);

		cpu.postMessage({
			module: files.module,
			memory,
			epoch,
			cpu: i,
			ncpu,
			cmdline: options.get('cmdline') ?? 'root=/dev/vda',
			diskRpc,
			shareRpc,
			net: wantNet,
			keyboard: keyboardBuf,
			input: inputBuf,
			winsize: sizeBuf,
		});
		return wait;
	});
	const started = await Promise.all(prepared);
	if (machine !== mine)
		return;
	for (let i = 0; i < ncpu; i++) {
		const cpu = cpus[i];
		const timer = timers[i];
		const shared = started[i].shared;

		if (i === 0) {
			mine.sharedWords = new Int32Array(memory.buffer);
			mine.sharedIndex = Number(shared) / 4;
			if (started[i].fb)
				mine.fb = started[i].fb;
		}
		cpu.onmessage = ({ data }) => {
			if (machine !== mine)
				return;
			if (data.startCpu !== undefined) {
				cpus[data.startCpu]?.postMessage({ secondary: true });
			} else if (data.console !== undefined)
				print(data.console);
			else if (data.notice !== undefined)
				print(`[page] ${data.notice}\n`);
			else if (data.exit !== undefined)
				stopped(data.exit === 0 ? 'The machine is off.' :
					'The kernel stopped: the console says why.');
			else if (data.error)
				stopped(`The machine failed: ${data.error}`);
		};
		if (i === 0)
			timer.onmessage = () => cpu.postMessage({ start: true });
		timer.postMessage({ memory, shared, epoch });
	}
	applyDisplay();
	const bits = [`Running on ${ncpu} CPU${ncpu === 1 ? '' : 's'}`,
		`changes ${keep ? 'kept in this browser' : 'lost when it stops'}`];
	if (wantNet)
		bits.push('network on');
	else
		bits.push('no network');
	if (wantShare)
		bits.push($('share-ro').checked ? 'folder shared read-only' : 'folder shared');
	status(`${bits.join(', ')}.`);
}

function start(forget) {
	boot(forget).catch((e) => stopped(`Cannot boot: ${e.message}`));
}

window.addEventListener('keydown', (e) => keyHeld(e, true));
window.addEventListener('keyup', (e) => keyHeld(e, false));
$('screen').addEventListener('mousemove', onPointer);
$('screen').addEventListener('mousedown', (e) => onButton(e, true));
$('screen').addEventListener('mouseup', (e) => onButton(e, false));
$('screen').addEventListener('wheel', (e) => {
	e.preventDefault();
	queueInput(EV_REL, REL_WHEEL, e.deltaY > 0 ? -1 : 1);
}, { passive: false });
$('screen').addEventListener('contextmenu', (e) => e.preventDefault());
$('bar').addEventListener('submit', (e) => {
	e.preventDefault();
	files = null;
	start();
});
$('reboot').addEventListener('click', () => start());
$('reset').addEventListener('click', () => start(true));
$('display').addEventListener('change', applyDisplay);
$('text-size').addEventListener('input', publishSize);
window.addEventListener('resize', publishSize);
publishSize();
$('share').addEventListener('click', async () => {
	try {
		if (window.showDirectoryPicker) {
			shareHandle = await window.showDirectoryPicker({
				mode: $('share-ro').checked ? 'read' : 'readwrite',
			});
			$('share').dataset.on = '1';
			status('Folder chosen. Boot to mount it at /mnt/host.');
			return;
		}
	} catch (e) {
		if (e && e.name === 'AbortError')
			return;
	}
	if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
		$('share').dataset.on = '1';
		status('This browser cannot pick a folder; the local server share will be used.');
		return;
	}
	status('This browser cannot pick a folder.');
});
if ((location.hostname === '127.0.0.1' || location.hostname === 'localhost') &&
		options.get('share') === '1')
	$('share').dataset.on = '1';
if (options.get('share_ro') === '1')
	$('share-ro').checked = true;
if (options.get('network') === '1')
	$('network').checked = true;
if (options.has('keep'))
	$('keep').checked = options.get('keep') !== '0';
$('empty').checked = options.get('empty') === '1';
if (options.has('cpus'))
	$('cpus').value = options.get('cpus');
if (options.get('boot') !== '0' && globalThis.crossOriginIsolated)
	start();
else if (options.get('boot') !== '0')
	status('Starting shared memory...');
