// Resource Manager dashboard. Plain ES modules, no build step.
// Views (hash routes): #/overview, #/apps, #/app/<key>, #/targets, #/events

const RES = ['cpu', 'mem', 'io', 'iops', 'procs', 'ep'];
const LABEL = { cpu: 'CPU', mem: 'Memory', io: 'Disk I/O', iops: 'IOPS', procs: 'Processes (threads)', ep: 'Entry processes' };
const MB = 1048576;
// Budget inputs are typed in friendly units and stored in base units.
const UNIT = {
  cpu: { name: 'cores', toBase: (v) => v * 100, fromBase: (v) => v / 100, step: 0.1 },
  mem: { name: 'MB', toBase: (v) => v * MB, fromBase: (v) => v / MB, step: 16 },
  io: { name: 'MB/s', toBase: (v) => v * MB, fromBase: (v) => v / MB, step: 0.5 },
  iops: { name: 'per second', toBase: (v) => v, fromBase: (v) => v, step: 10 },
  procs: { name: 'threads', toBase: (v) => v, fromBase: (v) => v, step: 1 },
  ep: { name: 'requests', toBase: (v) => v, fromBase: (v) => v, step: 1 },
};

// Measured margin of error against cPanel's own numbers (docs/02-metrics-and-calibration.md).
// `margin` is shown next to every value; `perApp` marks values that are an estimate per app.
const ACCURACY = {
  cpu: { margin: 'exact', perApp: false, note: 'Exact for running apps. Processes shorter than the 1-second scan (cPanel tools, quick cron jobs) are in the account total and shown as "unattributed", not under an app.' },
  mem: { margin: '±8%', perApp: false, note: 'Within 1–8% of cPanel. CloudLinux also charges the disk cache, which is spread across apps by calibration.' },
  io: { margin: '±12%', perApp: false, note: 'Disk writes match cPanel exactly. Uncached reads read about 12% low.' },
  iops: { margin: '≤10 s old', perApp: true, note: "cPanel's own account figure, refreshed every 10 s. Per-app values are estimates, split by each app's disk traffic." },
  procs: { margin: '±3', perApp: false, note: 'Counts threads, as CloudLinux does. Within 1–3 threads of cPanel.' },
  ep: { margin: '≤10 s old', perApp: true, note: "cPanel's own account figure, refreshed every 10 s. Per-app values are estimates, split by each app's busy workers." },
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function fmt(r, v) {
  if (v == null || !isFinite(v)) return '—';
  if (r === 'cpu') return `${(v / 100).toFixed(2)} cores`;
  if (r === 'mem') return v >= 1024 * MB ? `${(v / 1024 / MB).toFixed(2)} GB` : `${Math.round(v / MB)} MB`;
  if (r === 'io') return `${(v / MB).toFixed(1)} MB/s`;
  if (r === 'iops') return `${Math.round(v)}/s`;
  return String(Math.round(v * 10) / 10);
}
const ago = (ts) => {
  const s = Math.round((Date.now() - new Date(ts).getTime()) / 1000);
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : new Date(ts).toLocaleString();
};

// ---------- API ----------

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method, credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !path.startsWith('/auth/login')) { showLogin(); throw new Error('Not signed in'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 3000);
}

function confirmStep(text) {
  return new Promise((resolve) => {
    $('#confirm-text').textContent = text;
    $('#confirm').hidden = false;
    const done = (v) => { $('#confirm').hidden = true; $('#confirm-yes').onclick = $('#confirm-no').onclick = null; resolve(v); };
    $('#confirm-yes').onclick = () => done(true);
    $('#confirm-no').onclick = () => done(false);
    $('#confirm-yes').focus();
  });
}

// ---------- charts ----------

