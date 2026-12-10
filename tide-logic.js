// Tide Table — the arithmetic, with no DOM and no network, so it can be tested directly.
//
// NOAA returns each prediction as {t, v, type}: `t` is a wall-clock string in the
// STATION's own local time ("2026-10-27 06:01", no zone, DST already applied by NOAA),
// `v` is the height, `type` is "H" or "L".
//
// WALL CLOCK, NOT INSTANTS. Everything below compares station wall-clock strings against
// a station wall-clock "now" that `wallNow` derives with Intl. Two reasons, both
// deliberate:
//   * NOAA has already done the DST work for every station, which is its job and not
//     ours. Re-deriving it from an offset would be a second, worse answer.
//   * "YYYY-MM-DD HH:MM" sorts lexicographically in chronological order, so ordering is
//     exact with no Date parsing and no zone to get wrong.
// The viewer's own clock is never used for anything a reader sees.

export const H = 'H';
export const L = 'L';

// ---- parsing ------------------------------------------------------------------------

// NOAA's JSON -> typed rows. Anything malformed is dropped rather than coerced: a tide at
// NaN feet drawn on a chart is worse than a tide missing from it.
export function parseRows(payload) {
  const raw = (payload && payload.predictions) || [];
  const out = [];
  for (const r of raw) {
    if (!r || typeof r.t !== 'string') continue;
    const t = r.t.trim();
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(t)) continue;
    const v = Number(r.v);
    if (!Number.isFinite(v)) continue;
    const type = r.type === H ? H : r.type === L ? L : null;
    if (!type) continue;
    out.push({ t, v, type });
  }
  out.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  return out;
}

// NOAA reports an error as a payload with no predictions; distinguish that from "no tides
// in this window", because one is a fault to show and the other is just a quiet day.
export function errorOf(payload) {
  if (!payload) return 'no response';
  if (payload.error && payload.error.message) return String(payload.error.message).trim();
  return null;
}

// ---- the station's clock -------------------------------------------------------------

const wallFmt = new Map();

// The wall-clock string it is right now at a station, in the same shape NOAA uses.
// `en-CA` yields YYYY-MM-DD; the pieces are assembled rather than string-matched so a
// locale surprise cannot silently reorder them.
export function wallNow(date, tz) {
  const key = tz || 'UTC';
  if (!wallFmt.has(key)) {
    wallFmt.set(key, new Intl.DateTimeFormat('en-CA', {
      timeZone: key, year: 'numeric', month: '2-digit', day: '2-digit',
      // hourCycle h23 explicitly, NOT hour12:false. They differ at exactly one instant:
      // hour12:false can yield the h24 cycle, where midnight formats as "24:00" of the
      // PREVIOUS day. h23 makes it "00:00" of the right one, which removes the need for a
      // defensive fold that no test could ever reach.
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }));
  }
  const p = {};
  for (const part of wallFmt.get(key).formatToParts(date)) p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

// Minutes since an arbitrary epoch, for differences only. Wall-clock arithmetic, so a DST
// jump inside the interval is off by an hour — acceptable because this is only ever used
// for "in 3h 12m" on an interval of at most ~12 hours, and NOAA's own times are the thing
// being differenced.
export function wallMinutes(t) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(t);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  return Date.UTC(y, mo - 1, d, h, mi) / 60000;
}

// ---- the next tide --------------------------------------------------------------------

// The first tide at or after `now`, and the one before it. Either may be null at the edge
// of the fetched window, and the caller must cope: a page that assumes both exist shows
// "undefined" on the first and last day of its own data.
export function nextTide(rows, now) {
  let prev = null;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].t >= now) return { next: rows[i], prev, index: i };
    prev = rows[i];
  }
  return { next: null, prev, index: -1 };
}

// Where a listed row stands against `now`: 'past', 'next' (the first row of the WHOLE
// series at or after now, not the first on the day shown -- on Friday's table nothing is
// "next" on a Wednesday), or '' for later. At 8 pm the day's table read as three tides
// to come, all of them gone; the headline was the only place that knew.
export function rowWhen(r, now, all) {
  if (!r || typeof r.t !== 'string' || typeof now !== 'string') return '';
  if (r.t < now) return 'past';
  const { next } = nextTide(all || [], now);
  return next && next.t === r.t ? 'next' : '';
}

// "in 3h 12m" / "in 47m" / "now". Never negative: a past tide is the caller's bug to fix,
// not something to render as "in -2h".
export function untilText(now, then) {
  const a = wallMinutes(now), b = wallMinutes(then);
  if (a === null || b === null) return '';
  const d = Math.max(0, b - a);
  if (d === 0) return 'now';
  const h = Math.floor(d / 60), m = d % 60;
  if (h === 0) return `in ${m}m`;
  if (m === 0) return `in ${h}h`;
  return `in ${h}h ${m}m`;
}

// How far through the stretch between two tides we are, 0..1. Drives the curve marker.
export function phase(prev, next, now) {
  if (!prev || !next) return null;
  const a = wallMinutes(prev.t), b = wallMinutes(next.t), n = wallMinutes(now);
  if (a === null || b === null || n === null || b <= a) return null;
  return Math.min(1, Math.max(0, (n - a) / (b - a)));
}

// ---- days ------------------------------------------------------------------------------

export const dayOf = (t) => (typeof t === 'string' ? t.slice(0, 10) : '');

