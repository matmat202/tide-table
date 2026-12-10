// Tide Table — the page. All arithmetic lives in tide-logic.js, which is tested directly;
// this file fetches, renders and handles input, and holds no tide maths of its own.
import * as T from './tide-logic.js';

const API = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter';
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

// Every table goes in its own horizontal scroller. A table cannot reflow narrower than its
// widest heading, so at 1.5x fonts on a 360px phone the four-column highest-tides table wants
// ~366px no matter how the cells wrap; without this the whole PAGE scrolled sideways there.
const scroller = (t) => {
  const d = el('div', 'tscroll');
  d.append(t);
  return d;
};

let STATIONS = [];
let GAUGES = [];             // stations where NOAA also measures the water (g:1)
let current = null;          // the station being shown
let rows = [];               // high/low predictions
let hourly = [];             // NOAA's harmonic series, when the station has one
let month = [];              // high/low for the next 30 days, for the daylight lows
let picked = null;            // the date the reader picked on the strip; null = today
let water = null;            // what the nearest gauge measured: { gauge, dep, temp, seen }
let CURRENTS = null;         // current-prediction stations, loaded after the first draw
let flow = null;             // the nearest current station's predictions: { st, rows }
let drawnAt = 0;            // the width the charts were last drawn for; 0 while a message shows
let flood = null;            // NOAA's minor flood level above MLLW: { ft, by }, when it has one
let copied = null;           // station wall-clock the shown rows were saved at, when NOAA did not answer

// The reader's recent stations (tide-logic.js says why). Storage can be absent or refuse a
// write -- private modes, a full quota -- and then the page simply forgets; it never breaks.
const RECENT_KEY = 'tide-table:recent';
const readRecent = () => { try { return T.parseRecent(localStorage.getItem(RECENT_KEY)); } catch { return []; } };
const saveRecent = (id) => {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(T.pushRecent(readRecent(), id))); } catch { /* forget */ }
};
// Feet or metres (tide-logic.js says why). A choice the reader made wins; until they make
// one, their browser's language decides. Every height on the page goes through hText.
const UNIT_KEY = 'tide-table:unit';
let UNIT = (() => {
  try { const u = T.parseUnit(localStorage.getItem(UNIT_KEY)); if (u) return u; } catch { /* none */ }
  return T.defaultUnit(navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]);
})();
const hText = (ft) => T.heightIn(ft, UNIT);
const sayUnit = () => {
  const src = $('#src-unit');
  if (src) src.textContent = UNIT === 'm' ? 'in metres, converted from NOAA\'s feet' : 'in feet';
};
function setUnit(u) {
  UNIT = u;
  try { localStorage.setItem(UNIT_KEY, u); } catch { /* forget */ }
  sayUnit();
  render();
}

// The last good high/low rows of each recent station (tide-logic.js says why). Saved after
// saveRecent, so the copy kept is always one of the recent stations'.
const COPY_KEY = 'tide-table:copies';
const readCopies = () => { try { return T.parseCopies(localStorage.getItem(COPY_KEY)); } catch { return {}; } };
const saveCopy = (station, got) => {
  try {
    const saved = T.wallNow(new Date(), station.tz);
    localStorage.setItem(COPY_KEY, JSON.stringify(T.putCopy(readCopies(), station.id, got, saved, readRecent())));
  } catch { /* forget */ }
};

// ---- data ---------------------------------------------------------------------------

const ymd = (d) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;

// A window around today, wide enough that "next tide" always has an answer and the day
// strip has somewhere to go. Asked for in the STATION's local time (lst_ldt): NOAA applies
// each station's DST itself, which is the one thing this page must not try to redo.
function predictionUrl(station, interval, ahead = 5) {
  const now = new Date();
  const from = new Date(now.getTime() - 86400000);
  const to = new Date(now.getTime() + ahead * 86400000);
  const q = new URLSearchParams({
    product: 'predictions', application: 'tide-table',
    begin_date: ymd(from), end_date: ymd(to),
    datum: 'MLLW', station, time_zone: 'lst_ldt', units: 'english',
    format: 'json', interval,
  });
  return `${API}?${q}`;
}

// A gauge, in its own local time: the last two hours of six-minute prediction, which is
// what the measurement is paired against, and a day of measured levels -- 24 hours back
// always covers the station's whole day so far, which the chart draws beside the curve.
function gaugeUrl(id, product) {
  const q = new URLSearchParams({
    product, application: 'tide-table', station: id, range: product === 'water_level' ? '24' : '2',
    datum: 'MLLW', time_zone: 'lst_ldt', units: 'english', format: 'json',
  });
  if (product === 'predictions') q.set('interval', '6');
  if (product === 'water_temperature') { q.delete('range'); q.delete('datum'); q.set('date', 'latest'); }
  return `${API}?${q}`;
}

// Peak flood, peak ebb and slack at a CURRENT station, in its own local time. Asked from
// yesterday so the day strip's earlier days have rows too.
function currentsUrl(id) {
  const now = new Date();
  const q = new URLSearchParams({
    product: 'currents_predictions', application: 'tide-table', station: id,
    begin_date: ymd(new Date(now.getTime() - 86400000)), end_date: ymd(new Date(now.getTime() + 5 * 86400000)),
    time_zone: 'lst_ldt', units: 'english', format: 'json', interval: 'MAX_SLACK',
  });
  return `${API}?${q}`;
}

// Station metadata: flood levels and tidal datums (king-tides). A separate API from the
// predictions; both answer CORS with `*`.
const MDAPI = 'https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations';
const floodUrl = (id) => `${MDAPI}/${id}/floodlevels.json`;
const datumsUrl = (id) => `${MDAPI}/${id}/datums.json?units=english`;

