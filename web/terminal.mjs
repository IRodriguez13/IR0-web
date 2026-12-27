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
		this.row = 0;
		this.col = 0;
		this.pending = '';
		this.saved = null;
		this.savedCursor = null;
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
		if (this.col > line.length)
			line += ' '.repeat(this.col - line.length);
		this.lines[this.row] = line.slice(0, this.col) + ch + line.slice(this.col + 1);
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
				this.saved = { lines: this.lines, row: this.row, col: this.col };
			this.lines = [''];
			this.row = 0;
			this.col = 0;
			return;
		}
		if (!this.saved)
			return;
		this.lines = this.saved.lines;
		this.row = this.saved.row;
		this.col = this.saved.col;
		this.saved = null;
	}

	eraseDisplay(mode) {
		this.grow();
		if (mode === 2 || mode === 3) {
			this.lines = [''];
			this.row = 0;
			this.col = 0;
			return;
		}
		if (mode === 1) {
			for (let r = 0; r < this.row; r++)
				this.lines[r] = '';
			this.lines[this.row] = ' '.repeat(this.col) + this.lines[this.row].slice(this.col);
			return;
		}
		this.eraseLine(0);
		this.lines.length = this.row + 1;
	}

	eraseLine(mode) {
		this.grow();
		const line = this.lines[this.row];
		if (mode === 1)
			this.lines[this.row] = ' '.repeat(Math.min(this.col, line.length)) + line.slice(this.col);
		else if (mode === 2)
			this.lines[this.row] = '';
		else
			this.lines[this.row] = line.slice(0, this.col);
	}

	grow() {
		while (this.lines.length <= this.row)
			this.lines.push('');
	}

	trim() {
		if (this.lines.length <= MAX_LINES)
			return;
		const drop = this.lines.length - MAX_LINES;
		this.lines.splice(0, drop);
		this.row = Math.max(0, this.row - drop);
	}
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