// Rows grouped into calendar days, in order, each with its own range.
export function groupByDay(rows) {
  const days = new Map();
  for (const r of rows) {
    const d = dayOf(r.t);
    if (!days.has(d)) days.set(d, []);
    days.get(d).push(r);
  }
  return [...days.entries()].map(([date, tides]) => ({ date, tides, range: rangeOf(tides) }));
}

// The day's tidal range: highest high minus lowest low. Null when the day has only one
// kind of tide, because "range" would then be a difference against nothing.
export function rangeOf(tides) {
  const hi = tides.filter((t) => t.type === H).map((t) => t.v);
  const lo = tides.filter((t) => t.type === L).map((t) => t.v);
  if (!hi.length || !lo.length) return null;
  return Math.max(...hi) - Math.min(...lo);
}

// ---- the curve ---------------------------------------------------------------------------

// Height between two consecutive extremes, as a half-cosine. This is the standard
// approximation a tide table is drawn with (the "rule of twelfths" is its coarse integer
// form), and it is exactly right at both ends, which is what keeps the drawn curve
// touching the plotted highs and lows.
export function between(prev, next, frac) {
  const f = Math.min(1, Math.max(0, frac));
  return prev.v + (next.v - prev.v) * (1 - Math.cos(Math.PI * f)) / 2;
}

// `steps` samples across the whole series, as {t, v} in wall-clock minutes. Returns [] for
// fewer than two rows: one tide defines no curve, and inventing one would be decoration.
export function curve(rows, steps = 240) {
  if (rows.length < 2 || steps < 2) return [];
  const t0 = wallMinutes(rows[0].t), t1 = wallMinutes(rows[rows.length - 1].t);
  if (t0 === null || t1 === null || t1 <= t0) return [];
  const out = [];
  let seg = 0;
  for (let i = 0; i < steps; i++) {
    const m = t0 + ((t1 - t0) * i) / (steps - 1);
    while (seg < rows.length - 2 && wallMinutes(rows[seg + 1].t) < m) seg++;
    const a = rows[seg], b = rows[seg + 1];
    const am = wallMinutes(a.t), bm = wallMinutes(b.t);
    out.push({ m, v: bm > am ? between(a, b, (m - am) / (bm - am)) : a.v });
  }
  return out;
}

// The interpolated curve over ONE window [from, to] of wall-clock minutes -- the drawn day.
// `curve` spreads its samples over the whole series, and the page holds a month of tides:
// 480 samples over ~32 days is one every ~95 minutes, so a subordinate station's day was a
// polygon that cut across its own highs and lows and stopped ~1.5 h short of each midnight
// (Acapulco, 2026-12-10). Here the samples cover the window alone, and every extreme inside
// it is sampled at its own minute, so the line passes through each plotted high and low.
export function curveWindow(rows, from, to, steps = 289) {
  if (rows.length < 2 || steps < 2 || !(to > from)) return [];
  const ms = rows.map((r) => wallMinutes(r.t));
  if (ms.some((m) => m === null)) return [];
  const a = Math.max(from, ms[0]), b = Math.min(to, ms[ms.length - 1]);
  if (b <= a) return [];
  const at = [];
  for (let i = 0; i < steps; i++) at.push(a + ((b - a) * i) / (steps - 1));
  for (const m of ms) if (m > a && m < b) at.push(m);
  at.sort((p, q) => p - q);
  const out = [];
  let seg = 0;
  for (const m of at) {
    while (seg < rows.length - 2 && ms[seg + 1] < m) seg++;
    const am = ms[seg], bm = ms[seg + 1];
    out.push({ m, v: bm > am ? between(rows[seg], rows[seg + 1], (m - am) / (bm - am)) : rows[seg].v });
  }
  return out;
}

// NOAA's hourly series as curve points. Preferred over `curve` wherever it exists,
// because it comes from the full harmonic model instead of an interpolation between
// extremes. That is not a stylistic preference, it is measured: scored against these very
// rows in test/facts.json, the interpolation is within 0.05-0.58 ft at San Francisco,
// Boston, Pensacola and Honolulu, but reaches 6.06 ft at ANCHORAGE, whose Cook Inlet tide
// floods fast and ebbs slow and so is nothing like a symmetric cosine.
//
// Subordinate stations have no hourly series at all (NOAA computes one only for harmonic
// reference stations; station 9501801 returns zero rows), which is why `curve` stays as
// the fallback rather than being deleted.
export function curveFromHourly(rows) {
  const out = [];
  for (const r of rows) {
    const m = wallMinutes(r.t);
    if (m !== null && Number.isFinite(r.v)) out.push({ m, v: r.v });
  }
  out.sort((a, b) => a.m - b.m);
  return out;
}

// Hourly rows carry no `type`, so parseRows would drop every one of them. Same validation
// otherwise: a height that is not a number is dropped rather than coerced.
export function parseHourly(payload) {
  const raw = (payload && payload.predictions) || [];
  const out = [];
  for (const r of raw) {
    if (!r || typeof r.t !== 'string') continue;
    const t = r.t.trim();
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(t)) continue;
    const v = Number(r.v);
    if (!Number.isFinite(v)) continue;   // hourly: same validation, no type to check
    out.push({ t, v });
  }
  out.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  return out;
}

