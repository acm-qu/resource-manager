// Client for apps that pace their own bulk disk writes (vendored into Masdar as
// public/services/ioBudget.js). Copy this file; it has no dependencies.
//
//   import { take, pressure } from './ioBudget.js';
//   await take('masdar', chunk.length); // waits until writing this many bytes fits the budget
//   await appendFile(file, chunk);
//
// The governor publishes, once a second in state.json, how many bytes per second each app
// may write so the whole account stays under its disk I/O target. The allowance is split
// evenly across the app's worker processes. If the governor isn't running (no file, or a
// file older than 5 s), a fixed safe rate is used instead.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STATE_FILE = process.env.RM_STATE_FILE || path.join(os.homedir(), 'apps/resource-manager/shared/state.json');
const FALLBACK_BPS = 10 * 1024 * 1024;
const STALE_MS = 5000;

let cached = null;
let readAt = 0;
let nextFree = 0;

function state() {
  const now = Date.now();
  if (now - readAt > 1000) {
    readAt = now;
    try { cached = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { cached = null; }
  }
  return cached && now - cached.ts < STALE_MS ? cached : null;
}

export function allowanceFor(app) {
  const a = state()?.apps?.[app];
  if (!a || !(a.ioAllowance > 0)) return FALLBACK_BPS;
  return a.ioAllowance / Math.max(1, a.workers || 1);
}

// Token bucket per process: reserves the next slot, then waits for it.
export async function take(app, bytes) {
  const rate = allowanceFor(app);
  const now = Date.now();
  const start = Math.max(now, nextFree);
  nextFree = start + (bytes / rate) * 1000;
  if (start > now) await new Promise((resolve) => setTimeout(resolve, start - now));
}

// 'normal' | 'high' | 'critical' (or 'normal' when the governor isn't running)
export function pressure() {
  return state()?.pressure || 'normal';
}
