/** The account on dashboard.jar-medical.tech: usage, API keys, plan and profile. */
import { centsOf, creditUse, credits, modelOf, money } from '../voice/speech.mjs';
import { buckets, change, localUsage, periods, sourceName, total, usageRows } from '../voice/usage.mjs';
import { block, chartOrTable, columns, dataTable, hideTip, meter, ranked, tile } from './charts.js';
import { signInForm } from './settings-parts.js';
import { attempt, confirmDialog, field, formDialog, h, icon, number, openDialog, plural, toast, voice } from './ui.js';

const PERIODS = [[7, '7 days'], [30, '30 days'], [90, '90 days'], [180, '6 months']];
const PLANS = [
  { id: 'free', name: 'Free', summary: 'For trying things out and school projects.', minutes: 60, keys: 2, rpm: 10 },
  { id: 'starter', name: 'Starter', summary: 'For a first pilot.', minutes: 1000, keys: 5, rpm: 30 },
  { id: 'pro', name: 'Pro', summary: 'For applications in regular use.', minutes: 5000, keys: 10, rpm: 60 },
  { id: 'organisation', name: 'Organisation', summary: 'For ambulance services, hospitals and authorities, also on your own hardware.', minutes: null, keys: 25, rpm: 120 },
];
const REQUESTS = { open: 'Open', contacted: 'Answered', closed: 'Closed' };
const planOf = (id) => PLANS.find((p) => p.id === id) || PLANS[0];

const minutes = (seconds) => { const m = seconds / 60; return m > 0 && m < 10 ? m.toFixed(1).replace(/\.0$/, '') : number(m); };
const longDay = (v) => new Date(v).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const shortDay = (v) => new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const website = (page, label) => h('button', { type: 'button', class: 'btn btn-text', onclick: () => window.jarCompute.openPortal(page) }, label, icon('external', 14));