// ---- what the water is doing now ----------------------------------------------------------
//
// A prediction is astronomy; the water also answers to wind, pressure and river flow, and
// at a gauge NOAA publishes what it actually measured every six minutes. The gap between
// the two is the thing a prediction cannot tell you: a storm surge, or a king tide running
// higher than the table says. Measured over Sep 26 - Oct 26 2026 at 30 random gauges
// (state/scratch/tide-now/lever.py), see BRIEF.md for the numbers.

// Six-minute water levels. Same row shape as the hourly predictions and the same rule: a
// reading that is not a number is dropped, not drawn. NOAA marks a reading it could not
// take with v:"" -- Number("") is 0, so the empty string must be refused explicitly or a
// missing reading becomes a tide at datum.
export function parseObserved(payload) {
  const raw = (payload && payload.data) || [];
  const out = [];
  for (const r of raw) {
    if (!r || typeof r.t !== 'string') continue;
    const t = r.t.trim();
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(t)) continue;
    if (typeof r.v !== 'string' || r.v.trim() === '') continue;
    const v = Number(r.v);
    if (!Number.isFinite(v)) continue;
    out.push({ t, v });
  }
  out.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  return out;
}

// Observed minus predicted, averaged over the latest `span` readings that have a
// prediction at the same minute. Averaged because one six-minute reading carries waves
// and seiche; an hour of them is the water's level. Null when nothing pairs up -- a gauge
// that is down is not a gauge reading zero.
export function departure(observed, predicted, span = 10) {
  const p = new Map(predicted.map((r) => [r.t, r.v]));
  const pairs = observed.filter((r) => p.has(r.t));
  if (!pairs.length) return null;
  const last = pairs.slice(-span);
  const diff = last.reduce((a, r) => a + (r.v - p.get(r.t)), 0) / last.length;
  const now = last[last.length - 1];
  return { t: now.t, v: now.v, predicted: p.get(now.t), diff, n: last.length };
}

// What the gauge measured on one day, as chart lines: only readings dated `date`, so a
// gauge that went quiet last week draws nothing on today's axis rather than an old trace
// that looks like a measurement. A gap of more than OBS_GAP_MIN between readings (NOAA
// drops a reading it could not take) starts a new line -- joining across an outage would
// draw water nobody measured. Lines of one reading are dropped: a dot is not a trace.
export const OBS_GAP_MIN = 30;
export function observedLines(observed, date) {
  const lines = [];
  let line = [], last = null;
  for (const r of observed || []) {
    if (r.t.slice(0, 10) !== date) continue;
    const m = wallMinutes(r.t);
    if (m === null || !Number.isFinite(r.v)) continue;
    if (last !== null && m - last > OBS_GAP_MIN) { lines.push(line); line = []; }
    line.push({ m, v: r.v });
    last = m;
  }
  lines.push(line);
  return lines.filter((l) => l.length > 1);
}

// Within a quarter of a foot the honest word is 'as predicted': that is about the spread
// of an ordinary calm day at most gauges, and calling 0.1 ft 'above' would be noise.
export const CALM_FT = 0.25;
export function departureText(diff, unit = 'ft') {
  if (!Number.isFinite(diff)) return '';
  if (Math.abs(diff) < CALM_FT) return 'about as predicted';
  return `${heightIn(Math.abs(diff), unit)} ${diff > 0 ? 'above' : 'below'} the prediction`;
}

// Water temperature: NOAA's `date=latest` returns one reading. Null on anything else.
export function parseTemp(payload) {
  const rows = parseObserved(payload);
  return rows.length ? rows[rows.length - 1] : null;
}

// The gauge to read for a station: the station itself if it has one, else the nearest
// gauge within `maxKm`. A surge is spread over tens of kilometres of coast, so a nearby
// gauge says something true about the water here; a far one does not, and none is better
// than a wrong one. `gauges` are stations carrying g:1.
export function gaugeFor(station, gauges, maxKm = 40) {
  if (!station) return null;
  if (station.g) return { ...station, km: 0 };
  let best = null;
  for (const g of gauges) {
    const km = distanceKm(station.lat, station.lng, g.lat, g.lng);
    if (km <= maxKm && (!best || km < best.km || (km === best.km && g.id < best.id))) best = { ...g, km };
  }
  return best;
}

// ---- stations ----------------------------------------------------------------------------

const R_KM = 6371;
const rad = (d) => (d * Math.PI) / 180;

// Great-circle distance in km. Haversine, which is stable for the short distances that
// decide "nearest station" (the law of cosines loses precision under a kilometre).
export function distanceKm(aLat, aLng, bLat, bLng) {
  const dLat = rad(bLat - aLat), dLng = rad(bLng - aLng);
  const s = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

// The `n` stations closest to a point, nearest first, each carrying its distance.
export function nearest(stations, lat, lng, n = 8) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
  return stations
    .map((s) => ({ ...s, km: distanceKm(lat, lng, s.lat, s.lng) }))
    .sort((a, b) => a.km - b.km || (a.id < b.id ? -1 : 1))
    .slice(0, Math.max(0, n));
}