function chart(points, { key, target, max, cls = 'spark', w = 300, h = 44, axis = false }) {
  const vals = points.map((p) => p[key] || 0);
  const top = Math.max(max || 0, target || 0, ...vals, 1) * 1.05;
  const padL = axis ? 34 : 0;
  const x = (i) => padL + (points.length < 2 ? 0 : (i / (points.length - 1)) * (w - padL));
  const y = (v) => h - 2 - (v / top) * (h - 4);
  const line = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const area = vals.length ? `${line}L${x(vals.length - 1).toFixed(1)},${h}L${padL},${h}Z` : '';
  const t = target ? `<line class="target" x1="${padL}" x2="${w}" y1="${y(target).toFixed(1)}" y2="${y(target).toFixed(1)}"/>` : '';
  const labels = axis ? `<text x="0" y="10">${esc(fmt(key, top / 1.05))}</text><text x="0" y="${h - 2}">0</text>` : '';
  return `<svg class="${cls}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="${LABEL[key] || key} over time">${labels}<path class="area" d="${area}"/><path class="line" d="${line}"/>${t}</svg>`;
}

// ---------- state & polling ----------

let status = null;
let timer = null;

async function refreshStatus() {
  status = await api('/status');
  $('#gov-health').className = `dot ${status.governor === 'up' ? 'up' : 'down'}`;
  $('#gov-health').title = status.governor === 'up' ? 'Governor running' : `Governor down: ${status.error || ''}`;
  $('#pressure').className = `chip ${status.pressure || 'normal'}`;
  $('#pressure').textContent = `pressure: ${status.pressure || 'unknown'}`;
  const ks = $('#kill-switch');
  ks.textContent = status.killSwitch ? 'Kill switch: ON' : 'Kill switch';
  ks.classList.toggle('on', Boolean(status.killSwitch));
  const throttled = Object.entries(status.apps || {}).filter(([, a]) => a.throttle < 1).map(([k]) => k);
  const banner = $('#banner');
  if (status.governor !== 'up') { banner.hidden = false; banner.className = 'banner risk'; banner.textContent = 'The governor is not running, so nothing is being measured or enforced. Cron restarts it within a minute.'; }
  else if (status.killSwitch) { banner.hidden = false; banner.className = 'banner'; banner.textContent = 'Kill switch is on: every app is in observe mode and nothing is paused.'; }
  else if (throttled.length) { banner.hidden = false; banner.className = 'banner'; banner.textContent = `Throttling now: ${throttled.join(', ')}`; }
  else banner.hidden = true;
}

function poll(fn, ms) {
  clearInterval(timer);
  const run = () => document.visibilityState === 'visible' && fn().catch((e) => console.warn(e));
  run();
  timer = setInterval(run, ms);
}

// ---------- views ----------

function gaugeHtml(r, extra = '') {
  const used = status.account?.[r] ?? 0;
  const limit = status.limits?.[r] ?? 0;
  const target = status.targetAbs?.[r] ?? 0;
  const pct = limit ? (used / limit) * 100 : 0;
  const level = target && used >= target ? 'critical' : target && used >= target * 0.9 ? 'high' : '';
  return `<div class="card gauge">
    <span class="k"><span>${LABEL[r]} <span class="chip margin" title="${esc(ACCURACY[r].note)}">${esc(ACCURACY[r].margin)}</span></span><span>target ${status.targets?.[r] ?? '—'}%</span></span>
    <span class="v">${esc(fmt(r, used))} <small>of ${esc(fmt(r, limit))}</small></span>
    <div class="track" title="${pct.toFixed(0)}% of the limit"><i class="${level}" style="width:${Math.min(100, pct).toFixed(1)}%"></i><b style="left:${status.targets?.[r] ?? 0}%"></b></div>
    ${extra}
  </div>`;
}

function accuracyHtml() {
  return `<details class="card accuracy"><summary><b>How accurate are these numbers?</b> <span class="muted">Measured against cPanel's own figures</span></summary>
    <div class="table-wrap"><table><thead><tr><th>Resource</th><th>Margin of error</th><th>Details</th></tr></thead><tbody>
    ${RES.map((r) => `<tr><td>${LABEL[r]}</td><td><span class="chip margin">${esc(ACCURACY[r].margin)}</span>${ACCURACY[r].perApp ? ' <span class="muted">(≈ per app)</span>' : ''}</td><td class="wrap">${esc(ACCURACY[r].note)}</td></tr>`).join('')}
    </tbody></table></div>
    <p class="muted">Decisions use the higher of the live measurement and cPanel's latest figure, so a margin never lets the account go over a target unnoticed. Targets sit 10–25% below each limit partly to absorb these margins.</p></details>`;
}

