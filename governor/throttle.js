// Pause/resume throttler, the same technique as the `cpulimit` tool. Every 100 ms period
// each throttled app's processes are resumed (SIGCONT), allowed to run for
// `fraction × 100 ms`, then paused (SIGSTOP). A paused process uses no CPU and does no disk I/O.
//
// Safety:
// - onPausable(pids) gets every pid that may be paused BEFORE its first SIGSTOP, so
//   bin/supervise.sh can always resume them if the governor dies.
// - clear() cancels the pending pause of the current period before resuming, so a
//   released process can never be left stopped.

const PERIOD_MS = 100;

const signal = (pid, sig) => {
  try { process.kill(pid, sig); } catch {} // the process may have exited
};

export class Throttler {
  constructor({ onPausable = () => {}, never = [] } = {}) {
    this.apps = new Map(); // key -> { fraction, pids: number[], stopTimer }
    this.onPausable = onPausable;
    this.never = new Set([process.pid, process.ppid, ...never]);
    this.timer = null;
  }

  // fraction >= 1 (or no pids) removes the throttle.
  set(key, fraction, pids) {
    const safePids = pids.filter((p) => !this.never.has(p));
    if (fraction >= 1 || safePids.length === 0) return this.clear(key);
    const before = this.allPids().join(',');
    const old = this.apps.get(key);
    if (old) {
      const keep = new Set(safePids);
      for (const pid of old.pids) if (!keep.has(pid)) signal(pid, 'SIGCONT');
    }
    this.apps.set(key, { fraction, pids: safePids, stopTimer: old?.stopTimer ?? null });
    if (this.allPids().join(',') !== before) this.onPausable(this.allPids());
    this.timer ||= setInterval(() => this.cycle(), PERIOD_MS);
  }

  clear(key) {
    const t = this.apps.get(key);
    if (!t) return;
    clearTimeout(t.stopTimer);
    this.apps.delete(key);
    for (const pid of t.pids) signal(pid, 'SIGCONT');
    this.onPausable(this.allPids());
    if (this.apps.size === 0) { clearInterval(this.timer); this.timer = null; }
  }

  cycle() {
    for (const t of this.apps.values()) {
      for (const pid of t.pids) signal(pid, 'SIGCONT');
      t.stopTimer = setTimeout(() => {
        for (const pid of t.pids) signal(pid, 'SIGSTOP');
      }, Math.max(1, Math.round(t.fraction * PERIOD_MS)));
    }
  }

  fractionOf(key) {
    return this.apps.get(key)?.fraction ?? 1;
  }

  has(key) {
    return this.apps.has(key);
  }

  allPids() {
    return [...new Set([...this.apps.values()].flatMap((t) => t.pids))].sort((a, b) => a - b);
  }

  // Kill switch and shutdown: resume everything immediately.
  releaseAll() {
    for (const key of [...this.apps.keys()]) this.clear(key);
  }
}