// Asked again after each of T.RETRY_MS when the failure is one a moment can cure: NOAA's
// gateway 504s a cold URL, without CORS, so the page sees a network error (status 0).
async function fetchJson(url) {
  for (let i = 0; ; i++) {
    let status = 0, why = 'no answer';
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
      status = r.status;
      why = `NOAA returned ${r.status}`;
    } catch (e) { why = (e && e.message) || why; }
    if (i >= T.RETRY_MS.length || !T.retryable(status)) throw new Error(why);
    await new Promise((res) => setTimeout(res, T.RETRY_MS[i]));
  }
}

// Requests started before the station list is in. Each is taken once, by the first
// getJson for the same URL; a miss (a different date, a different station) just fetches.
const early = new Map();
function prefetch(url) {
  const p = fetchJson(url);
  p.catch(() => {});   // one nobody takes must not log an unhandled rejection
  early.set(url, p);
}
function getJson(url) {
  const p = early.get(url);
  if (!p) return fetchJson(url);
  early.delete(url);
  return p;
}

// ---- rendering -----------------------------------------------------------------------

function message(text, bad = false, retry = null) {
  const out = $('#out');
  out.replaceChildren();
  drawnAt = 0;          // a message holds no chart, so a resize must not redraw over it
  const box = el('div', bad ? 'msg bad' : 'msg', text);
  if (retry) {
    const b = el('button', 'retry', 'Try again');
    b.type = 'button';
    b.addEventListener('click', retry);
    box.append(' ', b);
  }
  out.append(box);
}

// The gauge block is NOT part of the headline any more. Measured on the live page at 390px
// on 2026-11-14: the chart began 634px down, and 155px of that was this block -- the gauge
// reading plus its wind/pressure caveat -- sitting between the headline and the day strip.
// It is supplementary to the chart, not a preamble to it, so render() appends it under the
// chart instead. Its note still says "the table below", which is still true there.
// Two buttons, the unit on show pressed. In the headline card because that is where the
// first height is read; switching redraws the whole page in the other unit.
function unitSwitch() {
  const g = el('div', 'units');
  g.setAttribute('role', 'group');
  g.setAttribute('aria-label', 'Height unit');
  for (const [u, name] of [['ft', 'feet'], ['m', 'metres']]) {
    const b = el('button', null, u);
    b.type = 'button';
    b.dataset.unit = u;
    b.title = `Heights in ${name}`;
    b.setAttribute('aria-pressed', String(UNIT === u));
    b.addEventListener('click', () => { if (UNIT !== u) setUnit(u); });
    g.append(b);
  }
  return g;
}

function headline(station, now, withWater = true) {
  const box = el('div', 'now');
  box.append(unitSwitch());
  box.append(el('p', 'station', `${T.stationName(station.name)} · ${station.region} · station ${station.id}`));

  const { next, prev } = T.nextTide(rows, now);
  if (!next) {
    box.append(el('p', 'headline', 'No further tides in the fetched window.'));
    if (withWater && water) box.append(measured(water));
    return box;
  }
  const kind = next.type === T.H ? 'High' : 'Low';
  const p = el('p', 'headline');
  p.append(document.createTextNode(`${kind} water `));
  const b = el('b', null, T.clockText(next.t));
  p.append(b);
  const nd = T.clockWhen(next.t, now).slice(T.clockText(next.t).length);
  if (nd) p.append(document.createTextNode(nd));
  p.append(document.createTextNode(`, ${T.untilText(now, next.t)}`));
  box.append(p);

  const after = rows[T.nextTide(rows, now).index + 1];
  const bits = [`${hText(next.v)} above MLLW`];
  if (prev) bits.push(`last ${prev.type === T.H ? 'high' : 'low'} was ${T.clockWhen(prev.t, now)}`);
  if (after) bits.push(`then ${after.type === T.H ? 'high' : 'low'} at ${T.clockWhen(after.t, now)}`);
  box.append(el('p', 'after', bits.join(' · ')));
  if (withWater && water) box.append(measured(water));
  return box;
}

// A reading more than this old is said to be old rather than passed off as 'now'.
const STALE_MIN = 90;

function ago(gauge, t) {
  const m = T.wallMinutes(T.wallNow(new Date(), gauge.tz)) - T.wallMinutes(t);
  return Number.isFinite(m) ? m : 0;
}

// What the water is actually doing: the gap between the gauge and the prediction, which is
// the one thing a tide table cannot know in advance.
// longDay is the strip's own label for the day on show ('today', else 'Thu, Nov 19'). The
// reading is from NOW: on another day the table below is not what it is measured against.
function measured({ gauge, dep, temp }, longDay = 'today') {
  const box = el('div', 'water');
  const where = gauge.km > 0
    ? `At ${T.stationName(gauge.name)}, the nearest NOAA gauge (${gauge.km < 10 ? gauge.km.toFixed(1) : Math.round(gauge.km)}${T.NB}km away)`
    : 'At this station\'s NOAA gauge';
  if (dep) {
    const p = el('p', 'meas');
    const calm = Math.abs(dep.diff) < T.CALM_FT;
    p.append(document.createTextNode(`${where}, the water measured ${hText(dep.v)} at ${T.clockText(dep.t)}: `));
    p.append(el('b', calm ? null : dep.diff > 0 ? 'up' : 'down', T.departureText(dep.diff, UNIT)));
    p.append(document.createTextNode('.'));
    box.append(p);
    if (!calm) {
      box.append(el('p', 'note', `Wind, air pressure and river flow move the water as well as the moon. While this lasts, tides ${gauge.km > 0 ? 'nearby' : 'here'} run about ${hText(Math.abs(dep.diff))} ${dep.diff > 0 ? 'higher' : 'lower'} than ${longDay === 'today' ? 'the table below' : `predicted. That is a reading from now, not a forecast for ${longDay}`}.`));
    }
    if (ago(gauge, dep.t) > STALE_MIN) box.append(el('p', 'note', `That is the gauge's latest reading; it has not reported since ${T.clockText(dep.t)}.`));
  } else {
    box.append(el('p', 'note', `${where} has no reading for the last two hours.`));
  }
  if (temp && ago(gauge, temp.t) <= STALE_MIN) box.append(el('p', 'temp', `Water ${UNIT === 'm' ? `${((temp.v - 32) / 1.8).toFixed(1)} °C (${temp.v.toFixed(1)} °F)` : `${temp.v.toFixed(1)} °F (${((temp.v - 32) / 1.8).toFixed(1)} °C)`} at ${T.clockText(temp.t)}.`));
  return box;
}

