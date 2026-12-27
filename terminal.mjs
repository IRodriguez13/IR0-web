// SPDX-License-Identifier: GPL-3.0-only
// The serial console as a terminal: carriage return, erase, and cursor moves.
// The shell redraws a line with those, so dropping them prints the prompt twice.

const MAX_LINES = 4000;

export class Terminal {
	constructor() {
		this.reset();
	}

	reset() {
		this.lines = [''];
		this.paint = [[]];
		this.row = 0;
		this.col = 0;
		this.pending = '';
		this.saved = null;
		this.savedCursor = null;
		this.color = '';
	}

	write(text) {
		const data = this.pending + text;
		this.pending = '';
		for (let i = 0; i < data.length; ) {
			const ch = data[i];
			if (ch === '\x1b') {
				const seq = readEscape(data, i);
				if (!seq) {
					this.pending = data.slice(i);
					break;
				}
				this.escape(seq);
				i += seq.length;
				continue;
			}
			this.put(ch);
			i++;
		}
		this.trim();
		return this.text();
	}

	text() {
		return this.lines.join('\n');
	}

	/* Colored runs for the page. text() stays plain, which the tests read. */
	html() {
		const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
		return this.lines.map((line, r) => {
			const paint = this.paint[r] || [];
			let out = '';
			let i = 0;
			while (i < line.length) {
				const color = paint[i] || '';
				let j = i + 1;
				while (j < line.length && (paint[j] || '') === color)
					j++;
				const piece = esc(line.slice(i, j));
				out += color ? `<span style="color:${color}">${piece}</span>` : piece;
				i = j;
			}
			return out;
		}).join('\n');
	}

	put(ch) {
		if (ch === '\n') {
			this.row++;
			this.col = 0;
			this.grow();
			return;
		}
		if (ch === '\r') {
			this.col = 0;
			return;
		}
		if (ch === '\b') {
			if (this.col > 0)
				this.col--;
			return;
		}
		if (ch === '\t') {
			this.col = (this.col + 8) & ~7;
			return;
		}
		if (ch < ' ')
			return;
		this.grow();
		let line = this.lines[this.row];
		let paint = this.paint[this.row] || [];
		while (paint.length < this.col)
			paint.push('');
		while (line.length < this.col)
			line += ' ';
		this.lines[this.row] = line.slice(0, this.col) + ch + line.slice(this.col + 1);
		paint = paint.slice(0, this.col);
		paint.push(this.color);
		const rest = (this.paint[this.row] || []).slice(this.col + 1);
		this.paint[this.row] = paint.concat(rest);
		this.col++;
	}

	escape(seq) {
		if (seq.startsWith('\x1b]'))
			return;
		/* Character set: ESC ( B and the like. The letter is not text. */
		if (seq.length === 2 && '()'.includes(seq[1]))
			return;
		if (seq.startsWith('\x1b(') || seq.startsWith('\x1b)'))
			return;
		if (!seq.startsWith('\x1b['))
			return;
		const final = seq[seq.length - 1];
		const priv = seq[2] === '?';
		const body = seq.slice(2, -1).replace(/^\?/, '');
		const args = body.split(';').map((part) => part === '' ? 0 : Number(part));
		const n = args[0] || 0;
		if (priv && (final === 'h' || final === 'l') && (n === 47 || n === 1047 || n === 1049)) {
			this.alternate(final === 'h');
			return;
		}
		if (priv)
			return;
		if (final === 'H' || final === 'f') {
			this.row = Math.max(0, (args[0] || 1) - 1);
			this.col = Math.max(0, (args[1] || 1) - 1);
			this.grow();
		} else if (final === 'J') {
			this.eraseDisplay(n);
		} else if (final === 'K') {
			this.eraseLine(n);
		} else if (final === 'A') {
			this.row = Math.max(0, this.row - (n || 1));
		} else if (final === 'B') {
			this.row += n || 1;
			this.grow();
		} else if (final === 'C') {
			this.col += n || 1;
		} else if (final === 'D') {
			this.col = Math.max(0, this.col - (n || 1));
		} else if (final === 'G' || final === '`') {
			this.col = Math.max(0, (n || 1) - 1);
		} else if (final === 'd') {
			this.row = Math.max(0, (n || 1) - 1);
			this.grow();
		} else if (final === 'E') {
			this.row += n || 1;
			this.col = 0;
			this.grow();
		} else if (final === 'F') {
			this.row = Math.max(0, this.row - (n || 1));
			this.col = 0;
		} else if (final === 'm') {
			this.sgr(args.length ? args : [0]);
		} else if (final === 's') {
			this.savedCursor = { row: this.row, col: this.col };
		} else if (final === 'u' && this.savedCursor) {
			this.row = this.savedCursor.row;
			this.col = this.savedCursor.col;
			this.grow();
		}
	}

