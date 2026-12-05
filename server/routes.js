import express from 'express';
import { q } from '../lib/db.js';
import { loadSettings, logEvent } from '../lib/store.js';
import { RESOURCES, DEFAULT_LIMITS, MODES, PRIORITIES } from '../lib/resources.js';
import { gov } from './governor.js';

const router = express.Router();
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(e.status || 500).json({ error: e.message }));
const bad = (message) => Object.assign(new Error(message), { status: 400 });
const reload = () => gov('POST', '/reload').catch(() => null); // governor reloads on its own every 5 min anyway
const audit = (detail, app = null, resource = null) => logEvent({ app, resource, level: 'info', kind: 'config', detail, actor: 'admin' });

// ---------- live ----------

router.get('/status', wrap(async (req, res) => {
  try {
    res.json({ governor: 'up', ...(await gov('GET', '/state')) });
  } catch (e) {
    const s = await loadSettings();
    res.json({ governor: 'down', error: e.message, targets: s.targets, killSwitch: s.killSwitch, limits: DEFAULT_LIMITS, apps: {}, account: {} });
  }
}));

router.get('/live', wrap(async (req, res) => {
  const app = typeof req.query.app === 'string' ? req.query.app : '';
  res.json(await gov('GET', `/live${app ? `?app=${encodeURIComponent(app)}` : ''}`));
}));

// ---------- history ----------

const RANGES = {
  '1h': { table: 'usage_minute', interval: '1 hour', bucket: 60 },
  '24h': { table: 'usage_minute', interval: '24 hours', bucket: 300 },
  '7d': { table: 'usage_minute', interval: '7 days', bucket: 3600 },
  '30d': { table: 'usage_minute', interval: '30 days', bucket: 14400 },
  '365d': { table: 'usage_hour', interval: '365 days', bucket: 86400 },
};

router.get('/history', wrap(async (req, res) => {
  const range = RANGES[req.query.range] || RANGES['24h'];
  const app = typeof req.query.app === 'string' && req.query.app ? req.query.app : '_account';
  const cols = RESOURCES.map((r) => `avg(${r}_avg) AS ${r}_avg, max(${r}_max) AS ${r}_max`).join(', ');
  const rows = await q(
    `SELECT extract(epoch FROM to_timestamp(floor(extract(epoch FROM ts) / $2) * $2)) * 1000 AS t, ${cols}
     FROM ${range.table} WHERE app_key = $1 AND ts > now() - interval '${range.interval}'
     GROUP BY 1 ORDER BY 1`,
    [app, range.bucket]
  );
  res.json(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)]))));
}));

// ---------- apps ----------

router.get('/apps', wrap(async (req, res) => res.json((await loadSettings()).apps)));

