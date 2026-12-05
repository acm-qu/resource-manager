import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rm-')), 'state.json');
process.env.RM_STATE_FILE = file;
const { allowanceFor, take, pressure } = await import('../lib/rm-client.js');
const MB = 1024 * 1024;

test('falls back to a safe rate when the governor has not written state', () => {
  assert.equal(allowanceFor('masdar'), 10 * MB);
  assert.equal(pressure(), 'normal');
});

test('splits the published allowance across workers and paces writes to it', async () => {
  fs.writeFileSync(file, JSON.stringify({ ts: Date.now(), pressure: 'high', apps: { masdar: { ioAllowance: 8 * MB, workers: 2 } } }));
  await new Promise((r) => setTimeout(r, 1100)); // state is re-read at most once a second
  assert.equal(allowanceFor('masdar'), 4 * MB);
  assert.equal(pressure(), 'high');
  const t0 = Date.now();
  await take('masdar', 2 * MB); // first write goes immediately
  await take('masdar', 2 * MB); // second waits ~0.5 s at 4 MB/s
  const waited = Date.now() - t0;
  assert.ok(waited >= 400 && waited < 900, `waited ${waited} ms`);
});

test('ignores a stale state file', async () => {
  fs.writeFileSync(file, JSON.stringify({ ts: Date.now() - 60_000, apps: { masdar: { ioAllowance: 1, workers: 1 } } }));
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(allowanceFor('masdar'), 10 * MB);
});