function appRows(filter = () => true) {
  return Object.entries(status.apps || {}).filter(([, a]) => filter(a)).sort((a, b) => (b[1].usage.cpu + b[1].usage.io / MB) - (a[1].usage.cpu + a[1].usage.io / MB)).map(([key, a]) => {
    const cell = (r) => {
      const cap = a.budgets?.[r];
      const over = cap != null && a.usage[r] > cap;
      return `<td><span class="${over ? 'over' : ''}">${esc(fmt(r, a.usage[r]))}</span>${cap != null ? `<span class="muted"> / ${esc(fmt(r, cap))}</span>` : ''}</td>`;
    };
    const chips = [`<span class="chip ${a.protected ? 'protected' : a.mode}">${a.protected ? 'protected' : a.mode}</span>`];
    if (a.priority === 'bulk') chips.push('<span class="chip">bulk</span>');
    if (a.throttle < 1) chips.push(`<span class="chip throttled">throttled ${Math.round(a.throttle * 100)}%</span>`);
    return `<tr class="click" data-app="${esc(key)}"><td><b>${esc(key)}</b><div class="muted">${esc(a.label)}</div></td><td>${chips.join(' ')}</td>${RES.map(cell).join('')}</tr>`;
  }).join('');
}

function appsTable(filter) {
  return `<div class="table-wrap"><table>
    <thead><tr><th>App</th><th>Mode</th>${RES.map((r) => `<th title="${esc(ACCURACY[r].note)}">${LABEL[r]}${ACCURACY[r].perApp ? ' ≈' : ''} <span class="margin-h">${esc(ACCURACY[r].margin)}</span></th>`).join('')}</tr></thead>
    <tbody>${appRows(filter)}</tbody></table></div>`;
}

function bindAppRows(root) {
  root.querySelectorAll('tr[data-app]').forEach((tr) => tr.addEventListener('click', () => (location.hash = `#/app/${tr.dataset.app}`)));
}

async function viewOverview(el) {
  let live = [];
  let near = [];
  const render = () => {
    const nearBy = Object.fromEntries(near.map((n) => [n.resource, n]));
    el.innerHTML = `
      <div class="row" style="justify-content:space-between"><h1>Account</h1><span class="muted">${status.ts ? `updated ${ago(status.ts)}` : ''}</span></div>
      <div class="gauges">${RES.map((r) => gaugeHtml(r, `${chart(live, { key: r, target: status.targetAbs?.[r] })}
        <span class="muted">${nearBy[r] ? `${nearBy[r].count} near-miss(es) in 7 days` : 'No near-misses in 7 days'}</span>`)).join('')}</div>
      <h2>Apps</h2>${appsTable((a) => a.usage.procs > 0 || a.mode !== 'observe')}
      <p class="muted">Not attributed to any app (processes too short-lived for the 1-second scan, such as cPanel's own tools):
        ${['cpu', 'mem', 'io', 'procs'].map((r) => `${LABEL[r]} ${esc(fmt(r, status.unattributed?.[r]))}`).join(' · ')}.
        Apps with no running processes are listed on the Apps tab.</p>
      ${accuracyHtml()}`;
    bindAppRows(el);
  };
  near = await api('/near-misses').catch(() => []);
  let n = 0;
  poll(async () => {
    await refreshStatus();
    if (n++ % 3 === 0) live = await api('/live').catch(() => live);
    render();
  }, 2000);
}

async function viewApps(el) {
  poll(async () => {
    await refreshStatus();
    el.innerHTML = `<h1>Apps</h1>
      <p class="muted">Every app the governor found on the account. Click one to set its mode, priority and budgets.</p>
      ${appsTable()}`;
    bindAppRows(el);
  }, 2000);
}

