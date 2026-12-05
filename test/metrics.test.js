import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rates, aggregate, Calibration } from '../governor/metrics.js';

const proc = (over) => ({ pid: 1, starttime: 10, ticks: 0, wb: 0, rb: 0, rss: 1000, threads: 1, state: 'S', comm: 'node', cmd: '', ...over });

test('rates are per second and zero for a new or reused pid', () => {
  const r = new Rates();
  const a = new Map([[1, proc({ ticks: 100 })]]);
  r.update(a, 0);
  assert.equal(a.get(1).cpu, 0);
  const b = new Map([[1, proc({ ticks: 150, wb: 4_000_000, rb: 1_000_000 })]]);
  r.update(b, 2000); // 2 s later: 50 ticks = 0.5 s CPU over 2 s = 25% of one core
  assert.equal(b.get(1).cpu, 25);
  assert.equal(b.get(1).io, 2_500_000); // reads + writes, like CloudLinux's I/O limit
  const reused = new Map([[1, proc({ starttime: 99, ticks: 900 })]]);
  r.update(reused, 3000);
  assert.equal(reused.get(1).cpu, 0);
});

test('idle time grows only while a process does nothing', () => {
  const r = new Rates();
  r.update(new Map([[1, proc({ ticks: 0 })]]), 0);
  const quiet = new Map([[1, proc({ ticks: 0 })]]);
  r.update(quiet, 60_000);
  assert.equal(quiet.get(1).idleMs, 60_000);
  const working = new Map([[1, proc({ ticks: 500 })]]);
  r.update(working, 61_000);
  assert.equal(working.get(1).idleMs, 0);
});

test('aggregate sums per app and counts workers', () => {
  const procs = new Map([
    [1, { ...proc({ pid: 1, comm: 'lswsgi', threads: 4 }), cpu: 10, io: 5, busy: true }],
    [2, { ...proc({ pid: 2, comm: 'lswsgi' }), cpu: 0, io: 0, busy: false }],
    [3, { ...proc({ pid: 3, comm: 'postgres' }), cpu: 5, io: 1, busy: true }],
  ]);
  const agg = aggregate(procs, (p) => (p.comm === 'postgres' ? 'postgres' : 'link'));
  assert.equal(agg.apps.link.procs, 5); // threads, like CloudLinux's NPROC
  assert.equal(agg.apps.link.workers, 2);
  assert.equal(agg.apps.link.busy, 1);
  assert.equal(agg.apps.postgres.workers, 0);
  assert.equal(agg.total.cpu, 15);
  assert.deepEqual(agg.apps.link.pids, [1, 2]);
});

test('calibration scales memory and threads only; entry processes and IOPS are split from the account figure', () => {
  const c = new Calibration();
  for (let i = 0; i < 30; i++) c.learn({ mem: 20, cpu: 50, io: 50 }, { mem: 10, cpu: 10, io: 10 });
  assert.ok(Math.abs(c.factor.mem - 2) < 0.01);
  assert.equal(c.factor.cpu, 1); // short-lived processes must not inflate the visible apps
  assert.equal(c.factor.io, 1);
  const agg = {
    apps: { a: { cpu: 1, mem: 5, io: 3, procs: 1, busy: 3, workers: 3 }, b: { cpu: 1, mem: 5, io: 1, procs: 1, busy: 1, workers: 1 } },
    total: { cpu: 2, mem: 10, io: 4, procs: 2 },
  };
  c.apply(agg, { ep: 8, iops: 100 });
  assert.ok(Math.abs(agg.apps.a.mem - 10) < 0.1);
  assert.equal(agg.apps.a.cpu, 1);
  assert.equal(agg.apps.a.ep, 6);
  assert.equal(agg.apps.b.ep, 2);
  assert.equal(agg.total.ep, 8);
  assert.equal(agg.apps.a.iops, 75);
  assert.equal(agg.apps.b.iops, 25);
  assert.equal(agg.total.iops, 100);
});
