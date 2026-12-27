// SPDX-License-Identifier: GPL-3.0-only
// The page: its bar, its console, its screen, and the workers that are the machine.
// Options are in the URL too: ?keep=0 &empty=1 &mem=MIB &cmdline=TEXT &boot=0
// &debug=1 loads the kernel with the boot KTM suite (make kernel-debug).

import {
	KEY, EV_KEY, EV_REL, EV_SYN, REL_X, REL_Y, REL_WHEEL,
	BTN_LEFT, BTN_RIGHT, BTN_MIDDLE,
} from './keymap.mjs';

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
const MAX_CONSOLE_CHARS = 1 << 20;

const $ = (id) => document.getElementById(id);
const options = new URLSearchParams(location.search);

let machine = null;	/* { cpu, timer } while it is on */
let files = null;	/* the kernel and the disk, once loaded */

function status(text) {
	$('status').textContent = text;
}

/* A terminal's text without what only a terminal understands. */
function plain(text) {
	return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\r/g, '');
}

/* Bytes a terminal would send for this key, or nothing. */
function keyBytes(e) {
	if (e.ctrlKey && e.key.length === 1) {
		const c = e.key.toLowerCase().charCodeAt(0);
		if (c >= 97 && c <= 122)
			return [c - 96];
	}
	if (e.key === 'Enter')
		return [13];
	if (e.key === 'Backspace')
		return [127];
	if (e.key === 'Tab')
		return [9];
	if (e.key === 'Escape')
		return [27];
	if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey)
		return [e.key.charCodeAt(0)];
	return null;
}

function typed(e) {
	const bytes = keyBytes(e);

	if (!bytes || !machine?.keyboard)
		return;
	if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' ||
			 e.target.tagName === 'TEXTAREA' || e.target.tagName === 'BUTTON'))
		return;
	e.preventDefault();
	const i32 = machine.keyboard.i32;
	const ring = machine.keyboard.bytes;

	for (const b of bytes) {
		const wrote = Atomics.load(i32, 0);
		const read = Atomics.load(i32, 1);

		if (wrote - read >= ring.length)
			break;
		ring[wrote % ring.length] = b;
		Atomics.store(i32, 0, wrote + 1);
	}
	if (machine.sharedWords) {
		Atomics.store(machine.sharedWords, machine.sharedIndex, 1);
		Atomics.notify(machine.sharedWords, machine.sharedIndex);
	}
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
	if (machine.sharedWords) {
		Atomics.store(machine.sharedWords, machine.sharedIndex, 1);
		Atomics.notify(machine.sharedWords, machine.sharedIndex);
	}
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
	const follow = view.scrollHeight - view.scrollTop - view.clientHeight < 40;

	view.append(plain(text));
	if (view.textContent.length > MAX_CONSOLE_CHARS)
		view.textContent = view.textContent.slice(-MAX_CONSOLE_CHARS / 2);
	if (follow)
		view.scrollTop = view.scrollHeight;
}

function turnOff() {
	if (machine?.frame)
		cancelAnimationFrame(machine.frame);
	machine?.cpu.terminate();
	machine?.timer.terminate();
	machine = null;
	$('boot').disabled = false;
	$('reboot').disabled = true;
}

/* The ended CPU worker may still hold the OPFS disk handle. */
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
		return 'shared memory: the server must send the COOP and COEP headers';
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

async function boot(forget = false) {
	const keep = $('keep').checked;

	turnOff();
	$('boot').disabled = true;
	$('console').textContent = '';
	status('Loading...');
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
	const cpu = new Worker('cpu.mjs', { type: 'module' });
	const timer = new Worker('timer.js');
	const keyboardBuf = new SharedArrayBuffer(8 + KEY_BYTES);
	const inputBuf = new SharedArrayBuffer(8 + INPUT_BYTES);
	// What performance.now() counts from differs between workers.
	const epoch = performance.timeOrigin;
	const mine = { cpu, timer, memory,
		keyboard: { i32: new Int32Array(keyboardBuf, 0, 2),
			bytes: new Uint8Array(keyboardBuf, 8) },
		input: { i32: new Int32Array(inputBuf, 0, 2),
			bytes: new Uint8Array(inputBuf, 8) },
		sharedWords: null, sharedIndex: 0, fb: null, frame: 0 };

	machine = mine;
	$('reboot').disabled = false;
	for (const w of [cpu, timer]) {
		w.onerror = (e) => machine === mine &&
			stopped(`The machine failed: ${e.message}`);
	}
	cpu.onmessage = ({ data }) => {
		if (machine !== mine)
			return;
		if (data.shared !== undefined) {
			mine.sharedWords = new Int32Array(memory.buffer);
			mine.sharedIndex = Number(data.shared) / 4;
			timer.postMessage({ memory, shared: data.shared, epoch });
			if (data.fb) {
				/* Keep the canvas hidden: this step is the serial session,
				 * like the reference page. Boot text stays in the console. */
				mine.fb = data.fb;
			}
		}
		else if (data.console !== undefined)
			print(data.console);
		else if (data.notice !== undefined)
			print(`[page] ${data.notice}\n`);
		else if (data.exit !== undefined)
			stopped(data.exit === 0 ? 'The machine is off.' :
				'The kernel stopped: the console says why.');
		else
			stopped(`The machine failed: ${data.error}`);
	};
	timer.onmessage = () => cpu.postMessage({ start: true });
	cpu.postMessage({
		module: files.module,
		memory,
		epoch,
		cmdline: options.get('cmdline') ?? 'root=/dev/vda',
		disk: { image: files.image, id: files.id, keep,
			forget: forget || $('empty').checked },
		keyboard: keyboardBuf,
		input: inputBuf,
	});
	status(`Running on 1 CPU, changes ${keep ? 'kept in this browser' :
		'lost when it stops'}. No network.`);
}

function start(forget) {
	boot(forget).catch((e) => stopped(`Cannot boot: ${e.message}`));
}

window.addEventListener('keydown', typed);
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
if (options.has('keep'))
	$('keep').checked = options.get('keep') !== '0';
$('empty').checked = options.get('empty') === '1';
if (options.get('boot') !== '0')
	start();
