// SPDX-License-Identifier: GPL-3.0-only
// The page: its bar, its console, and the workers that are the machine.
// Options are in the URL too: ?keep=0 &empty=1 &mem=MIB &cmdline=TEXT &boot=0

const KERNEL = 'ir0.wasm';
const IMAGE = 'images/root.img';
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
	machine?.cpu.terminate();
	machine?.timer.terminate();
	machine = null;
	$('boot').disabled = false;
	$('reboot').disabled = true;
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
		throw new Error(`${path}: ${answer.status}; run tools/install.py`);
	return answer;
}

async function load() {
	const kernel = await get(KERNEL);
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
	// What performance.now() counts from differs between workers.
	const epoch = performance.timeOrigin;
	const mine = { cpu, timer };

	machine = mine;
	$('reboot').disabled = false;
	for (const w of [cpu, timer]) {
		w.onerror = (e) => machine === mine &&
			stopped(`The machine failed: ${e.message}`);
	}
	cpu.onmessage = ({ data }) => {
		if (machine !== mine)
			return;
		if (data.shared !== undefined)
			timer.postMessage({ memory, shared: data.shared, epoch });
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
	});
	status(`Running on 1 CPU, changes ${keep ? 'kept in this browser' :
		'lost when it stops'}. No network.`);
}

function start(forget) {
	boot(forget).catch((e) => stopped(`Cannot boot: ${e.message}`));
}

$('bar').addEventListener('submit', (e) => {
	e.preventDefault();
	start();
});
$('reboot').addEventListener('click', () => start());
$('reset').addEventListener('click', () => start(true));
if (options.has('keep'))
	$('keep').checked = options.get('keep') !== '0';
$('empty').checked = options.get('empty') === '1';
if (options.get('boot') !== '0')
	start();
