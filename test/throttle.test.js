import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { Throttler } from '../governor/throttle.js';
import { Enforcer } from '../governor/enforce.js';

// Real processes: a busy loop is held to ~30% of a core, and is never left stopped.
const cpuSeconds = (pid) => {
  const fs = process.getBuiltinModule('node:fs');
  const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  if (!f) return 0;
  const parts = f.slice(f.lastIndexOf(')') + 2).split(' ');
  return (Number(parts[11]) + Number(parts[12])) / 100;
};
const stateOf = (pid) => {
  const fs = process.getBuiltinModule('node:fs');
  return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1][0];
};
const hasProc = (() => { try { process.getBuiltinModule('node:fs').readFileSync('/proc/self/stat'); return true; } catch { return false; } })();

test('throttler holds a busy process near its fraction and releases it running', { skip: !hasProc && 'needs /proc (Linux)' }, async () => {
  const child = spawn(process.execPath, ['-e', 'for(;;){}']);
  try {
    await sleep(300);
    const paused = [];
    const t = new Throttler({ onPausable: (pids) => paused.push(pids) });
    t.set('busy', 0.3, [child.pid]);
    assert.deepEqual(paused.at(-1), [child.pid]); // announced before any pause
    const c0 = cpuSeconds(child.pid);
    await sleep(3000);
    const share = (cpuSeconds(child.pid) - c0) / 3;
    assert.ok(share > 0.15 && share < 0.45, `cpu share ${share}`);
    t.clear('busy');
    await sleep(250);
    assert.notEqual(stateOf(child.pid), 'T');
    assert.deepEqual(paused.at(-1), []);
  } finally {
    child.kill('SIGKILL');
  }
});

test('throttler never touches its own process or its parent', () => {
  const t = new Throttler();
  t.set('self', 0.2, [process.pid, process.ppid]);
  assert.equal(t.has('self'), false);
});

test('enforcer computes the fraction from natural usage and respects the interactive floor', () => {
  const calls = [];
  const throttler = { set: (k, f, p) => calls.push([k, f, p]), has: () => false, fractionOf: () => 1, clear() {}, releaseAll() {} };
  const e = new Enforcer({ throttler, emit: () => {} });
  const procs = new Map([[11, { pid: 11, starttime: 1, comm: 'node', cmd: '', state: 'R' }]]);
  const usage = { apps: { a: { cpu: 200, io: 0, iops: 0, mem: 0, procs: 1, pids: [11] }, b: { cpu: 200, io: 0, iops: 0, mem: 0, procs: 1, pids: [11] } } };
  e.apply({
    constraints: { a: { cpu: { allowed: 50, reason: 'budget' } }, b: { cpu: { allowed: 50, reason: 'budget' } } },
    apps: { a: { mode: 'hard', priority: 'bulk' }, b: { mode: 'hard', priority: 'interactive' } },
    usage, procs,
  });
  assert.deepEqual(calls[0], ['a', 0.25, [11]]);
  assert.deepEqual(calls[1], ['b', 0.5, [11]]); // 0.25 wanted, interactive floor is 0.5
});

test('enforcer emits engage once and release when the constraint goes away', () => {
  const events = [];
  const throttler = { set() {}, has: () => false, fractionOf: () => 1, clear() {}, releaseAll() {} };
  const e = new Enforcer({ throttler, emit: (ev) => events.push(ev.kind) });
  const args = { apps: { a: { mode: 'soft', priority: 'bulk' } }, usage: { apps: { a: { cpu: 10, pids: [] } } }, procs: new Map() };
  e.apply({ ...args, constraints: { a: { cpu: { allowed: 5, reason: 'budget' } } } });
  e.apply({ ...args, constraints: { a: { cpu: { allowed: 5, reason: 'budget' } } } });
  e.apply({ ...args, constraints: {} });
  assert.deepEqual(events, ['action', 'release']);
});
