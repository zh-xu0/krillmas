import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadQuestions } from '../lib/questions.ts';
import { findMatch, words } from '../lib/match.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { questions, errors } = loadQuestions(path.join(HERE, 'fixtures', 'keywords'), { log: null });
const q = questions[0];
const res = (text: string): string | null => {
  const m = findMatch(q, text);
  if (!m) return null;
  return m.kind === 'ambiguous' ? 'ambiguous' : `${m.kind}:${m.row.answer}`;
};

test('keyword file loads in keyword mode', () => {
  assert.deepEqual(errors, []);
  assert.equal(q.keywordMode, true);
  assert.deepEqual(q.answers[4].keywords, [['pigeon'], ['feeding', 'birds']]);
});

test('words() splits and normalizes', () => {
  assert.deepEqual(words('Durians on the MRT!'), ['durians', 'on', 'the', 'mrt']);
  assert.deepEqual(words('Café-flushing'), ['cafe', 'flushing']);
});

test('any wording with a keyword counts', () => {
  for (const [text, want] of [
    ['Chewing gum', 'exact:Chewing gum'],
    ['selling gum', 'keyword:Chewing gum'],
    ['bringing durians on the train', 'keyword:Durians on the MRT'],
    ['forgot to flush the toilet', 'keyword:Not flushing'],
    ['feed the pigeons', 'keyword:Feeding pigeons'],
    ['Feeding birds', 'keyword:Feeding pigeons'],
    ['drinking on the bus', 'keyword:Eating on the MRT'],
    ['singing obscene songs', 'exact:Singing obscene songs'],
  ]) assert.equal(res(text), want, text);
});

test('multi-word keywords need all their words, in any order', () => {
  assert.equal(res('birds feeding'), 'keyword:Feeding pigeons');
  assert.equal(res('obscene'), null);
  assert.equal(res('songs that are obscene'), 'keyword:Singing obscene songs');
});

test('a more specific keyword beats a shorter one', () => {
  // "eating" (1 word) vs "feeding birds" (2 words): the 2-word keyword wins
  assert.equal(res('eating while feeding birds'), 'keyword:Feeding pigeons');
});

test('keywords of two answers: ask to be more specific', () => {
  assert.equal(res('eating durian on the MRT'), 'ambiguous');
});

test('typo in a keyword suggests the answer', () => {
  assert.equal(res('chewing gun'), 'fuzzy:Chewing gum', 'the whole-answer typo check still runs');
  assert.equal(res('bringing durain'), 'fuzzy:Durian on the MRT'.replace('Durian ', 'Durians '));
  assert.equal(res('not flusing'), 'fuzzy:Not flushing');
  assert.equal(res('feeding pidgeons'), 'fuzzy:Feeding pigeons');
});

test('keywords only match from the start of a word, and junk matches nothing', () => {
  assert.equal(res('begum'), null, '"gum" inside another word is not the keyword');
  assert.equal(res('hello there'), null);
});
