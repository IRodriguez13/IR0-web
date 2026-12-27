// SPDX-License-Identifier: GPL-3.0-only
// The sequences BusyBox ash sends for Tab, Ctrl+L and clear.
// node tests/terminal.mjs

import { Terminal } from '../web/terminal.mjs';

function check(name, got, want) {
	if (got !== want)
		throw new Error(`${name}:\n${JSON.stringify(got)}\nwanted\n${JSON.stringify(want)}`);
	console.log(`ok - ${name}`);
}

const tab = new Terminal();
tab.write('ir0:~$ ech');
check('tab redraws the line',
	tab.write('\rir0:~$ echo \x1b[J'),
	'ir0:~$ echo ');

const ctrl = new Terminal();
ctrl.write('old output\r\nir0:~$ echo');
check('ctrl-l clears and redraws',
	ctrl.write('\x1b[H\x1b[J\rir0:~$ echo \x1b[J'),
	'ir0:~$ echo ');

const clear = new Terminal();
clear.write('BusyBox\r\nir0:~$ clear\r\n');
check('clear leaves only the new prompt',
	clear.write('\x1b[H\x1b[Jir0:~$ '),
	'ir0:~$ ');

const bare = new Terminal();
check('a bare newline starts the next line at the left',
	bare.write('first\nsecond'),
	'first\nsecond');

const alt = new Terminal();
alt.write('shell\r\n');
alt.write('\x1b[?1049h\x1b[H\x1b[Jeditor');
check('an editor screen hides the shell', alt.text(), 'editor');
check('leaving the editor brings the shell back',
	alt.write('\x1b[?1049l'),
	'shell\n');

const column = new Terminal();
check('a column move places the next text',
	column.write('^X Exit\x1b[15G^R Read'),
	'^X Exit       ^R Read');

const charset = new Terminal();
check('a character-set escape is not printed',
	charset.write('\x1b(Bnano'),
	'nano');

const split = new Terminal();
split.write('ir0:~$ ');
split.write('\x1b[');
check('a split erase still clears',
	split.write('H\x1b[Jir0:~$ '),
	'ir0:~$ ');
