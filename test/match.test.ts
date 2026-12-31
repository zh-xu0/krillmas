import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalize, osaDistance, findMatch, maxDistance } from '../lib/match.ts';
import { matchAll } from '../lib/matcher.ts';
import { generosity, editsFor } from '../lib/generosity.ts';
import { loadQuestions, parseQuestionFile } from '../lib/questions.ts';
import type { Answer, Question } from '../lib/questions.ts';
import type { MatchKind } from '../lib/match.ts';
import type { Generosity } from '../lib/generosity.ts';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const quiet = { log: null };

/** findMatch's result, read the way the tests read it: `row` is simply missing on an "ambiguous" hit. */
type Found = { row: Answer; rows?: Answer[]; distance: number; kind: MatchKind | 'ambiguous' } | null;
const { questions } = loadQuestions(path.join(FIX, 'valid'), quiet);
const byId: Record<string, Question> = Object.fromEntries(questions.map((q) => [q.id, q]));
const answerOf = (q: string, text: string) => (findMatch(byId[q], text) as Found)?.row.answer ?? null;
/** "exact:Answer", "fuzzy:Answer", "prefix:Answer" or null. */
const res = (q: string | Question, text: string): string | null => {
  const m = findMatch(typeof q === 'string' ? byId[q] : q, text) as Found;
  return m ? `${m.kind}:${m.row.answer}` : null;
};
/** Same, under a changed generosity config (to check the old guards still work). */
const resWith = (q: Question, text: string, changes: Partial<Generosity>): string | null => {
  const r = matchAll(q, text, { cfg: { ...generosity, ...changes } });
  return r.matched ? `${r.kind}:${r.row!.answer}` : null;
};

test('normalize strips accents, case, punctuation and a leading "the"', () => {
  assert.equal(normalize('Dünste'), 'dunste');
  assert.equal(normalize('  The Doorman '), 'doorman');
  assert.equal(normalize('Rule, Ratannia!'), 'ruleratannia');
  assert.equal(normalize('Mo & Krill'), 'mokrill');
  assert.equal(normalize('Straße'), 'strasse');
  assert.equal(normalize('Theater'), 'theater');
  assert.equal(normalize('흰수염고래'), normalize('흰수염고래'.normalize('NFD')));
  assert.ok(normalize('흰수염고래').length > 0, 'Hangul is kept');
  assert.equal(normalize('!!!'), '');
});

test('osaDistance counts swaps as one edit', () => {
  assert.equal(osaDistance('bulletdance', 'bulletdnace'), 1);
  assert.equal(osaDistance('abc', 'abc'), 0);
  assert.equal(osaDistance('kitten', 'sitting'), 3);
  assert.equal(osaDistance('abcdef', 'zzzzzz', 2), 3, 'early exit returns limit+1');
});

test('maxDistance thresholds: 1-4 none, 5-7 one, 8-11 two, 12+ three', () => {
  assert.equal(maxDistance(4), 0);
  assert.equal(maxDistance(5), 1);
  assert.equal(maxDistance(7), 1);
  assert.equal(maxDistance(8), 2);
  assert.equal(maxDistance(11), 2);
  assert.equal(maxDistance(12), 3);
  // keyword matching is never more forgiving than name matching (lib/generosity.ts)
  for (let n = 1; n <= 20; n++) assert.ok(maxDistance(n) <= editsFor(n), `${n} letters`);
});

test('exact matches are accepted: case, accents, punctuation; aliases suggest the answer', () => {
  assert.equal(res('frieren', 'Dünste'), 'exact:Dünste');
  assert.equal(res('frieren', 'dunste'), 'exact:Dünste');
  assert.equal(res('frieren', 'Renge'), 'alias:Länge');
  assert.equal(res('frieren', '#QWER'), 'exact:#QWER');
  assert.equal(res('deadlock', 'BULLET-DANCE'), 'exact:Bullet Dance');
  assert.equal(res('minecraft', 'healing'), 'alias:Instant Health');
});

test('typos become "Did you mean" suggestions, never exact', () => {
  assert.equal(res('deadlock', 'bullet dnace'), 'fuzzy:Bullet Dance');
  assert.equal(res('deadlock', 'rule ratania'), 'fuzzy:Rule, Ratannia!');
  assert.equal(res('minecraft', 'breath of the nautlius'), 'fuzzy:Breath of the Nautilus');
  assert.equal(res('frieren', 'Dunset'), 'fuzzy:Dünste');
  assert.equal(res('frieren', 'Ferm'), null, '4 letters: exact only');
});

test('an unfinished answer is suggested once it covers half of it', () => {
  // "bullet" is now caught one step earlier, as a distinctive word of the answer
  assert.equal(res('deadlock', 'bullet'), 'token:Bullet Dance');
  assert.equal(res('deadlock', 'bullet d'), 'prefix:Bullet Dance');
  assert.equal(res('deadlock', 'bull'), null, 'prefix needs 5+ letters');
  // "breath" is a distinctive word of the answer, so the token step catches it first
  assert.equal(res('minecraft', 'breath'), 'token:Breath of the Nautilus');
  assert.equal(resWith(byId.minecraft, 'breath', { steps: { ...generosity.steps, token: false, fuzzy: false, phonetic: false } }), null, 'prefix alone needs half the answer');
});

test('"Luck" and "Bad Luck" stay separate', () => {
  assert.equal(res('minecraft', 'Luck'), 'exact:Luck');
  assert.equal(res('minecraft', 'bad luck'), 'exact:Bad Luck');
  assert.equal(res('minecraft', 'badluk'), 'fuzzy:Bad Luck');
});