// Substring search over name and region, ranked so a prefix match beats a mid-word one.
// Accent- and case-folded, because "Cañaveral" is typed "canaveral".
export const fold = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function search(stations, q, limit = 20) {
  const needle = fold(q);
  if (!needle) return [];
  const hits = [];
  for (const s of stations) {
    // Fold the DISPLAYED name, not NOAA's raw one: the search box is filled with the
    // displayed name, so matching the raw order would leave the box holding text that
    // finds nothing. Rewriting only reorders words, so 'calaveras' still matches.
    const name = fold(stationName(s.name)), region = fold(s.region);
    const i = name.indexOf(needle);
    const j = i < 0 ? region.indexOf(needle) : -1;
    if (i < 0 && j < 0 && !fold(s.id).startsWith(needle)) continue;
    // Rank: name-prefix, then name-substring, then region, then bare id.
    const rank = i === 0 ? 0 : i > 0 ? 1 : j >= 0 ? 2 : 3;
    hits.push({ s, rank, name });
  }
  hits.sort((a, b) => a.rank - b.rank || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return hits.slice(0, limit).map((h) => h.s);
}

// ---- formatting ----------------------------------------------------------------------------

// "6:01 am". Built from the wall-clock string itself rather than via Date, so it cannot
// pick up the viewer's zone -- the bug this whole module is shaped to avoid.
export function clockText(t) {
  const m = /\d{4}-\d{2}-\d{2} (\d{2}):(\d{2})$/.exec(t || '');
  if (!m) return '';
  let h = Number(m[1]);
  const suffix = h < 12 ? 'am' : 'pm';
  h = h % 12 === 0 ? 12 : h % 12;
  return `${h}:${m[2]} ${suffix}`;
}

// "9:42 am tomorrow": a clock time with its day, said relative to `now` (both station wall
// time) whenever it is not today. The headline's "then low at 9:42 am" at Pensacola,
// 2026-12-08, was TOMORROW's low, read at 11 am beside a 9:58 pm high: a time already
// passed, as far as the reader could tell. Within a day either side it says
// tomorrow/yesterday; further out, the weekday.
export function clockWhen(t, now) {
  const c = clockText(t);
  const a = /^(\d{4})-(\d{2})-(\d{2})/.exec(t || ''), b = /^(\d{4})-(\d{2})-(\d{2})/.exec(now || '');
  if (!c || !a || !b) return c;
  const ms = (m) => Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const days = Math.round((ms(a) - ms(b)) / 86400000);
  if (days === 0) return c;
  if (days === 1) return `${c} tomorrow`;
  if (days === -1) return `${c} yesterday`;
  return `${c} ${new Date(ms(a)).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })}`;
}

// A line may break anywhere but between a number and its unit (unit-wrap-sweep: on a
// 320px phone "49 min" split across two lines).
export const NB = '\u00a0';

export const heightText = (v, unit = 'ft') =>
  `${v >= 0 ? '' : '\u2212'}${Math.abs(v).toFixed(1)}${NB}${unit}`;

// ---- feet or metres -----------------------------------------------------------------------
//
// NOAA is asked for feet (units=english) and every height in the page's data stays in feet;
// the reader's unit is applied only here, when a height becomes text. 431 stations are off
// Mexico, Central America and the Pacific, where nobody reads a tide in feet. Metres print
// to the centimetre: one decimal of a metre is 0.33 ft, three times coarser than the feet.
export const M_PER_FT = 0.3048;
export const DECIMALS = { ft: 1, m: 2 };
export const parseUnit = (raw) => (raw === 'ft' || raw === 'm' ? raw : null);
export const toUnit = (ft, unit) => (unit === 'm' ? ft * M_PER_FT : ft);
export function heightIn(ft, unit = 'ft') {
  const u = unit === 'm' ? 'm' : 'ft';
  const v = toUnit(ft, u);
  return `${v >= 0 ? '' : '\u2212'}${Math.abs(v).toFixed(DECIMALS[u])}${NB}${u}`;
}

// Feet where tide tables are printed in feet -- the US, Liberia, Myanmar -- else metres.
// From the reader's first browser language: 'en-US' is feet, 'es-MX' and 'en-GB' metres. A
// bare 'en' names no country and keeps the page's old default, feet; a bare 'es' is metres.
const FEET = new Set(['US', 'LR', 'MM']);
export function defaultUnit(langs) {
  const first = (Array.isArray(langs) ? langs : []).find((l) => typeof l === 'string' && l);
  if (!first) return 'ft';
  const m = /^[A-Za-z]{2,3}(?:-[A-Za-z]{4})?-([A-Za-z]{2}|\d{3})(?:$|-)/.exec(first);
  if (!m) return /^en$/i.test(first) ? 'ft' : 'm';
  return FEET.has(m[1].toUpperCase()) ? 'ft' : 'm';
}

// ---- the month's best low tides, in daylight ----------------------------------------------
//
// The day strip shows six days, and the lowest daylight low of the next month fell outside
// it at 37 of 40 sampled stations (2026-10-27). Tidepooling wants exactly that tide, so it
// is listed on its own. Sun times are NOAA's solar-position equations, copied from the
// Daylight site's sun-logic.js (tested there against NOAA's calculator); here they only
// decide whether a low tide falls between sunrise and sunset.

const RAD = Math.PI / 180, DEG = 180 / Math.PI;
const ZENITH = 90.833;

function solar(jd) {
  const T = (jd - 2451545) / 36525;
  const L0 = (((280.46646 + T * (36000.76983 + T * 0.0003032)) % 360) + 360) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = Math.sin(M * RAD) * (1.914602 - T * (0.004817 + 0.000014 * T))
    + Math.sin(2 * M * RAD) * (0.019993 - 0.000101 * T) + Math.sin(3 * M * RAD) * 0.000289;
  const omega = 125.04 - 1934.136 * T;
  const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(omega * RAD);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * RAD);
  const decl = Math.asin(Math.sin(eps * RAD) * Math.sin(lambda * RAD)) * DEG;
  const y = Math.tan((eps / 2) * RAD) ** 2;
  const eot = 4 * DEG * (y * Math.sin(2 * L0 * RAD) - 2 * e * Math.sin(M * RAD)
    + 4 * e * y * Math.sin(M * RAD) * Math.cos(2 * L0 * RAD)
    - 0.5 * y * y * Math.sin(4 * L0 * RAD) - 1.25 * e * e * Math.sin(2 * M * RAD));
  return { decl, eot };
}