async function viewApp(el, key) {
  await refreshStatus();
  const [apps] = await Promise.all([api('/apps')]);
  const app = apps.find((a) => a.key === key);
  if (!app) { el.innerHTML = `<p>Unknown app <code>${esc(key)}</code>. <a href="#/apps">Back to apps</a></p>`; return; }
  const self = key === 'resource-manager';
  let range = '24h';

  el.innerHTML = `
    <div class="row" style="justify-content:space-between">
      <div><a href="#/apps">← Apps</a><h1>${esc(app.key)}</h1><p class="muted">${esc(app.label)} · ${esc(app.kind)}</p></div>
      <div class="row">
        <button id="resume" class="btn" type="button">Resume now</button>
        <button id="restart" class="btn" type="button" ${app.restartRoot ? '' : 'disabled title="This app has no restart hook"'}>Restart app</button>
      </div>
    </div>

    <section class="card stack">
      <h2>Settings</h2>
      <div class="form-grid">
        <div class="field"><label for="f-label">Label</label><input id="f-label" value="${esc(app.label)}" maxlength="80"></div>
        <div class="field"><label for="f-mode">Mode</label><select id="f-mode" ${self ? 'disabled' : ''}>
          <option value="observe">Observe: log what it would do</option>
          <option value="soft">Soft: lower priority and warn</option>
          <option value="hard">Hard: pause or restart to stay in budget</option></select></div>
        <div class="field"><label for="f-priority">Priority</label><select id="f-priority">
          <option value="interactive">Interactive: gives way last</option>
          <option value="bulk">Bulk: gives way first</option></select></div>
        <div class="field"><label for="f-protected">Protected</label><select id="f-protected" ${self ? 'disabled' : ''}>
          <option value="false">No</option><option value="true">Yes: never paused, restarted or trimmed</option></select></div>
      </div>
      <h3>Budgets</h3>
      <p class="muted">Leave a field empty for no cap. In Hard mode the app is held to these; in Soft mode it is deprioritized; in Observe mode they only produce log entries.</p>
      <div class="form-grid">${RES.map((r) => `<div class="field"><label for="b-${r}">${LABEL[r]}</label>
        <div class="unit"><input id="b-${r}" type="number" min="0" step="${UNIT[r].step}" inputmode="decimal" value="${app.budgets[r] != null ? +UNIT[r].fromBase(app.budgets[r]).toFixed(2) : ''}"><span>${UNIT[r].name}</span></div>
        <small id="now-${r}"></small></div>`).join('')}</div>
      <p class="muted">CloudLinux reports entry processes and IOPS only for the whole account, so each app's share is an estimate (by busy workers and by disk traffic). Its process limit counts threads.</p>
      <div class="row end"><button id="save" class="btn primary" type="button">Save settings</button></div>
    </section>

    <section class="stack">
      <div class="row" style="justify-content:space-between"><h2>Last 15 minutes</h2></div>
      <div class="charts" id="live"></div>
    </section>

    <section class="stack">
      <div class="row" style="justify-content:space-between"><h2>History</h2>
        <select id="range" aria-label="History range"><option value="1h">1 hour</option><option value="24h" selected>24 hours</option><option value="7d">7 days</option><option value="30d">30 days</option><option value="365d">1 year</option></select></div>
      <div class="charts" id="history"></div>
    </section>

    <section class="stack"><h2>Processes</h2><div class="table-wrap" id="procs"></div></section>
    <section class="stack"><h2>Recent events</h2><div class="card" style="padding:0"><ul class="events" id="app-events"></ul></div></section>`;

  $('#f-mode').value = app.mode;
  $('#f-priority').value = app.priority;
  $('#f-protected').value = String(app.protected);

  $('#save').onclick = async () => {
    const budgets = {};
    for (const r of RES) {
      const raw = $(`#b-${r}`).value.trim();
      budgets[r] = raw === '' ? null : UNIT[r].toBase(Number(raw));
    }
    try {
      await api(`/apps/${encodeURIComponent(key)}`, { method: 'PUT', body: {
        label: $('#f-label').value, mode: self ? undefined : $('#f-mode').value, priority: $('#f-priority').value,
        protected: self ? undefined : $('#f-protected').value === 'true', budgets,
      } });
      toast('Settings saved');
    } catch (e) { toast(e.message); }
  };
  $('#resume').onclick = async () => {
    try { await api(`/apps/${encodeURIComponent(key)}/resume`, { method: 'POST' }); toast('Resumed'); } catch (e) { toast(e.message); }
  };
  $('#restart').onclick = async () => {
    if (!(await confirmStep(`Restart ${key}? Visitors may see one slow request while it starts again.`))) return;
    try { const r = await api(`/apps/${encodeURIComponent(key)}/restart`, { method: 'POST' }); toast(r.result || 'Restarted'); } catch (e) { toast(e.message); }
  };

  const drawHistory = async () => {
    const rows = await api(`/history?app=${encodeURIComponent(key)}&range=${range}`).catch(() => []);
    $('#history').innerHTML = rows.length ? RES.map((r) => `<div class="card stack"><div class="row" style="justify-content:space-between"><h3>${LABEL[r]}</h3><span class="muted">peak ${esc(fmt(r, Math.max(...rows.map((x) => x[`${r}_max`] || 0))))}</span></div>
      ${chart(rows, { key: `${r}_avg`, cls: 'chart', h: 140, axis: false })}</div>`).join('') : '<p class="muted">No saved history yet (rows are written once a minute).</p>';
  };
  $('#range').onchange = (e) => { range = e.target.value; drawHistory(); };
  drawHistory();

  const events = await api(`/events?app=${encodeURIComponent(key)}&limit=30`).catch(() => []);
  $('#app-events').innerHTML = eventsHtml(events) || '<li class="muted">No events yet.</li>';

  let n = 0;
  poll(async () => {
    await refreshStatus();
    const a = status.apps?.[key];
    for (const r of RES) {
      const el2 = $(`#now-${r}`);
      if (el2) el2.textContent = a ? `Now: ${ACCURACY[r].perApp ? '≈ ' : ''}${fmt(r, a.usage[r])} (${ACCURACY[r].margin})` : '';
    }
    if (n++ % 3 === 0) {
      const live = await api(`/live?app=${encodeURIComponent(key)}`).catch(() => []);
      $('#live').innerHTML = RES.map((r) => `<div class="card stack"><div class="row" style="justify-content:space-between"><h3>${LABEL[r]}</h3><span class="muted">${a ? esc(fmt(r, a.usage[r])) : '—'}</span></div>
        ${chart(live, { key: r, target: app.budgets[r], cls: 'chart', h: 100 })}</div>`).join('');
    }
    const procs = (status.processes || {})[key] || [];
    $('#procs').innerHTML = procs.length ? `<table><thead><tr><th>PID</th><th>Name</th><th>State</th><th>CPU</th><th>Memory</th><th>Disk writes</th><th>Idle</th></tr></thead><tbody>
      ${procs.slice(0, 50).map((p) => `<tr><td>${p.pid}</td><td>${esc(p.name)}</td><td>${p.state === 'T' ? '<span class="chip throttled">paused</span>' : esc(p.state)}</td><td>${p.cpu}%</td><td>${esc(fmt('mem', p.mem))}</td><td>${esc(fmt('io', p.io))}</td><td>${p.idleSeconds}s</td></tr>`).join('')}</tbody></table>` : '<p class="muted" style="padding:12px">No processes running right now.</p>';
  }, 2000);
}

