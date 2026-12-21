// wisp.baby live stats: the maths behind the usage panel (formatting, the series window, the
// stacked-area geometry, axis ticks). No DOM access: app.js draws, and node --test runs this as
// it is. The endpoints it reads (/live, /live/history, /you) are in wispbaby/README.md "Live stats".

export const VIEWS = Object.freeze({
	m10: { label: '10 min', step: 2000, points: 300 },
	h24: { label: '24 h', step: 300000, points: 288 },
	d7: { label: '7 days', step: 3600000, points: 168 },
});

// ---------- formatting ----------

function trim(v, digits) {
	return v
		.toFixed(digits)
		.replace(/\.0+$/, '')
		.replace(/(\.\d*?)0+$/, '$1');
}

// Three significant figures at most, never trailing zeros: 1.23, 12.3, 123.
function sig3(v) {
	if (v >= 100) return String(Math.round(v));
	if (v >= 10) return trim(v, 1);
	return trim(v, 2);
}

const RATE_UNITS = ['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps'];
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

function scaled(n, units) {
	let v = Math.max(0, Number(n) || 0);
	let i = 0;
	while (v >= 999.5 && i < units.length - 1) {
		v /= 1000;
		i++;
	}
	return { value: i === 0 ? String(Math.round(v)) : sig3(v), units: units[i] };
}

/** Bits per second, decimal units like the speed test: { value: "8.42", units: "Gbps" }. */
export function fmtRate(bps) {
	return scaled(bps, RATE_UNITS);
}

/** Bytes, decimal units (the page says MB for the speed test too): { value: "5.46", units: "TB" }. */
export function fmtBytes(bytes) {
	return scaled(bytes, BYTE_UNITS);
}

/** A count: 1,234 in full below a million, then 1.23M / 4.5B. */
export function fmtCount(n) {
	const v = Math.max(0, Math.round(Number(n) || 0));
	if (v < 1e6) return v.toLocaleString('en-US');
	if (v < 1e9) return `${sig3(v / 1e6)}M`;
	return `${sig3(v / 1e9)}B`;
}

/** Milliseconds, as the speed test shows them: one decimal under 10. */
export function fmtMs(ms) {
	if (!Number.isFinite(ms)) return '–';
	return ms < 10 ? ms.toFixed(1) : String(Math.round(ms));
}

/** "MIA" from "mia". */
export const siteCode = (site) => String(site || '').toUpperCase();

function expandIpv6(raw) {
	if (raw.includes('::')) {
		const parts = raw.split('::');
		if (parts.length !== 2) return null;
		const head = parts[0] ? parts[0].split(':') : [];
		const tail = parts[1] ? parts[1].split(':') : [];
		const missing = 8 - head.length - tail.length;
		if (missing < 0) return null;
		return [...head, ...new Array(missing).fill('0'), ...tail];
	}
	const groups = raw.split(':');
	return groups.length === 8 ? groups : null;
}

function isPrivateOrLoopbackIpv4(ip) {
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
	if (!m) return false;
	const a = Number(m[1]);
	const b = Number(m[2]);
	const c = Number(m[3]);
	const d = Number(m[4]);
	if (a > 255 || b > 255 || c > 255 || d > 255) return false;
	return (
		a === 127 ||
		a === 10 ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 169 && b === 254) ||
		(a === 100 && b >= 64 && b <= 127) ||
		a === 0
	);
}