// Both charts draw in a coordinate space as wide as the page shows them, so an SVG font
// size is a CSS pixel size. They used a fixed 700-wide viewBox, which a 390px phone shrank
// to half: every 11px label rendered at about 5.6px, unreadable on the device a tide table
// is mostly read on. Capped at 700 so a wide screen draws exactly what it always did.
const drawWidth = () => Math.round(Math.min(700, Math.max(280, $('#out').clientWidth || 700)));

// The curve, as an SVG. NOAA's hourly series where it exists, the interpolation otherwise.
function chart(day, now) {
  // AXIS is a reserved strip at the bottom for the hour labels. Without it the hour text
  // and a low-water label landed on top of each other, which bin/audit reports as
  // overlapping blocks -- two labels in the same place are unreadable whatever the colour.
  const W = drawWidth(), Hh = 248, padX = 34, padY = 22, AXIS = 30;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${Hh}`);
  svg.setAttribute('role', 'img');

  const dayRows = day.tides;
  if (dayRows.length < 2) {
    svg.setAttribute('aria-label', 'Not enough tides on this day to draw a curve.');
    return { svg, usedHourly: false };
  }
  const t0 = T.wallMinutes(`${day.date} 00:00`), t1 = t0 + 1440;
  const inDay = (m) => m >= t0 && m <= t1;

  const hourlyPts = T.curveFromHourly(hourly).filter((p) => inDay(p.m));
  const usedHourly = hourlyPts.length > 6;
  // The interpolation needs the neighbouring extremes, or the curve stops at midnight; and
  // it samples this day alone, or a month of rows leaves one point per ~95 minutes.
  const pts = usedHourly ? hourlyPts : T.curveWindow(rows, t0, t1);
  if (!pts.length) {
    svg.setAttribute('aria-label', 'No curve available for this day.');
    return { svg, usedHourly };
  }

  // The measured water, on top of the prediction -- but only from the station's OWN gauge.
  // A neighbour's gauge up to 40 km off has its own tide times, so its trace on this curve
  // would show a phase error as if it were a surge. Today only: readings exist up to now.
  const seen = water && water.gauge.km === 0 ? T.observedLines(water.seen, day.date) : [];
  const vs = pts.map((p) => p.v).concat(dayRows.map((r) => r.v), seen.flat().map((p) => p.v));
  const lo = Math.min(...vs), hi = Math.max(...vs);
  const span = hi - lo || 1;
  const floorY = Hh - padY - AXIS;           // the curve's baseline, above the axis strip
  const x = (m) => padX + ((m - t0) / 1440) * (W - padX * 2);
  // Headroom for the time labels: one above the day's highest point, one below its lowest.
  // The curve used to touch both edges, so those two labels were clamped onto the curve and
  // its dot drew through them ("2:1●pm") -- invisible at 5.6px, plain once labels were readable.
  const top = padY + 14, bottom = floorY - 20;
  const y = (v) => bottom - ((v - lo) / span) * (bottom - top);

  // Night, behind everything: a low at 6:30 am in December is under the stars, and whether
  // a tide falls in daylight is the first thing a tidepooler asks of the curve. The caption
  // gives the same sunrise and sunset in words.
  for (const [a, b] of T.nightBands(day.date, current.lat, current.lng, current.tz)) {
    const r = document.createElementNS(svg.namespaceURI, 'rect');
    r.setAttribute('class', 'night');
    r.setAttribute('x', x(t0 + a).toFixed(1)); r.setAttribute('width', (x(t0 + b) - x(t0 + a)).toFixed(1));
    r.setAttribute('y', padY - 8); r.setAttribute('height', floorY - padY + 8);
    r.setAttribute('fill', 'var(--sunk)');
    svg.append(r);
  }

  // Midnight, 06, 12, 18 gridlines, so the curve can be read against the clock.
  for (let h = 0; h <= 24; h += 6) {
    const gx = x(t0 + h * 60);
    const line = document.createElementNS(svg.namespaceURI, 'line');
    line.setAttribute('x1', gx); line.setAttribute('x2', gx);
    line.setAttribute('y1', padY - 8); line.setAttribute('y2', floorY);
    line.setAttribute('stroke', 'var(--rule)');
    svg.append(line);
    const lab = document.createElementNS(svg.namespaceURI, 'text');
    lab.setAttribute('x', gx); lab.setAttribute('y', Hh - 9);
    lab.setAttribute('text-anchor', 'middle');
    lab.setAttribute('font-size', '11'); lab.setAttribute('fill', 'var(--muted)');
    lab.textContent = h === 24 ? '24' : String(h).padStart(2, '0');
    svg.append(lab);
  }

  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.m).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const fill = document.createElementNS(svg.namespaceURI, 'path');
  fill.setAttribute('d', `${d}L${x(pts[pts.length - 1].m).toFixed(1)},${floorY}L${x(pts[0].m).toFixed(1)},${floorY}Z`);
  fill.setAttribute('fill', 'var(--sea-2)'); fill.setAttribute('opacity', '0.55');
  svg.append(fill);
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', d); path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'var(--sea)'); path.setAttribute('stroke-width', '2.5');
  svg.append(path);

  for (const line of seen) {
    const o = document.createElementNS(svg.namespaceURI, 'path');
    o.setAttribute('class', 'observed');
    o.setAttribute('d', line.map((p, i) => `${i ? 'L' : 'M'}${x(p.m).toFixed(1)},${y(p.v).toFixed(1)}`).join(''));
    o.setAttribute('fill', 'none'); o.setAttribute('stroke', 'var(--ink)');
    o.setAttribute('stroke-width', '2'); o.setAttribute('stroke-linejoin', 'round');
    svg.append(o);
  }

  // The extremes themselves, which are the exact numbers, marked on the sketch.
  for (const r of dayRows) {
    const m = T.wallMinutes(r.t);
    const c = document.createElementNS(svg.namespaceURI, 'circle');
    c.setAttribute('cx', x(m)); c.setAttribute('cy', y(r.v)); c.setAttribute('r', '4');
    c.setAttribute('fill', r.type === T.H ? 'var(--high)' : 'var(--low)');
    svg.append(c);
    const lab = document.createElementNS(svg.namespaceURI, 'text');
    lab.setAttribute('x', Math.min(W - padX, Math.max(padX, x(m))));
    lab.setAttribute('y', Math.min(floorY - 4, Math.max(padY + 2, y(r.v) + (r.type === T.H ? -10 : 17))));
    lab.setAttribute('text-anchor', 'middle');
    lab.setAttribute('font-size', '11.5'); lab.setAttribute('fill', 'var(--ink-2)');
    lab.textContent = T.clockText(r.t);
    svg.append(lab);
  }

  // Where we are now, but only on the day that actually contains now.
  if (T.dayOf(now) === day.date) {
    const m = T.wallMinutes(now);
    if (inDay(m)) {
      const line = document.createElementNS(svg.namespaceURI, 'line');
      line.setAttribute('x1', x(m)); line.setAttribute('x2', x(m));
      line.setAttribute('y1', padY - 8); line.setAttribute('y2', floorY);
      line.setAttribute('stroke', 'var(--alert)'); line.setAttribute('stroke-width', '2');
      svg.append(line);
    }
  }

  const kinds = dayRows.map((r) => `${r.type === T.H ? 'high' : 'low'} ${T.clockText(r.t)} at ${hText(r.v)}`);
  const said = seen.length ? ' The gauge\'s measured level is drawn as a dark line.' : '';
  svg.setAttribute('aria-label', `Tide curve for ${day.date}: ${kinds.join(', ')}.${said}`);
  return { svg, usedHourly, measured: seen.length > 0 };
}

// A row's kind cell: the tag, then "passed" / "next" in words, so the marking is not
// colour alone and a screen reader hears it too.
function whenRow(tr, kind, when) {
  if (!when) return;
  tr.className = when;
  kind.append(el('span', 'when', when === 'past' ? 'passed' : 'next'));
}

function table(day, now) {
  const t = el('table');
  const head = el('tr');
  for (const [h, cls] of [['Tide', ''], ['Time', 'num'], ['Height', 'num']]) {
    const th = el('th', cls, h);
    if (cls) th.style.textAlign = 'right';
    head.append(th);
  }
  // Node.append() returns undefined, so this cannot be chained. Caught by the browser
  // shot, which is the only test that runs the real DOM.
  const thead = el('thead');
  thead.append(head);
  t.append(thead);
  const body = el('tbody');
  for (const r of day.tides) {
    const tr = el('tr');
    const kind = el('td', 'kind');
    kind.append(el('span', `tag ${r.type === T.H ? 'h' : 'l'}`, r.type === T.H ? 'High' : 'Low'));
    tr.append(kind);
    whenRow(tr, kind, T.rowWhen(r, now, rows));
    tr.append(el('td', 'num', T.clockText(r.t)));
    tr.append(el('td', 'num', hText(r.v)));
    body.append(tr);
  }
  t.append(body);
  return t;
}

// Open a day the page names further down (a daylight low, a king tide) on the strip, and
// bring the chart back into view: the lists sit below the fold, and render() now keeps the
// reader where they were.
function openDay(date) {
  picked = date;
  render();
  const fig = $('#out figure');
  if (fig) fig.scrollIntoView({ block: 'center' });
}

// A list row's day as a button that opens it, when the strip has that day; plain text if not.
function dayCell(date, text) {
  const td = el('td');
  if (!T.groupByDay(rows).some((d) => d.date === date)) { td.textContent = text; return td; }
  const b = el('button', 'dayjump', text);
  b.type = 'button';
  b.addEventListener('click', () => openDay(date));
  td.append(b);
  return td;
}

function render() {
  if (!current) return;
  const now = T.wallNow(new Date(), current.tz);
  const days = T.groupByDay(rows);
  if (!days.length) { message('NOAA returned no predictions for this station.', true); return; }
  // The fetched window opens YESTERDAY, so index 0 is the wrong default: the page once
  // opened on yesterday's tides with no now-marker anywhere (the browser shot caught it).
  const dayIndex = T.pickDay(days, picked, T.dayOf(now));
  const day = days[dayIndex];

  // Emptying #out collapses the page, and the browser then clamps the scroll to the top: every
  // late arrival (the month, the gauge, the currents) threw a reader who had scrolled down to
  // the month lists back up to the headline. Hold the height while it is rebuilt.
  const out = $('#out');
  const y = window.scrollY;
  out.style.minHeight = `${out.offsetHeight}px`;
  out.replaceChildren();
  drawnAt = drawWidth();
  out.append(headline(current, now, false));
  if (copied) {
    const n = el('div', 'msg copy',
      `NOAA did not answer, so these are its predictions as saved on this device on ${dayText(T.dayOf(copied))} at `
      + `${T.clockText(copied)}. Predictions do not change, so the times and heights are right; `
      + 'the curve is interpolated and there is no live gauge until NOAA answers. ');
    const b = el('button', 'retry', 'Try again');
    b.type = 'button';
    b.addEventListener('click', () => show(current));
    n.append(b);
    out.append(n);
  }

  // The strip is SEVEN days until the month arrives (yesterday .. +5), then the month's 31. With "Sun, Nov 15" on
  // every button it wrapped to three rows on a 390px phone, pushing the chart off the
  // first screen. Short labels ("Sun 15") in one row that scrolls ITSELF -- the page
  // scrolling sideways is the thing that strands content, same reasoning as .tscroll.
  // Each button also carries the long form, which the day heading and the chart caption
  // read, so the three always name the day the same way.
  const strip = el('div', 'days');
  let currentBtn = null;
  days.forEach((d, i) => {
    const isToday = d.date === T.dayOf(now);
    const b = el('button', null, isToday ? 'Today' : shortDay(d.date, i === 0));
    b.type = 'button';
    b.dataset.long = isToday ? 'today' : dayText(d.date);
    if (i === dayIndex) { b.setAttribute('aria-current', 'true'); currentBtn = b; }
    b.addEventListener('click', () => { picked = d.date; render(); });
    strip.append(b);
  });
  out.append(strip);
  // A day picked off the right-hand end must still be visible after the re-render.
  // Scrolled within the strip only: scrollIntoView would also move the page.
  if (currentBtn) {
    const sr = strip.getBoundingClientRect(), br = currentBtn.getBoundingClientRect();
    if (br.right > sr.right) strip.scrollLeft += br.right - sr.right + 6;
    else if (br.left < sr.left) strip.scrollLeft -= sr.left - br.left + 6;
  }
  const longDay = currentBtn ? currentBtn.dataset.long : day.date;

  const fig = el('figure');
  const { svg, usedHourly, measured: drewGauge } = chart(day, now);
  fig.append(svg);
  const range = day.range === null ? 'only one kind of tide this day, so no range'
    : `range ${hText(day.range)}`;
  const capDay = longDay === 'today' ? dayText(day.date) : longDay;
  const gaugeCap = drewGauge ? ' Dark line: what the gauge measured.' : '';
  const sun = T.sunText(day.date, current.lat, current.lng, current.tz);
  const sunCap = sun === 'the sun does not set' ? ' No night: the sun does not set.' : ` Shaded: night (${sun}).`;
  fig.append(el('figcaption', null, (usedHourly
    ? `${capDay} · ${range} · curve from NOAA's hourly harmonic series.`
    : `${capDay} · ${range} · curve interpolated between high and low water (${hourly.length
      ? "NOAA's hourly series did not arrive for this day" : copied ? 'the saved copy holds high and low water only'
        : 'this station publishes no hourly series'}).`) + sunCap + gaugeCap));
  out.append(fig);
  if (water) out.append(measured(water, longDay));

  out.append(el('h3', null, longDay === 'today' ? 'Tides today' : `Tides on ${longDay}`));
  out.append(scroller(table(day, now)));
  if (flow) out.append(currentsBlock(flow, day, now, longDay));
  if (month.length) out.append(lows(T.daylightLows(month, current, now, 5)));
  if (month.length) out.append(rangeBlock(month, now));
  if (month.length) out.append(kings(T.highestHighs(month, now, 5), flood));
  out.style.minHeight = '';
  window.scrollTo(window.scrollX, y);
}

