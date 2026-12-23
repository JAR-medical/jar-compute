/** Usage statistics. One colour throughout, because every chart shows a single measure. */
import { block, chartOrTable, columns, dataTable, duration, hideTip, hover, ranked, tile, words } from './charts.js';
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

function dailyColumns(days) {
  const points = daysBack(30).map((d, i) => ({
    title: d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }), axis: i === 29 ? 'Today' : short(d), values: [days[key(d)]?.words || 0],
  }));
  return columns(points, [{ unit: words }], { label: 'Words per day' });
}

const weeksShown = () => (innerWidth < 600 ? 20 : innerWidth < 920 ? 34 : 40);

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
    const count = days[key(d)]?.words || 0;
    const cell = h('i', { class: count ? `lvl${Math.min(4, Math.ceil((count / top) * 4))}` : '' });
    cell.style.gridColumn = column;
    cell.style.gridRow = (i % 7) + 2;
    cells.push(hover(cell, d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }), [words(count)]));
  });
  return [h('div', { class: 'calendar', role: 'img', 'aria-label': `Activity over the last ${weeks} weeks` }, cells),
    h('div', { class: 'scale' }, 'Less', ['', 'lvl1', 'lvl2', 'lvl3', 'lvl4'].map((c) => h('i', { class: c })), 'More')];
}

const table = (days) => dataTable(['Day', 'Words', 'Dictations', 'Spoken'], Object.keys(days).filter((d) => days[d].count).sort().reverse().map((d) => [
  new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }), number(days[d].words), number(days[d].count), duration(days[d].ms)]));

let asTable = false;
let drawn = null;
window.addEventListener('resize', () => { if (drawn && drawn.weeks !== weeksShown()) renderInsights(...drawn.with); });

/** where: { device: 'this computer', apps: whether the app is known, head: optional heading } */
export function renderInsights(root, s, where) {
  hideTip();
  drawn = { weeks: weeksShown(), with: [root, s, where] };
  const saved = Math.max(0, (s.words / TYPING_WPM) * 60000 - s.ms);
  const jar = s.backends['jar-compute'] || 0;
  const cloud = s.requests - jar;
  root.replaceChildren(
    where.head || h('header', { class: 'page-head' }, h('h1', {}, 'Insights')),
    h('div', { class: 'tiles' },
      tile('Words dictated', number(s.words), `${plural(s.fixes, 'automatic correction')}`),
      tile('Speaking speed', s.wpm ? number(s.wpm) : '–', 'average, pauses included', 'words/min'),
      tile('Current streak', number(s.streak), `longest: ${plural(s.longestStreak, 'day')}`, s.streak === 1 ? 'day' : 'days'),
      tile('Time saved', duration(saved), `compared with typing ${TYPING_WPM} words/min`)),
    block('Words per day', chartOrTable(asTable, () => { asTable = !asTable; renderInsights(root, s, where); }), asTable ? table(s.days) : dailyColumns(s.days)),
    block('Activity', '', calendar(s.days)),
    where.apps ? h('div', { class: 'two' },
      block('Where you dictate', '', ranked(Object.entries(s.categories).map(([k, v]) => [CATEGORY[k] || k, v]), { nothing: 'Nothing dictated yet.' })),
      block('Most used apps', '', ranked(Object.entries(s.apps), { nothing: 'Nothing dictated yet.' }))) : '',
    block('Transcription', '', h('div', { class: 'tiles' },
      tile('Requests', number(s.requests), `from ${where.device}`),
      tile('Audio sent', duration(s.audioMs), 'transcribed speech'),
      tile('Average response', s.requests ? (s.latencyMs / s.requests / 1000).toFixed(1) : '–', 'from sending to text', s.requests ? 's' : ''),
      tile('Transcribed by', s.requests ? `${Math.round((jar / s.requests) * 100)}%` : '–', `J.A.R. computers ${number(jar)}, cloud ${number(cloud)}`, s.requests ? 'J.A.R.' : ''))));
}