test('short guesses and junk get nothing', () => {
  assert.equal(res('frieren', 'Fern'), 'exact:Fern');
  assert.equal(res('minecraft', 'Luk'), null, '3 letters: exact only');
  assert.equal(res('deadlock', 'Fireball'), null);
  assert.equal(res('deadlock', ''), null);
  assert.equal(res('deadlock', '   ?!'), null);
  assert.equal(res('deadlock', 'zzzzzzzzzzzz'), null);
});

// The guards in lib/generosity.ts: first letter (on by default), share cap and no tie
// suggestions (off by default). These check the default and the other setting of each.
const LOOSE_EDITS: Generosity['fuzzyMaxEdits'] = [[3, 0], [4, 1], [10, 2], [Infinity, 3]];
test('first-letter guard: on by default, can be switched off', () => {
  const q = parseQuestionFile('# prompt: p\ntier,answer\nCommon,Gloomy\nRare,Storm Cloud\n', 'g.csv');
  assert.equal(res(q, 'Bloomy'), 'fuzzy:Gloomy', 'one typo may be the first letter');
  assert.equal(res(q, 'Xtorm Clouf'), null, 'default: two typos must keep the first letter');
  assert.equal(res(q, 'Stirm Clouf'), 'fuzzy:Storm Cloud', 'default: first letter kept');
  assert.equal(resWith(q, 'Xtorm Clouf', { firstLetterGuard: false }), 'fuzzy:Storm Cloud', 'guard off');
});

test('share cap: off by default, still works when switched on', () => {
  const q = parseQuestionFile('# prompt: p\ntier,answer\nCommon,Haste\n', 'h.csv');
  assert.equal(res(q, 'Hasty'), 'fuzzy:Haste');
  assert.equal(resWith(q, 'Hxsty', { fuzzyMaxEdits: LOOSE_EDITS }), 'fuzzy:Haste', 'cap off: 2 typos if the limit allows them');
  // 5 letters: floor(5 * 0.25) = 1 typo at most
  assert.equal(resWith(q, 'Hxsty', { fuzzyMaxEdits: LOOSE_EDITS, maxShare: 0.25 }), null, 'cap on: never fix more than a quarter');
  assert.equal(resWith(q, 'Hasty', { maxShare: 0.25 }), 'fuzzy:Haste');
});

test('a typo equally close to two answers suggests the more common one (configurable)', () => {
  const { questions: mixed } = loadQuestions(path.join(FIX, 'mixed'), quiet);
  const tie = mixed.find((q) => q.id === 'tie')!;
  assert.equal(res(tie, 'abcdefx'), 'fuzzy:abcdefg', 'abcdefg is Common, abcdefh Rare');
  assert.equal(resWith(tie, 'abcdefx', { tieBreakFavors: 'rare' }), 'fuzzy:abcdefh');
  assert.equal(resWith(tie, 'abcdefx', { tieBreakFavors: 'none' }), null);
  assert.equal(findMatch(tie, 'abcdefg')!.kind, 'exact');
});

test('answers starting with "The" match without the space or with a typo in "The"', () => {
  const q = parseQuestionFile('# prompt: p\ntier,answer\nCommon,The Mimic\nRare,the end\n', 'the.csv');
  for (const text of ['The Mimic', 'mimic', 'TheMimic']) {
    assert.equal(res(q, text), 'exact:The Mimic', text);
  }
  for (const text of ['Teh Mimic', 'he mimic']) assert.equal(res(q, text), 'fuzzy:The Mimic', text);
  assert.equal(res(q, 'theend'), 'exact:the end');
  assert.equal(res(q, 'end'), 'exact:the end');
});

// A plain, slow Damerau-Levenshtein (optimal string alignment) to check the fast one against.
function slowOsa(a: string, b: string): number {
  const A = Array.from(a);
  const B = Array.from(b);
  const d = Array.from({ length: A.length + 1 }, (_, i) => [i, ...new Array(B.length).fill(0)]);
  for (let j = 0; j <= B.length; j++) d[0][j] = j;
  for (let i = 1; i <= A.length; i++) {
    for (let j = 1; j <= B.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && A[i - 1] === B[j - 2] && A[i - 2] === B[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[A.length][B.length];
}

test('osaDistance matches a plain implementation (shared buffers, arrays, limits)', () => {
  let seed = 12345;
  const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
  const alphabet = 'abcé日';
  const word = () => Array.from({ length: rand(14) }, () => alphabet[rand(alphabet.length)]).join('');
  for (let i = 0; i < 3000; i++) {
    const a = word();
    const b = word();
    const full = slowOsa(a, b);
    assert.equal(osaDistance(a, b), full, `${a} / ${b}`);
    assert.equal(osaDistance(Array.from(a), Array.from(b)), full);
    for (const limit of [1, 2, 3]) {
      const got = osaDistance(a, b, limit);
      // within the limit it is exact; above it, any value over the limit means "too far"
      if (full <= limit) assert.equal(got, full, `${a} / ${b} limit ${limit}`);
      else assert.ok(got > limit, `${a} / ${b} limit ${limit}`);
    }
  }
});

test('findMatch gives the same answer when the same question is asked again and again', () => {
  const q = byId.deadlock;
  const first = res(q, 'bullet danse');
  for (let i = 0; i < 5; i++) assert.equal(res(q, 'bullet danse'), first);
  assert.equal(res(q, 'x'.repeat(120)), null);
});
