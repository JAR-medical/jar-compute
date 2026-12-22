/** Usage statistics. One colour throughout, because every chart shows a single measure. */
import { h, number, plural } from './ui.js';

const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const short = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const CATEGORY = { personal: 'Personal messages', work: 'Work messages', email: 'Email', documents: 'Documents and notes', other: 'Other apps' };
const TYPING_WPM = 40;

function daysBack(n) {
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  return Array.from({ length: n }, (_, i) => { const d = new Date(today); d.setDate(d.getDate() - (n - 1 - i)); return d; });
}

function duration(ms) {
  const min = Math.round(ms / 60000);
  if (min < 1) return ms > 0 ? '< 1 min' : '0 min';
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

function niceMax(v) {
  if (v <= 10) return 10;
  const step = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 5, 10].map((m) => m * step).find((m) => m >= v);
}

const tile = (label, value, note, unit) => h('div', { class: 'tile' }, h('span', {}, label), h('strong', {}, value, unit && h('small', {}, unit)), h('em', {}, note));

let tip = null;
function hover(el, value, text) {
  el.addEventListener('pointerenter', () => {
    tip?.remove();
    tip = h('div', { class: 'tip' }, h('b', {}, value), h('span', {}, text));
    document.body.append(tip);
    const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(innerWidth - t.width - 8, r.left + r.width / 2 - t.width / 2))}px`;
    tip.style.top = `${Math.max(8, r.top - t.height - 7)}px`;
  });
  el.addEventListener('pointerleave', () => { tip?.remove(); tip = null; });
  return el;
}

function dailyColumns(days) {
  const range = daysBack(30);
  const values = range.map((d) => days[key(d)]?.words || 0);
  const max = niceMax(Math.max(...values));
  const chart = h('div', { class: 'columns', role: 'img', 'aria-label': `Words per day for the last 30 days, highest ${number(Math.max(...values))}` },
    [0, 0.5, 1].map((f) => { const line = h('div', { class: 'grid' }, h('b', {}, number(max * f))); line.style.bottom = `${f * 100}%`; return line; }),
    h('div', { class: 'bars' }, range.map((d, i) => {
      const bar = h('i');
      bar.style.height = values[i] ? `max(3px, ${(values[i] / max) * 100}%)` : '0';
      return hover(h('div', {}, bar), plural(values[i], 'word'), d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }));
    })));
  return [chart, h('div', { class: 'x-axis' }, [0, 10, 20, 29].map((i) => h('span', {}, i === 29 ? 'Today' : short(range[i]))))];
}

const weeksShown = () => (innerWidth < 600 ? 20 : 40);

function calendar(days) {
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const weekday = (today.getDay() + 6) % 7; // Monday first
  const weeks = weeksShown();
  const range = daysBack((weeks - 1) * 7 + weekday + 1);
  const top = Math.max(1, ...range.map((d) => days[key(d)]?.words || 0));
  const cells = [];
  let month = -1, labelled = -5;
  range.forEach((d, i) => {
    const column = Math.floor(i / 7) + 1;
    if (i % 7 === 0 && d.getMonth() !== month) {
      month = d.getMonth();
      if (column - labelled >= 3 && column < weeks - 1) {
        const label = h('span', {}, d.toLocaleDateString('en-US', { month: 'short' }));
        label.style.gridColumn = column;
        cells.push(label);
        labelled = column;
      }
    }
    const words = days[key(d)]?.words || 0;
    const cell = h('i', { class: words ? `lvl${Math.min(4, Math.ceil((words / top) * 4))}` : '' });
    cell.style.gridColumn = column;
    cell.style.gridRow = (i % 7) + 2;
    cells.push(hover(cell, plural(words, 'word'), d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })));
  });
  return [h('div', { class: 'calendar', role: 'img', 'aria-label': `Activity over the last ${weeks} weeks` }, cells),
    h('div', { class: 'scale' }, 'Less', ['', 'lvl1', 'lvl2', 'lvl3', 'lvl4'].map((c) => h('i', { class: c })), 'More')];
}

function ranked(entries) {
  const top = entries.sort((a, b) => b[1] - a[1]).slice(0, 6);
  if (!top.length) return h('p', { class: 'muted' }, 'Nothing dictated yet.');
  return h('div', { class: 'rank' }, top.map(([name, words]) => {
    const bar = h('i');
    bar.style.width = `${(words / top[0][1]) * 100}%`;
    return h('div', {}, h('span', { title: name }, name), h('b', {}, number(words)), bar);
  }));
}

const table = (days) => h('div', { class: 'table-scroll' }, h('table', {},
  h('thead', {}, h('tr', {}, ['Day', 'Words', 'Dictations', 'Spoken'].map((t) => h('th', {}, t)))),
  h('tbody', {}, Object.keys(days).filter((d) => days[d].count).sort().reverse().map((d) => h('tr', {},
    h('td', {}, new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })),
    h('td', {}, number(days[d].words)), h('td', {}, number(days[d].count)), h('td', {}, duration(days[d].ms)))))));

let asTable = false;

/** where: { device: 'this computer', apps: whether the app is known, head: optional heading } */
export function renderInsights(root, s, where) {
  tip?.remove();
  const saved = Math.max(0, (s.words / TYPING_WPM) * 60000 - s.ms);
  const jar = s.backends['jar-compute'] || 0;
  const cloud = s.requests - jar;
  const block = (title, ...content) => h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('h2', {}, title)), content);
  const daily = h('section', { class: 'block' },
    h('div', { class: 'block-head' }, h('h2', {}, 'Words per day'),
      h('button', { type: 'button', class: 'btn btn-text small', onclick: () => { asTable = !asTable; renderInsights(root, s, where); } }, asTable ? 'Show chart' : 'Show table')),
    asTable ? table(s.days) : dailyColumns(s.days));
  root.replaceChildren(
    where.head || h('header', { class: 'page-head' }, h('h1', {}, 'Insights')),
    h('div', { class: 'tiles' },
      tile('Words dictated', number(s.words), `${plural(s.fixes, 'automatic correction')}`),
      tile('Speaking speed', s.wpm ? number(s.wpm) : '–', 'average, pauses included', 'words/min'),
      tile('Current streak', number(s.streak), `longest: ${plural(s.longestStreak, 'day')}`, s.streak === 1 ? 'day' : 'days'),
      tile('Time saved', duration(saved), `compared with typing ${TYPING_WPM} words/min`)),
    daily,
    block('Activity', calendar(s.days)),
    where.apps ? h('div', { class: 'two' },
      block('Where you dictate', ranked(Object.entries(s.categories).map(([k, v]) => [CATEGORY[k] || k, v]))),
      block('Most used apps', ranked(Object.entries(s.apps)))) : '',
    block('J.A.R. API usage', h('div', { class: 'tiles' },
      tile('Requests', number(s.requests), `from ${where.device}`),
      tile('Audio sent', duration(s.audioMs), 'transcribed speech'),
      tile('Average response', s.requests ? (s.latencyMs / s.requests / 1000).toFixed(1) : '–', 'from sending to text', s.requests ? 's' : ''),
      tile('Transcribed by', s.requests ? `${Math.round((jar / s.requests) * 100)}%` : '–', `J.A.R. computers ${number(jar)}, cloud ${number(cloud)}`, s.requests ? 'J.A.R.' : ''))));
}
