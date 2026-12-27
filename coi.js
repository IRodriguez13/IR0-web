// SPDX-License-Identifier: GPL-3.0-only
// GitHub Pages cannot send COOP and COEP. This worker adds them, then the
// page reloads once. A server that already sends the headers is left alone.

if (!crossOriginIsolated && 'serviceWorker' in navigator) {
	navigator.serviceWorker.register(new URL('coi-serviceworker.js', location.href)).then(() => {
		if (!navigator.serviceWorker.controller)
			location.reload();
	});
}
