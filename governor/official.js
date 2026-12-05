import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DEFAULT_LIMITS } from '../lib/resources.js';

const run = promisify(execFile);

// cPanel's own LVE numbers (what the warning emails are based on). Each call takes ~0.8 s of
// wall time but almost no CPU in this account, so it is polled every 10 s, never per tick.
// lvecpu is reported as % of the account's CPU limit; it is converted to % of one core.
const MAP = { lvecpu: 'cpu', lvememphy: 'mem', lveio: 'io', lveiops: 'iops', lvenproc: 'procs', lveep: 'ep' };

export async function readOfficial() {
  const { stdout } = await run('uapi', ['ResourceUsage', 'get_usages', '--output=json'], { timeout: 8000 });
  const usage = {};
  const limits = { ...DEFAULT_LIMITS };
  for (const row of JSON.parse(stdout).result.data) {
    const r = MAP[row.id];
    if (!r) continue;
    usage[r] = Number(row.usage) || 0;
    if (Number(row.maximum) > 0 && r !== 'cpu') limits[r] = Number(row.maximum);
  }
  usage.cpu = (usage.cpu / 100) * limits.cpu;
  return { usage, limits, at: Date.now() };
}
