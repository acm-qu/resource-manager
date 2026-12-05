// Decides which app a process belongs to. Pure function so the rules are unit-tested.
// apps: [{ key, kind, roots: [absolute folders] }]. First matching rule wins:
//   1. RM_APP tag from bin/rm-run (cron jobs, backups)
//   2. "lsnode:<root>" command line: the Node app registered at that root
//   3. the app whose folder contains the process's working folder (longest match)
//   4. "other"

const within = (dir, root) => dir === root || dir.startsWith(root.endsWith('/') ? root : root + '/');

export function attribute(proc, apps) {
  if (proc.rmApp && apps.some((a) => a.key === proc.rmApp)) return proc.rmApp;

  if (proc.cmd.startsWith('lsnode:')) {
    const root = proc.cmd.slice('lsnode:'.length).split(' ')[0].replace(/\/+$/, '');
    const app = apps.find((a) => a.roots.some((r) => r.replace(/\/+$/, '') === root));
    if (app) return app.key;
  }

  if (proc.cwd) {
    let best = null;
    let bestLen = -1;
    for (const app of apps) {
      for (const root of app.roots) {
        if (within(proc.cwd, root) && root.length > bestLen) {
          best = app.key;
          bestLen = root.length;
        }
      }
    }
    if (best) return best;
  }
  return 'other';
}
