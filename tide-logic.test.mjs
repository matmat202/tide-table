// node site/tide-logic.test.mjs — the page's pure logic against reference answers
// recomputed in Python (test/facts.json, made by test/facts.py) and against NOAA's own
// harmonic hourly predictions. Exit 1 on any failure.
//   test/plant.sh   # mutates a copy of the logic; each mutant must FAIL this suite
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
const L = await import(process.env.LOGIC ? pathToFileURL(process.env.LOGIC).href : './tide-logic.js');
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
// First match wins, so list the PUBLISHED copy's path first: a worktree's .publish is a
// symlink into the main checkout, so '../test' there is the MAIN tree's fixtures and the
// staged suite would grade a shipped file against data it is not shipping (shaken,
// 2026-12-01: 329/329 with its own staged fixture gutted). Absent everywhere is a failure,
// not an undefined path that readFileSync reports as a nonsense filename.
const pick = (...ps) => { const h = ps.find((p) => existsSync(here(p)));
  if (!h) { console.log(`FAIL fixture: none of ${ps.join(', ')} exists`); process.exit(1); }
  return h; };

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); } };
// Key-ORDER-independent deep compare. test/facts.json is written by Python with sorted
// keys, so {t,v,type} from the page and {t,type,v} from the reference are the same record
// and must not read as a failure. Values still compare exactly.
const canon = (x) => (Array.isArray(x) ? x.map(canon)
  : x && typeof x === 'object'
    ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])]))
    : x);
const str = (x) => JSON.stringify(canon(x));
const eq = (name, a, b) => ok(name, str(a) === str(b), `got ${str(a)} want ${str(b)}`);
const near = (name, a, b, tol) => ok(name, Math.abs(a - b) <= tol, `got ${a} want ${b} ±${tol}`);

const facts = JSON.parse(readFileSync(here(pick('test/facts.json', '../test/facts.json')), 'utf8'));
const noaaDir = pick('test/noaa', '../test/noaa');
const load = (sid, prod) => JSON.parse(readFileSync(here(`${noaaDir}/${sid}-${prod}.json`), 'utf8'));

// --- parsing -------------------------------------------------------------------------
eq('a malformed row is dropped, not coerced', L.parseRows({ predictions: [
  { t: '2026-03-01 05:00', v: '1.5', type: 'H' },
  { t: 'not a time', v: '1.0', type: 'L' },
  { t: '2026-03-01 11:00', v: 'abc', type: 'L' },
  { t: '2026-03-01 17:00', v: '0.5', type: 'X' },
] }), [{ t: '2026-03-01 05:00', v: 1.5, type: 'H' }]);
eq('rows come back in time order', L.parseRows({ predictions: [
  { t: '2026-03-02 01:00', v: '1', type: 'H' },
  { t: '2026-03-01 01:00', v: '2', type: 'L' },
] }).map((r) => r.t), ['2026-03-01 01:00', '2026-03-02 01:00']);
eq('no payload is an error, not an empty day', L.errorOf(null), 'no response');
eq("NOAA's own error message is surfaced", L.errorOf({ error: { message: ' bad station ' } }), 'bad station');
eq('a good payload reports no error', L.errorOf({ predictions: [] }), null);
// Hourly rows carry no `type`; parseRows must drop them and parseHourly must keep them.
eq('parseRows drops typeless hourly rows', L.parseRows({ predictions: [{ t: '2026-03-01 05:00', v: '1.5' }] }), []);
eq('parseHourly keeps them', L.parseHourly({ predictions: [{ t: '2026-03-01 05:00', v: '1.5' }] }),
  [{ t: '2026-03-01 05:00', v: 1.5 }]);
// parseHourly validates too. Found by a surviving mutant: stripping its checks entirely
// passed the suite, because nothing fed it a bad row.
eq('parseHourly drops malformed rows', L.parseHourly({ predictions: [
  { t: '2026-03-01 05:00', v: '1.5' },
  { t: 'not a time', v: '2.0' },
  { t: '2026-03-01 06:00', v: 'abc' },
  { v: '3.0' },
  null,
] }), [{ t: '2026-03-01 05:00', v: 1.5 }]);
eq('parseHourly sorts by time', L.parseHourly({ predictions: [
  { t: '2026-03-01 06:00', v: '2' }, { t: '2026-03-01 05:00', v: '1' },
] }).map((r) => r.t), ['2026-03-01 05:00', '2026-03-01 06:00']);

// --- the station's clock, never the viewer's -------------------------------------------
const inst = new Date('2026-03-01T20:30:00Z');
eq('wall clock in Los Angeles', L.wallNow(inst, 'America/Los_Angeles'), '2026-03-01 12:30');
eq('wall clock in New York', L.wallNow(inst, 'America/New_York'), '2026-03-01 15:30');
eq('wall clock in Honolulu', L.wallNow(inst, 'Pacific/Honolulu'), '2026-03-01 10:30');
eq('wall clock in UTC', L.wallNow(inst, 'UTC'), '2026-03-01 20:30');
// Etc/GMT signs are inverted by the standard: Etc/GMT+8 is UTC-8. Pinned, because getting
// it backwards moves a station a whole ocean and still looks plausible.
eq('Etc/GMT+8 is UTC-8', L.wallNow(inst, 'Etc/GMT+8'), '2026-03-01 12:30');
eq('Etc/GMT-10 is UTC+10', L.wallNow(inst, 'Etc/GMT-10'), '2026-03-02 06:30');
// DST is NOT ours to compute: Intl must do it. US spring-forward 2026 is the second
// Sunday in March, 2026-03-08, at 02:00 local standard time = 07:00 UTC. These two
// instants straddle that, so the offset must differ across them: -5 then -4.
eq('before US spring-forward', L.wallNow(new Date('2026-03-08T06:30:00Z'), 'America/New_York'), '2026-03-08 01:30');
eq('after US spring-forward', L.wallNow(new Date('2026-03-08T11:30:00Z'), 'America/New_York'), '2026-03-08 07:30');
// A zone that does not observe it must not shift on the same instants.
eq('Honolulu ignores spring-forward', [
  L.wallNow(new Date('2026-03-08T09:30:00Z'), 'Pacific/Honolulu'),
  L.wallNow(new Date('2026-03-08T11:30:00Z'), 'Pacific/Honolulu'),
], ['2026-03-07 23:30', '2026-03-08 01:30']);
// Wall-clock strings sort chronologically; the whole module leans on this.
ok('wall strings sort chronologically', '2026-03-01 09:05' < '2026-03-01 10:00'
  && '2026-03-09 23:59' < '2026-03-10 00:00');

// --- minutes and durations ---------------------------------------------------------------
eq('an hour is 60 minutes', L.wallMinutes('2026-03-01 11:00') - L.wallMinutes('2026-03-01 10:00'), 60);
eq('midnight crosses a day', L.wallMinutes('2026-03-02 00:10') - L.wallMinutes('2026-03-01 23:50'), 20);
eq('a month boundary', L.wallMinutes('2026-04-01 00:00') - L.wallMinutes('2026-03-31 23:00'), 60);
eq('a leap day', L.wallMinutes('2024-03-01 00:00') - L.wallMinutes('2024-02-29 00:00'), 1440);
eq('a malformed time is null', L.wallMinutes('nonsense'), null);
eq('hours and minutes', L.untilText('2026-03-01 09:00', '2026-03-01 12:12'), 'in 3h 12m');
eq('minutes alone', L.untilText('2026-03-01 09:00', '2026-03-01 09:47'), 'in 47m');
eq('a whole hour drops the zero', L.untilText('2026-03-01 09:00', '2026-03-01 11:00'), 'in 2h');
eq('the same minute is now', L.untilText('2026-03-01 09:00', '2026-03-01 09:00'), 'now');
// Never render a negative countdown.
eq('a past tide is clamped, not negative', L.untilText('2026-03-01 12:00', '2026-03-01 09:00'), 'now');

// --- next tide, against Python's answer ------------------------------------------------
for (const st of facts.stations) {
  const rows = L.parseRows(load(st.id, 'hilo'));
  const tag = st.name;
  eq(`${tag}: row count matches Python`, rows.length, st.hilo_rows);
  eq(`${tag}: first row matches Python`, rows[0], st.first);
  eq(`${tag}: last row matches Python`, rows[rows.length - 1], st.last);

  const { next, prev } = L.nextTide(rows, st.probe);
  eq(`${tag}: next tide matches Python`, next, st.next);
  eq(`${tag}: previous tide matches Python`, prev, st.prev);
  ok(`${tag}: the next tide is not before the probe`, !next || next.t >= st.probe);
  // The boundary: a tide happening at this very minute IS the next one, not the previous.
  // A mutant using `>` instead of `>=` survived until this existed, because no fixture
  // tide falls exactly on the probe minute.
  const exact = L.nextTide(rows, rows[1].t);
  eq(`${tag}: a tide at this exact minute is next`, exact.next, rows[1]);
  eq(`${tag}: and the one before it is previous`, exact.prev, rows[0]);
  ok(`${tag}: the previous tide is before the probe`, !prev || prev.t < st.probe);

  const days = L.groupByDay(rows);
  eq(`${tag}: day count matches Python`, days.length, st.days.length);
  for (let i = 0; i < days.length; i++) {
    eq(`${tag} ${st.days[i].date}: tides that day`, days[i].tides.length, st.days[i].count);
    if (st.days[i].range_ft === null) eq(`${tag} ${st.days[i].date}: no range`, days[i].range, null);
    else near(`${tag} ${st.days[i].date}: range`, days[i].range, st.days[i].range_ft, 1e-9);
  }
}

// Pensacola is DIURNAL — one high and one low a day. A page that assumes four tides a day
// is wrong there, so the fixture pins it.
//
// It is diurnal MOST days, not every day. While the fixture window was three days (Mar 1-3)
// this read `every(count <= 2)` and passed; widening it to seven on 2026-11-14 showed
// [2,2,2,3,4,2,2] — Pensacola goes semidiurnal around equatorial tides and back to one
// high and one low near the tropic tides. The three-day sample was not the population.
// What the page must survive is a ONE-HIGH-ONE-LOW day, so that is what is asserted; the
// exact run is pinned too, so a silent change in the captured data is caught.
const pens = facts.stations.find((s) => s.id === '8729840');
const pensCounts = pens.days.map((d) => d.count);
ok('Pensacola gives the page a one-high-one-low day', pensCounts.filter((c) => c <= 2).length >= 5, JSON.stringify(pensCounts));
eq('Pensacola tide counts over the fixture week', pensCounts, [2, 2, 2, 3, 4, 2, 2]);

// --- the curve, scored against NOAA's harmonic hourly series ------------------------------
for (const st of facts.stations) {
  if (!st.curve_error) continue;
  const hilo = L.parseRows(load(st.id, 'hilo'));
  const hourly = L.parseHourly(load(st.id, 'h'));
  ok(`${st.name}: hourly rows present`, hourly.length === st.hourly_rows);
  // The JS interpolation, sampled at NOAA's own hourly instants, must reproduce the error
  // Python measured. Same approximation, two languages.
  let worst = 0, sum = 0, n = 0;
  for (const h of hourly) {
    const m = L.wallMinutes(h.t);
    for (let i = 0; i < hilo.length - 1; i++) {
      const am = L.wallMinutes(hilo[i].t), bm = L.wallMinutes(hilo[i + 1].t);
      if (am <= m && m <= bm && bm > am) {
        const got = L.between(hilo[i], hilo[i + 1], (m - am) / (bm - am));
        worst = Math.max(worst, Math.abs(got - h.v)); sum += Math.abs(got - h.v); n++;
        break;
      }
    }
  }
  eq(`${st.name}: curve samples match Python's count`, n, st.curve_error.n);
  near(`${st.name}: worst curve error matches Python`, worst, st.curve_error.max_ft, 5e-4);
  near(`${st.name}: mean curve error matches Python`, sum / n, st.curve_error.mean_ft, 5e-4);
}
// The measured fact that justifies preferring the hourly series: Anchorage is the bad case.
const anch = facts.stations.find((s) => s.id === '9455920');
ok('Anchorage interpolation really is poor (why hourly wins)', anch.curve_error.max_ft > 3,
  String(anch.curve_error.max_ft));
const sf = facts.stations.find((s) => s.id === '9414290');
ok('San Francisco interpolation is good', sf.curve_error.max_ft < 0.5, String(sf.curve_error.max_ft));
// A subordinate station has no hourly series, so the fallback must stay.
const sub = facts.stations.find((s) => s.id === '9501801');
eq('a subordinate station has no hourly rows', sub.hourly_rows, 0);
eq('and no curve error could be scored', sub.curve_error, null);