const cosH = (lat, decl) => Math.cos(ZENITH * RAD) / (Math.cos(lat * RAD) * Math.cos(decl * RAD))
  - Math.tan(lat * RAD) * Math.tan(decl * RAD);

// Sunrise and sunset on a station's calendar date, as station wall-clock strings, so they
// compare directly against NOAA's rows. `polar` is 'day' or 'night' when the sun never
// sets or never rises; rise and set are then null.
//
// The equations find the sun's events around solar noon on the UTC date, and near the date
// line that is the station's NEIGHBOURING day: Massacre Bay (Attu, 173°E, on Adak's clock)
// got Dec 4's sunrise and sunset when asked for Dec 5, so no low tide there was ever "in
// daylight" (17 stations). So a sunrise landing on the wrong wall date is recomputed a day over.
export function sunWall(date, lat, lng, tz) {
  const s = sunPair(date, 0, lat, lng, tz);
  if (s.polar) return s;
  // Sunrise decides: a sunset after midnight is real in an Alaskan June (Bethel, 00:24).
  const r = s.rise.slice(0, 10), off = r < date ? 1 : r > date ? -1 : 0;
  return off ? sunPair(date, off, lat, lng, tz) : s;
}

function sunPair(date, shift, lat, lng, tz) {
  const [y, m, dd] = date.split('-').map(Number);
  const d = dd + shift;
  const base = Date.UTC(y, m - 1, d) / 86400e3 + 2440587.5;
  let noon = 720 - 4 * lng;
  for (let i = 0; i < 2; i++) noon = 720 - 4 * lng - solar(base + noon / 1440).eot;
  const c = cosH(lat, solar(base + noon / 1440).decl);
  if (c > 1) return { rise: null, set: null, polar: 'night' };
  if (c < -1) return { rise: null, set: null, polar: 'day' };
  const event = (sign) => {
    let t = noon + sign * 4 * Math.acos(c) * DEG;
    for (let i = 0; i < 2; i++) {
      const s = solar(base + t / 1440);
      const cc = Math.max(-1, Math.min(1, cosH(lat, s.decl)));
      t = 720 - 4 * lng - s.eot + sign * 4 * Math.acos(cc) * DEG;
    }
    return wallNow(new Date(Date.UTC(y, m - 1, d) + t * 60e3), tz);
  };
  return { rise: event(-1), set: event(1), polar: null };
}

// The dark stretches of a station's calendar day, as [from, to] minutes after its midnight
// (0..1440), for shading the day's curve: a low at 6 am in December is under the stars.
// The neighbouring days' daylight is folded in too, because under a fixed-offset zone that
// is hours off the sun (Etc/GMT±N for a station NOAA files without a state) a sunrise or
// sunset can land on the calendar day either side, and taking only this date's pair would
// then shade the afternoon. A polar-day date is light throughout; polar night dark.
export function nightBands(date, lat, lng, tz) {
  const t0 = wallMinutes(`${date} 00:00`);
  const lit = [];
  for (const k of [-1, 0, 1]) {
    const d = new Date((t0 + k * 1440) * 60000).toISOString().slice(0, 10);
    const s = sunWall(d, lat, lng, tz);
    if (s.polar === 'day' && k === 0) lit.push([0, 1440]);
    if (s.polar) continue;
    // Days in order, so the spans come in order. One reaching past either midnight needs no
    // clamp: the walk below skips what lies before 0, and nothing past 1440 is pushed.
    const a = wallMinutes(s.rise) - t0, b = wallMinutes(s.set) - t0;
    if (b > 0 && a < 1440) lit.push([a, b]);
  }
  const dark = [];
  let at = 0;
  for (const [a, b] of lit) {
    if (a > at) dark.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < 1440) dark.push([at, 1440]);
  return dark;
}

// The chart caption's sun clause, which says in words what the shading draws.
export function sunText(date, lat, lng, tz) {
  const s = sunWall(date, lat, lng, tz);
  if (s.polar === 'night') return 'the sun does not rise';
  if (s.polar === 'day') return 'the sun does not set';
  return `sunrise ${clockText(s.rise)}, sunset ${clockText(s.set)}`;
}

// The `n` lowest low tides between sunrise and sunset, lowest first (earlier first on a
// tie), from `now` on. A low at 3 am is no use to anyone on the rocks, however low it is.
export function daylightLows(rows, station, now, n = 5) {
  const sun = new Map();
  const lit = (r) => {
    const date = dayOf(r.t);
    if (!sun.has(date)) sun.set(date, sunWall(date, station.lat, station.lng, station.tz));
    const s = sun.get(date);
    if (s.polar) return s.polar === 'day';
    return r.t >= s.rise && r.t <= s.set;
  };
  return rows.filter((r) => r.type === L && r.t >= now && lit(r))
    .sort((a, b) => a.v - b.v || (a.t < b.t ? -1 : a.t > b.t ? 1 : 0))
    .slice(0, n > 0 ? n : 0);
}

