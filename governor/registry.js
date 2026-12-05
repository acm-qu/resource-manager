import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { HOME } from './config.js';

const run = promisify(execFile);

// Builds the app list from cPanel: subdomains (docroots), Node and Python apps
// (Setup Node.js / Python App), plus the account's own PostgreSQL and this manager.
// Selector output also contains each app's environment variables (secrets): only the
// root, domain and URI are kept, nothing else leaves this function.

const label = (domain) => domain.split('.')[0];

async function selectorApps(interpreter) {
  try {
    const { stdout } = await run('cloudlinux-selector', ['get', '--json', '--interpreter', interpreter], { maxBuffer: 8 << 20 });
    const data = JSON.parse(stdout);
    const apps = [];
    for (const info of Object.values(data.available_versions || {})) {
      for (const user of Object.values(info.users || {})) {
        for (const [root, a] of Object.entries(user.applications || {})) {
          apps.push({ root: path.join(HOME, root), domain: a.domain, uri: a.app_uri || '' });
        }
      }
    }
    return apps;
  } catch {
    return [];
  }
}

async function domains() {
  try {
    const { stdout } = await run('uapi', ['DomainInfo', 'domains_data', '--output=json'], { maxBuffer: 8 << 20 });
    const d = JSON.parse(stdout).result.data;
    return [d.main_domain, ...(d.sub_domains || []), ...(d.addon_domains || [])]
      .filter(Boolean).map((x) => ({ domain: x.domain, docroot: x.documentroot }));
  } catch {
    return [];
  }
}

// Returns [{ key, label, kind, roots, restartRoot, protected }]
export async function discover() {
  const [doms, nodeApps, pyApps] = await Promise.all([domains(), selectorApps('nodejs'), selectorApps('python')]);
  const byKey = new Map();
  const add = (app) => {
    const existing = byKey.get(app.key);
    if (existing) {
      existing.roots = [...new Set([...existing.roots, ...app.roots])];
      existing.kind = app.kind === 'site' ? existing.kind : app.kind;
      existing.restartRoot ||= app.restartRoot;
    } else byKey.set(app.key, { protected: false, restartRoot: null, ...app });
  };

  for (const d of doms) {
    const key = d.docroot.endsWith('/public_html') ? 'main' : label(d.domain);
    add({ key, label: d.domain, kind: 'site', roots: [d.docroot] });
  }
  for (const [list, kind] of [[nodeApps, 'node'], [pyApps, 'python']]) {
    for (const a of list) {
      const key = label(a.domain);
      // ~/apps/<name>/app is only the startup folder; releases, shared files and cron scripts
      // live next to it in ~/apps/<name>, so that whole folder belongs to the app.
      const roots = path.basename(a.root) === 'app' ? [a.root, path.dirname(a.root)] : [a.root];
      add({ key, label: a.domain, kind, roots, restartRoot: a.root });
    }
  }
  // The manager itself: protected so it can never throttle its own governor or dashboard.
  add({ key: 'resource-manager', label: 'resource-manager.qu.acm.org', kind: 'self', roots: [path.join(HOME, 'apps/resource-manager')], protected: true });
  byKey.get('resource-manager').protected = true;
  // Self-hosted PostgreSQL inside the account: other apps wait on its locks, so it is never paused.
  add({ key: 'postgres', label: 'PostgreSQL (self-hosted)', kind: 'postgres', roots: [path.join(HOME, 'pgdata18'), path.join(HOME, 'pgsql18')], protected: true });
  add({ key: 'other', label: 'Other processes', kind: 'other', roots: [] });
  return [...byKey.values()];
}