// A day with only one kind of tide has no range to report. Found by a surviving mutant:
// every day in the fixture has both a high and a low, so the guard was never reached.
// STRICT null, not eq: JSON.stringify(-Infinity) is "null", so comparing serialised forms
// let a mutant that dropped this guard pass. Math.max of nothing is -Infinity, and that is
// exactly what the guard exists to prevent reaching the page.
ok('a day of highs alone has no range', L.rangeOf([
  { t: '2026-03-01 05:00', v: 3, type: 'H' }, { t: '2026-03-01 17:00', v: 4, type: 'H' },
]) === null, String(L.rangeOf([{ t: 'x', v: 3, type: 'H' }])));
ok('a day of lows alone has no range',
  L.rangeOf([{ t: '2026-03-01 05:00', v: 1, type: 'L' }]) === null);
ok('no tides at all have no range', L.rangeOf([]) === null);
near('highest high minus lowest low', L.rangeOf([
  { t: '2026-03-01 02:00', v: 5, type: 'H' }, { t: '2026-03-01 08:00', v: -1, type: 'L' },
  { t: '2026-03-01 14:00', v: 7, type: 'H' }, { t: '2026-03-01 20:00', v: 0.5, type: 'L' },
]), 8, 1e-12);
ok('groupByDay carries that null through', L.groupByDay([
  { t: '2026-03-01 05:00', v: 3, type: 'H' },
])[0].range === null);

// --- curve mechanics -----------------------------------------------------------------------
const lo = { t: '2026-03-01 06:00', v: 0 }, hi = { t: '2026-03-01 12:00', v: 10 };
near('the curve touches the low exactly', L.between(lo, hi, 0), 0, 1e-12);
near('the curve touches the high exactly', L.between(lo, hi, 1), 10, 1e-12);
near('half way is half the range', L.between(lo, hi, 0.5), 5, 1e-12);
ok('the curve is monotone between extremes', (() => {
  let p = -Infinity;
  for (let i = 0; i <= 20; i++) { const v = L.between(lo, hi, i / 20); if (v < p - 1e-12) return false; p = v; }
  return true;
})());
eq('a fraction outside [0,1] is clamped', [L.between(lo, hi, -3), L.between(lo, hi, 4)], [0, 10]);
eq('one tide defines no curve', L.curve([{ t: '2026-03-01 06:00', v: 1, type: 'L' }]), []);
eq('no tides define no curve', L.curve([]), []);
const c = L.curve(L.parseRows(load('9414290', 'hilo')), 50);
eq('the curve has the requested number of samples', c.length, 50);
ok('curve samples increase in time', c.every((p, i) => i === 0 || p.m > c[i - 1].m));
eq('hourly curve points are sorted and numeric', (() => {
  const pts = L.curveFromHourly([{ t: '2026-03-01 02:00', v: 2 }, { t: '2026-03-01 01:00', v: 1 }]);
  return [pts.length, pts[0].v, pts[1].v];
})(), [2, 1, 2]);

// --- phase ------------------------------------------------------------------------------------
near('phase at the start', L.phase(lo, hi, '2026-03-01 06:00'), 0, 1e-12);
near('phase at the end', L.phase(lo, hi, '2026-03-01 12:00'), 1, 1e-12);
near('phase in the middle', L.phase(lo, hi, '2026-03-01 09:00'), 0.5, 1e-12);
eq('phase needs both ends', [L.phase(null, hi, '2026-03-01 09:00'), L.phase(lo, null, '2026-03-01 09:00')], [null, null]);
eq('phase is clamped to [0,1]', [L.phase(lo, hi, '2026-03-01 03:00'), L.phase(lo, hi, '2026-03-01 23:00')], [0, 1]);

// --- stations ------------------------------------------------------------------------------------
const shipped = JSON.parse(readFileSync(here(pick('data/stations.json', '../site/data/stations.json')), 'utf8')).stations;
ok('3,400+ stations ship', shipped.length > 3400, String(shipped.length));
ok('every station has an id, name, coords and a zone', shipped.every((s) =>
  s.id && s.name && Number.isFinite(s.lat) && Number.isFinite(s.lng) && s.tz));
ok('no station sits at 0,0', shipped.every((s) => !(s.lat === 0 && s.lng === 0)));
ok('every zone is one Intl accepts', shipped.every((s) => {
  try { new Intl.DateTimeFormat('en-CA', { timeZone: s.tz }); return true; } catch { return false; }
}));
ok('station ids are unique', new Set(shipped.map((s) => s.id)).size === shipped.length);
// Known distances, so "nearest" is checked against geography and not just against itself.
near('SF to LA is about 560 km', L.distanceKm(37.7749, -122.4194, 34.0522, -118.2437), 559, 3);
near('the same point is 0 km', L.distanceKm(10, 20, 10, 20), 0, 1e-9);
near('a degree of latitude is ~111 km', L.distanceKm(0, 0, 1, 0), 111.19, 0.05);
const nearSF = L.nearest(shipped, 37.8063, -122.4659, 5);
eq('nearest to the SF gauge is the SF gauge', nearSF[0].id, '9414290');
near('and it is ~0 km away', nearSF[0].km, 0, 1);
ok('nearest comes back in distance order', nearSF.every((s, i) => i === 0 || s.km >= nearSF[i - 1].km));
eq('nearest respects the limit', L.nearest(shipped, 37.8, -122.4, 3).length, 3);
eq('bad coordinates give nothing', L.nearest(shipped, NaN, -122.4, 3), []);
// Three elements, out of order: a two-element array only compares one pair and would let a
// broken comparator pass.
eq('ordering holds for three', L.nearest([
  { id: 'c', name: 'c', region: 'r', lat: 3, lng: 0, tz: 'UTC' },
  { id: 'a', name: 'a', region: 'r', lat: 1, lng: 0, tz: 'UTC' },
  { id: 'b', name: 'b', region: 'r', lat: 2, lng: 0, tz: 'UTC' },
], 0, 0, 3).map((s) => s.id), ['a', 'b', 'c']);

// --- NOAA's inverted station names -----------------------------------------------------------------
// "Pond Point, 7.6 miles SSE of" is how NOAA writes a bearing, and the page used to show it
// verbatim. The cases below are all real shipped names, not invented ones.
eq('a plain name is left alone', L.stationName('Eastport, Friar Roads'), 'Eastport, Friar Roads');
eq('the bearing moves in front', L.stationName('Pond Point, 7.6 miles SSE of'),
  '7.6 miles SSE of Pond Point');
eq('a bare bearing is capitalised', L.stationName('Mark Island, north of'), 'North of Mark Island');
eq('a name that names two places keeps both',
  L.stationName('Browns Head, Vinalhaven Island, NNW of'),
  'NNW of Browns Head, Vinalhaven Island');
eq('a distance in its own segment joins the bearing, not the place',
  L.stationName('Mark Island, 0.3 nmi., SSE of'), '0.3 nmi. SSE of Mark Island');
eq('"off" inverts too', L.stationName('False Egg Island Point, 2 miles off'),
  '2 miles off False Egg Island Point');
eq('"from" inverts too', L.stationName('Cape Muzon, 4 miles south from'),
  '4 miles south from Cape Muzon');
eq('"above" inverts too (river miles)', L.stationName('Whitehaven, 2.5 miles above'),
  '2.5 miles above Whitehaven');
eq('"below" inverts too', L.stationName('Salisbury, 2 miles below'), '2 miles below Salisbury');
// The bearing can carry a parenthetical, which must stay at the end and must not be read as
// the place. The comma inside the second one is the reason it is set aside before splitting.
eq('a parenthetical qualifier stays at the end', L.stationName('Drum Island, east of (bridge)'),
  'East of Drum Island (bridge)');
eq('an unclosed bracket is still set aside',
  L.stationName('Point Colville, 3.0 nm east of (Lawson Reef, 1 nm'),
  '3.0 nm east of Point Colville (Lawson Reef, 1 nm');
eq('a parenthetical on a name that is NOT inverted is left alone',
  L.stationName('Deer Island (south end)'), 'Deer Island (south end)');
// Two names dangle INSIDE the bracket, and they disagree about where the place sits: in
// "Cats Point (bridge west of)" the place being inverted is "bridge", inside the bracket,
// while in "Cape Utalug (4 miles west of)" it is "Cape Utalug", outside it. Two names out of
// 6,071 is not worth a rule that would have to guess which, so both are left verbatim -- and
// pinned here, so that is a decision and not an oversight.
eq('a bearing dangling inside a bracket is left alone (1 of 2)',
  L.stationName('Cats Point (bridge west of)'), 'Cats Point (bridge west of)');
eq('a bearing dangling inside a bracket is left alone (2 of 2)',
  L.stationName('Cape Utalug (4 miles west of)'), 'Cape Utalug (4 miles west of)');
// Nine names name no place to put in front; inventing a split would be worse than the
// dangling word, so they come back exactly as NOAA wrote them.
eq('with no comma it is returned verbatim', L.stationName('2.4 miles southwest of'),
  '2.4 miles southwest of');
eq('a place separated by spaces is NOT guessed at', L.stationName('Pooles Island 2.0 n.mi. SSW of'),
  'Pooles Island 2.0 n.mi. SSW of');
// "of" inside a name is not a dangling "of".
eq('"of" mid-name is untouched', L.stationName('Key West, 0.3 mi. W of Ft. Taylor'),
  'Key West, 0.3 mi. W of Ft. Taylor');
eq('an empty name stays empty', L.stationName(''), '');
eq('a missing name does not throw', L.stationName(undefined), '');
// Corpus level, over the data that actually ships. The second assertion is the positive
// control for the first: if stationName returned its input, "none left dangling" would pass
// vacuously, so the count of names it CHANGES has to be large and is pinned here.
{
  const curr = JSON.parse(readFileSync(here(pick('data/currents.json', '../site/data/currents.json')), 'utf8')).stations;
  const all = [...shipped, ...curr].map((s) => s.name);
  // Every form the function claims to cover, including the bearing-plus-parenthetical one
  // ("Drum Island, east of (bridge)") that a plain end-of-string test would miss entirely.
  const dangling = (n) => /\s(?:of|off|from|above|below)\s*(?:\([^()]*\)?)?$/i.test(n);
  const raw = all.filter(dangling);
  const left = all.map(L.stationName).filter(dangling);
  ok('NOAA ships 1,000+ inverted names', raw.length > 1000, String(raw.length));
  ok('and the parenthetical form is among them',
    all.some((n) => /\sof\s*\([^()]*\)?$/i.test(n)), 'no "of (...)" name found');
  ok('exactly the nine that name no place are still dangling', left.length === 9,
    `${left.length} left: ${JSON.stringify(left.slice(0, 12))}`);
  ok('every one of those nine has no comma to split on', left.every((n) => !n.includes(',')),
    JSON.stringify(left.filter((n) => n.includes(','))));
  ok('rewriting never drops a word', all.every((n) => {
    const w = (x) => L.fold(x).split(' ').filter(Boolean).sort().join(' ');
    return w(n) === w(L.stationName(n));
  }));
}

// --- search ---------------------------------------------------------------------------------------
eq('folding strips accents and case', L.fold('Cañaveral  Hárbor'), 'canaveral harbor');
eq('an empty query finds nothing', L.search(shipped, '   '), []);
ok('searching finds San Francisco', L.search(shipped, 'san francisco').some((s) => s.id === '9414290'));
ok('an accentless query still matches', L.search(shipped, 'canaveral').length > 0);
ok('a prefix match outranks a mid-word one', (() => {
  const r = L.search(shipped, 'boston');
  return r.length > 0 && L.fold(r[0].name).startsWith('boston');
})());
ok('a station id finds its station', L.search(shipped, '9414290').some((s) => s.id === '9414290'));
eq('search respects the limit', L.search(shipped, 'bay', 7).length, 7);
// The box is filled with the DISPLAYED name, so the displayed name has to find its own
// station -- matching NOAA's raw word order would leave the box holding text that finds
// nothing. 'Calaveras Point, west of' displays as 'West of Calaveras Point'.
ok('an inverted station is found by its displayed name', (() => {
  const st = shipped.find((x) => x.name === 'Calaveras Point, west of');
  if (!st) return false;                       // the fixture this asserts about must exist
  return L.search(shipped, L.stationName(st.name)).some((x) => x.id === st.id);
})());
ok('and still by the plain place name', (() => {
  const st = shipped.find((x) => x.name === 'Calaveras Point, west of');
  return !!st && L.search(shipped, 'calaveras point').some((x) => x.id === st.id);
})());

