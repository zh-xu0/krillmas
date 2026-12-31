import test from 'node:test';
import assert from 'node:assert/strict';
import { pickQuestions } from '../server.ts';
import type { Question } from '../lib/questions.ts';

// Only the id matters to the picker, so these are bare stand-ins for real questions.
const pool = Array.from({ length: 13 }, (_, i) => ({ id: `q${i}` }) as Question);
const ids = (qs: Question[]) => qs.map((q) => q.id);

test('picks 7 different questions', () => {
  const picked = pickQuestions(pool, []);
  assert.equal(picked.length, 7);
  assert.equal(new Set(ids(picked)).size, 7);
});

test('questions from the last 5 dives come up less often', () => {
  const last = ['q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6'];
  const before = ['q7', 'q8', 'q9', 'q10', 'q0', 'q1', 'q2'];
  const runs = 4000;
  const count = (recent: string[][], wanted: string[]) => {
    let n = 0;
    for (let i = 0; i < runs; i++) n += ids(pickQuestions(pool, recent)).filter((id) => wanted.includes(id)).length;
    return n / runs;
  };
  // With no history, 7 of 13 questions show up about 7*7/13 = 3.8 times per dive.
  const plain = count([], last);
  const weighted = count([last], last);
  assert.ok(plain > 3.4 && plain < 4.2, `plain ${plain}`);
  assert.ok(weighted < 2.3, `last dive's questions should mostly be skipped, got ${weighted}`);
  // The dive before that is weighted down less than the last one.
  const onlyBefore = ['q7', 'q8', 'q9', 'q10'];
  const asLast = count([onlyBefore], onlyBefore);
  const asBefore = count([[], onlyBefore], onlyBefore);
  assert.ok(asLast < asBefore, `last ${asLast} should be lower than before ${asBefore}`);
  // Five dives back still counts a little; a sixth is ignored.
  const fifth = count([[], [], [], [], onlyBefore], onlyBefore);
  const sixth = count([[], [], [], [], [], onlyBefore], onlyBefore);
  assert.ok(asBefore < fifth && fifth < sixth, `before ${asBefore} < fifth ${fifth} < sixth ${sixth}`);
});

test('junk history is ignored safely', () => {
  for (const recent of [null, 'q1', [[1, 2]], [{}], [['x'.repeat(500)]], [[], [], [], ['q1']]]) {
    const picked = pickQuestions(pool, recent);
    assert.equal(picked.length, 7);
  }
});

test('a small pool still returns everything', () => {
  assert.equal(pickQuestions(pool.slice(0, 3), [['q0']]).length, 3);
});

test("first dive: the chosen question is always in, never first, size unchanged", async () => {
  const { withFirstDiveQuestion } = await import('../server.ts');
  const qs = [...pool, { id: 'special' } as Question];
  const positions = new Set<number>();
  for (let i = 0; i < 3000; i++) {
    const picked = withFirstDiveQuestion(pickQuestions(qs, []), qs, 'special');
    const at = ids(picked).indexOf('special');
    assert.equal(picked.length, 7);
    assert.equal(new Set(ids(picked)).size, 7, 'no duplicates');
    assert.ok(at >= 1, `position ${at}`);
    positions.add(at);
  }
  assert.deepEqual([...positions].sort(), [1, 2, 3, 4, 5, 6], 'any slot except the first');
});

test('first dive: does nothing if the question file is missing', async () => {
  const { withFirstDiveQuestion } = await import('../server.ts');
  const picked = pickQuestions(pool, []);
  assert.deepEqual(withFirstDiveQuestion(picked, pool, 'special'), picked);
});
