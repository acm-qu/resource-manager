import { q } from './db.js';
import { DEFAULT_TARGETS, RESOURCES } from './resources.js';

// Settings shared by the governor (reads) and the website (reads and writes).

// Inserts newly discovered apps with safe defaults (observe mode) and refreshes the
// discovered facts (label, kind, folders, restart hook) of known apps without touching
// the settings an admin chose.
export async function syncApps(discovered) {
  for (const a of discovered) {
    await q(
      `INSERT INTO apps (key, label, kind, roots, restart_root, protected)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (key) DO UPDATE SET kind = EXCLUDED.kind, roots = EXCLUDED.roots,
         restart_root = EXCLUDED.restart_root, discovered_at = now(),
         protected = apps.protected OR EXCLUDED.protected`,
      [a.key, a.label, a.kind, a.roots, a.restartRoot, a.protected]
    );
  }
}

export async function loadSettings() {
  const [apps, budgets, targets, settings] = await Promise.all([
    q('SELECT key, label, kind, roots, restart_root, priority, mode, protected FROM apps ORDER BY key'),
    q('SELECT app_key, resource, cap FROM budgets'),
    q('SELECT resource, pct FROM targets'),
    q('SELECT key, value FROM settings'),
  ]);
  const byApp = {};
  for (const b of budgets) (byApp[b.app_key] ||= {})[b.resource] = Number(b.cap);
  const t = { ...DEFAULT_TARGETS };
  for (const row of targets) if (RESOURCES.includes(row.resource)) t[row.resource] = Number(row.pct);
  const s = Object.fromEntries(settings.map((r) => [r.key, r.value]));
  return {
    apps: apps.map((a) => ({
      key: a.key, label: a.label, kind: a.kind, roots: a.roots || [], restartRoot: a.restart_root,
      priority: a.priority, mode: a.mode, protected: a.protected, budgets: byApp[a.key] || {},
    })),
    targets: t,
    killSwitch: s.kill_switch === 'on',
  };
}

export async function logEvent({ app = null, resource = null, level = 'info', kind, detail, actor = 'governor' }) {
  await q('INSERT INTO events (app_key, resource, level, kind, detail, actor) VALUES ($1, $2, $3, $4, $5, $6)', [app, resource, level, kind, detail, actor]);
}