// --- formatting -------------------------------------------------------------------------------------
eq('morning', L.clockText('2026-03-01 06:01'), '6:01 am');
eq('afternoon', L.clockText('2026-03-01 19:02'), '7:02 pm');
eq('noon is 12 pm', L.clockText('2026-03-01 12:00'), '12:00 pm');
eq('midnight is 12 am', L.clockText('2026-03-01 00:00'), '12:00 am');
eq('a malformed time formats to nothing', L.clockText('oops'), '');
eq('clockWhen: today is the bare clock', L.clockWhen('2026-12-08 21:58', '2026-12-08 11:11'), '9:58 pm');
eq('clockWhen: Pensacola 12-08, the next low is tomorrow', L.clockWhen('2026-12-09 09:42', '2026-12-08 11:11'), '9:42 am tomorrow');
eq('clockWhen: last tide before midnight', L.clockWhen('2026-12-07 23:50', '2026-12-08 00:20'), '11:50 pm yesterday');
eq('clockWhen: two days out names the weekday', L.clockWhen('2026-12-10 03:00', '2026-12-08 23:00'), '3:00 am Thu');
eq('clockWhen: two days back names the weekday', L.clockWhen('2026-12-06 03:00', '2026-12-08 23:00'), '3:00 am Sun');
eq('clockWhen: across a month end', L.clockWhen('2026-12-01 01:00', '2026-11-30 22:00'), '1:00 am tomorrow');
eq('clockWhen: across a year end', L.clockWhen('2026-12-31 23:00', '2027-01-01 01:00'), '11:00 pm yesterday');
eq('clockWhen: no now is the bare clock', L.clockWhen('2026-12-09 09:42', ''), '9:42 am');
eq('clockWhen: a malformed time formats to nothing', L.clockWhen('oops', '2026-12-08 11:11'), '');
eq('a height', L.heightText(6.646), '6.6\u00a0ft');
eq('a negative height uses a real minus sign', L.heightText(-1.044), '−1.0\u00a0ft');
eq('zero is not negative zero', L.heightText(0), '0.0\u00a0ft');
eq('metres if asked', L.heightText(2.03, 'm'), '2.0\u00a0m');

// --- feet or metres: every height is fetched in feet and converted only as text ---------------
eq('feet by default, as heightText', L.heightIn(6.646), L.heightText(6.646));
eq('feet asked for', L.heightIn(-1.044, 'ft'), '−1.0 ft');
eq('6.134 ft (SF, Dec 4) is 1.87 m', L.heightIn(6.134, 'm'), '1.87 m');
eq('metres keep the minus sign', L.heightIn(-1.5, 'm'), '−0.46 m');
eq('exactly one foot', L.heightIn(1, 'm'), '0.30 m');
eq('an unknown unit is feet, not a mislabelled number', L.heightIn(2, 'yd'), '2.0 ft');
eq('parseUnit keeps ft', L.parseUnit('ft'), 'ft');
eq('parseUnit keeps m', L.parseUnit('m'), 'm');
for (const bad of [null, '', 'M', 'metres', '"m"', undefined]) eq(`parseUnit drops ${String(bad)}`, L.parseUnit(bad), null);
eq('en-US reads feet', L.defaultUnit(['en-US', 'es-MX']), 'ft');
eq('es-MX reads metres', L.defaultUnit(['es-MX', 'en-US']), 'm');
eq('en-GB reads metres', L.defaultUnit(['en-GB']), 'm');
eq('lowercase region', L.defaultUnit(['en-us']), 'ft');
eq('a script subtag before the region', L.defaultUnit(['zh-Hant-US']), 'ft');
eq('a numeric region is not the US', L.defaultUnit(['es-419']), 'm');
eq('Liberia prints feet', L.defaultUnit(['en-LR']), 'ft');
eq('a bare en keeps the old default', L.defaultUnit(['en']), 'ft');
eq('a bare es is metres', L.defaultUnit(['es']), 'm');
eq('the FIRST language decides', L.defaultUnit(['fr-FR', 'en-US']), 'm');
eq('empty strings are skipped', L.defaultUnit(['', 'en-GB']), 'm');
eq('no languages at all keeps feet', L.defaultUnit([]), 'ft');
eq('not a list keeps feet', L.defaultUnit(undefined), 'ft');
eq('a departure in metres', L.departureText(1.1136, 'm'), '0.34 m above the prediction');
eq('a departure in feet by default', L.departureText(-1.1136), '1.1 ft below the prediction');
eq('calm is calm in either unit', L.departureText(0.2, 'm'), 'about as predicted');
// The at-band is half the last printed digit IN THE UNIT ON SHOW: 0.03 ft is "0.0 ft" in
// feet (at) but 0.01 m in metres (a real centimetre, so not "at").
eq('0.03 ft off is at, in feet', L.floodMarginText(7, 7.03), 'at flood level');
eq('0.03 ft off is a centimetre, in metres', L.floodMarginText(7, 7.03, 'm'), '0.01 m below');
eq('0.01 ft off is at, in metres', L.floodMarginText(7, 7.01, 'm'), 'at flood level');
eq('over, in metres', L.floodMarginText(13, 12.5, 'm'), '0.15 m over');
eq('0.1 ft off is not at, in feet', L.floodMarginText(7, 7.1), `0.1${L.NB}ft below`);

// --- the month's best low tides, in daylight ------------------------------------------------------
// Sun times pinned to the Daylight site's sun-logic.js (itself checked against NOAA's solar
// calculator) at the minute; Honolulu's 5:50/7:16 solstice is also the published almanac value.
eq('San Francisco sunrise/sunset', L.sunWall('2026-10-27', 37.8063, -122.4659, 'America/Los_Angeles'),
  { rise: '2026-10-27 07:30', set: '2026-10-27 18:16', polar: null });
eq('Honolulu solstice', L.sunWall('2026-06-21', 21.3067, -157.867, 'Pacific/Honolulu'),
  { rise: '2026-06-21 05:50', set: '2026-06-21 19:16', polar: null });
eq('New York on the DST day', L.sunWall('2026-03-08', 40.7, -74.01, 'America/New_York'),
  { rise: '2026-03-08 07:18', set: '2026-03-08 18:55', polar: null });
eq('Utqiagvik midwinter is polar night', L.sunWall('2026-12-21', 71.29, -156.79, 'America/Anchorage').polar, 'night');
eq('Utqiagvik midsummer is polar day', L.sunWall('2026-06-21', 71.29, -156.79, 'America/Anchorage').polar, 'day');
{
  const sf = { lat: 37.8063, lng: -122.4659, tz: 'America/Los_Angeles' };
  const r = (t, v, type = 'L') => ({ t, v, type });
  const rows = [
    r('2026-10-27 03:10', -1.9),          // lowest, but in the dark
    r('2026-10-27 07:40', -0.3),          // just after sunrise
    r('2026-10-27 07:20', -1.5),          // just before sunrise: dark
    r('2026-10-28 18:10', 0.4),           // just before sunset
    r('2026-10-28 18:30', -1.2),          // just after sunset: dark
    r('2026-10-29 12:00', 6.1, 'H'),      // a high, however placed
    r('2026-10-30 12:00', -0.3),          // ties the 07:40 low on height
    r('2026-10-31 13:00', 1.0),
    r('2026-10-26 12:00', -2.5),          // the past
  ].sort((a, b) => (a.t < b.t ? -1 : 1));
  const got = L.daylightLows(rows, sf, '2026-10-27 00:00', 3);
  eq('daylight lows: dark, high and past tides excluded, lowest first, tie earliest first', got,
    [r('2026-10-27 07:40', -0.3), r('2026-10-30 12:00', -0.3), r('2026-10-28 18:10', 0.4)]);
  eq('daylight lows respect the limit', L.daylightLows(rows, sf, '2026-10-27 00:00', 1).length, 1);
  eq('a daylight high is not a low', L.daylightLows([r('2026-10-27 12:00', -3, 'H')], sf, '2026-10-27 00:00'), []);
  eq('a low at now still counts', L.daylightLows([r('2026-10-27 12:00', 1)], sf, '2026-10-27 12:00').length, 1);
  const north = { lat: 71.29, lng: -156.79, tz: 'America/Anchorage' };
  eq('polar day: a midnight low is in daylight', L.daylightLows([r('2026-06-21 00:30', 0.2)], north, '2026-06-20 00:00').length, 1);
  eq('polar night: no low is in daylight', L.daylightLows([r('2026-12-21 12:00', 0.2)], north, '2026-12-20 00:00').length, 0);
}

// --- what the water is doing now, against Python's answer --------------------------------
for (const g of facts.gauges) {
  const obs = L.parseObserved(load(g.id, 'water_level'));
  const pred = L.parseHourly(load(g.id, 'predictions'));
  const d = L.departure(obs, pred);
  eq(`gauge ${g.id}: latest paired reading matches Python`, [d.t, d.v, d.predicted, d.n], [g.t, g.v, g.predicted, g.n]);
  near(`gauge ${g.id}: departure matches Python`, d.diff, g.diff, 1e-9);
  eq(`gauge ${g.id}: temperature matches Python`, L.parseTemp(load(g.id, 'water_temperature')), g.temp);
}
{
  const sf = facts.gauges.find((g) => g.id === '9414290');
  ok('SF was running high on Oct 20 (the fixture is not a calm one)', sf.diff > 1);
  eq('a sensor that is down reads null, not zero', L.parseTemp({ error: { message: 'No data was found.' } }), null);
  const o = (t, v) => ({ t, v });
  // NOAA writes a missing reading as v:"" and Number("") is 0: a gap must not become datum.
  eq('a blank reading is dropped, not read as 0 ft', L.parseObserved({ data: [{ t: '2026-10-20 00:00', v: '' }, { t: '2026-10-20 00:06', v: ' ' }, { t: '2026-10-20 00:12', v: 'x' }, { t: '2026-10-20 00:18', v: '1.5' }] }), [o('2026-10-20 00:18', 1.5)]);
  eq('a reading at a malformed time is dropped', L.parseObserved({ data: [{ t: '20 Oct 00:00', v: '1' }] }), []);
  eq('observed rows come out in time order', L.parseObserved({ data: [{ t: '2026-10-20 00:06', v: '2' }, { t: '2026-10-20 00:00', v: '1' }, { t: '2026-10-20 00:12', v: '3' }] }).map((r) => r.t), ['2026-10-20 00:00', '2026-10-20 00:06', '2026-10-20 00:12']);
  // Departure: only readings with a prediction at the same minute count, the latest `span`.
  const pr = [o('00:00', 1), o('00:06', 1), o('00:12', 1), o('00:18', 1)];
  const ob = [o('00:00', 9), o('00:06', 2), o('00:12', 3), o('00:15', 50), o('00:24', 50)];
  const d = L.departure(ob, pr, 2);
  eq('departure: unpaired readings ignored, last span averaged', [d.t, d.v, d.predicted, d.n, d.diff], ['00:12', 3, 1, 2, 1.5]);
  eq('departure: a gauge with no paired reading is null, not zero', L.departure([o('00:03', 1)], pr), null);
  eq('departure: the latest reading is reported, not the first', L.departure(ob, pr).t, '00:12');
  near('departure: below is negative', L.departure([o('00:00', 0.5)], pr).diff, -0.5, 1e-12);
  eq('words: calm', L.departureText(0.2), 'about as predicted');
  eq('words: calm below', L.departureText(-0.24), 'about as predicted');
  eq('words: just over calm', L.departureText(0.25), '0.3\u00a0ft above the prediction');
  eq('words: above', L.departureText(1.16), '1.2\u00a0ft above the prediction');
  eq('words: below', L.departureText(-0.6), '0.6\u00a0ft below the prediction');
  // departureText's `diff > 0` cannot be told from `diff >= 0`: they differ only at
  // diff === 0 (and -0), and both are caught by the `Math.abs(diff) < CALM_FT` line
  // above, which returns 'about as predicted'. Re-measured 2026-12-05 after this line
  // was changed to call heightIn: both versions compared over 800,016 inputs -- every
  // ten-thousandth from -20 to +20 in feet AND in metres, plus 0, -0, NaN, +/-Infinity
  // and +/-Number.MIN_VALUE -- 0 disagreements, with a guard-removed control that DOES
  // separate them at 0 ('over' vs 'below'), so the zero is equivalence and not a sweep
  // that never reached the line. Accepted in projects/mutation-audit/pins.json rather
  // than pinned by a test. The premise -- that the guard above returns early at 0 -- is
  // pinned by the 2026-12-05 block at the foot of this file.
  eq('words: no number, no words', L.departureText(NaN), '');
  // Which gauge to read.
  const st = (id, lat, lng, g) => ({ id, lat, lng, ...(g ? { g: 1 } : {}) });
  const gs = [st('A', 37.0, -122.0, 1), st('B', 37.2, -122.0, 1), st('C', 38.0, -122.0, 1)];
  eq('a gauge station reads itself', L.gaugeFor(st('B', 37.2, -122.0, 1), gs).id, 'B');
  eq('a gauge station reads itself even off the list', L.gaugeFor(st('D', 37.01, -122.0, 1), gs).id, 'D');
  eq('a gauge station is 0 km from itself', L.gaugeFor(st('B', 37.2, -122.0, 1), gs).km, 0);
  eq('a station without one reads the nearest', L.gaugeFor(st('X', 37.15, -122.0), gs).id, 'B');
  eq('nearest, from the other side', L.gaugeFor(st('X', 37.05, -122.0), gs).id, 'A');
  near('and says how far', L.gaugeFor(st('X', 37.15, -122.0), gs).km, 5.56, 0.05);
  eq('no gauge within reach is null, not a far one', L.gaugeFor(st('X', 40.0, -122.0), gs), null);
  eq('the reach is 40 km: 39 km counts', L.gaugeFor(st('X', 37.0 - 39 / 111.195, -122.0), gs).id, 'A');
  eq('the reach is 40 km: 41 km does not', L.gaugeFor(st('X', 37.0 - 41 / 111.195, -122.0), gs), null);
  // Against the shipped list: every flagged gauge is a real station, and temperature only on gauges.
  const shipped = JSON.parse(readFileSync(here(pick('./data/stations.json', 'site/data/stations.json')), 'utf8')).stations;
  const flagged = shipped.filter((s) => s.g);
  ok('shipped list carries the gauges (238 on 2026-10-27)', flagged.length >= 200, `got ${flagged.length}`);
  ok('temperature only where there is a gauge', shipped.every((s) => !s.w || s.g));
  ok('San Francisco is a gauge', shipped.find((s) => s.id === '9414290').g === 1);
}