const dayText = (date, weekday = true) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US',
  { ...(weekday ? { weekday: 'short' } : {}), month: 'short', day: 'numeric', timeZone: 'UTC' });

// "Sun 15" -- the day strip's label. No month: seven of these have to sit in one row on a
// 390px phone, and the month is already in the heading and the chart caption.
//
// Built from the two parts rather than asked for as one format. en-US has no conventional
// pattern for weekday-plus-day-without-month, and toLocaleDateString({weekday,day}) answers
// "15 Sun" -- measured on the live page on 2026-11-14, number first, which is not how anyone
// writes a date. The parts are still localised; only the order is ours.
// Once the strip runs a month, "Tue 24" could be either month, so the 1st says "Dec 1".
const shortDay = (date, first = false) => {
  const d = new Date(`${date}T12:00:00Z`);
  if (!first && date.endsWith('-01')) return dayText(date, false);
  const wd = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const dn = d.toLocaleDateString('en-US', { day: 'numeric', timeZone: 'UTC' });
  return `${wd} ${dn}`;
};

// Each day's biggest swing for the month, with the big and small tides named. The month
// starts yesterday, so today can be a turn; the bars start at today.
function rangeBlock(monthRows, now) {
  const sec = el('section', 'range');
  sec.append(el('h3', null, 'Biggest and smallest tides, next 30 days'));
  const all = T.dailySwings(monthRows);
  const { big, small } = T.swingTurns(all);
  const today = T.dayOf(now);
  const days = all.filter((d) => d.date >= today);
  const ahead = (ds) => ds.filter((d) => d.date >= today);
  const list = (ds) => ds.map((d) => `${dayText(d.date).replace(/ /g, T.NB)} (${hText(d.swing)})`).join(' and ');
  const b = ahead(big), s = ahead(small);
  const said = [b.length ? `Biggest swings around ${list(b)}` : '', s.length ? `smallest around ${list(s)}` : '']
    .filter(Boolean).join('; ');
  sec.append(el('p', 'note', `${said ? `${said}. ` : ''}Each bar is the day's largest rise or fall between high and low water: big days bring the highest highs and lowest lows, small days the gentlest water.`));
  if (days.length < 2) return sec;

  const W = drawWidth(), Hh = 132, padX = 4, top = 22, AXIS = 20;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${Hh}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', said || 'Daily tidal swing for the next 30 days.');
  const max = Math.max(...days.map((d) => d.swing)) || 1;
  const slot = (W - padX * 2) / days.length, floor = Hh - AXIS;
  const isBig = new Set(b.map((d) => d.date)), isSmall = new Set(s.map((d) => d.date));
  const text = (x, y, str, anchor = 'middle') => {
    const t = document.createElementNS(svg.namespaceURI, 'text');
    t.setAttribute('x', x); t.setAttribute('y', y);
    t.setAttribute('text-anchor', anchor);
    t.setAttribute('font-size', '12'); t.setAttribute('fill', 'var(--muted)');
    t.textContent = str;
    svg.append(t);
  };
  const hOf = (d) => Math.max(2, (d.swing / max) * (floor - top));
  days.forEach((d, i) => {
    const h = hOf(d);
    const x = padX + i * slot;
    const bar = document.createElementNS(svg.namespaceURI, 'rect');
    bar.setAttribute('x', x + slot * 0.15); bar.setAttribute('width', slot * 0.7);
    bar.setAttribute('y', floor - h); bar.setAttribute('height', h);
    bar.setAttribute('fill', isBig.has(d.date) ? 'var(--sea)' : 'var(--rule)');
    const tip = document.createElementNS(svg.namespaceURI, 'title');
    tip.textContent = `${dayText(d.date)}: ${hText(d.swing)}`;
    bar.append(tip);
    svg.append(bar);
    // A label is wider than its bar, so it clears the tallest bar it spans, not just its own.
    const clear = Math.max(...days.slice(Math.max(0, i - 1), i + 2).map(hOf));
    if (isBig.has(d.date) || isSmall.has(d.date)) {
      const str = dayText(d.date, false);
      text(T.labelX(x + slot / 2, str, W), floor - clear - 6, str);
    }
  });
  text(padX, Hh - 5, 'Today', 'start');
  text(W - padX, Hh - 5, dayText(days[days.length - 1].date, false), 'end');
  const fig = el('figure');
  fig.append(svg);
  sec.append(fig);
  return sec;
}

