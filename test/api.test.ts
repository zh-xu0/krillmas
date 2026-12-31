import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server.ts';
import type { App } from '../server.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, 'fixtures', 'valid');
const TIME_LIMIT_MS = 400;
const GRACE_MS = 200;

// API responses are parsed JSON; the tests check their shape, so `any` is fine here.
type Json = any;
type Post = (p: string, body?: unknown) => Promise<{ status: number; body: Json }>;

let tmp: string, app: App, base: string;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'krillmas-test-'));
  fs.mkdirSync(path.join(tmp, 'public', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'public', 'index.html'), '<!doctype html><title>k</title>');
  fs.writeFileSync(path.join(tmp, 'public', 'sub', 'a.svg'), '<svg/>');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'nope');
  app = createApp({
    questionsDir: FIX,
    publicDir: path.join(tmp, 'public'),
    dbPath: path.join(tmp, 'data', 'test.db'),
    timeLimitMs: TIME_LIMIT_MS,
    graceMs: GRACE_MS,
    // roomy limits: tests skip whole dives quickly (the rate-limit test has its own app)
    rateLimits: { dive: { max: 1000, windowMs: 60_000 }, api: { max: 1000, windowMs: 1000 } },
    log: null,
  });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(async () => {
  app.server.closeAllConnections();
  await new Promise((r) => app.server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

const post: Post = async (p, body) => {
  const res = await fetch(base + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Skip every question that's still open, so the dive counts as done (finish needs that). */
async function skipRest(dive: Json, call: Post = post) {
  for (const { q } of dive.questions) {
    await call(`/api/dive/${dive.diveId}/start`, { q });
    await call(`/api/dive/${dive.diveId}/skip`, { q });
  }
}

/** Start a dive and return it plus a helper to find a question by id. */
async function newDive() {
  const { status, body } = await post('/api/dive', {});
  assert.equal(status, 200);
  const qOf = (prompt: string): number => body.questions.find((q: Json) => q.prompt.includes(prompt)).q;
  return { dive: body, qOf };
}

test('static files are served safely', async () => {
  let res = await fetch(base + '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type')!, /text\/html/);
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy')!, /default-src 'self'/);
  res = await fetch(base + '/sub/a.svg');
  assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  res = await fetch(base + '/%2e%2e/secret.txt');
  assert.notEqual(res.status, 200);
  res = await fetch(base + '/missing.js');
  assert.equal(res.status, 404);
});

test('dive hides answers and lists questions', async () => {
  const { dive } = await newDive();
  assert.match(dive.diveId, /^[0-9a-f-]{36}$/);
  assert.equal(dive.timeLimit, TIME_LIMIT_MS / 1000);
  assert.equal(dive.questions.length, 3, 'all questions when fewer than 7');
  const text = JSON.stringify(dive);
  assert.ok(!text.includes('Bullet Dance'));
  const dl = dive.questions.find((q: Json) => q.topic === 'Deadlock');
  assert.deepEqual(Object.keys(dl).sort(), ['answerCount', 'color', 'id', 'prompt', 'q', 'topic']);
  assert.equal(dl.answerCount, 6);
});

test('full dive: suggest, guess, lock, skip, answers at the end, finish', async () => {
  const { dive, qOf } = await newDive();
  const id = dive.diveId;
  const dl = qOf('Deadlock');
  const mc = qOf('Minecraft');
  const fr = qOf('Mage Exam');

  let r = await post(`/api/dive/${id}/guess`, { q: dl, text: 'Combo' });
  assert.deepEqual(r.body, { accepted: false, reason: 'not_started' });

  r = await post(`/api/dive/${id}/reveal`, { q: dl });
  assert.equal(r.status, 404, 'per-question reveal is gone');

  r = await post(`/api/dive/${id}/start`, { q: dl });
  assert.equal(r.body.ok, true);
  const endsAt = r.body.endsAt;
  r = await post(`/api/dive/${id}/start`, { q: dl });
  assert.equal(r.body.endsAt, endsAt, 'start is idempotent');

  r = await post(`/api/dive/${id}/answers`, {});
  assert.equal(r.status, 403, 'no answers mid-dive');
  assert.equal(r.body.error, 'not_finished');

  r = await post(`/api/dive/${id}/guess`, { q: dl, text: '  ' });
  assert.equal(r.body.reason, 'empty');
  r = await post(`/api/dive/${id}/guess`, { q: dl, text: 'Fireball' });
  assert.equal(r.body.reason, 'not_found');
  r = await post(`/api/dive/${id}/guess`, { q: dl, text: 'Cmobo' });
  assert.deepEqual(r.body, { accepted: false, reason: 'suggest', suggestion: 'Combo' });
  r = await post(`/api/dive/${id}/guess`, { q: dl, text: 'Combo' });
  assert.deepEqual(r.body, {
    accepted: true,
    answer: 'Combo',
    tier: 'One in a Krillmas',
    points: 100,
    depth: 1000,
    note: 'Mo & Krill',
    funFact: "Krill, like the game's name",
  }, 'a suggestion does not lock: confirming it is accepted');
  r = await post(`/api/dive/${id}/guess`, { q: dl, text: 'Storm Cloud' });
  assert.equal(r.body.reason, 'locked');

  await post(`/api/dive/${id}/start`, { q: mc });
  r = await post(`/api/dive/${id}/guess`, { q: mc, text: 'speed' });
  assert.equal(r.body.points, 10);

  r = await post(`/api/dive/${id}/skip`, { q: fr });
  assert.equal(r.status, 409, 'cannot skip a question that never started');
  assert.equal(r.body.error, 'not_started');
  await post(`/api/dive/${id}/start`, { q: fr });
  r = await post(`/api/dive/${id}/skip`, { q: fr });
  assert.deepEqual(r.body, { ok: true });
  r = await post(`/api/dive/${id}/guess`, { q: fr, text: 'Fern' });
  assert.equal(r.body.reason, 'locked', 'no guessing after a skip');

  r = await post(`/api/dive/${id}/answers`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.questions.length, 3);
  assert.deepEqual(r.body.questions.map((x: Json) => x.q), [0, 1, 2], 'dive order');
  const a = r.body.questions[dl];
  assert.equal(a.topic, 'Deadlock');
  assert.equal(a.yourAnswer, 'Combo');
  assert.equal(a.yourTier, 'One in a Krillmas');
  assert.equal(a.points, 100);
  assert.deepEqual(a.tiers.map((t: Json) => t.tier), ['Common', 'Schooler', 'Rare', 'Deep Cut', 'One in a Krillmas']);
  assert.deepEqual(a.tiers[0].answers, [
    { answer: 'Bullet Dance', note: 'Haze' },
    { answer: 'Storm Cloud', note: 'Seven' },
  ]);
  assert.equal(a.tiers[4].answers[0].funFact, "Krill, like the game's name");
  const f = r.body.questions[fr];
  assert.equal(f.yourAnswer, null);
  assert.equal(f.points, 0);

  r = await post(`/api/dive/${id}/finish`, { name: '' });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'name_required');
  r = await post(`/api/dive/${id}/finish`, { name: '\u3164\u3164' });
  assert.equal(r.status, 400, 'invisible-only names are refused');
  r = await post(`/api/dive/${id}/finish`, { name: 'x'.repeat(21) });
  assert.equal(r.status, 400);

  r = await post(`/api/dive/${id}/finish`, { name: '  Krill\u0007 ' });
  assert.equal(r.status, 200);
  assert.equal(r.body.totalDepth, 1100, 'skipped question counts as 0');
  assert.equal(r.body.rank, 1);
  assert.equal(r.body.yourBest, 1100);
  assert.equal(r.body.results.length, 3);
  assert.equal(r.body.results.find((x: Json) => x.topic === 'Deadlock').answer, 'Combo');
  assert.equal(r.body.leaderboard[0].name, 'Krill');
  const saved = r.body.leaderboard[0].results;
  assert.equal(saved.length, 3, 'the leaderboard keeps each prompt of the dive');
  assert.deepEqual(saved.find((x: Json) => x.topic === 'Deadlock'), r.body.results.find((x: Json) => x.topic === 'Deadlock'));
  const board = await (await fetch(base + '/api/leaderboard')).json() as Json;
  assert.equal(board.entries[0].results.length, 3, 'GET /api/leaderboard sends them too');

  r = await post(`/api/dive/${id}/finish`, { name: 'Krill' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'already_finished');
});

test('timer: guesses close after the grace period; answers open once every clock has run out', async () => {
  const { dive, qOf } = await newDive();
  const id = dive.diveId;
  const q = qOf('Deadlock');
  await post(`/api/dive/${id}/start`, { q });
  await sleep(TIME_LIMIT_MS + 50);
  // inside grace: still accepted
  let r = await post(`/api/dive/${id}/guess`, { q, text: 'Storm Cloud' });
  assert.equal(r.body.accepted, true);

  const q2 = qOf('Minecraft');
  await post(`/api/dive/${id}/start`, { q: q2 });
  await sleep(TIME_LIMIT_MS + GRACE_MS + 50);
  r = await post(`/api/dive/${id}/guess`, { q: q2, text: 'speed' });
  assert.deepEqual(r.body, { accepted: false, reason: 'time_up' });

  r = await post(`/api/dive/${id}/answers`, {});
  assert.equal(r.status, 403, 'a question that never started keeps the answers hidden');

  const q3 = qOf('Mage Exam');
  await post(`/api/dive/${id}/start`, { q: q3 });
  await sleep(TIME_LIMIT_MS + 10);
  r = await post(`/api/dive/${id}/answers`, {});
  assert.equal(r.status, 200, 'all clocks done (q3 is still inside its grace period)');
  assert.equal(r.body.questions[q2].yourAnswer, null);
  r = await post(`/api/dive/${id}/guess`, { q: q3, text: 'Fern' });
  assert.equal(r.body.reason, 'locked', 'seeing the answers locks every question');
});

test('leaderboard keeps the best run per name; rank is the name\'s place on the board', async () => {
  async function play(name: string, text: string | null) {
    const { dive, qOf } = await newDive();
    const q = qOf('Deadlock');
    await post(`/api/dive/${dive.diveId}/start`, { q });
    if (text) await post(`/api/dive/${dive.diveId}/guess`, { q, text });
    await skipRest(dive);
    return (await post(`/api/dive/${dive.diveId}/finish`, { name })).body;
  }
  const res0 = await fetch(base + '/api/leaderboard');
  const before = ((await res0.json()) as Json).entries;
  const zedFirst = await play('Zed', 'Hotel Guest'); // 600
  const low = await play('zed', null); // 0, worse than Zed's best
  assert.equal(low.totalDepth, 0);
  assert.equal(low.yourBest, 600);
  assert.equal(low.rank, zedFirst.rank, 'a worse run still shows the name\'s best place');
  const amy = await play('Amy', 'Seismic Impact'); // 300
  const res = await fetch(base + '/api/leaderboard');
  const { entries } = (await res.json()) as Json;
  assert.equal(entries.length, before.length + 2);
  const names = entries.map((e: Json) => e.name.toLowerCase());
  assert.equal(names.filter((n: string) => n === 'zed').length, 1);
  const zedIdx = entries.findIndex((e: Json) => e.name.toLowerCase() === 'zed');
  assert.equal(entries[zedIdx].name, 'Zed');
  assert.equal(entries[zedIdx].depth, 600);
  assert.equal(low.rank, zedIdx + 1, 'rank matches the table');
  assert.equal(amy.rank, entries.findIndex((e: Json) => e.name === 'Amy') + 1);
  assert.ok(!Number.isNaN(Date.parse(entries[zedIdx].date)));
  const depths: number[] = entries.map((e: Json) => e.depth);
  assert.deepEqual(depths, [...depths].sort((a, b) => b - a));
});

test('errors: unknown dive, bad question, bad json, wrong method, big body', async () => {
  let r = await post('/api/dive/00000000-0000-0000-0000-000000000000/start', { q: 0 });
  assert.equal(r.status, 404);
  assert.equal(r.body.error, 'dive_not_found');

  const { dive } = await newDive();
  r = await post(`/api/dive/${dive.diveId}/start`, { q: 99 });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'bad_question');
  r = await post(`/api/dive/${dive.diveId}/start`, { q: '0' });
  assert.equal(r.body.error, 'bad_question');

  let res = await fetch(`${base}/api/dive/${dive.diveId}/guess`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not json',
  });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as Json).error, 'bad_json');

  res = await fetch(`${base}/api/dive`);
  assert.equal(res.status, 405);

  res = await fetch(`${base}/api/dive/${dive.diveId}/guess`, {
    method: 'POST',
    body: JSON.stringify({ q: 0, text: 'x'.repeat(20_000) }),
  });
  assert.equal(res.status, 413);

  res = await fetch(`${base}/api/nope`);
  assert.equal(res.status, 404);
});