// --- lines bin/mutate found unguarded (2026-10-27) --------------------------------------
//
// `bin/mutate site/tide-logic.js site/tide-logic.test.mjs --sibling test` scored 185/327
// and an output sweep (state/scratch/tide-equiv/sweep.mjs, control 5/5) said 62 of the
// survivors genuinely change what the page answers. These are those lines. Grouped by the
// function they belong to rather than by mutant, because the point is the guarantee.

// parseRows/parseObserved: a null ROW, not merely a malformed one. `!r || typeof r.t` must
// short-circuit; as `&&` it reaches null.t and the whole payload throws.
eq('a null row is dropped, not thrown on', L.parseRows({ predictions: [
  null, { t: '2026-03-01 05:00', v: '1.5', type: 'H' }] }).length, 1);
eq('a row with no time at all is dropped', L.parseRows({ predictions: [{ v: '1.5', type: 'H' }] }), []);
eq('an observed null row is dropped', L.parseObserved({ data: [null, { t: '2026-03-01 05:00', v: '1.5' }] }).length, 1);
eq('an observed blank reading is not a tide at datum', L.parseObserved({ data: [
  { t: '2026-03-01 05:00', v: '' }, { t: '2026-03-01 05:06', v: '   ' }] }), []);

// nextTide past the end: the loop must stop AT rows.length (one past is undefined.t), and
// say index -1 rather than 0, which a caller would read as "the first tide".
{
  const rows = L.parseRows(load('9414290', 'hilo'));
  const past = L.nextTide(rows, '2999-01-01 00:00');
  eq('after the last tide there is no next', past.next, null);
  eq('and the previous one is the last row', past.prev.t, rows[rows.length - 1].t);
  eq('and the index says "none", not "the first"', past.index, -1);
  const first = L.nextTide(rows, '1900-01-01 00:00');
  eq('before the first tide there is no previous', first.prev, null);
  eq('and the index is the first row', first.index, 0);
}

// dayOf must take exactly the date, not a character of the time.
eq('a day is ten characters, not eleven', L.dayOf('2026-03-01 06:01'), '2026-03-01');

// untilText needs BOTH times; as `&&` one bad argument yields "in NaNm".
eq('one unparseable time gives no countdown', [
  L.untilText('2026-03-01 06:00', 'oops'), L.untilText('oops', '2026-03-01 06:00')], ['', '']);
eq('a whole number of hours drops the minutes', L.untilText('2026-03-01 06:00', '2026-03-01 08:00'), 'in 2h');
eq('under an hour is minutes only', L.untilText('2026-03-01 06:00', '2026-03-01 06:47'), 'in 47m');
eq('the same minute is "now"', L.untilText('2026-03-01 06:00', '2026-03-01 06:00'), 'now');

// phase: an unparseable `now`, and two tides that do not straddle anything.
eq('phase needs a readable now', L.phase(lo, hi, 'oops'), null);
eq('phase of a zero-length stretch is nothing', L.phase(lo, lo, '2026-03-01 06:00'), null);
eq('phase of a backwards stretch is nothing', L.phase(hi, lo, '2026-03-01 09:00'), null);

// curve: the shape of the sampling itself. Two rows are enough for a curve; fewer than two
// samples is not a curve; and the samples must START and END on the real extremes, which is
// what makes the drawn line touch the plotted highs and lows.
{
  const two = [{ t: '2026-03-01 06:00', v: 0, type: 'L' }, { t: '2026-03-01 12:00', v: 10, type: 'H' }];
  eq('two tides are enough for a curve', L.curve(two, 2).length, 2);
  eq('fewer than two samples is not a curve', [L.curve(two, 1), L.curve(two, 0), L.curve(two, -5)], [[], [], []]);
  eq('the default is 240 samples', L.curve(two).length, 240);
  const c2 = L.curve(two, 2);
  eq('the first sample sits on the first tide', [c2[0].m, c2[0].v], [L.wallMinutes(two[0].t), 0]);
  eq('the last sample sits on the last tide', [c2[1].m, c2[1].v], [L.wallMinutes(two[1].t), 10]);

  // Three tides, sampled so one lands exactly on the middle extreme: the walk to the next
  // segment has to happen, and happen at the right row.
  const three = [
    { t: '2026-03-01 06:00', v: 0, type: 'L' },
    { t: '2026-03-01 12:00', v: 10, type: 'H' },
    { t: '2026-03-01 18:00', v: 2, type: 'L' },
  ];
  const c3 = L.curve(three, 3);
  eq('a three-tide curve touches all three', c3.map((p) => +p.v.toFixed(9)), [0, 10, 2]);
  eq('and its samples are the three tide times', c3.map((p) => p.m), three.map((r) => L.wallMinutes(r.t)));
  ok('a sample inside the second segment follows the second pair', (() => {
    const c = L.curve(three, 5);                       // samples at 06, 09, 12, 15, 18
    const want = L.between(three[1], three[2], 0.5);    // 15:00 is half way through pair 2
    return Math.abs(c[3].v - want) < 1e-9;
  })());
  eq('a curve over rows that share one minute is empty', L.curve([
    { t: '2026-03-01 06:00', v: 0, type: 'L' }, { t: '2026-03-01 06:00', v: 1, type: 'H' }], 5), []);
}

// curveWindow: the drawn day of a subordinate station, out of a MONTH of rows, as the page
// holds them. Until 2026-12-10 the page called curve(monthRows, 480) and kept the samples
// inside the day: one per ~95 minutes, cutting across every high and low and stopping well
// short of both midnights. Each check below is one way that failure looked.
{
  const month = L.parseRows(load('9414290', 'month'));
  const t0 = L.wallMinutes('2026-11-15 00:00'), t1 = t0 + 1440;
  const day = month.filter((r) => r.t.startsWith('2026-11-15'));
  const w = L.curveWindow(month, t0, t1);
  ok('the day has its extremes to hit', day.length >= 3, `got ${day.length}`);
  eq('the day curve starts at midnight and ends at the next', [w[0].m, w.at(-1).m], [t0, t1]);
  ok('no gap between samples exceeds 6 minutes', w.every((p, i) => i === 0 || p.m - w[i - 1].m <= 6),
    `widest ${Math.max(...w.slice(1).map((p, i) => p.m - w[i].m))}`);
  ok('samples increase in time', w.every((p, i) => i === 0 || p.m >= w[i - 1].m));
  eq('the line passes through every high and low of the day', day.map((r) => {
    const p = w.find((q) => q.m === L.wallMinutes(r.t));
    return p ? +p.v.toFixed(9) : null;
  }), day.map((r) => +r.v.toFixed(9)));
  // Off the extremes it is the same half-cosine the rest of the page uses, on the right pair.
  const mid = w.find((p) => p.m === t0 + 720) || null;
  const i = month.findIndex((r) => L.wallMinutes(r.t) > t0 + 720);
  const want = L.between(month[i - 1], month[i], (t0 + 720 - L.wallMinutes(month[i - 1].t))
    / (L.wallMinutes(month[i].t) - L.wallMinutes(month[i - 1].t)));
  ok('noon lies on the half-cosine between its bracketing tides', mid && Math.abs(mid.v - want) < 1e-9,
    `got ${mid && mid.v} want ${want}`);
  // The edges: a window past the series is clipped to it, never extrapolated.
  const first = L.wallMinutes(month[0].t), last = L.wallMinutes(month.at(-1).t);
  const edge = L.curveWindow(month, first - 600, first + 600);
  eq('a window before the first tide starts at that tide', [edge[0].m, +edge[0].v.toFixed(9)], [first, month[0].v]);
  const tail = L.curveWindow(month, last - 600, last + 600);
  eq('a window after the last tide ends at that tide', [tail.at(-1).m, +tail.at(-1).v.toFixed(9)], [last, month.at(-1).v]);
  eq('nothing to draw: one row, an empty window, a window outside the series', [
    L.curveWindow(month.slice(0, 1), t0, t1), L.curveWindow(month, t1, t0),
    L.curveWindow(month, last + 10, last + 100), L.curveWindow(month, t0, t1, 1)], [[], [], [], []]);
  eq('an unknown bound draws nothing, not NaN', [L.curveWindow(month, NaN, t1).length, L.curveWindow(month, t0, NaN).length], [0, 0]);
}

// distanceKm: pin the earth's radius itself. Half the equator is pi*R, so this fixes R to
// the metre; the "about 560 km" check above tolerates 3 km and cannot.
near('half way round the world is pi times the radius', L.distanceKm(0, 0, 0, 180), Math.PI * 6371, 1e-6);

// nearest: asking for none must give none, not one.
eq('nearest with a limit of zero is empty', L.nearest(shipped, 37.8, -122.4, 0), []);
eq('a negative limit is empty too', L.nearest(shipped, 37.8, -122.4, -3), []);

// gaugeFor: the two guarantees the shipped gauge block rests on and nothing covered --
// the exact edge of the reach, and that NEARNESS beats the id tie-break. A gauge list is
// built so the nearer gauge has the LARGER id: if the tie-break's `&&` ever becomes `||`,
// or `===` becomes `!==`, the page reads a gauge that is not the closest one.
{
  const g = (id, lat, lng) => ({ id, lat, lng, name: id, region: 'r', state: 'X', tz: 'UTC', g: 1 });
  const here0 = { id: 'HERE', lat: 37.1, lng: -122.0, tz: 'UTC' };
  const far = g('A', 37.1, -122.5), near0 = g('Z', 37.1, -122.1);
  eq('the nearer gauge wins even with the later id', L.gaugeFor(here0, [far, near0]).id, 'Z');
  eq('and in the other input order', L.gaugeFor(here0, [near0, far]).id, 'Z');
  // Exactly equidistant, three of them handed over in the wrong order: a two-gauge tie
  // compares one pair and would let a broken tie-break through.
  const tie = [g('M', 37.1, -121.9), g('A', 37.1, -122.1), g('Z', 37.1, -121.9)];
  eq('an exact tie is broken by the lower id', L.gaugeFor(here0, tie).id, 'A');
  eq('the tie-break does not depend on input order', L.gaugeFor(here0, [...tie].reverse()).id, 'A');
  // The reach is inclusive at its exact edge, which 39/41 km cannot show.
  const d = L.distanceKm(here0.lat, here0.lng, far.lat, far.lng);
  eq('a gauge exactly at the reach counts', L.gaugeFor(here0, [far], d).id, 'A');
  ok('a hair beyond it does not', L.gaugeFor(here0, [far], d - 1e-9) === null);
  eq('no gauges at all is null', L.gaugeFor(here0, []), null);
  eq('no station is null', L.gaugeFor(null, [near0]), null);
}

