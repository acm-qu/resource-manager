import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

// Turns the decision loop's constraints into actions on processes.
//
//   cpu / io / iops  soft: lower CPU priority (renice +10) / disk priority (ionice idle), once per process
//                    hard: pause/resume throttling (Throttler) at the fraction that meets every constraint
//   mem              soft: warn; hard: graceful restart after 30 s over budget, 10 min cooldown
//   procs            soft: warn; hard: SIGTERM the oldest idle workers above the allowed count
//
// Unprivileged accounts can lower a process's priority but never raise it back, so soft
// mode is sticky until that worker restarts. emit(event) records what happened.

const MIN_FRACTION = { bulk: 0.2, interactive: 0.5 }; // interactive apps never paused more than half the time
const HOLD_MS = 10_000;           // keep a throttle at least this long after the last constraint
const MEM_GRACE_MS = 30_000;
const MEM_COOLDOWN_MS = 10 * 60_000;
const TRIM_IDLE_MS = 60_000;
const TRIM_COOLDOWN_MS = 60_000;
const TRIMMABLE = /^(lswsgi|lsphp|php)/;

export class Enforcer {
  constructor({ throttler, emit }) {
    this.throttler = throttler;
    this.emit = emit;
    this.softened = new Set();      // `${pid}:${starttime}:${kind}`
    this.lastConstrained = new Map(); // app -> time a throttle constraint was last seen
    this.memOverSince = new Map();
    this.lastRestart = new Map();
    this.lastTrim = new Map();
    this.active = new Set();        // `${app}:${resource}` currently acted on, for engage/release events
  }

  // apps: settings by key; usage: calibrated per-app usage (with pids); procs: Map pid -> proc
  apply({ constraints, apps, usage, procs, now = Date.now() }) {
    const seen = new Set();

    for (const [key, byRes] of Object.entries(constraints)) {
      const app = apps[key];
      const u = usage.apps[key];
      if (!app || !u) continue;
      const pids = u.pids.filter((p) => procs.has(p));

      for (const [r, c] of Object.entries(byRes)) {
        const id = `${key}:${r}`;
        seen.add(id);
        if (!this.active.has(id)) {
          this.active.add(id);
          this.emit({ app: key, resource: r, level: 'warn', kind: 'action', detail: `${app.mode} mode engaged (${c.reason}): allowed ${fmt(r, c.allowed)}, using ${fmt(r, u[r])}` });
        }
      }

      if (app.mode === 'soft') this.soften(key, byRes, pids, procs);
      if (app.mode === 'hard') {
        this.throttle(key, app, byRes, u, pids, now);
        if (byRes.mem) this.memory(key, app, now);
        if (byRes.procs) this.trim(key, byRes.procs.allowed, u, pids, procs, now);
      }
    }

    // Release throttles that have had no constraint for HOLD_MS, and close finished actions.
    for (const key of [...this.lastConstrained.keys()]) {
      if (now - this.lastConstrained.get(key) > HOLD_MS && this.throttler.has(key)) {
        this.throttler.clear(key);
        this.emit({ app: key, level: 'info', kind: 'release', detail: 'throttle released' });
      }
    }
    for (const id of [...this.active]) {
      if (!seen.has(id)) {
        this.active.delete(id);
        const [app, resource] = id.split(':');
        if (resource === 'mem') this.memOverSince.delete(app);
        this.emit({ app, resource, level: 'info', kind: 'release', detail: 'back within limits' });
      }
    }
  }

  soften(key, byRes, pids, procs) {
    for (const pid of pids) {
      const p = procs.get(pid);
      if (byRes.cpu && this.once(p, 'nice')) {
        try { os.setPriority(pid, 10); } catch {}
      }
      if ((byRes.io || byRes.iops) && this.once(p, 'ionice')) {
        execFile('ionice', ['-c3', '-p', String(pid)], () => {});
      }
    }
  }

  once(p, kind) {
    const id = `${p.pid}:${p.starttime}:${kind}`;
    if (this.softened.has(id)) return false;
    this.softened.add(id);
    return true;
  }

  // Natural usage = measured / current fraction (a throttled app is measured while throttled).
  throttle(key, app, byRes, u, pids, now) {
    let fraction = 1;
    for (const r of ['cpu', 'io', 'iops']) {
      if (!byRes[r]) continue;
      const natural = u[r] / this.throttler.fractionOf(key);
      if (natural > 0) fraction = Math.min(fraction, byRes[r].allowed / natural);
    }
    if (fraction >= 1) return;
    this.lastConstrained.set(key, now);
    this.throttler.set(key, Math.max(MIN_FRACTION[app.priority] ?? 0.5, fraction), pids);
  }

  memory(key, app, now) {
    const since = this.memOverSince.get(key) ?? now;
    this.memOverSince.set(key, since);
    if (now - since < MEM_GRACE_MS) return;
    if (now - (this.lastRestart.get(key) ?? 0) < MEM_COOLDOWN_MS) return;
    this.lastRestart.set(key, now);
    this.memOverSince.delete(key);
    this.emit({ app: key, resource: 'mem', level: 'warn', kind: 'action', detail: this.restart(key, app) });
  }

  // Graceful restart: LiteSpeed restarts a Node/Python app on its next request after tmp/restart.txt changes.
  restart(key, app) {
    if (!app.restartRoot) return 'over memory budget, but this app has no restart hook';
    try {
      fs.mkdirSync(path.join(app.restartRoot, 'tmp'), { recursive: true });
      const file = path.join(app.restartRoot, 'tmp', 'restart.txt');
      const t = new Date();
      try { fs.utimesSync(file, t, t); } catch { fs.writeFileSync(file, ''); }
      return 'restarted (tmp/restart.txt)';
    } catch (e) {
      return `restart failed: ${e.message}`;
    }
  }

  // The process limit counts threads, so idle workers are stopped until enough threads are freed.
  trim(key, allowed, u, pids, procs, now) {
    if (now - (this.lastTrim.get(key) ?? 0) < TRIM_COOLDOWN_MS) return;
    let excess = Math.ceil(u.procs - allowed);
    if (excess <= 0) return;
    const idle = [];
    const candidates = pids
      .map((pid) => procs.get(pid))
      .filter((p) => (TRIMMABLE.test(p.comm) || p.cmd.startsWith('lsnode:')) && p.state === 'S' && p.idleMs >= TRIM_IDLE_MS)
      .sort((a, b) => a.starttime - b.starttime);
    for (const p of candidates) {
      if (excess <= 0) break;
      idle.push(p);
      excess -= p.threads || 1;
    }
    if (idle.length === 0) return;
    this.lastTrim.set(key, now);
    for (const p of idle) {
      try { process.kill(p.pid, 'SIGTERM'); } catch {}
    }
    this.emit({ app: key, resource: 'procs', level: 'warn', kind: 'action', detail: `stopped ${idle.length} idle worker(s): ${idle.map((p) => p.pid).join(', ')}` });
  }

  releaseAll() {
    this.throttler.releaseAll();
    this.lastConstrained.clear();
  }
}

export function fmt(r, v) {
  if (v == null || !isFinite(v)) return '—';
  if (r === 'cpu') return `${(v / 100).toFixed(2)} cores`;
  if (r === 'mem') return `${Math.round(v / 1048576)} MB`;
  if (r === 'io') return `${(v / 1048576).toFixed(1)} MB/s`;
  if (r === 'iops') return `${Math.round(v)}/s`;
  return String(Math.round(v * 10) / 10);
}
