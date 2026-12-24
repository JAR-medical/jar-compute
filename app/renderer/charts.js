/** Charts of Insights and the Dashboard. Every chart also has its numbers as a table. */
import { h, number, plural } from './ui.js';

export const tile = (label, value, note, unit) => h('div', { class: 'tile' }, h('span', {}, label), h('strong', {}, value, unit && h('small', {}, unit)), h('em', {}, note));
export const block = (title, action, ...content) => h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('h2', {}, title), action), content);
export const chartOrTable = (asTable, flip) => h('button', { type: 'button', class: 'btn btn-text small', onclick: flip }, asTable ? 'Show chart' : 'Show table');

export function duration(ms) {
  const min = Math.round(ms / 60000);
  if (min < 1) return ms > 0 ? '< 1 min' : '0 min';
  return min < 60 ? `${number(min)} min` : `${number(Math.floor(min / 60))} h ${min % 60} min`;
}

/** The top of the axis, so that half of it is a round number, too. */
export function niceMax(v, least = 10) {
  if (v <= least) return least;
  const step = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 5, 10].map((m) => m * step).find((m) => m >= v);
}

// ---- Messages above a mark -------------------------------------------------------------------------

let tip = null;
let hiding = 0;
export function hideTip() { clearTimeout(hiding); tip?.remove(); tip = null; }
/** lines: [value, text, class of the colour][] */
function showTip(el, title, lines) {
  hideTip();
  tip = h('div', { class: 'tip', role: 'status' }, lines.map(([value, text, key]) => h('b', {}, key && h('i', { class: key }), value, text && h('small', {}, text))), h('span', {}, title));
  document.body.append(tip);
  const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(innerWidth - t.width - 8, r.left + r.width / 2 - t.width / 2))}px`;
  tip.style.top = `${Math.max(8, r.top - t.height - 7)}px`;
}
export function hover(el, title, ...lines) {
  const show = () => showTip(el, title, lines);
  el.addEventListener('pointerenter', show);
  el.addEventListener('focus', show);
  // A finger is gone at once, but the user still wants to read.
  el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'touch') hiding = setTimeout(hideTip, 1800); else hideTip(); });
  el.addEventListener('blur', hideTip);
  return el;
}

// ---- Columns ----------------------------------------------------------------------------------------------

/**
 * points: [{ title, axis, values }], one value for each series, stacked from below
 * series: [{ name, unit(value) => text }]
 */
export function columns(points, series, { label, format = number, least } = {}) {
  const color = (n) => series[n].color || `chart-${n + 1}`;
  const totals = points.map((p) => p.values.reduce((a, b) => a + b, 0));
  const max = niceMax(Math.max(0, ...totals), least);
  const bars = h('div', { class: 'bars' }, points.map((p, i) => {
    const stack = h('div', { class: 'stack' }, series.map((_, s) => {
      const part = h('i', { class: color(s) });
      part.style.flexGrow = (p.values[s] / totals[i]) * 100 || 0; // shares that add up to less than 1 would leave a gap below
      part.hidden = !p.values[s];
      return part;
    }).reverse());
    stack.style.height = totals[i] ? `max(3px, ${(totals[i] / max) * 100}%)` : '0';
    return hover(h('div', { tabindex: '-1' }, stack), p.title, ...series.map((s, n) => [s.unit(p.values[n]), series.length > 1 && s.name, series.length > 1 && color(n)]));
  }));
  // One stop for the Tab key. The arrow keys go through the columns.
  const chart = h('div', { class: 'columns', role: 'group', tabindex: '0', 'aria-label': `${label}. Use the arrow keys to read the values.`,
    onkeydown: (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const at = [...bars.children].indexOf(document.activeElement);
      bars.children[at < 0 ? points.length - 1 : Math.max(0, Math.min(points.length - 1, at + step))].focus();
    } },
  [0, 0.5, 1].map((f) => { const line = h('div', { class: 'grid' }, h('b', {}, format(max * f))); line.style.bottom = `${f * 100}%`; return line; }), bars);
  const last = points.length - 1;
  const marks = [...new Set([0, Math.round(last / 3), Math.round((last * 2) / 3), last])];
  return [
    series.length > 1 && h('div', { class: 'legend' }, series.map((s, n) => h('span', {}, h('i', { class: color(n) }), s.name))),
    chart, h('div', { class: 'x-axis' }, marks.map((i) => h('span', {}, points[i].axis))),
  ].filter(Boolean);
}

export const dataTable = (head, rows) => h('div', { class: 'table-scroll' }, h('table', {},
  h('thead', {}, h('tr', {}, head.map((t) => h('th', {}, t)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((v) => h('td', {}, v)))))));

/** Bars from the largest to the smallest. entries: [name, value, class of the colour][] */
export function ranked(entries, { format = number, most = 6, nothing = 'Nothing yet.' } = {}) {
  const top = entries.sort((a, b) => b[1] - a[1]).slice(0, most);
  if (!top.length) return h('p', { class: 'muted' }, nothing);
  return h('div', { class: 'rank' }, top.map(([name, value, color = 'chart-1']) => {
    const bar = h('i', { class: color });
    bar.style.width = `${(value / top[0][1]) * 100}%`;
    return h('div', {}, h('span', { title: name }, name), h('b', {}, format(value)), bar);
  }));
}

/** How much of something is used up. */
export function meter(used, all, label) {
  const share = all > 0 ? Math.min(1, used / all) : 1;
  const bar = h('i', { class: share >= 1 ? 'full' : share >= 0.8 ? 'high' : '' });
  bar.style.width = `${share > 0 ? Math.max(2, share * 100) : 0}%`;
  return h('div', { class: 'meter', role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(share * 100) }, bar);
}

export const words = (n) => plural(n, 'word');