// search: the four ranks, in the wrong input order, on a list built for it. Done against
// synthetic stations so each branch is reached on purpose rather than by luck.
{
  const st = (id, name, region) => ({ id, name, region, lat: 1, lng: 1, tz: 'UTC' });
  const list = [
    st('555', 'Nowhere', 'Bayview County'),      // rank 2: region only
    st('bay777', 'Nowhere Else', 'Nowhere'),     // rank 3: id prefix only
    st('111', 'Old Bay Light', 'Nowhere'),       // rank 1: mid-name
    st('222', 'Bay Harbor', 'Nowhere'),          // rank 0: name prefix
  ];
  eq('ranks: name-prefix, mid-name, region, then bare id',
    L.search(list, 'bay').map((s) => s.id), ['222', '111', '555', 'bay777']);
  // Same rank, three of them, handed over in reverse: the name tie-break must sort them.
  const same = [st('1', 'Bay Charlie', 'r'), st('2', 'Bay Bravo', 'r'), st('3', 'Bay Alpha', 'r')];
  eq('equal ranks are ordered by name', L.search(same, 'bay').map((s) => s.id), ['3', '2', '1']);
  // Rank must BEAT alphabetical order, or a collapsed rank reads as correct: the two are
  // only distinguishable when they disagree. 'Bay Zulu' is a name-prefix match that sorts
  // after 'Abraham Bay', a mid-name one, so rank has to be what decides.
  const fight = [
    st('mid', 'Abraham Bay', 'Nowhere'),
    st('pre', 'Bay Zulu', 'Nowhere'),
    st('reg', 'Nowhere', 'Bayside'),
  ];
  eq('a name-prefix match outranks an earlier-sorting mid-name one',
    L.search(fight, 'bay').map((s) => s.id), ['pre', 'mid', 'reg']);
  // And on the shipped list, which is what the reader types into: every hit on the first
  // page of a common word must be a real name-prefix match.
  ok('the first page of "bay" is all name-prefix matches', (() => {
    const r = L.search(shipped, 'bay', 10);
    return r.length === 10 && r.every((x) => L.fold(x.name).startsWith('bay'));
  })());
  // 21 stations in the shipped list share a folded name with another. Equal rank and equal
  // name must keep the order they came in: an inconsistent comparator reverses them.
  const same3 = [st('3', 'Bay Point', 'r'), st('1', 'Bay Point', 'r'), st('2', 'Bay Point', 'r')];
  eq('stations sharing a name keep their input order',
    L.search(same3, 'bay').map((x) => x.id), ['3', '1', '2']);
  const many = Array.from({ length: 30 }, (_, i) => st('id' + i, 'Bay Same', 'r'));
  eq('and still do past the length where the sort changes strategy',
    L.search(many, 'bay', 30).map((x) => x.id), many.map((x) => x.id));
  // A match one character into the name is still a mid-name match, not a region or id one.
  // Reachable by typing a word short of its first letter ('akland' for Oakland).
  eq('a match at the second character ranks as mid-name',
    L.search([st('x', 'Oakland Pier', 'Nowhere'), st('y', 'Nowhere', 'Akland County')], 'akland')
      .map((z) => z.id), ['x', 'y']);
  eq('a limit of zero finds nothing', L.search(list, 'bay', 0), []);
  eq('a station matched only by its id still comes back', L.search(list, 'bay777').map((s) => s.id), ['bay777']);
  eq('nothing matches nothing', L.search(list, 'zzz'), []);
}

// daylightLows: asking for none must give none. `n > 0 ? n : 0` guards a negative limit,
// and slice(0, 1) would hand the page a tide it did not ask for.
{
  const sf2 = { lat: 37.8063, lng: -122.4659, tz: 'America/Los_Angeles' };
  const low = [{ t: '2026-10-27 12:00', v: 1, type: 'L' }];
  eq('no lows asked for, none given', [
    L.daylightLows(low, sf2, '2026-10-27 00:00', 0),
    L.daylightLows(low, sf2, '2026-10-27 00:00', -4)], [[], []]);
}

// --- the sun, against Python's own implementation ----------------------------------------
//
// sunWall decides which low tides the month list shows, and three hand-pinned days left
// the solar coefficients unguarded: 24 mutants of them changed the page's answer and the
// suite passed every one. test/facts.py now recomputes sunrise and sunset in Python over a
// grid of places and dates -- the same published NOAA algorithm, every coefficient and sign
// transcribed separately, which is the class of fault that survived -- and anchors itself
// to NOAA's solar calculator at the three days above (facts.py asserts those anchors when
// it writes the file, so this grid cannot drift away from an outside source unnoticed).
eq('the sun reference carries its outside anchors', facts.sun_anchors.length, 3);
ok('the sun grid spans the year and both polar cases',
  facts.sun.length >= 90 && facts.sun.some((r) => r.polar === 'day') && facts.sun.some((r) => r.polar === 'night'),
  `${facts.sun.length} place-days`);
{
  let agree = 0;
  const wrong = [];
  for (const r of facts.sun) {
    const got = L.sunWall(r.date, r.lat, r.lng, r.tz);
    if (got.rise === r.rise && got.set === r.set && got.polar === r.polar) agree++;
    else if (wrong.length < 4) wrong.push(`${r.place} ${r.date}: ${JSON.stringify(got)} vs ${r.rise}/${r.set}/${r.polar}`);
  }
  ok(`sunrise and sunset agree with Python at every place-day (${facts.sun.length})`,
    agree === facts.sun.length, wrong.join(' | '));
}

// --- the day's dark hours, shaded on the curve (2026-12-05) ------------------------------
{
  const sf = [37.8063, -122.4659, 'America/Los_Angeles'];
  // 07:10 is minute 430 and 16:50 is 1010: SF's sun on 2026-12-05, from sunWall itself.
  eq('SF night is before sunrise and after sunset', L.nightBands('2026-12-05', ...sf), [[0, 430], [1010, 1440]]);
  eq('SF caption names both', L.sunText('2026-12-05', ...sf), 'sunrise 7:10 am, sunset 4:50 pm');
  eq('polar night is dark all day', L.nightBands('2026-12-21', 71.29, -156.79, 'America/Anchorage'), [[0, 1440]]);
  eq('polar day is never dark', L.nightBands('2026-06-21', 71.29, -156.79, 'America/Anchorage'), []);
  // The EDGE of the midnight sun, where this date is polar day but its neighbours are not.
  // Deep inside polar day (Utqiagvik in June, above) all three days nightBands walks are
  // polar, so the `k === 0` guard is indistinguishable from `k !== 0` or `k === 1` there --
  // both of those survived the whole suite until these two cases were added. At 66.6N the
  // season is days long, so the guard's own day is the only one that can supply the band.
  eq('Arctic Circle, 4 Jun: the last minutes of dark either side of midnight',
    L.nightBands('2026-06-04', 66.6, 0, 'UTC'), [[0, 26], [1423, 1440]]);
  // 6 Jul 2026 at 66.6N is still midnight sun: never dark. Reading the NEXT day's polar flag
  // instead of this one's turns that into dark-all-day -- the worst possible inversion.
  eq('Arctic Circle, 6 Jul: midnight sun is never dark, not always dark',
    L.nightBands('2026-07-06', 66.6, 0, 'UTC'), []);
  eq('polar captions', [L.sunText('2026-12-21', 71.29, -156.79, 'America/Anchorage'),
    L.sunText('2026-06-21', 71.29, -156.79, 'America/Anchorage')], ['the sun does not rise', 'the sun does not set']);
  // Bethel in June sets after midnight: the dark is the small hours between the PREVIOUS
  // evening's sunset (00:24 of this date) and this morning's rise, then from the late
  // sunset on. Taking only this date's own pair would shade 00:00-00:24 as light.
  const bethel = L.nightBands('2026-06-21', 60.79, -161.76, 'America/Anchorage');
  ok('Bethel in June: dark starts after the previous sunset, not at midnight',
    bethel.length === 1 && bethel[0][0] > 0 && bethel[0][1] < 360, JSON.stringify(bethel));
  // Massacre Bay, Attu: 173 E on Adak's clock. Before the 2026-12-05 fix sunWall gave Dec 4's
  // sun for Dec 5, every low read as dark, and the month's daylight list was always empty.
  const attu = { lat: 52.84, lng: 173.195, tz: 'America/Adak' };
  eq('Attu gets its own day\'s sun', L.sunWall('2026-12-05', attu.lat, attu.lng, attu.tz),
    { rise: '2026-12-05 10:23', set: '2026-12-05 18:12', polar: null });
  eq('Attu night bands', L.nightBands('2026-12-05', attu.lat, attu.lng, attu.tz), [[0, 623], [1092, 1440]]);
  eq('an Attu low at 1 pm is in daylight',
    L.daylightLows([{ t: '2026-12-05 13:00', v: -0.3, type: L.L }, { t: '2026-12-05 03:00', v: -0.9, type: L.L }],
      attu, '2026-12-05 00:00', 5).map((r) => r.t), ['2026-12-05 13:00']);
  ok('every band lies inside the day and in order', [sf, [52.84, 173.195, 'America/Adak'], [-9.3833, -171.25, 'Etc/GMT-13']]
    .every((p) => L.nightBands('2026-03-08', ...p).every(([a, b], i, all) => a >= 0 && b <= 1440 && a < b && (!i || all[i - 1][1] < a))));
}

// --- tidal currents (tide-currents) -------------------------------------------------------
for (const st of facts.currents) {
  const rows = L.parseCurrents(load(st.id, 'currents'));
  eq(`currents at ${st.id} read as Python reads them`, rows, st.rows);
  for (const [now, want] of Object.entries(st.next)) {
    eq(`next slack/flood/ebb at ${st.id} from ${now}`, L.nextCurrents(rows, now), want);
  }
}
{
  const gg = facts.currents[0].rows;
  ok('the fixture has all three kinds', ['slack', 'flood', 'ebb'].every((k) => gg.some((r) => r.type === k)));
  ok('an ebb speed is positive', gg.filter((r) => r.type === 'ebb').every((r) => r.kn > 0));
  const row = (o) => ({ current_predictions: { cp: [o] } });
  const good = { Type: 'flood', Time: '2026-03-01 05:00', Velocity_Major: 2.5, meanFloodDir: 61, meanEbbDir: 239 };
  eq('a good flood row', L.parseCurrents(row(good)), [{ t: '2026-03-01 05:00', type: 'flood', kn: 2.5, dir: 61 }]);
  eq('an ebb runs toward the ebb heading, unsigned',
    L.parseCurrents(row({ ...good, Type: 'ebb', Velocity_Major: -1.85 })), [{ t: '2026-03-01 05:00', type: 'ebb', kn: 1.85, dir: 239 }]);
  eq('slack has no heading', L.parseCurrents(row({ ...good, Type: 'slack', Velocity_Major: -0.01 }))[0].dir, null);
  eq('an unknown type is dropped', L.parseCurrents(row({ ...good, Type: 'max' })), []);
  eq('a bad time is dropped', L.parseCurrents(row({ ...good, Time: '2026-03-01T05:00' })), []);
  eq('a missing speed is dropped, not read as slack', L.parseCurrents(row({ ...good, Velocity_Major: null })), []);
  eq('a non-numeric speed is dropped', L.parseCurrents(row({ ...good, Velocity_Major: 'x' })), []);
  eq('an error payload is no rows', L.parseCurrents({ error: { message: 'Currents predictions are not available' } }), []);
  eq('no payload is no rows', L.parseCurrents(null), []);
  eq('three rows out of order come back in order', L.parseCurrents({ current_predictions: { cp: [
    { ...good, Time: '2026-03-01 09:00' }, { ...good, Time: '2026-03-01 01:00' }, { ...good, Time: '2026-03-01 05:00' },
  ] } }).map((r) => r.t), ['2026-03-01 01:00', '2026-03-01 05:00', '2026-03-01 09:00']);
  const n = L.nextCurrents([{ t: '2026-03-01 05:00', type: 'slack' }], '2026-03-01 05:00');
  ok('a slack at now still counts as next', n.slack && n.slack.t === '2026-03-01 05:00');
  eq('nothing after now is null', L.nextCurrents([{ t: '2026-03-01 05:00', type: 'slack' }], '2026-03-01 06:00').slack, null);

  const c = (id, lat, lng) => ({ id, name: id, lat, lng });
  const cs = [c('FAR', 37.5, -122.0), c('B', 37.05, -122.0), c('A', 37.1, -122.0)];
  const tideSt = { lat: 37.0, lng: -122.0 };
  eq('the nearest current station wins', L.currentFor(tideSt, cs).id, 'B');
  ok('it carries its distance', Math.abs(L.currentFor(tideSt, cs).km - 5.56) < 0.05);
  eq('none within 15 km is none', L.currentFor({ lat: 30, lng: -122 }, cs), null);
  eq('15 km is the default bar', L.currentFor(tideSt, [c('E', 37.14, -122.0)]), null);
  eq('a tie goes to the lower id', L.currentFor(tideSt, [c('Z', 37.05, -122.0), c('Y', 37.05, -122.0)]).id, 'Y');
  eq('no station, no current', L.currentFor(null, cs), null);

  eq('0 degrees is N', L.compass(0), 'N');
  eq('61 degrees is ENE', L.compass(61), 'ENE');
  eq('239 degrees is WSW', L.compass(239), 'WSW');
  eq('225 degrees is SW', L.compass(225), 'SW');
  eq('350 degrees is N', L.compass(350), 'N');
  eq('348 degrees is NNW', L.compass(348), 'NNW');
  eq('no heading is blank', L.compass(null), '');
}

