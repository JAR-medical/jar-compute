/** Small DOM helpers. User text always goes through text nodes, never through HTML strings. */

export const $ = (id) => document.getElementById(id);
export const voice = window.jarVoice;

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false || key === 'value') continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== undefined && c !== null && c !== false));
  if (props?.value !== undefined && props.value !== null) el.value = props.value; // after <option>s exist
  return el;
}

const ICONS = {
  home: 'M4 11.2 12 4l8 7.2M6 9.6V20h4.2v-5.4h3.6V20H18V9.6',
  insights: 'M5 20v-7M12 20V5M19 20V10',
  dictionary: 'M6.5 3.5H19v14H6.5a2 2 0 0 0-2 2v-14a2 2 0 0 1 2-2zM4.5 19.5a2 2 0 0 0 2 1.5H19v-3.5',
  snippets: 'M9 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12',
  style: 'M2.5 18 7.5 6l5 12M4.3 14h6.4M21 18v-7M21 14.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  scratchpad: 'M6 3.5h12A1.5 1.5 0 0 1 19.5 5v9L13.5 20.5H6A1.5 1.5 0 0 1 4.5 19V5A1.5 1.5 0 0 1 6 3.5zM13.5 20.5V14h6M8.5 8.5h7M8.5 12h3',
  compute: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  settings: 'M4 7h8.8M17.2 7H20M4 17h2.8M11.2 17H20M17.2 7a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0zM11.2 17a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0z',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM9.6 9.5a2.5 2.5 0 1 1 3.7 2.2c-.9.5-1.3 1-1.3 1.9M12 16.7v.1',
  copy: 'M9 9h10v11H9zM5 15V4h10',
  edit: 'M4 20l1-4L16.5 4.5l3 3L8 19zM14 7l3 3',
  trash: 'M4 7h16M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5',
  original: 'M9 6 4.5 10.5 9 15M4.5 10.5H15a4.5 4.5 0 0 1 0 9h-3',
  search: 'M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0zM16 16l4.5 4.5',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  mic: 'M12 15a3.5 3.5 0 0 0 3.5-3.5v-5a3.5 3.5 0 0 0-7 0v5A3.5 3.5 0 0 0 12 15zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3',
  retry: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3L20 9.4M20 4.5v4.9h-4.9',
  plus: 'M12 5v14M5 12h14',
  flame: 'M12 3c.5 3.5 5.5 5.5 5.5 10.5a5.5 5.5 0 0 1-11 0c0-2 1-3.2 2-4.2.3 1.5 1 2.2 1.8 2.5C10 8.5 10.5 5.5 12 3z',
  words: 'M5 6h14M5 11h14M5 16h9',
  speed: 'M4.7 17.5a8.5 8.5 0 1 1 14.6 0M12 14l4-4.5',
  alert: 'M12 4 2.8 20h18.4zM12 10v4.5M12 17.2v.1',
  account: 'M15.5 8.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zM5 20c.6-3.6 3.5-5.5 7-5.5s6.4 1.9 7 5.5',
  lock: 'M6.5 11h11v9h-11zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  system: 'M3.5 5h17v11h-17zM9 20h6M12 16v4',
  float: 'M4 5h16v14H4zM12 12h5v4h-5z',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  more: 'M4.6 12h.8M11.6 12h.8M18.6 12h.8',
  back: 'M14.5 5.5 8 12l6.5 6.5',
  keyboard: 'M3 6.5h18v11H3zM7 10h.01M10.3 10h.01M13.7 10h.01M17 10h.01M8 14h8',
};

export function icon(name, size = 18) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

export const iconButton = (name, label, onclick, extra = {}) =>
  h('button', { type: 'button', class: 'icon-btn', title: label, 'aria-label': label, onclick, ...extra }, icon(name, 17));

export const keycaps = (labels) => h('span', { class: 'keys' }, labels.map((l) => h('kbd', {}, l)));

export function toggle(label, checked, onchange) {
  return h('button', {
    type: 'button', role: 'switch', class: 'switch', 'aria-checked': String(Boolean(checked)), 'aria-label': label,
    onclick: (e) => {
      const next = e.currentTarget.getAttribute('aria-checked') !== 'true';
      e.currentTarget.setAttribute('aria-checked', String(next));
      onchange(next);
    },
  }, h('i'));
}

let toastTimer = 0;
export function toast(text, { error = false } = {}) {
  const box = $('toast');
  box.textContent = text;
  box.className = `toast show${error ? ' toast--error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.className = 'toast'; }, error ? 6000 : 3000);
}

/** Runs an action that can fail with a message for the user. Returns its value, or null after an error. */
export async function attempt(action, arg, { onError = (m) => toast(m, { error: true }) } = {}) {
  const r = await voice[action](arg);
  if (r?.ok) return r.value ?? true;
  onError(r?.error || 'That didn’t work.');
  return null;
}

export function openDialog(build, { className = '', onclose = () => {} } = {}) {
  const dialog = h('dialog', { class: `dialog ${className}` });
  const close = () => dialog.close();
  dialog.append(build(close));
  dialog.addEventListener('close', () => { dialog.remove(); onclose(); });
  dialog.addEventListener('mousedown', (e) => { if (e.target === dialog) close(); });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

/** actions: [icon, label, onclick][] */
export function actionSheet(actions) {
  openDialog((close) => h('div', { class: 'dialog-body' }, actions.map(([name, label, run]) =>
    h('button', { type: 'button', class: 'nav-item', onclick: () => { close(); run(); } }, icon(name, 20), label))), { className: 'dialog--actions' });
}

export function confirmDialog({ title, text, confirm, danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    openDialog((close) => h('div', { class: 'dialog-body' },
      h('h2', {}, title), h('p', { class: 'soft' }, text),
      h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'btn', autofocus: true, onclick: close }, 'Cancel'),
        h('button', { type: 'button', class: `btn ${danger ? 'btn-danger' : 'btn-dark'}`, onclick: () => { answer = true; close(); } }, confirm))),
    { onclose: () => resolve(answer) });
  });
}

/** A form in a dialog. `save` returns false to keep it open. */
export function formDialog({ title, fields, submit, save }) {
  openDialog((close) => h('form', {
    class: 'dialog-body',
    onsubmit: async (e) => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(e.currentTarget));
      if (await save(values) !== false) close();
    },
  }, h('h2', {}, title), fields,
  h('div', { class: 'dialog-actions' },
    h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'),
    h('button', { type: 'submit', class: 'btn btn-dark' }, submit))));
}

export const field = (label, control, hint) => h('label', { class: 'field' }, h('span', {}, label), control, hint && h('small', {}, hint));

export const number = (n) => Math.round(n).toLocaleString('en-US');
export const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
export const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function dayLabel(ms) {
  const day = new Date(ms).setHours(0, 0, 0, 0);
  const today = new Date().setHours(0, 0, 0, 0);
  const diff = Math.round((today - day) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}
