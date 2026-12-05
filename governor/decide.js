import { RESOURCES } from '../lib/resources.js';

// The decision loop, as a pure function of one tick's numbers.
//
// Input:
//   usage     { apps: {key: {cpu, mem, io, iops, procs, ep}}, total: {...} }  (calibrated)
//   limits    account limits per resource (base units)
//   targets   % of each limit to stay under
//   apps      [{ key, mode, priority, protected, budgets: {resource: cap} }]
//   engaged   previous tick's per-resource "account over target" state (hysteresis)
//   killSwitch  true = observe everything
//
// Output:
//   constraints  {appKey: {resource: {allowed, reason}}}  for apps in soft/hard mode
//   would        [{app, resource, allowed, reason}]       what observe-mode apps would get
//   engaged, pressure, targetAbs, ioAllowance {appKey: bytes/s}

export const ENFORCED = ['cpu', 'io', 'iops', 'mem', 'procs']; // ep can only be observed
export const RELEASE_GAP = 5; // percentage points below target before an engaged resource releases
const MIN_IO_ALLOWANCE = 512 * 1024;

export function decide({ usage, limits, targets, apps, engaged = {}, killSwitch = false }) {
  const targetAbs = {};
  const nextEngaged = {};
  let pressure = 0;
  for (const r of RESOURCES) {
    targetAbs[r] = (limits[r] * targets[r]) / 100;
    const releaseAbs = (limits[r] * (targets[r] - RELEASE_GAP)) / 100;
    const total = usage.total[r] || 0;
    nextEngaged[r] = total > targetAbs[r] ? true : total < releaseAbs ? false : Boolean(engaged[r]);
    pressure = Math.max(pressure, targetAbs[r] > 0 ? total / targetAbs[r] : 0);
  }

  const constraints = {};
  const would = [];
  const enforceable = (app) => !killSwitch && !app.protected && app.mode !== 'observe';
  const limit = (app, r, allowed, reason) => {
    if (!enforceable(app)) {
      if (!app.protected) would.push({ app: app.key, resource: r, allowed, reason });
      return;
    }
    const c = ((constraints[app.key] ||= {})[r] ||= { allowed, reason });
    if (allowed < c.allowed) Object.assign(c, { allowed, reason });
  };

  for (const r of ENFORCED) {
    // 1. Every app is held to its own budget.
    for (const app of apps) {
      const cap = app.budgets?.[r];
      const u = usage.apps[app.key]?.[r] || 0;
      if (cap != null && u > cap) limit(app, r, cap, 'budget');
    }
    // 2. While the account is engaged, take the overshoot (down to the release line)
    //    from bulk apps first, then interactive ones, largest users first.
    if (!nextEngaged[r]) continue;
    let over = (usage.total[r] || 0) - (limits[r] * (targets[r] - RELEASE_GAP)) / 100;
    const order = [...apps]
      .filter((a) => (usage.apps[a.key]?.[r] || 0) > 0 && !a.protected)
      .sort((a, b) => (a.priority === 'bulk' ? 0 : 1) - (b.priority === 'bulk' ? 0 : 1) || usage.apps[b.key][r] - usage.apps[a.key][r]);
    for (const app of order) {
      if (over <= 0) break;
      const u = usage.apps[app.key][r];
      const take = Math.min(over, u * 0.8); // never cut an app to zero
      limit(app, r, u - take, 'account');
      if (enforceable(app)) over -= take;
    }
  }

  // Disk I/O allowance (reads + writes) published to cooperating apps (Masdar uploads): what they may use
  // so the account stays under its I/O target, capped by their own budget. Applies in every
  // mode because pacing is the app's own choice, not an enforcement action.
  const ioAllowance = {};
  for (const app of apps) {
    const own = usage.apps[app.key]?.io || 0;
    const room = targetAbs.io - ((usage.total.io || 0) - own);
    ioAllowance[app.key] = Math.max(MIN_IO_ALLOWANCE, Math.min(app.budgets?.io ?? Infinity, room));
  }

  return {
    constraints, would, engaged: nextEngaged, targetAbs, ioAllowance,
    pressure: pressure >= 1 ? 'critical' : pressure >= 0.9 ? 'high' : 'normal',
  };
}
