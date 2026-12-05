import { q } from '../lib/db.js';
import { RESOURCES } from '../lib/resources.js';

// Live history: the last 15 minutes of per-second samples in memory (served to the
// dashboard over the socket). Saved history: one row per app per minute with average and
// peak, written in a single batched insert, so the manager barely writes to disk itself.

const LIVE_SECONDS = 900;

export class History {
  constructor() {
    this.ring = [];
    this.minute = null;
    this.acc = new Map(); // app -> { n, sum: {r}, max: {r} }
  }

  // sample: { t, account: {r}, apps: {key: {r}} }
  async add(sample) {
    this.ring.push(sample);
    if (this.ring.length > LIVE_SECONDS) this.ring.shift();

    const minute = Math.floor(sample.t / 60_000);
    if (this.minute !== null && minute !== this.minute) await this.flush(this.minute);
    this.minute = minute;
    for (const [key, u] of [['_account', sample.account], ...Object.entries(sample.apps)]) {
      const a = this.acc.get(key) || { n: 0, sum: {}, max: {} };
      a.n += 1;
      for (const r of RESOURCES) {
        a.sum[r] = (a.sum[r] || 0) + (u[r] || 0);
        a.max[r] = Math.max(a.max[r] || 0, u[r] || 0);
      }
      this.acc.set(key, a);
    }
  }

  async flush(minute) {
    const rows = [...this.acc.entries()];
    this.acc.clear();
    if (rows.length === 0) return;
    const cols = RESOURCES.flatMap((r) => [`${r}_avg`, `${r}_max`]);
    const values = [];
    const params = [];
    for (const [key, a] of rows) {
      const p = [new Date(minute * 60_000), key, ...RESOURCES.flatMap((r) => [a.sum[r] / a.n, a.max[r]])];
      values.push(`(${p.map((_, i) => `$${params.length + i + 1}`).join(', ')})`);
      params.push(...p);
    }
    await q(`INSERT INTO usage_minute (ts, app_key, ${cols.join(', ')}) VALUES ${values.join(', ')} ON CONFLICT DO NOTHING`, params);
  }

  series(app) {
    return this.ring.map((s) => ({ t: s.t, ...(app ? s.apps[app] || {} : s.account) }));
  }
}

// Nightly: roll minutes older than 30 days into hours, keep hours for a year.
export async function rollup() {
  const avg = RESOURCES.map((r) => `avg(${r}_avg), max(${r}_max)`).join(', ');
  const cols = RESOURCES.flatMap((r) => [`${r}_avg`, `${r}_max`]).join(', ');
  await q(`INSERT INTO usage_hour (ts, app_key, ${cols})
           SELECT date_trunc('hour', ts), app_key, ${avg} FROM usage_minute
           WHERE ts < now() - interval '30 days' GROUP BY 1, 2 ON CONFLICT DO NOTHING`);
  await q(`DELETE FROM usage_minute WHERE ts < now() - interval '30 days'`);
  await q(`DELETE FROM usage_hour WHERE ts < now() - interval '365 days'`);
  await q(`DELETE FROM events WHERE ts < now() - interval '90 days'`);
}
