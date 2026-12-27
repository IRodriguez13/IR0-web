// SPDX-License-Identifier: GPL-3.0-only
// A link for the guest NIC: ARP and ICMP echo to the QEMU user-net gateway
// 10.0.2.2, which is the address the kernel already puts on eth0 (10.0.2.15).
// Sources: RFC 826, RFC 792; IR0 net/net.c net_default_config().

const GUEST_IP = [10, 0, 2, 15];
const GW_IP = [10, 0, 2, 2];
const GW_MAC = Uint8Array.of(0x52, 0x55, 0x0a, 0x00, 0x02, 0x02);
const GUEST_MAC = Uint8Array.of(0x52, 0x54, 0x00, 0x12, 0x34, 0x56);

function ipEq(a, b) {
	return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

function checksum(buf, from, to) {
	let sum = 0;
	for (let i = from; i < to; i += 2) {
		const hi = buf[i];
		const lo = i + 1 < to ? buf[i + 1] : 0;
		sum += (hi << 8) | lo;
	}
	while (sum >> 16)
		sum = (sum & 0xffff) + (sum >> 16);
	return (~sum) & 0xffff;
}

export function createLink() {
	const rx = [];

	function enqueue(frame) {
		rx.push(frame);
	}

	function arpReply(req) {
		const out = new Uint8Array(42);
		out.set(req.subarray(6, 12), 0);
		out.set(GW_MAC, 6);
		out[12] = 0x08;
		out[13] = 0x06;
		out[14] = 0;
		out[15] = 1;
		out[16] = 0x08;
		out[17] = 0;
		out[18] = 6;
		out[19] = 4;
		out[20] = 0;
		out[21] = 2;
		out.set(GW_MAC, 22);
		out.set(GW_IP, 28);
		out.set(req.subarray(22, 28), 32);
		out.set(req.subarray(28, 32), 38);
		enqueue(out);
	}

	function icmpReply(frame) {
		const ip = 14;
		const ihl = (frame[ip] & 0x0f) * 4;
		const icmp = ip + ihl;
		if (frame.length < icmp + 8)
			return;
		if (frame[icmp] !== 8)
			return;
		const out = frame.slice();
		out.set(frame.subarray(6, 12), 0);
		out.set(GW_MAC, 6);
		out.set(frame.subarray(ip + 12, ip + 16), ip + 16);
		out.set(GW_IP, ip + 12);
		out[ip + 10] = 0;
		out[ip + 11] = 0;
		const csum = checksum(out, ip, ip + ihl);
		out[ip + 10] = csum >> 8;
		out[ip + 11] = csum & 0xff;
		out[icmp] = 0;
		out[icmp + 2] = 0;
		out[icmp + 3] = 0;
		const ic = checksum(out, icmp, out.length);
		out[icmp + 2] = ic >> 8;
		out[icmp + 3] = ic & 0xff;
		enqueue(out);
	}

	return {
		mac: GUEST_MAC,
		send(frame) {
			if (frame.length < 14)
				return;
			const ethertype = (frame[12] << 8) | frame[13];
			if (ethertype === 0x0806 && frame.length >= 42) {
				const op = (frame[20] << 8) | frame[21];
				const tip = [frame[38], frame[39], frame[40], frame[41]];
				if (op === 1 && ipEq(tip, GW_IP))
					arpReply(frame);
				return;
			}
			if (ethertype === 0x0800 && frame.length >= 34) {
				const dst = [frame[30], frame[31], frame[32], frame[33]];
				const proto = frame[23];
				if (ipEq(dst, GW_IP) && proto === 1)
					icmpReply(frame);
			}
		},
		recv() {
			return rx.shift() ?? null;
		},
	};
}