{
  const tides = [{ t: '2026-03-01 04:00', v: 5, type: 'H' }, { t: '2026-03-01 10:00', v: 1, type: 'L' }, { t: '2026-03-01 16:00', v: 5, type: 'H' }];
  const o = L.slackOffset({ t: '2026-03-01 10:38' }, tides);
  eq('slack 38 min after the low', [o.min, o.tide.type], [38, 'L']);
  eq('slack before a high is negative', L.slackOffset({ t: '2026-03-01 15:10' }, tides).min, -50);
  eq('the nearest tide wins, not the first', L.slackOffset({ t: '2026-03-01 15:00' }, [tides[2], tides[0], tides[1]]).tide.t, '2026-03-01 16:00');
  eq('it crosses midnight', L.slackOffset({ t: '2026-03-02 00:20' }, [{ t: '2026-03-01 23:50', v: 1, type: 'L' }]).min, 30);
  eq('no tides, no offset', L.slackOffset({ t: '2026-03-01 10:38' }, []), null);
  eq('no slack, no offset', L.slackOffset(null, tides), null);
}

// --- tide-range: the month's biggest and smallest tides -----------------------------------
// Reference answers recomputed by a separate Python pass over the same NOAA files
// (test/noaa/*-month.json, 30 days of hilo fetched 2026-11-02), not by this module.
{
  const turns = (sid) => {
    const t = L.swingTurns(L.dailySwings(L.parseRows(load(sid, 'month'))));
    const f = (ds) => ds.map((d) => [d.date, Math.round(d.swing * 1000) / 1000]);
    return { big: f(t.big), small: f(t.small) };
  };
  eq('SF (mixed): biggest near new and full moon', turns('9414290'),
    { big: [['2026-11-09', 6.73], ['2026-11-25', 8.681]], small: [['2026-11-04', 5.172], ['2026-11-17', 4.159]] });
  eq('Boston (semidiurnal)', turns('8443970'),
    { big: [['2026-11-08', 10.585], ['2026-11-26', 13.25]], small: [['2026-11-03', 8.825], ['2026-11-17', 7.469]] });
  eq('Pensacola (diurnal): a turn on every cycle, no gaps', turns('8729840'),
    { big: [['2026-11-11', 1.626], ['2026-11-27', 2.264]], small: [['2026-11-05', 0.401], ['2026-11-19', 0.391]] });

  const sw = L.dailySwings(L.parseRows(load('9414290', 'month')));
  eq('one swing per day, every day', sw.length, 31);
  near('a swing that began before midnight belongs to the day it ends', sw.find((d) => d.date === '2026-11-02').swing, 5.176, 0.001);
  const pens = L.dailySwings(L.parseRows(load('8729840', 'month')));
  ok('a one-tide diurnal day still has a swing', pens.find((d) => d.date === '2026-11-12').swing > 1.5);

  const r = (t, v, type) => ({ t, v, type });
  eq('a fall counts as much as a rise', L.dailySwings([r('2026-01-01 01:00', 6, 'H'), r('2026-01-01 07:00', 1, 'L')]), [{ date: '2026-01-01', swing: 5 }]);
  eq('the first tide has no swing', L.dailySwings([r('2026-01-01 01:00', 6, 'H')]), []);
  const days = (...s) => s.map((swing, i) => ({ date: `d${i}`, swing }));
  // Three or more, out of order: a two-element case hides comparator bugs.
  eq('a peak in the middle', L.swingTurns(days(1, 3, 2)).big.map((d) => d.date), ['d1']);
  eq('a plateau counts once, on its first day', L.swingTurns(days(1, 3, 3, 1)).big.map((d) => d.date), ['d1']);
  eq('the last day is never a turn', L.swingTurns(days(1, 2, 3)), { big: [], small: [] });

  // A bar label stays inside the chart (labelX). "Dec 7" at 12px: half-width 18 units.
  eq('a label over the first bar is pushed in to its half-width', L.labelX(6, 'Dec 7', 375), 18);
  eq('a label over the last bar is pulled in from the right edge', L.labelX(370, 'Dec 7', 375), 357);
  eq('a label already inside does not move', L.labelX(200, 'Dec 7', 375), 200);
  eq('exactly at the left bound it stays', L.labelX(18, 'Dec 7', 375), 18);
  eq('one unit past the left bound it moves', L.labelX(17, 'Dec 7', 375), 18);
  eq('exactly at the right bound it stays', L.labelX(357, 'Dec 7', 375), 357);
  near('a wider label is held further in', L.labelX(0, 'Dec 24', 375), 21.6, 1e-9);
  eq('the font size scales the bound', L.labelX(0, 'Dec 7', 375, 10), 15);
  eq('a chart narrower than the label centres it', L.labelX(3, 'Dec 7', 30), 15);
  eq('the first day is never a turn', L.swingTurns(days(3, 2, 1)), { big: [], small: [] });
  eq('a trough in the middle', L.swingTurns(days(3, 1, 2)).small.map((d) => d.date), ['d1']);
  eq('w bounds the window', L.swingTurns(days(1, 5, 1, 1, 1, 1, 1, 2, 1), 2).big.map((d) => d.date), ['d1', 'd7']);
  eq('w=4 is the default', L.swingTurns(days(1, 5, 1, 1, 1, 2, 1)).big.map((d) => d.date), ['d1']);
}

// --- the month's highest tides (king-tides) --------------------------------------------
{
  // Flood levels are above STND; the answers below are NOAA's numbers minus MLLW, by hand.
  const fl = (sid) => L.floodLevel(load(sid, 'floodlevels'), load(sid, 'datums'));
  eq('SF: NWS minor 13.02 above STND is 7.04 above MLLW', fl('9414290'), { ft: 7.04, by: 'NWS' });
  eq('Boston: NWS minor 16.03 - MLLW 3.53', fl('8443970'), { ft: 12.5, by: 'NWS' });
  eq('Pensacola: NWS minor 11.69 - MLLW 8.43', fl('8729840'), { ft: 3.26, by: 'NWS' });
  eq('Seldovia: only an action level, so no flood level', fl('9455920'), null);
  const dat = (pairs) => ({ datums: pairs.map(([name, value]) => ({ name, value })) });
  eq('NOS is the fallback when NWS has none', L.floodLevel({ nws_minor: null, nos_minor: 10 }, dat([['STND', 0], ['MLLW', 4]])), { ft: 6, by: 'NOS' });
  eq('NWS wins over NOS', L.floodLevel({ nws_minor: 9, nos_minor: 10 }, dat([['STND', 0], ['MLLW', 4]])), { ft: 5, by: 'NWS' });
  eq('a datums list in another frame is shifted by STND', L.floodLevel({ nws_minor: 9 }, dat([['MLLW', 1], ['STND', -3]])), { ft: 5, by: 'NWS' });
  eq('no MLLW, no level', L.floodLevel({ nws_minor: 9 }, dat([['STND', 0], ['MHHW', 4]])), null);
  eq('a 404 page is no level', L.floodLevel(null, dat([['STND', 0], ['MLLW', 4]])), null);

  const sfm = L.parseRows(load('9414290', 'month'));
  eq('SF: the five highest highs, one per day, highest first',
    L.highestHighs(sfm, '2026-11-02 00:00').map((r) => [r.t, r.v]),
    [['2026-11-25 10:49', 7.029], ['2026-11-26 11:38', 6.952], ['2026-11-24 10:05', 6.939],
      ['2026-11-23 09:25', 6.716], ['2026-11-27 12:31', 6.687]]);  // recomputed in Python from the fixture
  const r = (t, v, type = 'H') => ({ t, v, type });
  // Three or more, out of order: a two-element case hides comparator bugs.
  const rs = [r('2026-01-02 09:00', 5), r('2026-01-01 09:00', 7), r('2026-01-03 09:00', 6), r('2026-01-01 21:00', 6.5), r('2026-01-03 03:00', 9, 'L')];
  eq('highest first, one per day, lows ignored', L.highestHighs(rs, '2026-01-01 00:00').map((x) => x.t), ['2026-01-01 09:00', '2026-01-03 09:00', '2026-01-02 09:00']);
  eq('the day keeps its higher high, whichever comes first', L.highestHighs([r('2026-01-01 09:00', 5), r('2026-01-01 21:00', 6), r('2026-01-02 09:00', 1)], '2026-01-01 00:00').map((x) => x.v), [6, 1]);
  eq('a tie goes to the earlier day', L.highestHighs([r('2026-01-03 09:00', 5), r('2026-01-01 09:00', 5), r('2026-01-02 09:00', 5)], '2026-01-01 00:00', 2).map((x) => x.t), ['2026-01-01 09:00', '2026-01-02 09:00']);
  eq('a past tide is not ahead', L.highestHighs([r('2026-01-01 09:00', 9), r('2026-01-02 09:00', 1), r('2026-01-03 09:00', 2)], '2026-01-01 12:00').map((x) => x.v), [2, 1]);
  eq('a tide at now still counts', L.highestHighs([r('2026-01-01 12:00', 3)], '2026-01-01 12:00').length, 1);
  eq('asking for none gives none', [L.highestHighs(rs, '2026-01-01 00:00', 0), L.highestHighs(rs, '2026-01-01 00:00', -2)], [[], []]);

  eq('below the flood level', L.floodMarginText(11.837, 12.5), `0.7${L.NB}ft below`);
  eq('over the flood level', L.floodMarginText(13, 12.5), `0.5${L.NB}ft over`);
  eq('SF on Nov 25 is at it (0.011 ft short)', L.floodMarginText(7.029, 7.04), 'at flood level');
  eq('just past the at-band is below', L.floodMarginText(7.0, 7.06), `0.1${L.NB}ft below`);
}

