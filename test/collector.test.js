import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStat, parseIo } from '../governor/collector.js';
import { attribute } from '../governor/attribution.js';

test('parseStat handles command names with spaces and parentheses', () => {
  const text = '81459 (next-server (v16.3.1)) S 1 81459 81459 0 -1 4194304 1 0 0 0 250 50 0 0 20 0 11 0 12345 0 0';
  const s = parseStat(text);
  assert.equal(s.comm, 'next-server (v16.3.1)');
  assert.equal(s.state, 'S');
  assert.equal(s.ppid, 1);
  assert.equal(s.ticks, 300);
  assert.equal(s.starttime, 12345);
});

test('parseIo sums read and write calls', () => {
  assert.deepEqual(parseIo('rchar: 1\nwchar: 2\nsyscr: 3\nsyscw: 4\nread_bytes: 5\nwrite_bytes: 6\n'), { wb: 6, rb: 5, calls: 7 });
  assert.deepEqual(parseIo(null), { wb: 0, rb: 0, calls: 0 });
});

const H = '/home/quhosting';
const apps = [
  { key: 'library', roots: [`${H}/library.qu.acm.org`, `${H}/apps/acm-media/app`, `${H}/apps/acm-media`] },
  { key: 'masdar', roots: [`${H}/masdar.qu.acm.org`, `${H}/apps/masdar/app`, `${H}/apps/masdar`] },
  { key: 'link', roots: [`${H}/link.qu.acm.org`] },
  { key: 'csewiki', roots: [`${H}/csewiki.qu.acm.org`] },
  { key: 'main', roots: [`${H}/public_html`] },
  { key: 'postgres', roots: [`${H}/pgdata18`] },
];
const p = (over) => ({ cmd: '', cwd: null, rmApp: null, ...over });

test('rm-run tag wins over everything', () => {
  assert.equal(attribute(p({ rmApp: 'link', cwd: `${H}/csewiki.qu.acm.org/src` }), apps), 'link');
});

test('lsnode command line maps to the app root, with or without trailing slash', () => {
  assert.equal(attribute(p({ cmd: `lsnode:${H}/apps/acm-media/app/` }), apps), 'library');
});

test('working folder picks the longest containing root', () => {
  assert.equal(attribute(p({ cwd: `${H}/link.qu.acm.org/src` }), apps), 'link');
  assert.equal(attribute(p({ cwd: `${H}/pgdata18` }), apps), 'postgres');
});

test('cron jobs run from the home folder are attributed by the paths in their command line', () => {
  const cmd = `/opt/alt/alt-nodejs24/root/usr/bin/node --env-file=${H}/apps/acm-media/shared/.env ${H}/apps/acm-media/current/worker/run.mjs`;
  assert.equal(attribute(p({ cmd, cwd: H }), apps), 'library');
  assert.equal(attribute(p({ cmd: `/bin/bash ${H}/apps/masdar/current/source/deploy/backup.sh`, cwd: H }), apps), 'masdar');
  assert.equal(attribute(p({ cmd: '/usr/bin/python3 -c x', cwd: H }), apps), 'other');
});

test('a folder that only shares a prefix does not match', () => {
  assert.equal(attribute(p({ cwd: `${H}/linkshortener` }), apps), 'other');
});

test('unknown tag falls back to the other rules', () => {
  assert.equal(attribute(p({ rmApp: 'nope', cwd: `${H}/public_html/x` }), apps), 'main');
});
