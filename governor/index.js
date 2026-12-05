import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { RESOURCES, DEFAULT_LIMITS } from '../lib/resources.js';
import { syncApps, loadSettings, logEvent } from '../lib/store.js';
import { SHARED_DIR, STATE_FILE, PAUSED_FILE, TICK_MS, OFFICIAL_EVERY_MS, DISCOVER_EVERY_MS } from './config.js';
import { scan } from './collector.js';
import { attribute } from './attribution.js';
import { Rates, aggregate, Calibration } from './metrics.js';
import { readOfficial } from './official.js';
import { discover } from './registry.js';
import { decide } from './decide.js';
import { Throttler } from './throttle.js';
import { Enforcer, fmt } from './enforce.js';
import { History, rollup } from './history.js';
import { startSocket } from './socket.js';

// The governor: once per second, measure every process, decide, act, publish.
// Started (and restarted) by bin/supervise.sh, which also resumes any paused process if
// this exits for any reason.

fs.mkdirSync(SHARED_DIR, { recursive: true });

const emit = (event) => logEvent(event).catch((e) => console.error('event log failed:', e.message));

// Resume anything a previous run left paused (crash between SIGSTOP and SIGCONT).
function resumeLeftovers() {
  try {
    for (const pid of fs.readFileSync(PAUSED_FILE, 'utf8').split('\n').filter(Boolean)) {
      try { process.kill(Number(pid), 'SIGCONT'); } catch {}
    }
  } catch {}
  fs.writeFileSync(PAUSED_FILE, '');
}

const throttler = new Throttler({ onPausable: (pids) => fs.writeFileSync(PAUSED_FILE, pids.join('\n')) });
const enforcer = new Enforcer({ throttler, emit });
const rates = new Rates();
const calibration = new Calibration();
const history = new History();

let settings = { apps: [], targets: {}, killSwitch: false };
let appsByKey = {};
let official = { usage: {}, limits: { ...DEFAULT_LIMITS }, at: 0 };
let engaged = {};
let lastRaw = null;          // uncalibrated account totals, for calibration
let snapshot = null;         // latest published state (also the /state reply)
let lastProcs = new Map();
let ownerCache = new Map();  // `${pid}:${starttime}` -> app key
const would = new Set();
const nearMissAt = {};

async function reload() {
  settings = await loadSettings();
  appsByKey = Object.fromEntries(settings.apps.map((a) => [a.key, a]));
  ownerCache = new Map();
  if (settings.killSwitch) enforcer.releaseAll();
  return { ok: true, apps: settings.apps.length, killSwitch: settings.killSwitch };
}

async function refreshApps() {
  const found = await discover();
  if (found.length > 3) await syncApps(found); // don't wipe anything if cPanel calls failed
  await reload();
}

const ownerOf = (p) => {
  const id = `${p.pid}:${p.starttime}`;
  let key = ownerCache.get(id);
  if (!key) ownerCache.set(id, (key = attribute(p, settings.apps)));
  return key;
};

async function pollOfficial() {
  try {
    official = await readOfficial();
    if (lastRaw) calibration.learn(official.usage, lastRaw);
    for (const r of RESOURCES) {
      const ratio = official.usage[r] / official.limits[r];
      const kind = ratio >= 1 ? 'likely_fault' : ratio >= 0.95 ? 'near_miss' : null;
      if (kind && Date.now() - (nearMissAt[r] || 0) > 60_000) {
        nearMissAt[r] = Date.now();
        emit({ resource: r, level: kind === 'likely_fault' ? 'critical' : 'warn', kind, detail: `account at ${Math.round(ratio * 100)}% of the ${r} limit (${fmt(r, official.usage[r])} of ${fmt(r, official.limits[r])})` });
      }
    }
  } catch (e) {
    console.error('cPanel usage poll failed:', e.message);
  }
}