async function viewTargets(el) {
  await refreshStatus();
  const [targets, near] = await Promise.all([api('/targets'), api('/near-misses').catch(() => [])]);
  const nearBy = Object.fromEntries(near.map((n) => [n.resource, n.count]));
  el.innerHTML = `<h1>Targets</h1>
    <p class="muted">The governor keeps the account under these lines, a percentage of each CloudLinux limit. Raise one once a week of history shows no near-misses for it.</p>
    <div class="card stack">${RES.map((r) => `<div class="slider-row">
      <label for="t-${r}"><b>${LABEL[r]}</b><br><span id="abs-${r}"></span></label>
      <input id="t-${r}" type="range" min="50" max="99" step="1" value="${targets[r]}">
      <span class="num" id="v-${r}">${targets[r]}%</span></div>
      <p class="muted" style="margin-top:-8px">${nearBy[r] ? `${nearBy[r]} near-miss(es) in the last 7 days` : 'No near-misses in the last 7 days'}</p>`).join('')}
      <div class="row end"><button id="save-targets" class="btn primary" type="button">Save targets</button></div></div>`;
  const update = (r) => {
    const v = Number($(`#t-${r}`).value);
    $(`#v-${r}`).textContent = `${v}%`;
    $(`#abs-${r}`).textContent = `${fmt(r, ((status.limits?.[r] || 0) * v) / 100)} of ${fmt(r, status.limits?.[r])}`;
  };
  for (const r of RES) { update(r); $(`#t-${r}`).oninput = () => update(r); }
  $('#save-targets').onclick = async () => {
    try {
      await api('/targets', { method: 'PUT', body: Object.fromEntries(RES.map((r) => [r, Number($(`#t-${r}`).value)])) });
      toast('Targets saved');
    } catch (e) { toast(e.message); }
  };
}