// --- edges mutwatch found unpinned (2026-11-03) -----------------------------------------------
{
  const days = (...s) => s.map((swing, i) => ({ date: `d${i}`, swing }));
  eq('a trough plateau counts once, on its first day', L.swingTurns(days(5, 3, 3, 6, 7)).small.map((d) => d.date), ['d1']);
  eq('the after-window reaches w days', L.swingTurns(days(1, 5, 4, 4, 6, 1)).big.map((d) => d.date), ['d4']);
  eq('and no further', L.swingTurns(days(1, 5, 4, 4, 4, 4, 9)).big.map((d) => d.date), ['d1']);
  eq('the default before-window is 4 days, not 5', L.swingTurns(days(9, 1, 1, 1, 1, 5, 1)).big.map((d) => d.date), ['d5']);

  const r = (t, v, type = 'H') => ({ t, v, type });
  eq('two equal highs in a day: the earlier stays', L.highestHighs([r('2026-01-01 09:00', 5), r('2026-01-01 21:00', 5)], '2026-01-01 00:00').map((x) => x.t), ['2026-01-01 09:00']);
  eq('asking for one gives one', L.highestHighs([r('2026-01-01 09:00', 5), r('2026-01-02 09:00', 6)], '2026-01-01 00:00', 1).map((x) => x.v), [6]);
  eq('exactly 0.05 ft off is not at flood level', L.floodMarginText(0, 0.05), `0.1${L.NB}ft below`);

  const dat = (pairs) => ({ datums: pairs.map(([name, value]) => ({ name, value })) });
  eq('no datums at all, no level', L.floodLevel({ nws_minor: 9 }, null), null);
  eq('no STND in the list reads as 0', L.floodLevel({ nws_minor: 7 }, dat([['MLLW', 0.5]])), { ft: 6.5, by: 'NWS' });

  const good = { Time: '2026-03-01 05:00', Type: 'flood', Velocity_Major: 2.5, meanFloodDir: 61, meanEbbDir: 239 };
  eq('a null row and a numeric time are skipped, not thrown on', L.parseCurrents({ current_predictions: { cp: [null, { ...good, Time: 5 }, good] } }).length, 1);
  eq('an empty-string speed is dropped, not read as 0', L.parseCurrents({ current_predictions: { cp: [{ ...good, Velocity_Major: '' }] } }), []);

  const c = (id, lat, lng) => ({ id, name: id, lat, lng });
  eq('a tie keeps the lower id when it comes first', L.currentFor({ lat: 37, lng: -122 }, [c('Y', 37.05, -122.0), c('Z', 37.05, -122.0)]).id, 'Y');
  eq('a station exactly at the bar counts', L.currentFor({ lat: 37, lng: -122 }, [c('A', 37, -122)], 0).id, 'A');

  const tides = [r('2026-03-01 11:00', 5), r('2026-03-01 13:00', 1, 'L')];
  eq('slack midway: the first of the two nearest wins', L.slackOffset({ t: '2026-03-01 12:00' }, tides).min, 60);
  eq('an undefined slack, no offset', L.slackOffset(undefined, tides), null);
  eq('no tide list, no offset', L.slackOffset({ t: '2026-03-01 12:00' }, null), null);

  eq('11.25 degrees rounds up to NNE', L.compass(11.25), 'NNE');
  eq('a heading past 360 wraps', L.compass(371.25), 'NNE');
}

// --- the measured trace on the chart ---------------------------------------------------------
{
  const o = (t, v) => ({ t, v });
  const obs = [o('2026-03-01 23:48', 9), o('2026-03-01 23:54', 9),
    o('2026-03-02 00:00', 1), o('2026-03-02 00:06', 2), o('2026-03-02 00:12', 3),
    o('2026-03-02 00:48', 4), o('2026-03-02 00:54', 5), o('2026-03-02 01:00', 6),
    o('2026-03-02 02:00', 7)];
  const lines = L.observedLines(obs, '2026-03-02');
  eq('observed: only the day asked for, split at the outage, lone readings dropped',
    lines.map((l) => l.map((p) => p.v)), [[1, 2, 3], [4, 5, 6]]);
  eq('observed: minutes are the station wall clock', lines[0][0].m, L.wallMinutes('2026-03-02 00:00'));
  eq('observed: a gap of exactly OBS_GAP_MIN stays one line',
    L.observedLines([o('2026-03-02 00:00', 1), o('2026-03-02 00:30', 2)], '2026-03-02').length, 1);
  eq('observed: a week-old gauge draws nothing today', L.observedLines(obs, '2026-03-09'), []);
  eq('observed: no readings, no lines', L.observedLines([], '2026-03-02'), []);
  // The real SF fixture: 31 six-minute readings over three hours, one unbroken line.
  const sf = L.parseObserved(load('9414290', 'water_level'));
  const sfl = L.observedLines(sf, sf[0].t.slice(0, 10));
  eq('observed: the SF fixture is one line of every reading', [sfl.length, sfl[0].length], [1, sf.length]);
}

// --- observedLines gaps, and the distance a dangling bearing may absorb ----------------
// Added 2026-11-18. mutwatch's blind probe named OBS_GAP_MIN and observedLines as never
// reached by test/equiv-sweep.mjs, and three mutants were surviving this suite. Each case
// below names the mutation it kills, so a later edit can tell which are load-bearing.
{
  const day = '2026-03-01';
  const rr = (hhmm, v) => ({ t: `${day} ${hhmm}`, v });
  const vals = (ls) => ls.map((l) => l.map((p) => p.v));

  // kills L255 `OBS_GAP_MIN = 30` -> `31`: 31 minutes apart is an outage, not a trace
  eq('observed: a 31-minute gap starts a new line',
     vals(L.observedLines([rr('00:00', 1), rr('00:10', 2), rr('00:41', 3), rr('00:51', 4)], day)),
     [[1, 2], [3, 4]]);
  eq('observed: a gap of exactly OBS_GAP_MIN stays one line',
     vals(L.observedLines([rr('00:00', 1), rr('00:30', 2), rr('00:40', 3)], day)),
     [[1, 2, 3]]);
  eq('observed: a line of a single reading is dropped -- a dot is not a trace',
     vals(L.observedLines([rr('00:00', 1), rr('02:00', 2), rr('02:10', 3)], day)),
     [[2, 3]]);
  // kills L262 `m === null || !Number.isFinite(r.v)` -> `&&`: either side alone drops it
  eq('observed: a reading with no value is dropped, not drawn',
     vals(L.observedLines([rr('00:00', 1), rr('00:10', NaN), rr('00:20', 3)], day)),
     [[1, 3]]);
  eq('observed: a reading with an unparseable time is dropped, not drawn',
     vals(L.observedLines([rr('00:00', 1), { t: `${day} ohno`, v: 2 }, rr('00:20', 3)], day)),
     [[1, 3]]);
  eq('observed: a reading from another day never reaches this axis',
     vals(L.observedLines([rr('00:00', 1), { t: '2026-02-28 00:10', v: 9 }, rr('00:20', 3)], day)),
     [[1, 3]]);
  eq('observed: no readings at all is no lines', L.observedLines(null, day), []);
}

// kills L593 `parts.length > 1` -> `>=`: a bare distance is folded into the bearing only
// while a place name would survive it. Absorbing the last part empties `place`, and the
// guard below it then returns the whole name unchanged -- a silent no-op, not a reorder.
eq('stationName folds a bare distance into the bearing when a place remains',
   L.stationName('Pooles Island, 2.0 n.mi., SSW of'), '2.0 n.mi. SSW of Pooles Island');
eq('stationName keeps a lone distance as the place rather than emptying it',
   L.stationName('2.0 n.mi., SSW of'), 'SSW of 2.0 n.mi.');

// --- the reader's recent stations ----------------------------------------------------
eq('recent: garbage in storage is no stations', L.parseRecent('{not json'), []);
eq('recent: a non-list is no stations', L.parseRecent('{"a":1}'), []);
eq('recent: null storage is no stations', L.parseRecent(null), []);
eq('recent: only NOAA-shaped ids survive, deduped, in order',
   L.parseRecent(JSON.stringify(['9414290', 42, '<img>', '9414290', 'TEC4567', ''])), ['9414290', 'TEC4567']);
eq('recent: storage is capped at RECENT_MAX',
   L.parseRecent(JSON.stringify(['1000001', '1000002', '1000003', '1000004', '1000005', '1000006'])),
   ['1000001', '1000002', '1000003', '1000004', '1000005']);
eq('recent: a new station goes to the front', L.pushRecent(['A000001', 'B000002'], 'C000003'), ['C000003', 'A000001', 'B000002']);
eq('recent: a revisited station moves, not repeats', L.pushRecent(['A000001', 'B000002', 'C000003'], 'B000002'), ['B000002', 'A000001', 'C000003']);
eq('recent: pushing past the cap drops the oldest',
   L.pushRecent(['1000001', '1000002', '1000003', '1000004', '1000005'], '1000009'),
   ['1000009', '1000001', '1000002', '1000003', '1000004']);
eq('recent: a malformed id is not stored', L.pushRecent(['A000001'], 'x'), ['A000001']);
{
  const sts = [{ id: '1000001' }, { id: '9414290' }, { id: '8443970' }, { id: '9455920' }];
  eq('start: the URL wins over the reader\'s habit', L.startStation(sts, '8443970', ['9455920'], '9414290').id, '8443970');
  eq('start: no URL opens the newest recent station', L.startStation(sts, null, ['9455920', '8443970'], '9414290').id, '9455920');
  eq('start: a recent id no longer shipped is skipped, not fatal', L.startStation(sts, null, ['7777777', '8443970'], '9414290').id, '8443970');
  eq('start: an unknown URL id falls to recent', L.startStation(sts, '7777777', ['8443970'], '9414290').id, '8443970');
  eq('start: no URL and no history opens the fallback', L.startStation(sts, null, [], '9414290').id, '9414290');
  eq('start: nothing known opens the first station', L.startStation(sts, null, [], '0000000').id, '1000001');
  eq('start: an empty list opens nothing', L.startStation([], null, ['9414290'], '9414290'), null);
}

// --- the strip past the first week --------------------------------------------------
{
  const week = [{ t: '2026-11-22 03:00', v: 1, type: 'L' }, { t: '2026-11-22 09:00', v: 6, type: 'H' }, { t: '2026-11-23 04:00', v: 2, type: 'L' }];
  const month = [{ t: '2026-11-22 09:00', v: 6.5, type: 'H' }, { t: '2026-12-20 15:00', v: -1.7, type: 'L' },
    { t: '2026-11-30 10:00', v: 7, type: 'H' }, { t: '2026-11-22 03:00', v: 1, type: 'L' }];
  const m = L.mergeByTime(week, month);
  eq('merge: union by time, sorted, no repeats', m.map((r) => r.t),
     ['2026-11-22 03:00', '2026-11-22 09:00', '2026-11-23 04:00', '2026-11-30 10:00', '2026-12-20 15:00']);
  eq('merge: the later fetch wins a shared time', m[1].v, 6.5);
  eq('merge: a day only the week had is kept', L.groupByDay(m).map((d) => d.date), ['2026-11-22', '2026-11-23', '2026-11-30', '2026-12-20']);
  eq('merge: nothing from the month leaves the week as it was', L.mergeByTime(week, []).map((r) => r.v), [1, 6, 2]);
  const days = L.groupByDay(m);
  eq('pick: a picked day weeks out opens', L.pickDay(days, '2026-12-20', '2026-11-23'), 3);
  eq('pick: nothing picked opens today', L.pickDay(days, null, '2026-11-23'), 1);
  eq('pick: a picked day outside the window falls back to today', L.pickDay(days, '2027-01-05', '2026-11-23'), 1);
  eq('pick: today outside the window opens the first day', L.pickDay(days, null, '2026-10-01'), 0);
  eq('pick: an empty strip opens index 0', L.pickDay([], '2026-11-23', '2026-11-23'), 0);
  // The first day in the window is YESTERDAY (the first fetch covers yesterday .. +5), and a
  // reader can tap it. Every check above picks a day at index 1 or later, so `i >= 0` read as
  // `i > 0` passed the suite while silently showing today instead of the day tapped.
  eq('pick: the first day in the window — yesterday — can be picked',
     L.pickDay(days, days[0].date, '2026-11-23'), 0);
  // and it is genuinely index 0, not today's index, or the check above would prove nothing
  eq('pick: that first day is not today', [days[0].date, L.pickDay(days, null, '2026-11-23')], ['2026-11-22', 1]);
}