// ---- the month's range (tide-range) -------------------------------------------------------

// Each day's biggest swing: the largest rise or fall between consecutive extremes that ENDS
// on that day. Not rangeOf (highest high minus lowest low): a calendar day can cut a swing
// in half -- San Francisco, 2026-11-02, reads 2.3 ft by rangeOf on a day whose biggest swing
// was 5.2 ft, because the low that began it fell at 23:04 the night before -- and a diurnal
// day with one kind of tide has no rangeOf at all (Pensacola, 2026-11-12).
export function dailySwings(rows) {
  const out = new Map();
  for (let i = 1; i < rows.length; i++) {
    const d = dayOf(rows[i].t), s = Math.abs(rows[i].v - rows[i - 1].v);
    if (!out.has(d) || s > out.get(d)) out.set(d, s);
  }
  return [...out.entries()].map(([date, swing]) => ({ date, swing }));
}

// The days whose swing is the biggest (or smallest) within `w` days either side: the
// month's big and small tides. Spring and neap where the tide is semidiurnal; where it is
// diurnal (the Gulf) the cycle follows the moon's declination instead, which is why the page
// says "biggest", not "spring". A plateau counts once, on its first day. The first and last
// day never count: the series could keep rising past either end.
export function swingTurns(days, w = 4) {
  const big = [], small = [];
  for (let i = 1; i < days.length - 1; i++) {
    const x = days[i].swing;
    const before = days.slice(Math.max(0, i - w), i).map((d) => d.swing);
    const after = days.slice(i + 1, i + w + 1).map((d) => d.swing);
    if (before.every((y) => x > y) && after.every((y) => x >= y)) big.push(days[i]);
    if (before.every((y) => x < y) && after.every((y) => x <= y)) small.push(days[i]);
  }
  return { big, small };
}

// Where a label centred over bar `cx` must sit so that none of it leaves a chart `W` wide.
// Today can be a turn (the window starts a day back), so the first bar's date was centred
// half off the chart: San Francisco, 2026-12-07, read "ec 7" on a 390px phone. The width is
// an estimate -- 0.6em a character, above what "Dec 7" measures in the page's sans -- since
// the chart is drawn before it is in the document and so cannot be measured.
export function labelX(cx, text, W, size = 12) {
  const half = String(text).length * size * 0.3;
  if (W < 2 * half) return W / 2;
  return Math.min(W - half, Math.max(half, cx));
}

// ---- the month's highest tides (king-tides) -----------------------------------------------
//
// King tides are the year's highest predicted highs. A height alone means nothing to a
// reader, so each is set against the level at which flooding begins at that station. NOAA's
// metadata API gives that level above STATION DATUM (STND), not MLLW: San Francisco's NWS
// minor flood level reads 13.02 there, which is 7.04 ft above MLLW once MLLW's own 5.98 is
// taken off. Comparing the raw 13.02 to a 7.0 ft tide would call every king tide 6 ft safe.

// The minor flood level in feet above MLLW, or null. The National Weather Service's level
// comes first, as it is the one its coastal flood advisories use; NOAA's national derived
// level (`nos_minor`) is the fallback. Most subordinate stations have neither (404).
export function floodLevel(levels, datums) {
  const list = (datums && Array.isArray(datums.datums)) ? datums.datums : [];
  const at = (name) => {
    const d = list.find((x) => x && x.name === name);
    return d && Number.isFinite(d.value) ? d.value : null;
  };
  const mllw = at('MLLW');
  if (mllw === null || !levels) return null;
  // The levels are above STND; the datums list is in its own frame, where STND has a value.
  const stnd = at('STND') ?? 0;
  for (const [key, by] of [['nws_minor', 'NWS'], ['nos_minor', 'NOS']]) {
    const v = levels[key];
    if (Number.isFinite(v)) return { ft: Math.round((v + stnd - mllw) * 100) / 100, by };
  }
  return null;
}

// The `n` highest high tides from `now` on, highest first (earlier first on a tie), at most
// one per day: king tides come in runs of consecutive days, and a list of the same evening
// and morning twice says less than a list of the days to watch.
export function highestHighs(rows, now, n = 5) {
  const best = new Map();
  for (const r of rows) {
    if (r.type !== H || r.t < now) continue;
    const d = dayOf(r.t), had = best.get(d);
    if (!had || r.v > had.v) best.set(d, r);
  }
  return [...best.values()]
    .sort((a, b) => b.v - a.v || (a.t < b.t ? -1 : a.t > b.t ? 1 : 0))
    .slice(0, n > 0 ? n : 0);
}

// How a high tide stands against the flood level. Within half the last printed digit either
// way is "at" it -- 0.05 ft, 0.005 m -- because "0.0 ft below" reads as a contradiction.
export function floodMarginText(v, flood, unit = 'ft') {
  const d = flood - v;
  const u = unit === 'm' ? 'm' : 'ft';
  if (Math.abs(toUnit(d, u)) < 0.5 * 10 ** -DECIMALS[u]) return 'at flood level';
  return d > 0 ? `${heightIn(d, u)} below` : `${heightIn(-d, u)} over`;
}

// ---- currents (tide-currents) -------------------------------------------------------------

export const SLACK = 'slack', FLOOD = 'flood', EBB = 'ebb';