router.put('/apps/:key', wrap(async (req, res) => {
  const { key } = req.params;
  const [app] = await q('SELECT key, protected FROM apps WHERE key = $1', [key]);
  if (!app) throw Object.assign(new Error('Unknown app'), { status: 404 });
  const { label, mode, priority, protected: prot, budgets } = req.body || {};
  const changes = [];

  if (label !== undefined) {
    if (typeof label !== 'string' || !label.trim() || label.length > 80) throw bad('Label must be 1-80 characters');
    await q('UPDATE apps SET label = $2, updated_at = now() WHERE key = $1', [key, label.trim()]);
    changes.push(`label "${label.trim()}"`);
  }
  if (mode !== undefined) {
    if (!MODES.includes(mode)) throw bad(`Mode must be one of ${MODES.join(', ')}`);
    await q('UPDATE apps SET mode = $2, updated_at = now() WHERE key = $1', [key, mode]);
    changes.push(`mode ${mode}`);
  }
  if (priority !== undefined) {
    if (!PRIORITIES.includes(priority)) throw bad(`Priority must be one of ${PRIORITIES.join(', ')}`);
    await q('UPDATE apps SET priority = $2, updated_at = now() WHERE key = $1', [key, priority]);
    changes.push(`priority ${priority}`);
  }
  if (prot !== undefined) {
    if (typeof prot !== 'boolean') throw bad('Protected must be true or false');
    if (key === 'resource-manager' && !prot) throw bad('The resource manager itself must stay protected');
    await q('UPDATE apps SET protected = $2, updated_at = now() WHERE key = $1', [key, prot]);
    changes.push(prot ? 'protected' : 'not protected');
  }
  if (budgets !== undefined) {
    if (typeof budgets !== 'object' || budgets === null) throw bad('Budgets must be an object');
    let limits = DEFAULT_LIMITS;
    try { limits = (await gov('GET', '/state')).limits || DEFAULT_LIMITS; } catch {}
    for (const [r, cap] of Object.entries(budgets)) {
      if (!RESOURCES.includes(r)) throw bad(`Unknown resource ${r}`);
      if (cap === null) {
        await q('DELETE FROM budgets WHERE app_key = $1 AND resource = $2', [key, r]);
        changes.push(`${r}: no cap`);
        continue;
      }
      if (typeof cap !== 'number' || !isFinite(cap) || cap < 0) throw bad(`${r} budget must be a positive number`);
      if (cap > limits[r]) throw bad(`${r} budget can't exceed the account limit`);
      await q(
        `INSERT INTO budgets (app_key, resource, cap) VALUES ($1, $2, $3)
         ON CONFLICT (app_key, resource) DO UPDATE SET cap = EXCLUDED.cap`,
        [key, r, cap]
      );
      changes.push(`${r} cap ${cap}`);
    }
  }
  if (changes.length) {
    await audit(`changed ${changes.join(', ')}`, key);
    await reload();
  }
  res.json((await loadSettings()).apps.find((a) => a.key === key));
}));

router.post('/apps/:key/resume', wrap(async (req, res) => res.json(await gov('POST', `/resume?app=${encodeURIComponent(req.params.key)}`))));
router.post('/apps/:key/restart', wrap(async (req, res) => res.json(await gov('POST', `/restart?app=${encodeURIComponent(req.params.key)}`))));

// ---------- targets ----------

router.get('/targets', wrap(async (req, res) => res.json((await loadSettings()).targets)));

router.put('/targets', wrap(async (req, res) => {
  const body = req.body || {};
  const changes = [];
  for (const [r, pct] of Object.entries(body)) {
    if (!RESOURCES.includes(r)) throw bad(`Unknown resource ${r}`);
    if (typeof pct !== 'number' || pct < 10 || pct > 99) throw bad('Targets must be between 10% and 99%');
  }
  for (const [r, pct] of Object.entries(body)) {
    await q('INSERT INTO targets (resource, pct) VALUES ($1, $2) ON CONFLICT (resource) DO UPDATE SET pct = EXCLUDED.pct', [r, pct]);
    changes.push(`${r} ${pct}%`);
  }
  if (changes.length) {
    await audit(`targets ${changes.join(', ')}`);
    await reload();
  }
  res.json((await loadSettings()).targets);
}));

// ---------- events ----------

router.get('/events', wrap(async (req, res) => {
  const where = [];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (req.query.app) add('app_key = ?', String(req.query.app));
  if (req.query.kind) add('kind = ?', String(req.query.kind));
  if (req.query.before) add('id < ?', Number(req.query.before));
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  res.json(await q(
    `SELECT id, ts, app_key AS app, resource, level, kind, detail, actor FROM events
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ${limit}`,
    params
  ));
}));

router.get('/near-misses', wrap(async (req, res) => {
  res.json(await q(
    `SELECT resource, count(*)::int AS count, max(ts) AS last FROM events
     WHERE kind IN ('near_miss', 'likely_fault') AND ts > now() - interval '7 days' GROUP BY resource`
  ));
}));

// ---------- kill switch ----------

router.post('/kill-switch', wrap(async (req, res) => {
  const on = req.body?.on;
  if (typeof on !== 'boolean') throw bad('on must be true or false');
  await q(`INSERT INTO settings (key, value) VALUES ('kill_switch', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [on ? 'on' : 'off']);
  await logEvent({ level: on ? 'warn' : 'info', kind: 'config', detail: on ? 'kill switch ON: observe only, everything resumed' : 'kill switch off', actor: 'admin' });
  await reload();
  res.json({ killSwitch: on });
}));

export default router;