test('rate limit returns 429', async () => {
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'krillmas-rl-'));
  const app2 = createApp({
    questionsDir: FIX,
    publicDir: tmp2,
    dbPath: path.join(tmp2, 'rl.db'),
    rateLimits: { dive: { max: 2, windowMs: 60_000 }, api: { max: 100, windowMs: 1000 } },
    log: null,
  });
  await new Promise<void>((r) => app2.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(app2.server.address() as AddressInfo).port}/api/dive`;
  const codes: number[] = [];
  for (let i = 0; i < 3; i++) codes.push((await fetch(url, { method: 'POST' })).status);
  // A different client (via Cloudflare's header) has its own budget.
  const other = await fetch(url, { method: 'POST', headers: { 'cf-connecting-ip': '203.0.113.9' } });
  app2.server.closeAllConnections();
  await new Promise((r) => app2.server.close(r));
  fs.rmSync(tmp2, { recursive: true, force: true });
  assert.deepEqual(codes, [200, 200, 429]);
  assert.equal(other.status, 200);
});

test('skip is idempotent and scores 0', async () => {
  const { dive, qOf } = await newDive();
  const q = qOf('Deadlock');
  await post(`/api/dive/${dive.diveId}/start`, { q });
  let r = await post(`/api/dive/${dive.diveId}/skip`, { q });
  assert.deepEqual(r.body, { ok: true });
  r = await post(`/api/dive/${dive.diveId}/skip`, { q });
  assert.deepEqual(r.body, { ok: true });
  r = await post(`/api/dive/${dive.diveId}/finish`, { name: 'Skipper' });
  assert.equal(r.status, 403, 'cannot save a score before every question is done');
  assert.equal(r.body.error, 'not_finished');
  await skipRest(dive);
  r = await post(`/api/dive/${dive.diveId}/finish`, { name: 'Skipper' });
  assert.equal(r.body.totalDepth, 0);
});

test('an oversized body is refused from its Content-Length, without reading it', async () => {
  const { dive } = await newDive();
  const big = 'x'.repeat(5_000_000);
  const t0 = Date.now();
  const res = await fetch(`${base}/api/dive/${dive.diveId}/guess`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: 0, text: big }),
  }).catch((err) => ({ status: 'reset', err }));
  // Either a 413, or the socket closed while we were still uploading.
  if (res.status !== 'reset') assert.equal(res.status, 413);
  assert.ok(Date.now() - t0 < 5000);
});

test('static files carry validators and answer a revalidation with 304', async () => {
  const first = await fetch(base + '/sub/a.svg');
  const etag = first.headers.get('etag');
  assert.ok(etag);
  assert.ok(first.headers.get('last-modified'));
  assert.equal(await first.text(), '<svg/>');
  const again = await fetch(base + '/sub/a.svg', { headers: { 'if-none-match': etag } });
  assert.equal(again.status, 304);
  assert.equal(await again.text(), '');
  assert.equal(again.headers.get('cache-control'), 'no-cache');
  const stale = await fetch(base + '/sub/a.svg', { headers: { 'if-none-match': 'W/"nope"' } });
  assert.equal(stale.status, 200);
});

test('a database failure on finish leaves the dive open so the player can retry', async () => {
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'krillmas-dbfail-'));
  const dbPath = path.join(tmp2, 'data', 'test.db');
  const app2 = createApp({
    questionsDir: FIX,
    publicDir: path.join(tmp2, 'public'),
    dbPath,
    log: { error() {}, log() {} },
  });
  await new Promise<void>((r) => app2.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(app2.server.address() as AddressInfo).port}`;
  const call: Post = async (p, body) => {
    const res = await fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const { body: dive } = await call('/api/dive', {});
  await skipRest(dive, call);
  const other = new DatabaseSync(dbPath);
  other.exec('ALTER TABLE runs RENAME TO runs_away');
  let r = await call(`/api/dive/${dive.diveId}/finish`, { name: 'Krill' });
  assert.equal(r.status, 500);
  other.exec('ALTER TABLE runs_away RENAME TO runs');
  other.close();
  r = await call(`/api/dive/${dive.diveId}/finish`, { name: 'Krill' });
  assert.equal(r.status, 200, 'the retry works instead of "already_finished"');
  r = await call(`/api/dive/${dive.diveId}/finish`, { name: 'Krill' });
  assert.equal(r.body.error, 'already_finished');
  app2.server.closeAllConnections();
  await new Promise((r2) => app2.server.close(r2));
  fs.rmSync(tmp2, { recursive: true, force: true });
});