// The month's highest high tides, each set against the station's minor flood level where
// NOAA has one. Predictions are the astronomical tide alone: wind, low pressure and river
// flow come on top, which is what the note says and why a tide "below" is not a promise.
function kings(list, fl) {
  const sec = el('section', 'kings');
  sec.append(el('h3', null, 'Highest tides, next 30 days'));
  if (!list.length) {
    sec.append(el('p', 'note', 'No high tide is predicted here in the next 30 days.'));
    return sec;
  }
  const level = fl ? `${fl.by === 'NWS' ? 'The National Weather Service' : 'NOAA'} counts minor flooding here from ${hText(fl.ft)}.` : '';
  sec.append(el('p', 'note', `The month's king tides, highest first, one per day. ${level} These are predictions of the tide alone: wind and low pressure can add ${UNIT === 'm' ? '30 cm' : 'a foot'} or more on the day.`.replace(/ +/g, ' ')));
  const t = el('table');
  const head = el('tr');
  const cols = [['Day', ''], ['Time', 'num'], ['Height', 'num']];
  if (fl) cols.push(['Flood level', 'num']);
  for (const [h, cls] of cols) {
    const th = el('th', cls, h);
    if (cls) th.style.textAlign = 'right';
    head.append(th);
  }
  const thead = el('thead');
  thead.append(head);
  t.append(thead);
  const body = el('tbody');
  for (const r of list) {
    const tr = el('tr');
    tr.append(dayCell(T.dayOf(r.t), dayText(T.dayOf(r.t))));
    tr.append(el('td', 'num', T.clockText(r.t)));
    tr.append(el('td', 'num', hText(r.v)));
    if (fl) tr.append(el('td', fl.ft - r.v < 0.05 ? 'num flood' : 'num', T.floodMarginText(r.v, fl.ft, UNIT)));
    body.append(tr);
  }
  t.append(body);
  sec.append(scroller(t));
  return sec;
}