function eventsHtml(list) {
  return list.map((e) => `<li class="lvl-${esc(e.level)}"><span class="muted">${esc(ago(e.ts))}</span><span><span class="chip ${e.kind === 'likely_fault' ? 'critical' : e.kind === 'near_miss' ? 'high' : ''}">${esc(e.kind.replace('_', ' '))}</span></span>
    <span>${e.app ? `<a href="#/app/${esc(e.app)}">${esc(e.app)}</a>` : '<b>account</b>'}${e.resource ? ` · ${esc(LABEL[e.resource] || e.resource)}` : ''}: ${esc(e.detail)}${e.actor !== 'governor' ? ` <span class="muted">(by ${esc(e.actor)})</span>` : ''}</span></li>`).join('');
}

async function viewEvents(el) {
  await refreshStatus();
  let kind = '';
  let list = [];
  el.innerHTML = `<div class="row" style="justify-content:space-between"><h1>Events</h1>
    <select id="kind" aria-label="Event type"><option value="">All events</option><option value="action">Actions</option><option value="would">Would act (observe)</option><option value="near_miss">Near-misses</option><option value="likely_fault">Likely faults</option><option value="config">Setting changes</option><option value="governor">Governor</option></select></div>
    <div class="card" style="padding:0"><ul class="events" id="ev"></ul></div>
    <div class="row end"><button id="more" class="btn" type="button">Load older</button></div>`;
  const load = async (append) => {
    const before = append && list.length ? `&before=${list[list.length - 1].id}` : '';
    const page = await api(`/events?limit=100${kind ? `&kind=${kind}` : ''}${before}`);
    list = append ? list.concat(page) : page;
    $('#ev').innerHTML = eventsHtml(list) || '<li class="muted">No events.</li>';
    $('#more').disabled = page.length < 100;
  };
  $('#kind').onchange = (e) => { kind = e.target.value; load(false); };
  $('#more').onclick = () => load(true);
  await load(false);
}

// ---------- routing & auth ----------

async function route() {
  clearInterval(timer);
  const [, view = 'overview', arg] = location.hash.split('/');
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === (view === 'app' ? 'apps' : view)));
  const el = $('#view');
  el.innerHTML = '<p class="muted">Loading…</p>';
  try {
    if (view === 'apps') await viewApps(el);
    else if (view === 'app' && arg) await viewApp(el, decodeURIComponent(arg));
    else if (view === 'targets') await viewTargets(el);
    else if (view === 'events') await viewEvents(el);
    else await viewOverview(el);
  } catch (e) {
    if (e.message !== 'Not signed in') el.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

function showLogin() {
  clearInterval(timer);
  $('#shell').hidden = true;
  $('#login').hidden = false;
  $('#password').focus();
}

async function start() {
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    $('#login-error').textContent = '';
    try {
      await api('/auth/login', { method: 'POST', body: { password: $('#password').value } });
      $('#password').value = '';
      $('#login').hidden = true;
      $('#shell').hidden = false;
      route();
    } catch (err) { $('#login-error').textContent = err.message; }
  };
  $('#logout').onclick = async () => { await api('/auth/logout', { method: 'POST' }).catch(() => {}); showLogin(); };
  $('#kill-switch').onclick = async () => {
    const on = !status?.killSwitch;
    const ok = await confirmStep(on
      ? 'Turn the kill switch on? Every app goes to observe mode and every paused process resumes immediately.'
      : 'Turn the kill switch off? Apps go back to their own modes.');
    if (!ok) return;
    try { await api('/kill-switch', { method: 'POST', body: { on } }); toast(on ? 'Kill switch on' : 'Kill switch off'); refreshStatus(); } catch (e) { toast(e.message); }
  };
  window.addEventListener('hashchange', route);
  try {
    await api('/auth/me');
    $('#shell').hidden = false;
    route();
  } catch { showLogin(); }
}

start();