	alternate(on) {
		if (on) {
			if (!this.saved)
				this.saved = { lines: this.lines, paint: this.paint, row: this.row, col: this.col };
			this.lines = [''];
			this.paint = [[]];
			this.row = 0;
			this.col = 0;
			return;
		}
		if (!this.saved)
			return;
		this.lines = this.saved.lines;
		this.paint = this.saved.paint;
		this.row = this.saved.row;
		this.col = this.saved.col;
		this.saved = null;
	}

	eraseDisplay(mode) {
		this.grow();
		if (mode === 2 || mode === 3) {
			this.lines = [''];
			this.paint = [[]];
			this.row = 0;
			this.col = 0;
			return;
		}
		if (mode === 1) {
			for (let r = 0; r < this.row; r++) {
				this.lines[r] = '';
				this.paint[r] = [];
			}
			this.lines[this.row] = ' '.repeat(this.col) + this.lines[this.row].slice(this.col);
			this.paint[this.row] = Array(this.col).fill('').concat((this.paint[this.row] || []).slice(this.col));
			return;
		}
		this.eraseLine(0);
		this.lines.length = this.row + 1;
		this.paint.length = this.row + 1;
	}

	eraseLine(mode) {
		this.grow();
		const line = this.lines[this.row];
		const paint = this.paint[this.row] || [];
		if (mode === 1) {
			this.lines[this.row] = ' '.repeat(Math.min(this.col, line.length)) + line.slice(this.col);
			this.paint[this.row] = Array(Math.min(this.col, paint.length)).fill('').concat(paint.slice(this.col));
		} else if (mode === 2) {
			this.lines[this.row] = '';
			this.paint[this.row] = [];
		} else {
			this.lines[this.row] = line.slice(0, this.col);
			this.paint[this.row] = paint.slice(0, this.col);
		}
	}

	grow() {
		while (this.lines.length <= this.row)
			this.lines.push('');
		while (this.paint.length <= this.row)
			this.paint.push([]);
	}

	trim() {
		if (this.lines.length <= MAX_LINES)
			return;
		const drop = this.lines.length - MAX_LINES;
		this.lines.splice(0, drop);
		this.paint.splice(0, drop);
		this.row = Math.max(0, this.row - drop);
	}

	sgr(args) {
		const basic = ['#1c1c1c', '#c44545', '#3d9a4a', '#c4a035', '#3b78c4', '#a15bb5', '#2a9a9a', '#d0d4dc'];
		const bright = ['#6b7280', '#e06c75', '#7dcea0', '#e6c07b', '#6cb6ff', '#d2a8ff', '#56d4dd', '#ffffff'];
		for (let i = 0; i < args.length; i++) {
			const n = args[i];
			if (n === 0 || n === 39)
				this.color = '';
			else if (n >= 30 && n <= 37)
				this.color = basic[n - 30];
			else if (n >= 90 && n <= 97)
				this.color = bright[n - 90];
			else if (n === 38 && args[i + 1] === 5) {
				this.color = indexed(args[i + 2] || 0);
				i += 2;
			} else if (n === 38 && args[i + 1] === 2) {
				const r = args[i + 2] || 0, g = args[i + 3] || 0, b = args[i + 4] || 0;
				this.color = `rgb(${r},${g},${b})`;
				i += 4;
			}
		}
	}
}

function indexed(n) {
	const basic = ['#1c1c1c', '#c44545', '#3d9a4a', '#c4a035', '#3b78c4', '#a15bb5', '#2a9a9a', '#d0d4dc',
		'#6b7280', '#e06c75', '#7dcea0', '#e6c07b', '#6cb6ff', '#d2a8ff', '#56d4dd', '#ffffff'];
	if (n < 16)
		return basic[n];
	if (n >= 232) {
		const v = 8 + (n - 232) * 10;
		return `rgb(${v},${v},${v})`;
	}
	const c = n - 16;
	const step = (x) => x ? 55 + x * 40 : 0;
	return `rgb(${step(Math.floor(c / 36))},${step(Math.floor(c / 6) % 6)},${step(c % 6)})`;
}

function readEscape(data, at) {
	if (at + 1 >= data.length)
		return null;
	const next = data[at + 1];
	if (next === '(' || next === ')')
		return at + 2 < data.length ? data.slice(at, at + 3) : null;
	if (next === '[') {
		for (let i = at + 2; i < data.length; i++) {
			const code = data.charCodeAt(i);
			if (code >= 0x40 && code <= 0x7e)
				return data.slice(at, i + 1);
		}
		return null;
	}
	if (next === ']') {
		for (let i = at + 2; i < data.length; i++) {
			if (data[i] === '\x07')
				return data.slice(at, i + 1);
			if (data[i] === '\x1b' && data[i + 1] === '\\')
				return data.slice(at, i + 2);
		}
		return null;
	}
	return data.slice(at, at + 2);
}