// NOAA's MAX_SLACK rows -> { t, type, kn, dir }, time-ordered. `kn` is the speed, always
// positive: NOAA signs ebb negative, and "-1.85 kn" reads as a typo. `dir` is the compass
// heading the water runs TOWARD at a peak, and null at slack, where it runs nowhere.
export function parseCurrents(payload) {
  const cp = payload && payload.current_predictions && payload.current_predictions.cp;
  if (!Array.isArray(cp)) return [];
  const out = [];
  for (const r of cp) {
    if (!r || typeof r.Time !== 'string') continue;
    const t = r.Time.trim();
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(t)) continue;
    const type = r.Type === SLACK || r.Type === FLOOD || r.Type === EBB ? r.Type : null;
    if (!type) continue;
    if (r.Velocity_Major === null || r.Velocity_Major === '' || r.Velocity_Major === undefined) continue;
    const v = Number(r.Velocity_Major);
    if (!Number.isFinite(v)) continue;
    const d = type === SLACK ? NaN : Number(type === EBB ? r.meanEbbDir : r.meanFloodDir);
    out.push({ t, type, kn: Math.abs(v), dir: Number.isFinite(d) ? d : null });
  }
  out.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  return out;
}

// The current station to read for a tide station: the nearest within `maxKm`. Currents
// change across a single channel, so the bar is tighter than the gauge's 40 km: 15 km is
// what the kill-rule measurement paired stations at (state/scratch/tide-currents).
// NOAA writes many station names inverted, with the place first and the bearing left
// dangling off the end: "Pond Point, 7.6 miles SSE of". 1,095 names across the 2,569 current
// stations and the 3,502 tide stations read that way, and the page showed them verbatim, so a
// third of the currents note ended mid-phrase. Put the bearing back in front:
// "7.6 miles SSE of Pond Point".
//
// The bearing is whatever follows the LAST comma, which keeps a name that names two places
// intact ("Browns Head, Vinalhaven Island, NNW of" -> "NNW of Browns Head, Vinalhaven
// Island"). One name splits its distance off into its own segment ("Mark Island, 0.3 nmi.,
// SSE of"), so a middle segment that is nothing but a distance joins the bearing rather than
// the place. The result is capitalised, because a station name is a label and starts a line.
//
// Of those 1,095 it rewrites 1,086 and returns 11 names unchanged on purpose. Nine have no
// comma at all: five name no place NOAA could have inverted ("2.4 miles southwest of") and
// four separate the place with spaces, where there is no non-guessing way to tell where it
// ends ("Pooles Island 2.0 n.mi. SSW of"). The last two dangle INSIDE a bracket and disagree
// about where the place sits -- in "Cats Point (bridge west of)" it is "bridge", inside the
// bracket; in "Cape Utalug (4 miles west of)" it is the name outside it. Inventing a split
// would be worse than the dangling word, so all 11 come back exactly as they came. Every one
// of them is pinned in the suite, so this is a decision and not an oversight.
const DANGLING = /\s(?:of|off|from|above|below)$/i;
// A bearing can carry a parenthetical qualifier ("Drum Island, east of (bridge)"), and one
// name never closes its bracket ("... 3.0 nm east of (Lawson Reef, 1 nm"), so the closing
// paren is optional. Nested brackets do not occur in either file.
const TRAILING_PAREN = /\s*\([^()]*\)?$/;
const BARE_DISTANCE = /^[\d.]+\s*(?:n\.?\s?mi\.?|nmi\.?|naut(?:ical)? miles?|miles?|mi\.?|yards?|feet|ft\.?)$/i;

export function stationName(name) {
  const s = (name || '').trim();
  // Set a trailing parenthetical aside before splitting: it keeps the dangling word at the end
  // of what we test, and stops a comma INSIDE the bracket being mistaken for the split point.
  const paren = s.match(TRAILING_PAREN);
  const head = paren ? s.slice(0, paren.index) : s;
  const tail = paren ? paren[0] : '';
  if (!DANGLING.test(head) || !head.includes(',')) return s;
  const parts = head.split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return s;
  let bearing = parts.pop();
  if (parts.length > 1 && BARE_DISTANCE.test(parts[parts.length - 1])) {
    bearing = `${parts.pop()} ${bearing}`;
  }
  const place = parts.join(', ');
  if (!place) return s;
  const out = `${bearing} ${place}${tail}`;
  return out.charAt(0).toUpperCase() + out.slice(1);
}

export function currentFor(station, currents, maxKm = 15) {
  if (!station) return null;
  let best = null;
  for (const c of currents) {
    const km = distanceKm(station.lat, station.lng, c.lat, c.lng);
    if (km <= maxKm && (!best || km < best.km || (km === best.km && c.id < best.id))) best = { ...c, km };
  }
  return best;
}

