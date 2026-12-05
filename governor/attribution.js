// Decides which app a process belongs to. Pure function so the rules are unit-tested.
// apps: [{ key, kind, roots: [absolute folders] }]. First matching rule wins:
//   1. RM_APP tag from bin/rm-run (cron jobs, backups)
//   2. "lsnode:<root>" command line: the Node app registered at that root
//   3. the app whose folder contains a path in the command line (longest match), which
//      catches cron jobs that run from the home folder, e.g. `node ~/apps/acm-media/current/worker/run.mjs`
//   4. the app whose folder contains the process's working folder (longest match)
//   5. "other"

const within = (dir, root) => dir === root || dir.startsWith(root.endsWith('/') ? root : root + '/');

export function attribute(proc, apps) {
  if (proc.rmApp && apps.some((a) => a.key === proc.rmApp)) return proc.rmApp;

  if (proc.cmd.startsWith('lsnode:')) {
    const root = proc.cmd.slice('lsnode:'.length).split(' ')[0].replace(/\/+$/, '');
    const app = apps.find((a) => a.roots.some((r) => r.replace(/\/+$/, '') === root));
    if (app) return app.key;
  }

  const paths = proc.cmd.split(/[\s=]+/).filter((t) => t.startsWith('/'));
  const fromCmd = longestRoot(paths, apps);
  if (fromCmd) return fromCmd;

  return (proc.cwd && longestRoot([proc.cwd], apps)) || 'other';
}

function longestRoot(paths, apps) {
  let best = null;
  let bestLen = -1;
  for (const p of paths) {
    for (const app of apps) {
      for (const root of app.roots) {
        if (within(p, root) && root.length > bestLen) {
          best = app.key;
          bestLen = root.length;
        }
      }
    }
  }
  return best;
}