// The month's lowest daylight lows. The day strip covers six days; the tide a tidepooler
// wants is usually outside them (37 of 40 sampled stations), so it gets its own list.
function lows(list) {
  const sec = el('section', 'lows');
  sec.append(el('h3', null, 'Lowest daylight tides, next 30 days'));
  if (!list.length) {
    sec.append(el('p', 'note', 'No low tide falls between sunrise and sunset here in the next 30 days.'));
    return sec;
  }
  sec.append(el('p', 'note', 'Low water between sunrise and sunset at the station, lowest first — the ones worth going out on the rocks for. Below 0 is a minus tide.'));
  const t = el('table');
  const head = el('tr');
  for (const [h, cls] of [['Day', ''], ['Time', 'num'], ['Height', 'num']]) {
    const th = el('th', cls, h);
    if (cls) th.style.textAlign = 'right';
    head.append(th);
  }
  const thead = el('thead');
  thead.append(head);
  t.append(thead);
  const body = el('tbody');
  for (const r of list) {
    const tr = el('tr');
    tr.append(dayCell(T.dayOf(r.t), dayText(T.dayOf(r.t))));
    tr.append(el('td', 'num', T.clockText(r.t)));
    tr.append(el('td', r.v < 0 ? 'num minus' : 'num', hText(r.v)));
    body.append(tr);
  }
  t.append(body);
  sec.append(scroller(t));
  return sec;
}