/** True when `ip` is a loopback, private, link-local, CGNAT, or unspecified address. */
export function isPrivateOrLoopbackIp(ip) {
	if (typeof ip !== 'string') return false;
	let s = ip.trim().toLowerCase();
	if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
	const zone = s.indexOf('%');
	if (zone >= 0) s = s.slice(0, zone);
	if (!s) return false;

	const mappedDotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(s);
	if (mappedDotted) return isPrivateOrLoopbackIpv4(mappedDotted[1]);

	if (!s.includes(':')) return isPrivateOrLoopbackIpv4(s);

	const groups = expandIpv6(s);
	if (!groups) return false;
	const nums = groups.map((g) =>
		/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : -1,
	);
	if (nums.some((n) => n < 0)) return false;

	// IPv4-mapped IPv6 in hex form (::ffff:hhhh:hhhh).
	if (
		nums[0] === 0 &&
		nums[1] === 0 &&
		nums[2] === 0 &&
		nums[3] === 0 &&
		nums[4] === 0 &&
		nums[5] === 0xffff
	) {
		const a = nums[6] >> 8;
		const b = nums[6] & 0xff;
		const c = nums[7] >> 8;
		const d = nums[7] & 0xff;
		return isPrivateOrLoopbackIpv4(`${a}.${b}.${c}.${d}`);
	}

	const allZeroPrefix =
		nums[0] === 0 &&
		nums[1] === 0 &&
		nums[2] === 0 &&
		nums[3] === 0 &&
		nums[4] === 0 &&
		nums[5] === 0 &&
		nums[6] === 0;
	if (allZeroPrefix && (nums[7] === 0 || nums[7] === 1)) return true; // :: and ::1
	if ((nums[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
	if ((nums[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
	return false;
}

/** Display string for /you location: "in the walls" for private/loopback IPs. */
export function youLocation(y) {
	if (isPrivateOrLoopbackIp(y?.ip)) return 'in the walls';
	return [y?.city, y?.country].filter(Boolean).join(', ') || 'Unknown';
}

// ---------- the series window ----------

/**
 * A fixed-length window of per-site values on a regular time grid, oldest first. Values are
 * numbers (bps) or null (no data). `t0` is the time of index 0.
 */
export function emptyWindow(step, points, endT, sites) {
	const t0 = alignDown(endT, step) - (points - 1) * step;
	const values = {};
	for (const s of sites) values[s] = new Array(points).fill(null);
	return { step, points, t0, values };
}

function alignDown(t, step) {
	return Math.floor(t / step) * step;
}

/** A window from a history block ({ step, t0, sites }), taking at most `points` from its end. */
export function windowFrom(block, points, sites) {
	const step = Number(block?.step) || 0;
	if (step <= 0) return null;
	const src = block.sites || {};
	const len = Math.max(
		0,
		...Object.values(src).map((a) => (Array.isArray(a) ? a.length : 0)),
	);
	const n = Math.min(points, len);
	const end = Number(block.t0) + (len - 1) * step;
	const w = emptyWindow(step, points, end, sites);
	w.t0 = end - (points - 1) * step;
	for (const s of sites) {
		const a = Array.isArray(src[s]) ? src[s] : [];
		for (let i = 0; i < n; i++) {
			const v = a[a.length - n + i];
			w.values[s][points - n + i] = Number.isFinite(v) ? v : null;
		}
	}
	return w;
}

/**
 * Merge a /live tail ({ step, t0, sites }) into a window with the same step, sliding the window
 * forward when the tail reaches past its end. Returns how many slots it slid (0 if none), so the
 * caller can animate the shift. A tail with another step is ignored.
 */
export function mergeTail(w, tail) {
	if (!w || !tail || Number(tail.step) !== w.step) return 0;
	const src = tail.sites || {};
	const len = Math.max(
		0,
		...Object.values(src).map((a) => (Array.isArray(a) ? a.length : 0)),
	);
	if (len === 0) return 0;
	const tailEnd = Number(tail.t0) + (len - 1) * w.step;
	const lastIdx = Math.round((tailEnd - w.t0) / w.step);
	let slid = 0;
	if (lastIdx > w.points - 1) {
		slid = lastIdx - (w.points - 1);
		for (const s of Object.keys(w.values)) {
			const a = w.values[s];
			if (slid >= w.points) a.fill(null);
			else {
				a.splice(0, slid);
				for (let i = 0; i < slid; i++) a.push(null);
			}
		}
		w.t0 += slid * w.step;
	}
	for (const s of Object.keys(w.values)) {
		const a = Array.isArray(src[s]) ? src[s] : [];
		for (let i = 0; i < a.length; i++) {
			const k = Math.round((Number(tail.t0) + i * w.step - w.t0) / w.step);
			if (k >= 0 && k < w.points && Number.isFinite(a[i]))
				w.values[s][k] = a[i];
		}
	}
	return Math.min(slid, w.points);
}

/** Index of the newest slot that has data for any site, or -1. */
export function lastFilled(w) {
	for (let i = w.points - 1; i >= 0; i--) {
		for (const s of Object.keys(w.values))
			if (w.values[s][i] !== null) return i;
	}
	return -1;
}

/** Total (all sites) at slot i, or null when no site has data there. */
export function totalAt(w, i) {
	let sum = 0,
		any = false;
	for (const s of Object.keys(w.values)) {
		const v = w.values[s][i];
		if (v !== null && v !== undefined) {
			sum += v;
			any = true;
		}
	}
	return any ? sum : null;
}

// ---------- axis ----------

/** A "nice" axis maximum and its ticks (0 included) for values up to `max`, about `count` ticks. */
export function niceScale(max, count = 4) {
	const m = Number(max) > 0 ? Number(max) : 1;
	const raw = m / count;
	const mag = 10 ** Math.floor(Math.log10(raw));
	const f = raw / mag;
	const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
	const step = nice * mag;
	const top = Math.ceil(m / step - 1e-9) * step;
	const ticks = [];
	for (let v = 0; v <= top + step / 2; v += step) ticks.push(v);
	return { max: top, ticks };
}

/** Rate axis labels share one unit, the one the top tick needs: ["0", "2", "4"], "Gbps". */
export function rateTicks(ticks) {
	const top = ticks[ticks.length - 1] || 0;
	const { units } = fmtRate(top);
	const div = 1000 ** RATE_UNITS.indexOf(units);
	return { units, labels: ticks.map((t) => sig3(t / div)) };
}

/**
 * X-axis ticks for a view: [{ i, label }]. 10 min: fixed relative labels. 24 h: every 6 hours of
 * local time. 7 days: each local midnight. `fmt(t, view)` makes the label (app.js, local time).
 */
export function timeTicks(view, w, fmt) {
	if (view === 'm10') {
		return [
			{ i: 0, label: '10 min ago' },
			{ i: Math.floor(w.points / 2), label: '5 min ago' },
			{ i: w.points - 1, label: 'now' },
		];
	}
	const out = [];
	for (let i = 0; i < w.points; i++) {
		const d = new Date(w.t0 + i * w.step);
		const hit =
			view === 'h24'
				? d.getMinutes() === 0 && d.getHours() % 6 === 0
				: d.getHours() === 0;
		if (hit) out.push({ i, label: fmt(d.getTime(), view) });
	}
	return out;
}

// ---------- stacked area geometry ----------

/** Peak individual series value (bps) across an array of windows (plus an optional reference peak). */
export function sharedPeak(windows, extra = 0) {
	let peak = Number(extra) > 0 ? Number(extra) : 0;
	for (const w of windows || []) {
		if (!w || !w.values) continue;
		for (const arr of Object.values(w.values)) {
			if (!Array.isArray(arr)) continue;
			for (let i = 0; i < arr.length; i++) {
				const v = Number(arr[i]);
				if (Number.isFinite(v) && v > peak) peak = v;
			}
		}
	}
	return peak;
}

/**
 * Paths for a zero-baseline (default, `stacked: false`) or stacked (`stacked: true`) area chart of
 * the window, in a width × height box (y down). With `stacked: false`, every series rises strictly
 * from 0 according to its own Mbps value so low-traffic series (e.g. 0.1 Mbps) never ride on top
 * of high-traffic series (e.g. 300 Mbps). Returns { yMax, ticks, dx, y, from, bands: [{ site, area,
 * line, peak }] }. Drawing starts at `from`, the first slot with data; after it, missing slots are 0.
 */
export function stackGeometry(
	w,
	sites,
	width,
	height,
	{ minMax = 1e6, minLinePx = 0.75, stacked = false } = {},
) {
	const n = w.points;
	let peak = 0;
	let first = -1;
	for (let i = 0; i < n; i++) {
		const t = totalAt(w, i);
		if (t !== null && first < 0) first = i;
		if (stacked) {
			peak = Math.max(peak, t || 0);
		} else {
			for (const s of sites) {
				const val = Number(w.values[s]?.[i]) || 0;
				if (val > peak) peak = val;
			}
		}
	}
	// Slots before the first sample are left empty rather than drawn as zero.
	const from = Math.max(0, first);
	const { max, ticks } = niceScale(Math.max(peak, minMax));
	const minVal =
		stacked && height > 0 && minLinePx > 0 ? (minLinePx / height) * max : 0;
	const dx = n > 1 ? width / (n - 1) : width;
	const x = (i) => i * dx;
	const y = (v) => height - (v / max) * height;
	const floor = new Array(n).fill(0);
	const bands = [];
	const f = (v) => (Math.round(v * 10) / 10).toString();
	for (const s of sites) {
		const vals = w.values[s] || [];
		const v = (i) => Number(vals[i]) || 0;
		const vis = (i) => v(i) > minVal;
		let seriesPeak = 0;
		for (let i = from; i < n; i++) {
			const val = v(i);
			if (val > seriesPeak) seriesPeak = val;
		}
		const top = stacked
			? floor.map((b, i) => b + v(i))
			: new Array(n).fill(0).map((_, i) => v(i));
		let area = '';
		let line = '';
		if (from === n - 1 && v(from) > 0) {
			const x1 = x(from);
			const x0 = Math.max(0, x1 - 4);
			const yt = f(y(top[from]));
			const yb = f(y(stacked ? floor[from] : 0));
			area = `M${f(x0)} ${yt}L${f(x1)} ${yt}L${f(x1)} ${yb}L${f(x0)} ${yb}Z`;
			if (vis(from)) line = `M${f(x0)} ${yt}L${f(x1)} ${yt}`;
		} else {
			let edge = '';
			for (let i = from; i < n; i++)
				edge += `${i > from ? 'L' : 'M'}${f(x(i))} ${f(y(top[i]))}`;
			// Stroke only where the band has visible height so zero/sub-pixel slivers do not paint
			// colored lines over other series or the baseline.
			let pen = false;
			for (let i = from; i < n; i++) {
				const on =
					vis(i) || (i > from && vis(i - 1)) || (i < n - 1 && vis(i + 1));
				if (on) line += `${pen ? 'L' : 'M'}${f(x(i))} ${f(y(top[i]))}`;
				pen = on && (vis(i) || (i < n - 1 && vis(i + 1)));
			}
			let back = '';
			for (let i = n - 1; i >= from; i--)
				back += `L${f(x(i))} ${f(y(stacked ? floor[i] : 0))}`;
			area = `${edge}${back}Z`;
		}
		bands.push({ site: s, area, line, peak: seriesPeak });
		if (stacked) {
			for (let i = 0; i < n; i++) floor[i] = top[i];
		}
	}
	return { yMax: max, ticks, dx, bands, y, from };
}

/** The slot under an x position in a width-wide plot of n slots. */
export function slotAt(px, width, n) {
	if (n <= 1) return 0;
	return Math.max(0, Math.min(n - 1, Math.round((px / width) * (n - 1))));
}

// ---------- /live payload checks ----------

/** The sites of a /live payload in its order, with only the fields the page uses. */
export function liveSites(live) {
	if (!Array.isArray(live?.sites)) return [];
	return live.sites
		.filter(
			(s) =>
				s && typeof s.site === 'string' && /^[a-z0-9-]{1,16}$/.test(s.site),
		)
		.map((s) => ({
			site: s.site,
			city: typeof s.city === 'string' ? s.city : '',
			country: typeof s.country === 'string' ? s.country : '',
			up: s.up === true,
			bps: (Number(s.downBps) || 0) + (Number(s.upBps) || 0),
			sessionsActive: Number(s.sessionsActive) || 0,
		}));
}

/** Colours on the by-domain graph: this many named domains, then everything else is "other". */
export const MAX_DOMAINS = 5;

const DOMAIN_KEY = /^[a-z0-9]{1,24}$/;

/**
 * The /live `domains`, cleaned: well-formed keys, a label (the collector's, else the key), the total
 * rate and the open sessions. Past MAX_DOMAINS named ones, the rest fold into "other", which is
 * always last. [] when the collector sends no domains (v1).
 */
export function liveDomains(live) {
	if (!Array.isArray(live?.domains)) return [];
	const named = [];
	let other = null;
	const seen = new Set();
	for (const d of live.domains) {
		if (
			!d ||
			typeof d.key !== 'string' ||
			!DOMAIN_KEY.test(d.key) ||
			seen.has(d.key)
		)
			continue;
		seen.add(d.key);
		const row = {
			key: d.key,
			label:
				typeof d.label === 'string' && d.label.trim()
					? d.label.trim().slice(0, 40)
					: d.key,
			bps: (Number(d.downBps) || 0) + (Number(d.upBps) || 0),
			sessionsActive: Number(d.sessionsActive) || 0,
		};
		if (row.key === 'other') other = row;
		else named.push(row);
	}
	for (const extra of named.splice(MAX_DOMAINS)) {
		other ||= { key: 'other', label: 'Other', bps: 0, sessionsActive: 0 };
		other.bps += extra.bps;
		other.sessionsActive += extra.sessionsActive;
	}
	return other ? [...named, other] : named;
}

/**
 * A series block keyed by `field` ("sites" or "domains") reshaped to `{ step, t0, sites }` over
 * `keys`, the form windowFrom and mergeTail take. A domain series not in `keys` is added to "other"
 * when "other" is one of them. null when the block has no such field.
 */
export function seriesBlock(block, field, keys) {
	const src = block?.[field];
	if (!src || typeof src !== 'object') return null;
	const out = {};
	const want = new Set(keys);
	for (const k of keys) if (Array.isArray(src[k])) out[k] = src[k].slice();
	if (want.has('other')) {
		for (const [k, arr] of Object.entries(src)) {
			if (want.has(k) || !Array.isArray(arr)) continue;
			const acc = out.other || (out.other = arr.map(() => 0));
			arr.forEach((v, i) => {
				acc[i] = (Number(acc[i]) || 0) + (Number(v) || 0);
			});
		}
	}
	return { step: block.step, t0: block.t0, sites: out };
}

/**
 * Per-domain totals for the table: for each key, bytes over h5/d30/all, with domains beyond `keys`
 * added to "other" when it is listed. Missing numbers stay null.
 */
export function domainTotals(live, keys) {
	const src =
		live?.domainTotals && typeof live.domainTotals === 'object'
			? live.domainTotals
			: {};
	const out = Object.fromEntries(
		keys.map((k) => [k, { h5: null, d30: null, all: null }]),
	);
	const add = (k, t) => {
		for (const w of ['h5', 'd30', 'all']) {
			const b = Number(t?.[w]?.bytes);
			if (Number.isFinite(b)) out[k][w] = (out[k][w] || 0) + b;
		}
	};
	for (const [k, t] of Object.entries(src)) {
		if (out[k]) add(k, t);
		else if (out.other && DOMAIN_KEY.test(k)) add('other', t);
	}
	return out;
}

/** How old the payload is, by the box's clock (served − ts), in ms; Infinity when unknown. */
export function liveAge(live) {
	const a = Number(live?.served) - Number(live?.ts);
	return Number.isFinite(a) ? Math.max(0, a) : Infinity;
}
