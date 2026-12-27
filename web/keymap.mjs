// SPDX-License-Identifier: GPL-3.0-only
// Browser KeyboardEvent.code to Linux KEY_* (input-event-codes.h).

export const KEY = {
	Escape: 1, Digit1: 2, Digit2: 3, Digit3: 4, Digit4: 5, Digit5: 6,
	Digit6: 7, Digit7: 8, Digit8: 9, Digit9: 10, Digit0: 11,
	Minus: 12, Equal: 13, Backspace: 14, Tab: 15,
	KeyQ: 16, KeyW: 17, KeyE: 18, KeyR: 19, KeyT: 20, KeyY: 21, KeyU: 22,
	KeyI: 23, KeyO: 24, KeyP: 25, BracketLeft: 26, BracketRight: 27,
	Enter: 28, ControlLeft: 29,
	KeyA: 30, KeyS: 31, KeyD: 32, KeyF: 33, KeyG: 34, KeyH: 35, KeyJ: 36,
	KeyK: 37, KeyL: 38, Semicolon: 39, Quote: 40, Backquote: 41,
	ShiftLeft: 42, Backslash: 43,
	KeyZ: 44, KeyX: 45, KeyC: 46, KeyV: 47, KeyB: 48, KeyN: 49, KeyM: 50,
	Comma: 51, Period: 52, Slash: 53, ShiftRight: 54,
	AltLeft: 56, Space: 57, CapsLock: 58,
	F1: 59, F2: 60, F3: 61, F4: 62, F5: 63, F6: 64, F7: 65, F8: 66,
	F9: 67, F10: 68, F11: 87, F12: 88,
	ControlRight: 97, AltRight: 100,
	Home: 102, ArrowUp: 103, PageUp: 104, ArrowLeft: 105, ArrowRight: 106,
	End: 107, ArrowDown: 108, PageDown: 109, Insert: 110, Delete: 111,
	MetaLeft: 125, MetaRight: 126,
};

export const EV_SYN = 0;
export const EV_KEY = 1;
export const EV_REL = 2;
export const REL_X = 0;
export const REL_Y = 1;
export const REL_WHEEL = 8;
export const BTN_LEFT = 0x110;
export const BTN_RIGHT = 0x111;
export const BTN_MIDDLE = 0x112;