/** shell: { state(), head(actions): node, signIn(): opens the sign-in, phone } */
export function createDashboard(root, shell) {
  let tab = 'overview';
  let days = 30;
  let data = null;
  let loadedAt = 0;
  let loading = 0;
  let asTable = false;
  let who = null; // whose numbers these are
  const body = h('div', { class: 'dash' });
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  const TABS = { overview: ['Overview', overview], keys: ['API keys', keys], plan: ['Plan', plan], account: ['Account', account] };
  root.append(shell.head([!shell.phone && h('button', { type: 'button', class: 'btn', onclick: () => window.jarCompute.openPortal('dashboard') }, 'Open the website', icon('external', 15))].filter(Boolean)), tabs, body);

  async function load() {
    const mine = ++loading;
    body.classList.add('loading');
    const r = await voice.dashboard({ action: 'load', days });
    if (mine !== loading) return;
    body.classList.remove('loading');
    loadedAt = Date.now();
    data = r.ok ? r.value : { days, errors: { all: r.error }, signedIn: false };
    draw();
  }
  /** Runs one of the actions, then shows the result. */
  async function act(action, arg, done, options) {
    const r = await attempt('dashboard', { action, ...arg }, options);
    if (r === null) return null;
    if (done) toast(done);
    void load();
    return r;
  }

  function draw() {
    hideTip();
    const { account: signedIn } = shell.state();
    tabs.hidden = !signedIn;
    tabs.replaceChildren(...Object.entries(TABS).map(([id, [label]]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(id === tab), onclick: () => { tab = id; draw(); } }, label)));
    if (!signedIn) {
      body.replaceChildren(h('div', { class: 'empty' }, h('strong', {}, 'Sign in to see your dashboard'), h('p', {}, 'Your usage, your API keys and your plan at jar-medical.tech.'),
        h('button', { type: 'button', class: 'btn btn-dark', onclick: shell.signIn }, 'Sign in')));
      return;
    }
    if (!data) return void body.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    body.replaceChildren(...TABS[tab][1]().flat().filter(Boolean));
  }

  /** The API key lets this device dictate. Keys, plan and profile need a sign-in, which older versions didn't keep. */
  const onlyKey = () => shell.state().account?.source === 'key';
  function askSignIn() {
    const dialog = openDialog((close) => h('div', { class: 'dialog-body' }, h('h2', {}, onlyKey() ? 'Sign in' : 'Sign in again'),
      h('p', { class: 'soft' }, onlyKey() ? 'This device then uses your account instead of the API key you pasted. Your notes and your history stay.'
        : 'JAR Auris needs your sign-in once more to show your keys and your plan. Your notes and your history stay.'), signInForm(() => { close(); toast('Signed in'); void load(); }),
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'))), { onclose: () => void voice.cancelLogin?.() });
    return dialog;
  }
  const needsSignIn = () => h('div', { class: 'notice' }, icon('account', 20), h('div', {}, h('strong', {}, onlyKey() ? 'Sign in to see more' : 'Sign in once more'), h('span', { class: 'soft' }, `${onlyKey() ? 'With your account' : 'Then'} your API keys, your plan and your profile are shown here.`)),
    h('button', { type: 'button', class: 'btn', onclick: askSignIn }, 'Sign in'));
  const failed = (text) => h('div', { class: 'notice' }, icon('alert', 20), h('div', {}, text), h('button', { type: 'button', class: 'btn', onclick: load }, 'Try again'));
  /** What to show if a part is missing. */
  const missing = (part) => (!data.signedIn ? needsSignIn() : failed(data.errors[part] || 'This isn’t available right now.'));

  // ---- Overview ----------------------------------------------------------------------------------

  const inMinutes = [minutes, 'minutes'], inCredits = [(seconds) => credits(centsOf(seconds)), 'credits'];
  function allowance(title, used, all, note, [amount, unit] = inCredits) {
    const left = all === null ? null : Math.max(0, all - used);
    return h('section', { class: 'block allowance' }, h('div', { class: 'block-head' }, h('h2', {}, title)),
      h('p', { class: 'left' }, h('strong', {}, amount(left === null ? used : left)), left === null ? ` ${unit} used, no limit` : ` of ${amount(all)} ${unit} left`),
      all !== null && meter(used, all, `${amount(used)} of ${amount(all)} ${unit} used`), h('p', { class: 'muted small' }, note));
  }
  const SHARED = 'Dictation and your API keys share this.';
  /** Whether the server counts dictations together with everything else. Older ones give them minutes of their own. */
  const together = () => Boolean(data.dictation?.usage);
  const planCredits = (b, title = `${planOf(b.plan_id).name} plan`) => {
    const used = Math.min(b.used_seconds, b.included_seconds ?? Infinity), what = together() ? SHARED : 'For your own applications, JAR Hypo and JAR Hyper.';
    return allowance(title, used, b.included_seconds, b.included_seconds === null ? what : [what, together() && `${plural(Math.floor((b.included_seconds - used) / 60), 'minute')} of speech with the general model or JAR Hypo.`,
      b.bonus_seconds > 0 && `Plus ${credits(centsOf(b.bonus_seconds))} gifted credits. Your code decides what they pay for.`, `Starts again on ${longDay(b.period_end)}.`].filter(Boolean).join(' '));
  };
  const usedUp = (limit) => limit.limitSeconds !== null && limit.remainingSeconds <= 0;

  function overview() {
    const local = !data.dictation && !data.errors.dictation;
    const rows = usageRows({ dictation: data.dictation || (local ? localUsage(shell.state().insights.days) : null), usage: data.usage });
    const { current, previous } = periods(rows, days);
    const now = total(current), before = total(previous);
    const list = buckets(rows, days);
    const range = (b) => (b.from === b.to ? shortDay(b.from) : `${shortDay(b.from)} – ${shortDay(b.to)}`);
    const trend = (a, b) => { const c = change(a, b); return c === null ? 'nothing to compare yet' : `${c >= 0 ? '+' : '−'}${number(Math.abs(c) * 100)}% vs. the ${days} days before`; };
    const rate = (t) => (t.requests ? t.errors / t.requests : 0);
    const limit = data.dictation?.allowance;
    const flip = () => { asTable = !asTable; draw(); };
    const bySource = new Map();
    for (const r of current) { const name = sourceName(r, data.keys); bySource.set(name, (bySource.get(name) || 0) + r.seconds); }
    return [
      !data.signedIn && needsSignIn(),
      Object.keys(data.errors).length > 0 && data.signedIn && failed([...new Set(Object.values(data.errors))].join(' ')),
      together() ? (data.billing ? planCredits(data.billing) : allowance('Your credits', limit.usedSeconds, limit.limitSeconds, usedUp(limit) ? 'Your plan is used up. Gifted credits pay for the rest.' : SHARED))
        : h('div', { class: 'two' },
          limit && allowance('Dictation', limit.usedSeconds, limit.limitSeconds, usedUp(limit) ? 'Your free minutes are used up. Dictation now uses your credits.' : 'Free minutes for the general model, all your devices together.', inMinutes),
          data.billing && planCredits(data.billing, `API, ${planOf(data.billing.plan_id).name} plan`)),
      h('div', { class: 'filters' }, h('div', { class: 'segments', role: 'group', 'aria-label': 'Period' }, PERIODS.map(([n, label]) => h('button', { type: 'button', 'aria-pressed': String(n === days), onclick: () => { days = n; draw(); void load(); } }, label))),
        h('button', { type: 'button', class: 'btn', disabled: !now.requests, onclick: async () => { const name = await attempt('dashboard', { action: 'export', days }); if (typeof name === 'string') toast(`Saved ${name}`); } }, icon('export', 15), shell.phone ? 'CSV' : 'Save as CSV…')),
      h('div', { class: 'tiles tiles--three' },
        tile('Minutes', minutes(now.seconds), trend(now.seconds, before.seconds)),
        tile('Requests', number(now.requests), trend(now.requests, before.requests)),
        tile('Failed', `${(rate(now) * 100).toFixed(rate(now) > 0 && rate(now) < 0.1 ? 1 : 0)}%`, plural(now.errors, 'request'))),
      block(days > 45 ? 'Minutes per week' : 'Minutes per day', now.requests > 0 && chartOrTable(asTable, flip),
        !now.requests ? h('p', { class: 'muted' }, 'Nothing was transcribed in this period.')
          : asTable ? dataTable([days > 45 ? 'Week' : 'Day', 'Minutes', 'Requests', 'Failed'], [...list].reverse().map((b) => [range(b), minutes(b.seconds), number(b.requests), number(b.errors)]))
            : columns(list.map((b, i) => ({ title: range(b), axis: i === list.length - 1 && days <= 45 ? 'Today' : shortDay(b.from), values: [b.seconds / 60] })),
              [{ name: 'Minutes', unit: (m) => `${minutes(m * 60)} min` }], { label: 'Minutes', format: (v) => minutes(v * 60), least: 2 })),
      bySource.size > 1 && block('Where they come from', '', ranked([...bySource], { format: (s) => `${minutes(s)} min`, most: 8 })),
      h('p', { class: 'muted small footnote' }, local ? 'The dictations are those of this device. ' : '', 'Only numbers are stored for this, no recordings and no texts. Days are counted in UTC.'),
      h('div', { class: 'links' }, website('playground', 'Playground'), website('docs', 'API documentation'), website('support', 'Help')),
    ];
  }

  // ---- API keys ---------------------------------------------------------------------------------------

  function keys() {
    if (!data.keys) return [missing('keys')];
    const active = data.keys.filter((k) => !k.revoked_at), old = data.keys.filter((k) => k.revoked_at);
    const own = shell.state().account?.prefix;
    const most = data.billing?.max_keys;
    const row = (k) => h('div', { class: 'line' }, h('div', {}, h('strong', {}, k.name || 'Key without a name'), k.prefix === own && !k.revoked_at && h('span', { class: 'tag tag--on' }, 'This device'),
      h('small', {}, [`${k.prefix}…`, `created ${longDay(k.created_at)}`, k.revoked_at ? `revoked ${longDay(k.revoked_at)}` : k.last_used_at && `last used ${longDay(k.last_used_at)}`].filter(Boolean).join(' · '))),
    !k.revoked_at && h('button', { type: 'button', class: 'btn btn-text danger', onclick: () => revoke(k) }, 'Revoke'));
    return [
      h('div', { class: 'toolbar' }, h('p', { class: 'soft' }, most ? `${active.length} of ${most} keys in use` : plural(active.length, 'key')),
        h('button', { type: 'button', class: 'btn btn-dark', disabled: most > 0 && active.length >= most, onclick: create }, icon('plus', 15), 'New key')),
      active.length ? h('div', { class: 'card keys-list' }, active.map(row)) : h('div', { class: 'empty' }, h('strong', {}, 'No API keys yet'), 'Create one for your own application.'),
      old.length > 0 && h('details', { class: 'more' }, h('summary', {}, `Revoked keys (${old.length})`), h('div', { class: 'card keys-list' }, old.slice(0, 50).map(row))),
      h('p', { class: 'muted small footnote' }, 'With a key, your own application can use the J.A.R. transcription service. Keep it secret, like a password.'),
      h('div', { class: 'links' }, website('docs', 'API documentation')),
    ];
  }
  function create() {
    formDialog({
      title: 'New API key', submit: 'Create',
      fields: [field('Name', h('input', { class: 'input', name: 'name', maxlength: 60, required: true, autofocus: true, placeholder: 'My application' }), 'So you recognise it later.')],
      save: async ({ name }) => { const r = await act('createKey', { name }); if (r) setTimeout(() => showKey(r.key)); return Boolean(r); },
    });
  }
  function showKey(key) {
    openDialog((close) => h('div', { class: 'dialog-body' }, h('h2', {}, 'Your new API key'), h('p', { class: 'soft' }, 'Copy it now. It is not shown again.'), h('code', { class: 'secret' }, key),
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn', onclick: close }, 'Done'), h('button', { type: 'button', class: 'btn btn-dark', autofocus: true, onclick: async () => { if (await attempt('copy', { text: key })) toast('Copied'); } }, icon('copy', 15), 'Copy'))));
  }
  async function revoke(k) {
    const own = k.prefix === shell.state().account?.prefix;
    if (await confirmDialog({ title: `Revoke “${k.name}”?`, text: own ? 'This device uses this key. You will be signed out and can’t dictate until you sign in again.' : 'Applications that use this key stop working at once. This can’t be undone.', confirm: 'Revoke', danger: true })) await act('revokeKey', { id: k.id }, 'Key revoked');
  }

  // ---- Plan --------------------------------------------------------------------------------------------------

  function plan() {
    if (!data.billing) return [missing('billing')];
    const b = data.billing;
    const now = planOf(b.plan_id);
    const asked = data.planRequests || [];
    const code = h('input', { class: 'input', name: 'code', placeholder: 'JAR-XXXX-XXXX-XXXX', 'aria-label': 'Free code', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 40, required: true });
    const error = h('p', { class: 'error', role: 'alert' });
    return [
      planCredits(b),
      h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('h2', {}, 'Redeem a free code')), h('form', { class: 'row', onsubmit: async (e) => {
        e.preventDefault();
        error.textContent = '';
        const r = await act('redeem', { code: code.value }, null, { onError: (m) => { error.textContent = m; } });
        const use = r && creditUse(r.services);
        if (r) toast(`${credits(r.cents)} credits worth ${money(r.cents)} added${use ? `, for ${use}` : ''}`);
      } }, code, h('button', { type: 'submit', class: 'btn btn-dark' }, 'Redeem')), error, h('p', { class: 'muted small' }, '€1 is 10 credits. Gifted credits are used only after your plan or your free minutes.')),
      h('div', { class: 'plans' }, PLANS.map((p) => h('section', { class: `plan${p === now ? ' plan--now' : ''}` }, h('strong', {}, p.name), h('small', {}, p.summary), h('b', {}, p.id === 'free' ? 'Free of charge' : 'Price on request'),
        h('ul', {}, [p.minutes ? `${credits(centsOf(p.minutes * 60))} credits a month (${number(p.minutes)} minutes with JAR Hypo)` : 'Credits by agreement', plural(p.keys, 'API key'), `${p.rpm} requests a minute`].map((t) => h('li', {}, icon('check', 15), t))),
        p === now ? h('button', { type: 'button', class: 'btn', disabled: true }, 'Your plan')
          : p.id !== 'free' && (asked.some((r) => r.plan_id === p.id && r.status === 'open') ? h('button', { type: 'button', class: 'btn', disabled: true }, 'Requested') : h('button', { type: 'button', class: 'btn btn-dark', onclick: () => ask(p) }, 'Request'))))),
      asked.length > 0 && block('Your requests', '', dataTable(['Plan', 'Sent', 'Status'], asked.map((r) => [planOf(r.plan_id).name, longDay(r.created_at), REQUESTS[r.status] || r.status]))),
      h('p', { class: 'muted small footnote' }, `JAR Hypo costs ${money(modelOf('jar-hypo').centsPerHour)} per hour, JAR Hyper ${money(modelOf('jar-hyper').centsPerHour)}. ${together() ? 'The general model costs as much as JAR Hypo. The plan pays for dictation and for your own applications together.' : 'The plan pays for them and for your own applications. The general model has its own free minutes, see Overview.'}`),
    ];
  }
  function ask(p) {
    formDialog({
      title: `Request the ${p.name} plan`, submit: 'Send request',
      fields: [h('p', { class: 'soft' }, `We reply to ${data.profile?.email || data.email}. The request is not binding and costs nothing.`),
        field('Message', h('textarea', { class: 'area', name: 'message', maxlength: 1000, placeholder: 'What would you like to use speech recognition for?' }), 'Optional.')],
      save: async ({ message }) => Boolean(await act('requestPlan', { plan: p.id, message }, 'Request sent')),
    });
  }

  // ---- Account ---------------------------------------------------------------------------------------------------

  function account() {
    if (!data.profile) return [missing('profile')];
    const p = data.profile;
    return [
      h('form', { class: 'block', onsubmit: async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        await act('saveProfile', { name: f.get('name'), organization: f.get('organization') }, 'Saved');
      } }, h('div', { class: 'block-head' }, h('h2', {}, 'Profile')), h('p', { class: 'soft' }, `Signed in as ${p.email}`),
      field('Name', h('input', { class: 'input', name: 'name', maxlength: 120, required: true, autocomplete: 'name', value: p.full_name || '' })),
      field('Organisation', h('input', { class: 'input', name: 'organization', maxlength: 120, required: true, autocomplete: 'organization', value: p.organization || '' })),
      h('div', { class: 'row form-end' }, h('button', { type: 'submit', class: 'btn btn-dark' }, 'Save'))),
      h('section', { class: 'block' }, h('div', { class: 'block-head' }, h('h2', {}, 'More with this account')),
        h('div', { class: 'line' }, h('div', {}, h('strong', {}, 'Courses and demos'), h('small', {}, data.courses ? `${plural(data.courses, 'course')} unlocked` : 'Training for partner organisations')), website('', 'Open')),
        h('div', { class: 'line' }, h('div', {}, h('strong', {}, 'Research'), h('small', {}, 'Research projects and their material')), website('research', 'Open')),
        h('div', { class: 'line' }, h('div', {}, h('strong', {}, 'Password, sign-in methods, deleting the account'), h('small', {}, 'You can change these on the website.')), website('dashboard', 'Open'))),
    ];
  }

  return {
    update() {
      const { account: now } = shell.state();
      const key = JSON.stringify(now);
      if (key !== who) { // signed in or out
        who = key;
        data = null;
        loadedAt = 0;
        draw();
      }
      if (now && Date.now() - loadedAt > 60000) { loadedAt = Date.now(); void load(); }
    },
  };
}