// The next slack, the next peak flood and the next peak ebb at or after `now`.
export function nextCurrents(rows, now) {
  const out = { slack: null, flood: null, ebb: null };
  for (const r of rows) {
    if (r.t >= now && !out[r.type]) out[r.type] = r;
  }
  return out;
}

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
// 0-360 degrees -> the nearest of 16 compass points. 348.75 and up is N again.
export function compass(deg) {
  if (!Number.isFinite(deg)) return '';
  return POINTS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

// Minutes from the nearest high or low water to a slack, signed: +38 is 38 minutes AFTER
// the tide turned. This is the number that makes the block worth having -- slack is not
// high or low tide (median 38 min apart over 30 sampled pairs, 6 over an hour), and a
// paddler who times a crossing by the tide table alone is off by exactly this much.
export function slackOffset(slack, tides) {
  const s = slack && wallMinutes(slack.t);
  if (s === null || s === undefined || !tides || !tides.length) return null;
  let best = null;
  for (const r of tides) {
    const m = wallMinutes(r.t);
    if (m === null) continue;
    if (best === null || Math.abs(s - m) < Math.abs(best.min)) best = { min: s - m, tide: r };
  }
  return best;
}

// ---- the reader's own stations ----------------------------------------------------------

// The stations this reader has looked at, newest first, kept in localStorage. Someone who
// checks one beach every morning should land on it from the bare URL, not on San Francisco,
// and two or three spots should be one tap apart. Whatever storage holds is untrusted: a
// stale build, a hand edit or another site's key can put anything there, so only ids
// shaped like NOAA's survive, and never more than RECENT_MAX.
export const RECENT_MAX = 5;
export const STATION_ID = /^[0-9A-Z]{5,10}$/;
export function parseRecent(raw) {
  let got;
  try { got = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(got)) return [];
  const out = [];
  for (const id of got) {
    if (typeof id === 'string' && STATION_ID.test(id) && !out.includes(id)) out.push(id);
  }
  return out.slice(0, RECENT_MAX);
}

// `id` moved to the front; an id already present moves rather than repeats.
export function pushRecent(ids, id, max = RECENT_MAX) {
  if (typeof id !== 'string' || !STATION_ID.test(id)) return ids.slice(0, max);
  return [id, ...ids.filter((x) => x !== id)].slice(0, max);
}

// Which station the page opens on: the URL's, else the newest recent one that still exists
// in the shipped list, else the fallback. A shared link always wins over the reader's habit.
export function startStation(stations, urlId, recent, fallbackId) {
  const byId = (id) => (id ? stations.find((s) => s.id === id) : undefined);
  return byId(urlId) || recent.map(byId).find(Boolean) || byId(fallbackId) || stations[0] || null;
}

// ---- the day strip, past the first week -----------------------------------------------------

// The first fetch covers yesterday .. +5 so the page draws fast; the 30-day month arrives
// after. The month lists (lowest daylight tides, king tides) name days weeks out, and a
// reader who taps one should get that day's curve, so the month's rows are folded into the
// strip's. Union by time, sorted; where both have a row at one time the later fetch wins.
export function mergeByTime(a, b) {
  const byT = new Map();
  for (const r of a) byT.set(r.t, r);
  for (const r of b) byT.set(r.t, r);
  return [...byT.values()].sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0));
}

// Which day the strip shows: the one the reader picked, if it is still in the window, else
// the station's today, else the first. Picked by DATE, not index -- the strip grows when the
// month arrives, and an index would be a different day if the window ever started elsewhere.
export function pickDay(days, picked, today) {
  if (picked) {
    const i = days.findIndex((d) => d.date === picked);
    if (i >= 0) return i;
  }
  const t = days.findIndex((d) => d.date === today);
  return t < 0 ? 0 : t;
}

// ---- when NOAA does not answer ----------------------------------------------------------------

// NOAA's gateway 504s a cold URL -- the first browser request of the day for a given query --
// and that 504 carries no CORS header, so the page sees only "Failed to fetch"; the same URL
// answers a few seconds later (seen live from the hub, 2026-12-01). A failed network call
// (status 0) or a 5xx/429 is worth asking again after RETRY_MS; any other 4xx is NOAA saying no,
// and asking again would only delay the message.
export const RETRY_MS = [1500, 4000];
export function retryable(status) {
  return status === 0 || status === 429 || (status >= 500 && status <= 599);
}

// A copy of the last good high/low rows for each recent station, kept on the device. Tide
// predictions are fixed instants -- NOAA's answer for 3 pm next Tuesday does not change -- so
// a saved copy is exact, not an estimate, for as long as it reaches past now. That matters
// most where a tide page is used: on a beach, with one bar of signal.
// Storage is untrusted (see parseRecent): every row goes back through parseRows, and only
// ids shaped like NOAA's survive.
export function parseCopies(raw) {
  let got;
  try { got = JSON.parse(raw); } catch { return {}; }
  if (!got || typeof got !== 'object' || Array.isArray(got)) return {};
  const out = {};
  for (const [id, c] of Object.entries(got)) {
    if (!STATION_ID.test(id) || !c || typeof c.saved !== 'string' || !Array.isArray(c.rows)) continue;
    const rows = parseRows({ predictions: c.rows });
    if (rows.length) out[id] = { saved: c.saved, rows };
  }
  return out;
}

// `copies` with this station's rows saved as of `saved`, keeping only the stations in `keep`
// (the recent list), so storage holds at most RECENT_MAX stations' months.
export function putCopy(copies, id, rows, saved, keep) {
  const out = {};
  for (const k of keep) if (k !== id && copies[k]) out[k] = copies[k];
  if (STATION_ID.test(id) && rows.length) out[id] = { saved, rows };
  return out;
}

// The saved rows for a station, if any of them is still to come at station wall-clock `now`;
// a copy wholly in the past would only say "no further tides", which is no help.
export function copyFor(copies, id, now) {
  const c = copies[id];
  if (!c || !c.rows.some((r) => r.t >= now)) return null;
  return c;
}
