import { RESOURCES } from '../lib/resources.js';
import { CLK_TCK } from './config.js';

// Turns two consecutive /proc scans into per-process rates, then per-app totals.
// Base units: cpu = % of one core, mem = bytes, io = bytes read + written per second (what
// CloudLinux's I/O limit counts), procs = threads (what its NPROC counts). IOPS can't be measured
// per process, so it comes from cPanel (see Calibration).

const WORKER = /^(lswsgi|lsphp|php|next-server|node)/;

export class Rates {
  constructor() {
    this.prev = new Map(); // pid -> { starttime, ticks, wb, rb, t, lastBusy }
  }

  // Annotates each proc with cpu, io (bytes read + written per second) and idleMs. A pid seen for the first time
  // (or reused, detected by a new starttime) gets zero rates this tick.
  update(procs, now = Date.now()) {
    const next = new Map();
    for (const p of procs.values()) {
      const old = this.prev.get(p.pid);
      const fresh = !old || old.starttime !== p.starttime;
      const dt = fresh ? 0 : (now - old.t) / 1000;
      p.cpu = dt > 0 ? Math.max(0, ((p.ticks - old.ticks) / CLK_TCK / dt) * 100) : 0;
      p.io = dt > 0 ? Math.max(0, (p.wb + p.rb - old.wb - old.rb) / dt) : 0;
      const busy = p.cpu > 0.5 || p.state === 'R' || p.state === 'D';
      const lastBusy = busy || fresh ? now : old.lastBusy;
      p.idleMs = now - lastBusy;
      p.busy = busy;
      next.set(p.pid, { starttime: p.starttime, ticks: p.ticks, wb: p.wb, rb: p.rb, t: now, lastBusy });
    }
    this.prev = next;
  }
}

// Sums per app. ownerOf(proc) -> app key. Returns { apps: {key: usage}, total: usage }.
export function aggregate(procs, ownerOf) {
  const zero = () => ({ cpu: 0, mem: 0, io: 0, iops: 0, procs: 0, ep: 0, busy: 0, workers: 0, pids: [] });
  const apps = {};
  const total = zero();
  for (const p of procs.values()) {
    const key = ownerOf(p);
    const a = (apps[key] ||= zero());
    for (const acc of [a, total]) {
      acc.cpu += p.cpu; acc.mem += p.rss; acc.io += p.io; acc.procs += p.threads || 1;
      if (WORKER.test(p.comm) || p.cmd.startsWith('lsnode:')) { acc.workers += 1; if (p.busy) acc.busy += 1; }
    }
    a.pids.push(p.pid);
  }
  return { apps, total };
}

// Keeps a smoothed ratio official / own-sum for memory and threads, which change slowly, so
// per-app numbers add up to what CloudLinux measures (it also charges the disk cache as memory).
// CPU and disk I/O are NOT scaled: they change second to second while cPanel's figures lag, and
// part of them comes from processes too short-lived to be seen (cPanel's own tools); scaling the
// visible apps up to cover that inflated them. The difference is reported as "unattributed".
const CALIBRATED = ['mem', 'procs'];

export class Calibration {
  constructor() {
    this.factor = Object.fromEntries(RESOURCES.map((r) => [r, 1]));
  }

  learn(official, ownTotal) {
    for (const r of CALIBRATED) {
      if (!(official[r] > 0) || !(ownTotal[r] > 0)) continue;
      const ratio = Math.min(3, Math.max(0.5, official[r] / ownTotal[r]));
      this.factor[r] = this.factor[r] * 0.7 + ratio * 0.3;
    }
  }

  // Scales per-app usage. Entry processes and IOPS are only reported for the whole account,
  // so they are split across apps: entry processes by busy workers, IOPS by disk traffic (io).
  apply(agg, official = {}) {
    const apps = Object.values(agg.apps);
    const busyTotal = apps.reduce((s, a) => s + a.busy, 0);
    const workerTotal = apps.reduce((s, a) => s + a.workers, 0);
    const ioTotal = apps.reduce((s, a) => s + a.io, 0);
    for (const a of apps) {
      for (const r of CALIBRATED) a[r] *= this.factor[r];
      const share = busyTotal > 0 ? a.busy / busyTotal : workerTotal > 0 ? a.workers / workerTotal : 0;
      a.ep = (official.ep || 0) * share;
      a.iops = ioTotal > 0 ? (official.iops || 0) * (a.io / ioTotal) : 0;
    }
    for (const r of CALIBRATED) agg.total[r] *= this.factor[r];
    agg.total.ep = official.ep || 0;
    agg.total.iops = official.iops || 0;
    return agg;
  }
}
