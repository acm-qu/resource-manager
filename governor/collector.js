import fs from 'node:fs';

// Reads every process this account owns from /proc. Called once per second, so it uses
// sync reads (each file is a few hundred bytes) and caches the per-process facts that
// don't change: command line, working folder and the RM_APP tag set by bin/rm-run.

const staticCache = new Map(); // `${pid}:${starttime}` -> { cmd, cwd, rmApp }

const read = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
};

// /proc/<pid>/stat: "pid (comm) state ppid ...": comm can contain spaces and ')'.
export function parseStat(text) {
  const close = text.lastIndexOf(')');
  const comm = text.slice(text.indexOf('(') + 1, close);
  const f = text.slice(close + 2).split(' ');
  return { comm, state: f[0], ppid: Number(f[1]), ticks: Number(f[11]) + Number(f[12]), starttime: Number(f[19]) };
}

export function parseIo(text) {
  const out = {};
  for (const line of (text || '').split('\n')) {
    const [k, v] = line.split(': ');
    if (k) out[k] = Number(v);
  }
  return { wb: out.write_bytes || 0, rb: out.read_bytes || 0, calls: (out.syscr || 0) + (out.syscw || 0) };
}

const rssOf = (status) => {
  const m = /VmRSS:\s+(\d+) kB/.exec(status || '');
  return m ? Number(m[1]) * 1024 : 0; // kernel threads and zombies have no VmRSS
};
// CloudLinux's process limit (NPROC) counts threads, not processes.
const threadsOf = (status) => Number(/Threads:\s+(\d+)/.exec(status || '')?.[1] || 1);

function staticFacts(pid, starttime) {
  const key = `${pid}:${starttime}`;
  let facts = staticCache.get(key);
  if (!facts) {
    const env = read(`/proc/${pid}/environ`) || '';
    let cwd = null;
    try { cwd = fs.readlinkSync(`/proc/${pid}/cwd`); } catch {}
    facts = {
      cmd: (read(`/proc/${pid}/cmdline`) || '').replace(/\0/g, ' ').trim(),
      cwd,
      rmApp: /(?:^|\0)RM_APP=([^\0]+)/.exec(env)?.[1] || null,
    };
    staticCache.set(key, facts);
  }
  return facts;
}

// Returns Map<pid, proc>. Processes that vanish mid-read are skipped.
export function scan(uid = process.getuid()) {
  const procs = new Map();
  const seen = new Set();
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    try {
      if (fs.statSync(`/proc/${pid}`).uid !== uid) continue;
    } catch { continue; }
    const statText = read(`/proc/${pid}/stat`);
    if (!statText) continue;
    const stat = parseStat(statText);
    const io = parseIo(read(`/proc/${pid}/io`));
    const facts = staticFacts(pid, stat.starttime);
    seen.add(`${pid}:${stat.starttime}`);
    const status = read(`/proc/${pid}/status`);
    procs.set(pid, { pid, ...stat, rss: rssOf(status), threads: threadsOf(status), ...io, ...facts });
  }
  for (const key of staticCache.keys()) if (!seen.has(key)) staticCache.delete(key);
  return procs;
}
