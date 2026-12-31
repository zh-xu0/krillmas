import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../lib/db.ts';
import { createApp } from '../server.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));

test('db: a run keeps its prompts and answers; old databases gain the column', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'krillmas-db-')), 'old.db');
  // An old database, from before answers were kept.
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE runs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_key TEXT NOT NULL, depth INTEGER NOT NULL, created_at INTEGER NOT NULL)');
  old.prepare('INSERT INTO runs (name, name_key, depth, created_at) VALUES (?, ?, ?, ?)').run('Old', 'old', 900, 1);
  old.close();
  const db = openDb(file);
  const results = [{ topic: 'Deadlock', prompt: 'Name a Deadlock ultimate', answer: 'Combo', tier: 'One in a Krillmas', points: 100 }];
  db.addRun('New', 1000, 2, results);
  const [first, second] = db.leaderboard(5);
  assert.deepEqual(first.results, results);
  assert.equal(second.name, 'Old');
  assert.equal(second.results, null, 'runs from before keep no answers');
  db.close();
});

test('stats: 14 bins of 500 m and a percentile of runs below', () => {
  const db = openDb(':memory:');
  assert.deepEqual(db.stats().runs, 0);
  assert.equal(db.percentile(1000), 0, 'no runs yet');
  for (const [name, depth] of [['a', 0], ['b', 499], ['c', 500], ['d', 3350], ['e', 7000]] as [string, number][]) db.addRun(name, depth);
  const s = db.stats();
  assert.equal(s.runs, 5);
  assert.equal(s.histogram.length, 14);
  assert.deepEqual(s.histogram[0], { from: 0, to: 500, count: 2 });
  assert.equal(s.histogram[1].count, 1);
  assert.equal(s.histogram[6].count, 1); // 3350 falls in 3000-3500
  assert.equal(s.histogram[13].count, 1, '7000 lands in the last bin');
  assert.equal(s.histogram.reduce((n, b) => n + b.count, 0), 5);
  assert.equal(db.percentile(3350), 60); // 3 of 5 runs went less deep
  assert.equal(db.percentile(0), 0);
  db.close();
});

test('API: /api/stats and the percentile on finish', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'krillmas-stats-'));
  const app = createApp({
    questionsDir: path.join(HERE, 'fixtures', 'valid'),
    publicDir: path.join(HERE, '..', 'public'),
    dbPath: path.join(tmp, 'k.db'),
    timeLimitMs: 300, graceMs: 100, log: null,
  });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  // API responses are parsed JSON; `any` lets the test read their fields.
  const post = async (p: string, body: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  try {
    let res = await fetch(base + '/api/stats');
    let s: any = await res.json();
    assert.equal(res.status, 200);
    assert.equal(s.runs, 0);
    assert.equal(s.histogram.length, 14);
    assert.equal(s.percentile, undefined);

    // A run of 0 m, then a run that found Combo (1,000 m).
    const play = async (name: string, text: string | null) => {
      const dive = (await post('/api/dive', {})).body;
      const q = dive.questions.find((x: any) => x.prompt.includes('Deadlock')).q;
      await post(`/api/dive/${dive.diveId}/start`, { q });
      if (text) await post(`/api/dive/${dive.diveId}/guess`, { q, text });
      for (const { q: k } of dive.questions) { // finish needs every question done
        await post(`/api/dive/${dive.diveId}/start`, { q: k });
        await post(`/api/dive/${dive.diveId}/skip`, { q: k });
      }
      return (await post(`/api/dive/${dive.diveId}/finish`, { name })).body;
    };
    const first = await play('Zero', null);
    assert.equal(first.percentile, 0);
    const second = await play('Krill', 'Combo');
    assert.equal(second.totalDepth, 1000);
    assert.equal(second.percentile, 50, 'one of two runs went less deep');

    s = await (await fetch(base + '/api/stats?depth=600')).json();
    assert.equal(s.runs, 2);
    assert.equal(s.histogram[0].count, 1);
    assert.equal(s.histogram[2].count, 1);
    assert.equal(s.percentile, 50);
    res = await fetch(base + '/api/stats', { method: 'POST' });
    assert.equal(res.status, 405);
  } finally {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