// ---- when NOAA does not answer ------------------------------------------------------------
// The failure the hub saw live (2026-12-01): a 504 with no CORS header arrives as status 0.
{
  for (const st of [0, 429, 500, 502, 503, 504, 599]) ok(`retry: status ${st} is asked again`, L.retryable(st) === true);
  for (const st of [200, 400, 403, 404, 499, 600]) ok(`retry: status ${st} is not`, L.retryable(st) === false);
  ok('retry: two waits, shortest first', L.RETRY_MS.length === 2 && L.RETRY_MS[0] < L.RETRY_MS[1] && L.RETRY_MS[0] >= 500,
     JSON.stringify(L.RETRY_MS));
  ok('retry: the waits total under 10 s, or the reader gives up first',
     L.RETRY_MS.reduce((a, b) => a + b, 0) <= 10000);
  // The bounds above are satisfied by 1501 and 4001 as happily as by the real values, so
  // they pinned nothing: the equivalence sweep said both off-by-one mutants CHANGE what the
  // page does and no check caught either (2026-12-02). These are the waits measured against
  // NOAA's cold-URL 504 from the hub on 2026-12-01 -- a figure about the outside world, so
  // it gets an exact assertion and a reason to move it, not a range.
  eq('retry: the two waits are the measured ones, 1.5 s then 4 s', L.RETRY_MS, [1500, 4000]);

  // Three rows, stored out of order and one malformed: the copy must come back sorted and clean.
  const rowsIn = [
    { t: '2026-12-02 05:30', v: 9.555, type: 'H' },
    { t: '2026-12-01 23:06', v: 0.315, type: 'L' },
    { t: '2026-12-02 11:36', v: 0.947, type: 'L' },
  ];
  const clean = L.parseRows({ predictions: rowsIn });
  const one = L.putCopy({}, '8443970', clean, '2026-12-01 23:38', ['8443970']);
  const back = L.parseCopies(JSON.stringify(one));
  eq('copy: survives storage exactly', back, { '8443970': { saved: '2026-12-01 23:38', rows: clean } });
  eq('copy: rows come back sorted', back['8443970'].rows.map((r) => r.t),
     ['2026-12-01 23:06', '2026-12-02 05:30', '2026-12-02 11:36']);
  const dirty = JSON.stringify({
    '8443970': { saved: '2026-12-01 23:38', rows: [...rowsIn, { t: 'soon', v: 1, type: 'H' }, { t: '2026-12-03 01:00', v: 'x', type: 'L' }] },
    '<img>': { saved: '2026-12-01 23:38', rows: rowsIn },
    '9414290': { saved: 7, rows: rowsIn },
    '9447130': { saved: '2026-12-01 20:00', rows: 'no' },
    '1612340': { saved: '2026-12-01 20:00', rows: [{ t: 'bad', v: 1, type: 'H' }] },
  });
  eq('copy: storage is untrusted — bad ids, rows and fields dropped', L.parseCopies(dirty),
     { '8443970': { saved: '2026-12-01 23:38', rows: clean } });
  eq('copy: garbage in storage is no copies', L.parseCopies('{not json'), {});
  eq('copy: null storage is no copies', L.parseCopies(null), {});
  eq('copy: a list is no copies', L.parseCopies('[1,2]'), {});
  // Why the Array.isArray arm is not redundant with the STATION_ID filter below it: a short
  // list is rejected either way, because Object.entries gives index keys ('0', '1') that no
  // station id can match. At index 10000 the key is '10000' -- five digits, which STATION_ID
  // accepts -- and without this arm a hand-written list would load as a station's saved
  // tides. Found by the equivalence sweep, which could tell `||` from `&&` here only once
  // it was fed a list this long (2026-12-02).
  const longList = new Array(10001).fill(0);
  longList[10000] = { saved: '2026-12-01 23:38', rows: [{ t: '2026-12-02 05:30', v: '9.5', type: 'H' }] };
  eq('copy: a list is no copies however long, even where an index looks like a station id',
     L.parseCopies(JSON.stringify(longList)), {});

  // putCopy keeps only the recent stations, and replaces this one's older copy.
  const older = { '8443970': { saved: '2026-11-20 08:00', rows: clean.slice(0, 1) },
                  '9414290': { saved: '2026-11-29 08:00', rows: clean },
                  '9447130': { saved: '2026-11-28 08:00', rows: clean } };
  const kept = L.putCopy(older, '8443970', clean, '2026-12-01 23:38', ['8443970', '9414290']);
  eq('copy: only recent stations are kept', Object.keys(kept).sort(), ['8443970', '9414290']);
  eq('copy: this station\'s copy is replaced by the newer one', kept['8443970'], { saved: '2026-12-01 23:38', rows: clean });
  eq('copy: another recent station\'s copy is untouched', kept['9414290'], older['9414290']);
  eq('copy: no rows saves nothing new', L.putCopy({}, '8443970', [], '2026-12-01 23:38', ['8443970']), {});
  eq('copy: a bad id saves nothing', L.putCopy({}, '<x>', clean, '2026-12-01 23:38', ['<x>']), {});
  // `keep` is the RECENT list, and a station can be recent without ever having been saved
  // (its fetch failed, which is the whole reason copies exist). The carry-over guard is
  // `k !== id && copies[k]`; read as `||` it carries every recent station whether or not
  // there is anything to carry, writing `{'9455920': undefined}` into storage -- which
  // JSON.stringify then drops silently, so nothing downstream would have complained. No
  // check had a recent station with no copy, so the mutant survived (2026-12-02).
  const sparse = L.putCopy(older, '8443970', clean, '2026-12-01 23:38',
                           ['8443970', '9414290', '9455920']);
  eq('copy: a recent station with nothing saved adds no key at all',
     Object.keys(sparse).sort(), ['8443970', '9414290']);
  ok('copy: ...not a key holding undefined', !('9455920' in sparse), JSON.stringify(Object.keys(sparse)));

  // copyFor: usable only while a tide in it is still to come, at the station's wall clock.
  eq('copy: found while a tide is still ahead', L.copyFor(back, '8443970', '2026-12-02 06:00'), back['8443970']);
  eq('copy: found at the exact minute of its last tide', L.copyFor(back, '8443970', '2026-12-02 11:36'), back['8443970']);
  eq('copy: wholly in the past is no copy', L.copyFor(back, '8443970', '2026-12-02 11:37'), null);
  eq('copy: another station\'s copy is never used', L.copyFor(back, '9414290', '2026-12-01 12:00'), null);
}

// --- a listed row against now: passed, next, or later ------------------------------------
{
  // San Francisco's 2026-12-02 tides as NOAA gave them, and the next day's: at 8:25 pm all
  // three of today's are gone and the next is tomorrow's 12:15 am.
  const sf = [{ t: '2026-12-02 06:31', v: 5.684, type: 'H' }, { t: '2026-12-02 12:47', v: 1.482, type: 'L' },
              { t: '2026-12-02 18:36', v: 4.142, type: 'H' }, { t: '2026-12-03 00:15', v: 1.223, type: 'L' },
              { t: '2026-12-03 07:12', v: 5.939, type: 'H' }];
  const at = (now) => sf.map((r) => L.rowWhen(r, now, sf));
  eq('when: evening -- every row of today has passed, the next is tomorrow\'s first', at('2026-12-02 20:25'),
     ['past', 'past', 'past', 'next', '']);
  eq('when: midday -- one passed, one next, the rest later', at('2026-12-02 09:00'),
     ['past', 'next', '', '', '']);
  eq('when: at the exact minute of a tide it is next, not passed', at('2026-12-02 12:47'),
     ['past', 'next', '', '', '']);
  eq('when: one minute after it has passed', at('2026-12-02 12:48'),
     ['past', 'past', 'next', '', '']);
  eq('when: before the window nothing has passed', at('2026-12-01 23:00'),
     ['next', '', '', '', '']);
  eq('when: after the window everything has', at('2026-12-04 00:00'),
     ['past', 'past', 'past', 'past', 'past']);
  // The table shows one DAY, but "next" is the series': Thursday's first row is not next
  // while Wednesday still has a tide to come.
  const thu = sf.filter((r) => r.t.startsWith('2026-12-03'));
  eq('when: a later day\'s first row is not next while today still has one', thu.map((r) => L.rowWhen(r, '2026-12-02 09:00', sf)), ['', '']);
  eq('when: no series means nothing is next', L.rowWhen(sf[1], '2026-12-02 09:00', []), '');
  eq('when: a row with no time is unmarked', L.rowWhen({ v: 1 }, '2026-12-02 09:00', sf), '');
  eq('when: no clock is unmarked', L.rowWhen(sf[1], undefined, sf), '');
  // The guard's three disjuncts, one test each -- added 2026-12-03 after mutwatch found
  // both `||`s in it survivable. `!r` was untested at all: under `!r && ...` a missing row
  // reaches `typeof r.t` and throws, and nothing noticed. The second `||` is subtler: for
  // every ORDINARY malformed row (t missing, null, a number) the body happens to return ''
  // as well, so only a t that is not a string but STRINGIFIES to a comparable time tells
  // the two apart -- ["2026-12-02 06:00"] is valid JSON a bad feed can send, and under
  // `typeof r.t !== 'string' && typeof now !== 'string'` it reads as 'past'. The guard is
  // a typeof check and must not be a comparison that works by accident.
  eq('when: a missing row is unmarked, not a crash', L.rowWhen(null, '2026-12-02 09:00', sf), '');
  eq('when: an undefined row is unmarked', L.rowWhen(undefined, '2026-12-02 09:00', sf), '');
  eq('when: a non-string time that stringifies to one is still unmarked',
     L.rowWhen({ t: ['2026-12-02 06:00'], v: 1 }, '2026-12-02 09:00', sf), '');
  eq('when: a non-string clock that stringifies to one is still unmarked',
     L.rowWhen(sf[1], ['2026-12-02 23:00'], sf), '');
  // Currents carry other type strings; only the time matters.
  const cur = [{ t: '2026-12-02 19:15', type: 'slack' }, { t: '2026-12-02 21:27', type: 'ebb', kn: 1 },
               { t: '2026-12-03 00:41', type: 'slack' }];
  eq('when: currents mark the same way', cur.map((r) => L.rowWhen(r, '2026-12-02 20:25', cur)), ['past', 'next', '']);
}

// --- edges mutwatch found unpinned (2026-12-05) -----------------------------------------------
//
// Two real gaps and two provable equivalents, on the same three lines. Kept apart on purpose:
// the first two kill a mutant, the last four only prove WHY the other two cannot be killed.
{
  // (1) heightIn's `v >= 0` sign test. `v > 0` differs from it at exactly 0 and nowhere else,
  // and 0.0 ft is a real reading -- a tide sitting on the datum -- so "−0.0 ft" is reachable
  // from the feed, not a contrived input. heightText already had this check; heightIn, which
  // is what the page actually calls once a unit is chosen, did not. -0 is the other witness:
  // `-0 >= 0` is true and `-0 > 0` is false, so it separates the two the same way.
  eq('a tide at the datum is 0.0, not −0.0', L.heightIn(0), `0.0${L.NB}ft`);
  eq('negative zero is not a negative height', L.heightIn(-0), `0.0${L.NB}ft`);
  eq('a tide at the datum is 0.00 m, not −0.00 m', L.heightIn(0, 'm'), `0.00${L.NB}m`);
  eq('negative zero is not a negative height, in metres', L.heightIn(-0, 'm'), `0.00${L.NB}m`);

  // (2) The width of the "at flood level" band is half the last printed digit: 0.05 ft, 0.005 m.
  // The suite tested 0.03 (inside) and exactly 0.05 (outside) but nothing in between, so any
  // NARROWING of the band survived -- 0.5 * 11 ** -1 is 0.0455, and every d between 0.0455 and
  // 0.05 then prints "0.0 ft below", the contradiction the band exists to prevent. These two sit
  // in that gap. The thresholds are written as literals, not read from DECIMALS, so a mutant
  // that moves DECIMALS cannot move the test with it.
  eq('0.048 ft short is at flood level, not "0.0 ft below"', L.floodMarginText(7.002, 7.05), 'at flood level');
  eq('0.0047 m short is at flood level, not "0.00 m below"', L.floodMarginText(7.0345, 7.05, 'm'), 'at flood level');

  // (3) and (4) are NOT kills. floodMarginText's `d > 0` and departureText's `diff > 0` cannot be
  // told from `>=`: the two differ only at exactly 0 (and -0), and in both functions the line
  // above returns early there -- the flood band catches |d| < 0.05 ft, CALM_FT catches
  // |diff| < 0.25 ft. So 0 never reaches either ternary and both mutants are equivalent,
  // accepted in projects/mutation-audit/pins.json rather than killed. Asserting a literal
  // 'below' at d === 0 would pin behaviour the shipped code cannot produce.
  // What these four checks pin is the PREMISE: that each enclosing guard still returns early at
  // zero. If CALM_FT or the flood band ever became 0, the equivalence would quietly stop holding
  // and nothing else in the suite would notice -- these would red instead.
  eq('a high exactly at the flood level never reaches the above/below ternary',
     L.floodMarginText(7.05, 7.05), 'at flood level');
  eq('and the same in metres', L.floodMarginText(7.05, 7.05, 'm'), 'at flood level');
  eq('a departure of exactly zero never reaches the above/below ternary',
     L.departureText(0), 'about as predicted');
  eq('and negative zero does not either', L.departureText(-0), 'about as predicted');
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