// The nearest current station's day: when the water stops (slack) and when it runs
// hardest each way. Placed under the tides because it is read against them: slack is NOT
// high or low water, and the line above the table says by how much, here, today.
// The 'Next slack' line is about NOW, so it shows only on today: under another day's table
// it named a slack that table does not list (2026-11-16, live: Thursday said "in 24m").
function currentsBlock({ st, rows: cur }, day, now, longDay = 'today') {
  const sec = el('section', 'currents');
  sec.append(el('h3', null, longDay === 'today' ? 'Currents today' : `Currents on ${longDay}`));
  const km = st.km < 10 ? st.km.toFixed(1) : Math.round(st.km);
  sec.append(el('p', 'note', `NOAA's nearest current station: ${T.stationName(st.name)} (${km}${T.NB}km away). Predictions, not for navigation.`));
  const nx = T.nextCurrents(cur, now);
  if (nx.slack && longDay === 'today') {
    const off = T.slackOffset(nx.slack, rows);
    let line = `Next slack ${T.clockText(nx.slack.t)}, ${T.untilText(now, nx.slack.t)}`;
    if (off && Math.abs(off.min) >= 10 && Math.abs(off.min) <= 240) {
      const m = Math.abs(off.min);
      const dur = m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}${T.NB}min`;
      line += ` — ${dur} ${off.min > 0 ? 'after' : 'before'} the ${off.tide.type === T.H ? 'high' : 'low'} tide, not at it.`;
    } else line += '.';
    sec.append(el('p', 'next', line));
  }
  const today = cur.filter((r) => T.dayOf(r.t) === day.date);
  if (!today.length) {
    sec.append(el('p', 'note', 'NOAA predicts no slack or peak current at this station on this day.'));
    return sec;
  }
  const t = el('table');
  const head = el('tr');
  for (const [h, cls] of [['Current', ''], ['Time', 'num'], ['Speed', 'num'], ['Toward', 'num']]) {
    const th = el('th', cls, h);
    if (cls) th.style.textAlign = 'right';
    head.append(th);
  }
  const thead = el('thead');
  thead.append(head);
  t.append(thead);
  const body = el('tbody');
  for (const r of today) {
    const tr = el('tr');
    const kind = el('td', 'kind');
    kind.append(el('span', `tag ${r.type}`, r.type === T.SLACK ? 'Slack' : r.type === T.FLOOD ? 'Peak flood' : 'Peak ebb'));
    tr.append(kind);
    whenRow(tr, kind, T.rowWhen(r, now, cur));
    tr.append(el('td', 'num', T.clockText(r.t)));
    tr.append(el('td', 'num', r.type === T.SLACK ? '—' : `${r.kn.toFixed(1)} kn`));
    tr.append(el('td', 'num', r.dir === null ? '—' : `${T.compass(r.dir)} ${Math.round(r.dir)}°`));
    body.append(tr);
  }
  t.append(body);
  sec.append(scroller(t));
  return sec;
}

// ---- choosing a station -----------------------------------------------------------------

async function show(station) {
  current = station;
  picked = null;        // today, resolved in render() once the days are known
  month = [];
  water = null;
  flow = null;
  flood = null;
  copied = null;
  $('#hits').replaceChildren();
  $('#q').value = T.stationName(station.name);
  message(`Loading tides for ${T.stationName(station.name)}…`);
  try {
    // Both asked for at once: each is a full round trip to NOAA, and in series the hourly
    // one held the first draw back by ~0.6 s on a phone link (site-speed, 2026-10-28).
    const hourlyP = getJson(predictionUrl(station.id, 'h')).then(T.parseHourly).catch(() => []);
    let hiloRaw;
    try { hiloRaw = await getJson(predictionUrl(station.id, 'hilo')); } catch (e) {
      // NOAA did not answer even after the retries. A copy saved on an earlier visit is
      // NOAA's own answer and still exact; without one, the message below says so.
      const copy = T.copyFor(readCopies(), station.id, T.wallNow(new Date(), station.tz));
      if (!copy || current !== station) throw e;
      rows = copy.rows;
      hourly = [];
      copied = copy.saved;
      saveRecent(station.id);
      render();
      return;
    }
    const err = T.errorOf(hiloRaw);
    if (err) { message(`NOAA could not predict this station: ${err}`, true); return; }
    rows = T.parseRows(hiloRaw);
    if (!rows.length) { message('NOAA returned no high or low water for this station.', true); return; }
    // The hourly series is a bonus: subordinate stations have none, and the page is fully
    // usable without it, so its failure must never take the page down.
    hourly = await hourlyP;   // [] falls back to the interpolated curve
    const url = new URL(location.href);
    url.searchParams.set('station', station.id);
    history.replaceState(null, '', url);
    saveRecent(station.id);
    saveCopy(station, rows);
    render();
    // Not awaited: the gauge is independent of the month list, and waiting behind that
    // 30-day request held the block back by seconds on the live site (2026-10-27).
    readGauge(station);
    readCurrents(station);
    readFlood(station);
    // The month is a second, larger request and the page is complete without it, so it
    // renders after, and only if the reader has not moved on to another station meanwhile.
    // Its hourly series is asked for alongside, so the strip's extra days get NOAA's curve
    // rather than an interpolation (6 ft out at Anchorage); if it fails they interpolate,
    // and the caption says so.
    try {
      const hourlyMonthP = getJson(predictionUrl(station.id, 'h', 30)).then(T.parseHourly).catch(() => []);
      const got = T.parseRows(await getJson(predictionUrl(station.id, 'hilo', 30)));
      const hm = await hourlyMonthP;
      if (current === station) {
        month = got;
        rows = T.mergeByTime(rows, got);
        hourly = T.mergeByTime(hourly, hm);
        saveCopy(station, rows);
        render();
      }
    } catch { /* the list is a bonus; its failure leaves the page as it was */ }
  } catch (e) {
    if (current === station) message(`Could not reach NOAA: ${e.message}`, true, () => show(station));
  }
}

// The gauge is a bonus too: most stations are not one, and a gauge can be down. Nothing
// here may take the page down; the worst case is that the block is simply absent.
async function readGauge(station) {
  const gauge = T.gaugeFor(station, GAUGES);
  if (!gauge) return;
  try {
    const [obs, pred] = await Promise.all([
      getJson(gaugeUrl(gauge.id, 'water_level')), getJson(gaugeUrl(gauge.id, 'predictions'))]);
    const seen = T.parseObserved(obs);
    const dep = T.departure(seen, T.parseHourly(pred));
    let temp = null;
    if (gauge.w) {
      try { temp = T.parseTemp(await getJson(gaugeUrl(gauge.id, 'water_temperature'))); } catch { /* none */ }
    }
    if (current === station) { water = { gauge, dep, temp, seen }; render(); }
  } catch { /* no block */ }
}

// Currents are a bonus as well: the station list is fetched only now, after the first
// draw, and most tide stations on open coast have no current station within 15 km.
async function readCurrents(station) {
  try {
    if (!CURRENTS) CURRENTS = (await getJson('data/currents.json')).stations;
    const st = T.currentFor(station, CURRENTS);
    if (!st) return;
    const got = T.parseCurrents(await getJson(currentsUrl(st.id)));
    if (got.length && current === station) { flow = { st, rows: got }; render(); }
  } catch { /* no block */ }
}

// The flood level is a bonus: most subordinate stations have none (NOAA answers 404), and
// then the highest-tides table simply goes without its last column.
async function readFlood(station) {
  try {
    const [levels, datums] = await Promise.all([getJson(floodUrl(station.id)), getJson(datumsUrl(station.id))]);
    const fl = T.floodLevel(levels, datums);
    if (fl && current === station) { flood = fl; render(); }
  } catch { /* no column */ }
}

function showHits(list, label = 'Matching stations') {
  const ul = $('#hits');
  ul.replaceChildren();
  ul.setAttribute('aria-label', label);
  if (list.length && label !== 'Matching stations') ul.append(el('li', 'head', label));
  for (const s of list) {
    const li = el('li');
    const b = el('button');
    b.type = 'button';
    b.append(el('span', null, T.stationName(s.name)));
    b.append(document.createTextNode(' '));
    b.append(el('span', 'where', `${s.region} · ${s.id}`));
    b.addEventListener('click', () => show(s));
    li.append(b);
    ul.append(li);
  }
}

// The stations this reader looked at before, other than the one on screen.
const recentHits = () => readRecent().filter((id) => !current || id !== current.id)
  .map((id) => STATIONS.find((s) => s.id === id)).filter(Boolean);

$('#q').addEventListener('input', (e) => {
  const q = e.target.value.trim();
  if (q.length < 2) showHits(recentHits(), 'Recent stations');
  else showHits(T.search(STATIONS, q, 12));
});

// Tapping the box while it still names the station on screen offers the recent ones, and
// selects the name so typing replaces it -- otherwise a phone user had to delete
// "San Francisco" a letter at a time before searching anything else.
$('#q').addEventListener('focus', (e) => {
  if (!current || e.target.value !== T.stationName(current.name)) return;
  e.target.select();
  showHits(recentHits(), 'Recent stations');
});

$('#locate').addEventListener('click', () => {
  if (!navigator.geolocation) { message('This browser will not share a location.', true); return; }
  message('Asking your browser where you are…');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const near = T.nearest(STATIONS, pos.coords.latitude, pos.coords.longitude, 8);
      if (!near.length) { message('No station found near you.', true); return; }
      showHits(near);
      show(near[0]);
    },
    () => message('Your browser would not share a location. Search for a station instead.', true),
    { timeout: 10000 },
  );
});

// Turning a phone, or resizing a window, changes the width the charts were drawn for.
// Redraw only when that width changes: a mobile URL bar showing and hiding fires resize
// with the height alone, and rebuilding the page then would be churn for nothing.
let resizeTimer = 0;
addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (drawnAt && drawWidth() !== drawnAt) render(); }, 150);
});

// ---- start -------------------------------------------------------------------------------

(async () => {
  sayUnit();
  // The start station's id is known before the 470 KB list is: it is in the URL, or it is
  // San Francisco. Its two NOAA requests go out now, alongside the list, instead of after
  // it -- on a phone link that was the difference between 5.6 s and ~2.5 s to the answer.
  const recent = readRecent();
  const startId = new URL(location.href).searchParams.get('station') || recent[0] || '9414290';
  if (T.STATION_ID.test(startId)) {
    prefetch(predictionUrl(startId, 'h'));
    prefetch(predictionUrl(startId, 'hilo'));
  }
  try {
    STATIONS = (await getJson('data/stations.json')).stations;
    GAUGES = STATIONS.filter((s) => s.g);
  } catch {
    message('Could not load the station list.', true);
    return;
  }
  // A shared link, else the reader's last station, else San Francisco: a mixed tide, well known.
  const start = T.startStation(STATIONS, new URL(location.href).searchParams.get('station'), recent, '9414290');
  if (start) show(start);
})();