async function tick() {
  const now = Date.now();
  const procs = scan();
  rates.update(procs, now);
  lastProcs = procs;
  for (const id of ownerCache.keys()) if (!procs.has(Number(id.split(':')[0]))) ownerCache.delete(id);

  const agg = aggregate(procs, ownerOf);
  lastRaw = { ...agg.total };
  calibration.apply(agg, official.usage);

  // Decide on the faster of our own numbers and cPanel's (fresh) official ones.
  const fresh = now - official.at < OFFICIAL_EVERY_MS * 1.5;
  const total = { ...agg.total };
  if (fresh) for (const r of RESOURCES) total[r] = Math.max(total[r] || 0, official.usage[r] || 0);
  const limits = official.limits;

  const apps = settings.apps;
  const d = decide({ usage: { apps: agg.apps, total }, limits, targets: settings.targets, apps, engaged, killSwitch: settings.killSwitch });
  engaged = d.engaged;
  enforcer.apply({ constraints: d.constraints, apps: appsByKey, usage: agg, procs, now });

  // Observe mode: record each "would act" once, when it starts.
  const nowWould = new Set(d.would.map((w) => `${w.app}:${w.resource}`));
  for (const w of d.would) {
    const id = `${w.app}:${w.resource}`;
    if (!would.has(id)) emit({ app: w.app, resource: w.resource, level: 'info', kind: 'would', detail: `would hold to ${fmt(w.resource, w.allowed)} (${w.reason}); using ${fmt(w.resource, agg.apps[w.app]?.[w.resource])}` });
  }
  would.clear();
  for (const id of nowWould) would.add(id);

  const pick = (u) => Object.fromEntries(RESOURCES.map((r) => [r, Math.round((u?.[r] || 0) * 100) / 100]));
  const appsOut = {};
  for (const a of apps) {
    const u = agg.apps[a.key];
    appsOut[a.key] = {
      label: a.label, kind: a.kind, mode: a.mode, priority: a.priority, protected: a.protected,
      budgets: a.budgets, usage: pick(u), workers: u?.workers || 0,
      throttle: throttler.fractionOf(a.key), ioAllowance: Math.round(d.ioAllowance[a.key]),
      constrained: Object.keys(d.constraints[a.key] || {}),
    };
  }
  // Account usage no app accounts for: processes too short-lived for a 1 s scan (cPanel's own
  // tools, cron jobs that start and finish between scans) and CloudLinux's own accounting.
  const unattributed = {};
  for (const r of RESOURCES) {
    const sum = Object.values(agg.apps).reduce((s, u) => s + (u[r] || 0), 0);
    unattributed[r] = Math.max(0, (total[r] || 0) - sum);
  }
  snapshot = {
    ts: now, pressure: d.pressure, killSwitch: settings.killSwitch, limits, targets: settings.targets,
    targetAbs: d.targetAbs, account: pick(total), unattributed: pick(unattributed),
    official: { usage: official.usage, at: official.at }, calibration: calibration.factor,
    engaged, apps: appsOut, paused: throttler.allPids().length,
  };
  fs.writeFileSync(STATE_FILE + '.tmp', JSON.stringify(snapshot));
  fs.renameSync(STATE_FILE + '.tmp', STATE_FILE);

  await history.add({ t: now, account: pick(total), apps: Object.fromEntries(Object.entries(agg.apps).map(([k, u]) => [k, pick(u)])) });
}

function processList() {
  const byApp = {};
  for (const p of lastProcs.values()) {
    (byApp[ownerOf(p)] ||= []).push({ pid: p.pid, name: p.comm, state: p.state, cpu: Math.round(p.cpu * 10) / 10, mem: p.rss, io: Math.round(p.io), idleSeconds: Math.round(p.idleMs / 1000) });
  }
  for (const list of Object.values(byApp)) list.sort((a, b) => b.cpu - a.cpu || b.mem - a.mem);
  return byApp;
}

async function shutdown(code) {
  enforcer.releaseAll();
  try { fs.writeFileSync(PAUSED_FILE, ''); } catch {}
  await history.flush(history.minute).catch(() => {});
  process.exit(code);
}

async function main() {
  resumeLeftovers();
  await refreshApps();
  await pollOfficial();
  emit({ level: 'info', kind: 'governor', detail: `governor started (pid ${process.pid})` });

  startSocket({
    state: () => ({ ...snapshot, processes: processList() }),
    live: (app) => history.series(app),
    reload,
    resume: (app) => {
      throttler.clear(app);
      for (const p of lastProcs.values()) {
        if (ownerOf(p) === app) try { process.kill(p.pid, 'SIGCONT'); } catch {}
      }
      emit({ app, level: 'info', kind: 'action', detail: 'resumed by admin', actor: 'admin' });
      return { ok: true };
    },
    restart: (app) => {
      const a = appsByKey[app];
      if (!a) throw new Error('unknown app');
      const result = enforcer.restart(app, a);
      emit({ app, resource: 'mem', level: 'info', kind: 'action', detail: result, actor: 'admin' });
      return { ok: true, result };
    },
  });

  setInterval(pollOfficial, OFFICIAL_EVERY_MS).unref();
  setInterval(() => refreshApps().catch((e) => console.error('discovery failed:', e.message)), DISCOVER_EVERY_MS).unref();
  let lastRollupDay = null;
  setInterval(() => {
    const d = new Date();
    if (d.getHours() === 3 && lastRollupDay !== d.toDateString()) {
      lastRollupDay = d.toDateString();
      rollup().catch((e) => console.error('rollup failed:', e.message));
    }
  }, 60_000).unref();

  // Fixed-rate loop that never overlaps itself.
  for (;;) {
    const started = Date.now();
    try { await tick(); } catch (e) { console.error('tick failed:', e); }
    await sleep(Math.max(50, TICK_MS - (Date.now() - started)));
  }
}

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
process.on('uncaughtException', (e) => { console.error(e); shutdown(1); });
process.on('unhandledRejection', (e) => { console.error(e); shutdown(1); });

main().catch((e) => { console.error(e); shutdown(1); });
