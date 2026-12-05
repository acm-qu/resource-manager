import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../governor/decide.js';
import { DEFAULT_TARGETS } from '../lib/resources.js';

const MB = 1024 * 1024;
const limits = { cpu: 400, mem: 4096 * MB, io: 30 * MB, iops: 4096, procs: 200, ep: 150 };
const zero = { cpu: 0, mem: 0, io: 0, iops: 0, procs: 0, ep: 0 };
const usage = (apps) => {
  const total = { ...zero };
  for (const a of Object.values(apps)) for (const k in zero) total[k] += a[k] || 0;
  return { apps: Object.fromEntries(Object.entries(apps).map(([k, v]) => [k, { ...zero, ...v }])), total };
};
const app = (key, over = {}) => ({ key, mode: 'hard', priority: 'interactive', protected: false, budgets: {}, ...over });
const run = (u, apps, extra = {}) => decide({ usage: u, limits, targets: DEFAULT_TARGETS, apps, ...extra });

test('an app over its own budget is held to it', () => {
  const out = run(usage({ masdar: { io: 10 * MB } }), [app('masdar', { budgets: { io: 6 * MB } })]);
  assert.deepEqual(out.constraints.masdar.io, { allowed: 6 * MB, reason: 'budget' });
});

test('account overshoot is taken from bulk apps first', () => {
  // io target 90% = 27 MB/s, release line 85% = 25.5 MB/s; total 29 MB/s -> 3.5 MB/s to take back
  const out = run(usage({ masdar: { io: 15 * MB }, wiki: { io: 14 * MB } }), [app('wiki'), app('masdar', { priority: 'bulk' })]);
  assert.ok(Math.abs(out.constraints.masdar.io.allowed - 11.5 * MB) < 1);
  assert.equal(out.constraints.wiki, undefined);
  assert.equal(out.engaged.io, true);
  assert.equal(out.pressure, 'critical');
});

test('protected apps are never constrained, observe apps only produce "would"', () => {
  const out = run(usage({ pg: { io: 20 * MB }, wiki: { io: 9 * MB } }), [app('pg', { protected: true }), app('wiki', { mode: 'observe' })]);
  assert.deepEqual(out.constraints, {});
  assert.equal(out.would.length, 1);
  assert.equal(out.would[0].app, 'wiki');
});

test('kill switch turns every action into "would"', () => {
  const out = run(usage({ masdar: { cpu: 300 } }), [app('masdar', { budgets: { cpu: 100 } })], { killSwitch: true });
  assert.deepEqual(out.constraints, {});
  assert.equal(out.would[0].reason, 'budget');
});

test('hysteresis: stays engaged between the release line and the target', () => {
  const between = usage({ a: { io: 26 * MB } }); // 86.7%: below target 90, above release 85
  assert.equal(run(between, [app('a')], { engaged: { io: true } }).engaged.io, true);
  assert.equal(run(between, [app('a')], { engaged: { io: false } }).engaged.io, false);
  assert.equal(run(usage({ a: { io: 20 * MB } }), [app('a')], { engaged: { io: true } }).engaged.io, false);
});

test('an app is never cut below 20% of its usage by the account rule', () => {
  const out = run(usage({ a: { cpu: 390 } }), [app('a')]);
  assert.ok(out.constraints.a.cpu.allowed >= 390 * 0.2);
});

test('io allowance leaves room for other apps and respects the app budget', () => {
  const out = run(usage({ masdar: { io: 5 * MB }, wiki: { io: 7 * MB } }), [app('masdar', { budgets: { io: 15 * MB } }), app('wiki')]);
  assert.equal(out.ioAllowance.masdar, 15 * MB); // room = 27 - 7 = 20, capped by budget 15
  assert.equal(out.ioAllowance.wiki, 22 * MB);   // room = 27 - 5
});
