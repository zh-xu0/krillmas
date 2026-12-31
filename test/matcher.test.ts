// Tests for the matching pipeline (lib/matcher.ts), its config (lib/generosity.ts),
// the fuzzy indexes (lib/fuzzy-index.ts) and Double Metaphone (lib/phonetic.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchAll, looseNormalize, singular, buildIndex } from '../lib/matcher.ts';
import { generosity, editsFor } from '../lib/generosity.ts';
import { BKTree, LengthIndex, dlDistance } from '../lib/fuzzy-index.ts';
import { doubleMetaphone, soundsAlike } from '../lib/phonetic.ts';
import { findMatch } from '../lib/match.ts';
import { parseQuestionFile, loadQuestions } from '../lib/questions.ts';
import type { Answer, Question } from '../lib/questions.ts';
import type { MatchKind } from '../lib/match.ts';
import type { Generosity } from '../lib/generosity.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

/** findMatch's result, read the way the tests read it: `row` is simply missing on an "ambiguous" hit. */
type Found = { row: Answer; rows?: Answer[]; distance: number; kind: MatchKind | 'ambiguous' } | null;

const csv = (rows: string[]): Question => parseQuestionFile(`# prompt: p\ntier,answer,also_accept\n${rows.join('\n')}\n`, 't.csv', { log: null });
type CfgChanges = Omit<Partial<Generosity>, 'steps'> & { steps?: Partial<Generosity['steps']> };
const cfgWith = (changes: CfgChanges = {}): Generosity => ({ ...generosity, ...changes, steps: { ...generosity.steps, ...(changes.steps ?? {}) } });
const m = (q: Question, text: string, changes?: CfgChanges): string | null => {
  const r = matchAll(q, text, { cfg: cfgWith(changes) });
  return r.matched ? `${r.step}:${r.kind}:${r.row!.answer}` : null;
};

/** The forgiving settings used before Dec 2026, for testing mechanisms the defaults now limit. */
const LOOSE: CfgChanges = { fuzzyMaxEdits: [[3, 0], [4, 1], [10, 2], [Infinity, 3]], fuzzyTokens: true, firstLetterGuard: false, phoneticMinLength: 4 };

const MUSIC = csv([
  'Common,Merle Haggard,',
  'Common,Bono,',
  'Rare,Sonic Youth,',
  'Deep Cut,The Mimic,',
  'Common,Mo & Krill,',
  'Schooler,Silver Bells,',
  'Rare,Home Alone 2,',
  'Common,Home Alone,',
  'One in a Krillmas,Krampusnacht,',
]);

// --- normalization -----------------------------------------------------------

test('looseNormalize: accents, case, punctuation, &, articles, plurals', () => {
  assert.equal(looseNormalize('Dünste').key, 'dunste');
  assert.equal(looseNormalize('Mo & Krill').key, 'moandkrill');
  assert.equal(looseNormalize('Mo and Krill').key, 'moandkrill');
  assert.equal(looseNormalize('The Bells').key, 'bell');
  assert.equal(looseNormalize('A Christmas Story').key, looseNormalize('Christmas Story').key);
  assert.equal(looseNormalize('An Cafe').fullKey, 'ancafe', 'fullKey keeps the article');
  assert.equal(looseNormalize("Rockin' Around").key, 'rockinaround');
  assert.equal(looseNormalize('BULLET-DANCE').key, 'bulletdance');
  assert.equal(looseNormalize('  the   end  ').key, 'end');
  assert.equal(looseNormalize('The').key, 'the', 'a lone article stays');
  assert.equal(looseNormalize('Silver Bells').rawKey, 'silverbells', 'rawKey skips the singular step');
  assert.deepEqual(looseNormalize('!!!'), { tokens: [], rawTokens: [], key: '', fullKey: '', rawKey: '' });
});

test('singular: simple English plurals only', () => {
  assert.equal(singular('bells'), 'bell');
  assert.equal(singular('cherries'), 'cherry');
  assert.equal(singular('boxes'), 'box');
  assert.equal(singular('wishes'), 'wish');
  assert.equal(singular('glass'), 'glass');
  assert.equal(singular('octopus'), 'octopus');
  assert.equal(singular('genesis'), 'genesis');
  assert.equal(singular('bus'), 'bus', 'under 4 letters stays');
  assert.equal(singular('2000s'), '2000s', 'numbers stay');
});

// --- config ------------------------------------------------------------------

test('editsFor: 1-4 none, 5 one, 6-11 two, 12+ three', () => {
  assert.deepEqual([1, 4, 5, 6, 7, 11, 12, 30].map((n) => editsFor(n)), [0, 0, 1, 2, 2, 2, 3, 3]);
  assert.equal(editsFor(4, { fuzzyMaxEdits: [[4, 0], [Infinity, 1]] } as Generosity), 0, 'thresholds come from config');
});

// --- each pipeline step ------------------------------------------------------

test('step 1-2: strict exact accepts; loose exact accepts the answer itself, suggests otherwise', () => {
  assert.equal(m(MUSIC, 'Merle Haggard'), 'strictExact:exact:Merle Haggard');
  assert.equal(m(MUSIC, 'mimic'), 'strictExact:exact:The Mimic');
  assert.equal(m(MUSIC, 'Mo and Krill'), 'looseExact:exact:Mo & Krill', '"&" vs "and"');
  assert.equal(m(MUSIC, 'Silver Bell'), 'looseExact:exact:Silver Bells', 'singular');
  assert.equal(m(MUSIC, 'Silver Bell', { looseExactAccepts: false }), 'looseExact:alias:Silver Bells');
  assert.equal(m(MUSIC, 'Silver Bell', { steps: { looseExact: false } }), 'fuzzy:fuzzy:Silver Bells');
});

test('step 3: token match on a distinctive word, unique words only', () => {
  assert.equal(m(MUSIC, 'haggard'), 'token:token:Merle Haggard');
  assert.equal(m(MUSIC, 'merle'), 'token:token:Merle Haggard');
  assert.equal(m(MUSIC, 'merle', { steps: { token: false, fuzzy: false, phonetic: false, prefix: false } }), null);
  // "home" belongs to two answers: not distinctive
  assert.equal(m(MUSIC, 'home', { steps: { fuzzy: false, phonetic: false } }), null);
  assert.equal(m(MUSIC, 'home', { tokenMaxOwners: 2, steps: { fuzzy: false, phonetic: false } }), 'token:token:Home Alone');
  const xmas = csv(['Common,Last Christmas,', 'Rare,Christmas Wrapping,', 'Common,Jingle Bells,']);
  assert.equal(m(xmas, 'christmas', { steps: { prefix: false } }), null, 'a word shared by many answers gives nothing');
});

test('step 3: a word steps aside for a whole name one typo away', () => {
  const q = csv(['Common,Frosty,', 'Rare,Jack Frost,']);
  assert.equal(m(q, 'frost'), 'fuzzy:fuzzy:Frosty');
  assert.equal(m(q, 'frost', { tokenYieldsToNamesWithin: 0 }), 'token:token:Jack Frost');
});

test('step 4: fuzzy thresholds by length, swaps cost one', () => {
  const q = csv(['Common,Ab,', 'Common,Abcd,', 'Common,Abcdefg,', 'Common,Abcdefghij,', 'Common,Abcdefghijkl,']);
  const fuzzyOnly = { steps: { token: false, phonetic: false, prefix: false } };
  assert.equal(m(q, 'Ax', fuzzyOnly), null, '2 letters: exact only');
  assert.equal(m(q, 'Abxd', fuzzyOnly), null, '4 letters: exact only');
  assert.equal(m(q, 'Abxxefg', fuzzyOnly), 'fuzzy:fuzzy:Abcdefg', '7 letters: 2 edits');
  assert.equal(m(q, 'Axxxefg', fuzzyOnly), null, '7 letters: not 3');
  assert.equal(m(q, 'Abcdexxhij', fuzzyOnly), 'fuzzy:fuzzy:Abcdefghij', '10 letters: 2 edits');
  assert.equal(m(q, 'Abxxxfghij', fuzzyOnly), null, '10 letters: not 3');
  assert.equal(m(q, 'Abxxxfghijkl', fuzzyOnly), 'fuzzy:fuzzy:Abcdefghijkl', '12 letters: 3 edits');
  assert.equal(m(q, 'Bacdefg', fuzzyOnly), 'fuzzy:fuzzy:Abcdefg', 'a swap is one edit');
  const r = matchAll(q, 'Bacdefg');
  assert.equal(r.distance, 1);
});

test('step 4: a typo never changes a number', () => {
  assert.equal(m(MUSIC, 'Home Alone 3'), null);
  assert.equal(m(MUSIC, 'Home Alon 2'), 'fuzzy:fuzzy:Home Alone 2');
  assert.equal(m(MUSIC, 'Home Alone 3', { digitsMustMatch: false }), 'fuzzy:fuzzy:Home Alone 2');
});

test('step 5: phonetic match when it sounds alike and is one edit past the limit', () => {
  const q = csv(['Common,Fone,', 'Rare,Philip Glass,']);
  assert.equal(m(q, 'Phone', { ...LOOSE, steps: { fuzzy: false } }), 'phonetic:phonetic:Fone', '2 edits on 5 letters, same sound');
  assert.equal(m(q, 'Phone'), null, 'default: needs 6+ letters and the same first letter');
  assert.equal(m(csv(['Common,Picaresque,']), 'picaresk'), 'phonetic:phonetic:Picaresque', 'default: 3 edits on 8 letters, sounds the same');
  const k = csv(['Common,Kris,']);
  assert.equal(m(k, 'Chri', { ...LOOSE, steps: { fuzzy: false } }), null, 'needs a shared code');
  assert.equal(m(k, 'Cris', LOOSE), 'fuzzy:fuzzy:Kris');
  assert.equal(m(csv(['Common,Fillip,']), 'Philip', LOOSE), 'phonetic:phonetic:Fillip', '3 edits on 6 letters, but sounds the same');
  assert.equal(m(csv(['Common,Fillip,']), 'Philip', { ...LOOSE, phoneticExtraEdits: 0 }), null);
});

test('step 6: prefix of exactly one answer, 5+ letters, half the answer', () => {
  const q = csv(['Common,Paradoxical Swap,', 'Rare,Paradise Lost Forever,']);
  const prefixOnly = { steps: { token: false, fuzzy: false, phonetic: false } };
  assert.equal(m(q, 'paradoxica', prefixOnly), 'prefix:prefix:Paradoxical Swap');
  assert.equal(m(q, 'paradi', prefixOnly), null, 'under half of "paradiselostforever"');
  assert.equal(m(q, 'paradi', { ...prefixOnly, prefixMinShare: 0 }), 'prefix:prefix:Paradise Lost Forever');
  assert.equal(m(q, 'para', { ...prefixOnly, prefixMinShare: 0 }), null, 'under 5 letters');
  assert.equal(m(q, 'parad', { ...prefixOnly, prefixMinShare: 0 }), null, 'starts two answers');
});

test('steps run in order and stop at the first hit', () => {
  const r = matchAll(MUSIC, 'merle');
  assert.equal(r.step, 'token');
  assert.ok(r.candidates.every((c) => c.step === 'token'), 'later steps never ran');
  const all = matchAll(MUSIC, 'merle', { inspect: true });
  assert.equal(all.step, 'token', 'inspecting keeps the same winner');
});

// --- tie-breaking ------------------------------------------------------------

test('tie-break: fewer edits first', () => {
  const q = csv(['Rare,Abcdefg,', 'Common,Abcxxfg,']);
  assert.equal(m(q, 'Abcdefx'), 'fuzzy:fuzzy:Abcdefg');
});

test('tie-break: sounds alike, then closer in length', () => {
  // "katt" is one edit from both; Catt sounds the same (KT), Natt does not (NT).
  // Catt is the rarer one, so the tier rule would pick Natt: sound decides first.
  const q = csv(['Rare,Catt,', 'Common,Natt,']);
  const r = matchAll(q, 'Katt', { cfg: cfgWith(LOOSE) });
  assert.equal(r.row!.answer, 'Catt');
  assert.match(r.reason, /sounds alike/);
  // only the length rule: "abcdefgh" is the guess's length, "abcdefghi" is one longer
  const len = csv(['Rare,Abcdefgh,', 'Common,Abcdefghi,']);
  const r2 = matchAll(len, 'Abcdefgx', { cfg: cfgWith({ tieBreakOrder: ['lengthDiff'], steps: { prefix: false } }) });
  assert.equal(r2.row!.answer, 'Abcdefgh');
  assert.match(r2.reason, /closer in length/);
});

test('tie-break: more common answer by default, rarer or none when configured', () => {
  const q = csv(['Common,abcdefg,', 'Rare,abcdefh,']);
  assert.equal(m(q, 'abcdefx'), 'fuzzy:fuzzy:abcdefg');
  assert.equal(m(q, 'abcdefx', { tieBreakFavors: 'rare' }), 'fuzzy:fuzzy:abcdefh');
  assert.equal(m(q, 'abcdefx', { tieBreakFavors: 'none' }), null);
  const same = csv(['Common,abcdefg,', 'Common,abcdefh,']);
  assert.equal(m(same, 'abcdefx'), null, 'same tier: still a real tie');
  assert.match(matchAll(same, 'abcdefx').reason, /tie between/);
});

test('tie-break: a whole name beats one word of a longer name', () => {
  const q = csv(['Rare,Shadow,', 'Common,Slim Shady,']);
  assert.equal(m(q, 'shado', LOOSE), 'fuzzy:fuzzy:Shadow');
});

test('tie-break order comes from config', () => {
  const q = csv(['Common,abcdefg,', 'Rare,abcdefh,']);
  assert.equal(m(q, 'abcdefx', { tieBreakOrder: ['distance'] }), null, 'no tier rule: tie');
});

test('disableFuzzyForTopTierLengths blocks loose hits on the top tier', () => {
  assert.equal(m(MUSIC, 'krampusnaht'), 'fuzzy:fuzzy:Krampusnacht');
  assert.equal(m(MUSIC, 'krampusnaht', { disableFuzzyForTopTierLengths: [5, 12] }), null);
  assert.equal(m(MUSIC, 'krampusnacht', { disableFuzzyForTopTierLengths: [5, 12] }), 'strictExact:exact:Krampusnacht', 'exact still works');
  const r = matchAll(MUSIC, 'krampusnaht', { cfg: cfgWith({ disableFuzzyForTopTierLengths: [5, 12] }), inspect: true });
  assert.ok(r.candidates.some((c) => c.blocked), 'the inspector shows what was blocked');
});

// --- result object and adapter ------------------------------------------------

test('result object carries everything the spec asks for', () => {
  const r = matchAll(MUSIC, 'Merle Hagard');
  assert.deepEqual(
    { matched: r.matched, answerId: r.answerId, canonical: r.canonical, input: r.input, normalizedInput: r.normalizedInput, step: r.step, distance: r.distance },
    { matched: true, answerId: 't:0', canonical: 'Merle Haggard', input: 'Merle Hagard', normalizedInput: 'merlehagard', step: 'fuzzy', distance: 1 },
  );
  assert.equal(matchAll(MUSIC, 'zzzzzzzz').matched, false);
});

test('findMatch keeps its old shape: { row, distance, kind } or null', () => {
  const r = findMatch(MUSIC, 'Merle Hagard')!;
  assert.deepEqual(Object.keys(r).sort(), ['distance', 'kind', 'row']);
  assert.equal(r.kind, 'fuzzy');
  assert.equal(findMatch(MUSIC, ''), null);
  assert.equal(findMatch(MUSIC, 'qqqqqqqq'), null);
});

test('generated aliases (from the sidecar file) match as alias, never exact', () => {
  const q = csv(['Common,Saint Nicholas,']);
  q.generatedAliases = { 'Saint Nicholas': ['St Nicholas'] };
  assert.equal(m(q, 'St Nicholas'), 'looseExact:alias:Saint Nicholas');
});

// --- fuzzy indexes -------------------------------------------------------------

// Plain unrestricted Damerau-Levenshtein, to check the fast one against.
function slowDL(a: string, b: string): number {
  const A = Array.from(a); const B = Array.from(b);
  const da = new Map<string, number>(); const INF = A.length + B.length;
  const d = Array.from({ length: A.length + 2 }, () => new Array(B.length + 2).fill(0));
  d[0][0] = INF;
  for (let i = 0; i <= A.length; i++) { d[i + 1][0] = INF; d[i + 1][1] = i; }
  for (let j = 0; j <= B.length; j++) { d[0][j + 1] = INF; d[1][j + 1] = j; }
  for (let i = 1; i <= A.length; i++) {
    let db = 0;
    for (let j = 1; j <= B.length; j++) {
      const i1 = da.get(B[j - 1]) ?? 0; const j1 = db;
      const cost = A[i - 1] === B[j - 1] ? 0 : 1;
      if (!cost) db = j;
      d[i + 1][j + 1] = Math.min(d[i][j] + cost, d[i + 1][j] + 1, d[i][j + 1] + 1, d[i1][j1] + (i - i1 - 1) + 1 + (j - j1 - 1));
    }
    da.set(A[i - 1], i);
  }
  return d[A.length + 1][B.length + 1];
}

function rng(seed: number): (n: number) => number {
  return (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

test('dlDistance matches a plain implementation, with and without limits', () => {
  const rand = rng(99);
  const alphabet = 'abcé日😀';
  const word = () => Array.from({ length: rand(10) }, () => Array.from(alphabet)[rand(6)]).join('');
  assert.equal(dlDistance('ca', 'abc'), 2, 'true DL, not OSA (which says 3)');
  for (let i = 0; i < 3000; i++) {
    const a = word(); const b = word();
    const full = slowDL(a, b);
    assert.equal(dlDistance(a, b), full, `${a} / ${b}`);
    for (const limit of [0, 1, 2, 3]) {
      const got = dlDistance(a, b, limit);
      if (full <= limit) assert.equal(got, full); else assert.ok(got > limit);
    }
  }
});

test('LengthIndex and BKTree find exactly what a brute-force scan finds', () => {
  const rand = rng(5);
  const C = 'bcdfgklmnprst'; const V = 'aeiou';
  const word = () => Array.from({ length: 2 + rand(4) }, () => C[rand(C.length)] + V[rand(5)]).join('');
  const words = [...new Set(Array.from({ length: 800 }, word))];
  const li = new LengthIndex(); const bk = new BKTree();
  for (const w of words) { li.add(w); bk.add(w); }
  for (let i = 0; i < 300; i++) {
    const g = word(); const r = 1 + rand(3);
    const want = words.filter((w) => slowDL(g, w) <= r).sort();
    assert.deepEqual(li.search(g, r).map((x) => x.word).sort(), want, `length ${g} r${r}`);
    assert.deepEqual(bk.search(g, r).map((x) => x.word).sort(), want, `bk ${g} r${r}`);
  }
});

test('10,000 answers: index builds and lookups stay fast (diagnostic)', (t) => {
  const rand = rng(7);
  const C = 'bcdfghjklmnprstvwz'; const V = 'aeiou';
  const word = () => Array.from({ length: 2 + rand(3) }, () => C[rand(C.length)] + V[rand(5)] + (rand(3) ? '' : C[rand(C.length)])).join('');
  const names = new Set<string>();
  while (names.size < 10000) names.add(rand(3) ? word() : `${word()} ${word()}`);
  const q = parseQuestionFile(`# prompt: p\ntier,answer\n${[...names].map((n) => `Common,${n}`).join('\n')}\n`, 'big.csv', { log: null });
  let start = performance.now();
  buildIndex(q);
  const build = performance.now() - start;
  const guesses = Array.from({ length: 300 }, word);
  start = performance.now();
  for (const g of guesses) matchAll(q, g);
  const per = (performance.now() - start) / guesses.length;
  t.diagnostic(`10k answers: build ${build.toFixed(0)} ms, ${per.toFixed(2)} ms per lookup`);
  assert.ok(per < 50, `lookups too slow: ${per.toFixed(1)} ms`);
});

// --- Double Metaphone ----------------------------------------------------------

test('doubleMetaphone gives the published codes', () => {
  const cases = {
    Smith: ['SM0', 'XMT'], Schmidt: ['XMT', 'SMT'], Thomas: ['TMS', 'TMS'], Knight: ['NT', 'NT'],
    Xavier: ['SF', 'SFR'], Michael: ['MKL', 'MXL'], Philip: ['FLP', 'FLP'], Caesar: ['SSR', 'SSR'],
    Wright: ['RT', 'RT'], Cough: ['KF', 'KF'], Jose: ['HS', 'HS'],
  };
  for (const [w, codes] of Object.entries(cases)) assert.deepEqual(doubleMetaphone(w), codes, w);
  assert.deepEqual(doubleMetaphone(''), ['', '']);
  assert.ok(soundsAlike('Christmas', 'Kristmas'));
  assert.ok(soundsAlike('Rudolph', 'Rudolf'));
  assert.ok(!soundsAlike('Dasher', 'Comet'));
});

// --- regression ------------------------------------------------------------------

// test/fixtures/regression-before.json was recorded by scripts/snapshot-matches.ts with
// the matcher as it was before the generosity overhaul: every answer, alias and three
// one-typo variants of each, for every list. Each guess that matched an answer then
// must still match the same answer now. (Lists or answers removed since are skipped.)
// Typo guesses only have to match 98% of the time: matching was made stricter on purpose
// in Dec 2026, so made-up words stop landing on answers.
test('regression: names and aliases still match the same answer, and so do 98% of typos', () => {
  const snap = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'regression-before.json'), 'utf8'));
  const dirs = { real: 'questions', valid: 'test/fixtures/valid', keywords: 'test/fixtures/keywords' };
  const qs: Record<string, Question> = {};
  for (const [set, rel] of Object.entries(dirs)) {
    for (const q of loadQuestions(path.join(ROOT, rel), { log: null }).questions) qs[`${set}/${q.id}`] = q;
  }
  // Typo guesses whose nearest answer changed because the lists grew (Dec 2026 expansion):
  // a newly added answer is now as close or closer. Not a matcher regression.
  const grownLists = new Set([
    'real/japanese-artists|yuuki ani', 'real/singapore-fines|illegal rotest',
    'real/singapore-fines|illegal rpotest', 'real/singapore-fines|not cleaning up fater your dog',
    'real/singapore-fines|picking lowers', 'real/singapore-fines|staling',
    'real/singlish-words|can aot', 'real/singlish-words|ah qong',
    // "Pang sai" was wrongly an alias of "Pang seh" (a different word) and is now its own answer;
    // "Ayari" was a wrong alias of Mio (UNICODE) and is gone.
    'real/singlish-words|Pang sai', 'real/singlish-words|pang ai', 'real/singlish-words|pang asi',
    'real/singlish-words|panq sai', 'real/kpop-japanese-members|Ayari',
    // The Cathay is its own mall, not Cineleisure; "Sea" means Sea Limited, not Garena.
    'real/singapore-malls|The Cathay', 'real/singapore-malls|the cahay', 'real/singapore-malls|the cahtay',
    'real/singapore-malls|the qathay', 'real/singapore-brands|Sea',
    'real/christmas-songs|christmas rapping', // Kurtis Blow's "Christmas Rappin'" is a real song
    // Aliases that named a different thing (QA, 23 Dec 2026): each now has its own answer or the right one.
    'real/fortnite-collab-characters|Mrs. Incredible', 'real/fortnite-collab-characters|Elastigirl',
    'real/fortnite-collab-characters|Helen Parr', 'real/singapore-hawker-dishes|Jiu Hu Eng Chye',
    'real/singapore-malls|Tekka Mall', 'real/singapore-malls|Bukit Timah Plaza', 'real/singlish-words|Jiao',
  ]);
  const changed: string[] = [];
  const typosChanged: string[] = [];
  let typos = 0;
  let checked = 0;
  for (const [id, rows] of Object.entries(snap)) {
    const q = qs[id];
    if (!q) continue;
    const answers = new Set(q.answers.map((a) => a.answer));
    for (const [guess, answer, kind] of rows as [string, string, string][]) {
      if (!answers.has(answer) || grownLists.has(`${id}|${guess}`)) continue;
      checked += 1;
      const now = findMatch(q, guess) as Found;
      const typo = kind !== 'exact' && kind !== 'alias';
      if (typo) typos += 1;
      if (now?.row?.answer !== answer) (typo ? typosChanged : changed).push(`${id}: "${guess}" was ${kind}:${answer}, now ${now ? `${now.kind}:${now.row?.answer}` : 'nothing'}`);
      // an answer typed exactly is still accepted outright
      if (kind === 'exact' && now?.kind !== 'exact') changed.push(`${id}: "${guess}" is no longer accepted outright`);
    }
  }
  assert.ok(checked > 1000, 'snapshot has data');
  assert.deepEqual(changed, []);
  assert.ok(typosChanged.length <= typos * 0.02, `${typosChanged.length} of ${typos} typos changed:\n${typosChanged.join('\n')}`);
});

// --- anti-gaming -------------------------------------------------------------------

test('made-up words get nothing on a real list, real misspellings still do', () => {
  const { questions } = loadQuestions(path.join(ROOT, 'questions'), { log: null });
  const qwer = questions.find((q) => q.id === 'qwer-songs');
  assert.ok(qwer);
  for (const t of ['bonos', 'wigo', 'yiyu', 'navem', 'forid', 'feyros']) assert.equal(m(qwer, t), null, t);
  for (const [t, want] of [['discorb', 'Discord'], ['overdive', 'Overdrive'], ['malgum', 'My Name Is Malguem'], ['picaresk', 'Picaresque'], ['whale', 'Blue Whale']]) {
    assert.equal(matchAll(qwer, t).canonical, want, t);
  }
  const mrt = questions.find((q) => q.id === 'singapore-mrt-stations');
  assert.ok(mrt);
  for (const [t, want] of [['orchid', 'Orchard'], ['yishoon', 'Yishun'], ['novina', 'Novena']]) assert.equal(matchAll(mrt, t).canonical, want, t);
  // Pronounceable 4-7 letter gibberish, as in scripts/gameability.ts, on every list.
  const rand = rng(1);
  const C = 'bcdfghjklmnprstvwyz'; const V = 'aeiou';
  const word = () => {
    const len = 4 + rand(4);
    let s = '';
    while (s.length < len) s += C[rand(C.length)] + V[rand(5)] + (rand(3) ? '' : C[rand(C.length)]);
    return s.slice(0, len);
  };
  const made = Array.from({ length: 200 }, word);
  let hits = 0;
  for (const q of questions) for (const w of made) if (matchAll(q, w).matched) hits += 1;
  const share = hits / (made.length * questions.length);
  assert.ok(share < 0.03, `${(100 * share).toFixed(1)}% of made-up words matched`);
});

// --- found in the QA pass ----------------------------------------------------------

test('QA: the singular step agrees with itself for -ie/-ies and -oe/-oes', () => {
  for (const [a, b] of [['cookie', 'cookies'], ['movie', 'movies'], ['potato', 'potatoes'], ['hero', 'heroes'], ['shoe', 'shoes']]) {
    assert.equal(singular(a), singular(b), `${a} / ${b}`);
  }
  const q = csv(['Common,Christmas Cookies,', 'Common,Mashed Potatoes,']);
  assert.equal(m(q, 'Christmas Cookie'), 'looseExact:exact:Christmas Cookies');
  assert.equal(m(q, 'mashed potato'), 'looseExact:exact:Mashed Potatoes');
});

test('QA: a guess of only articles matches nothing', () => {
  const q = csv(['Common,All I Want for Christmas Is My Two Front Teeth,', 'Common,The Thing,']);
  for (const t of ['the the', 'the a', 'an the']) assert.equal(m(q, t), null, t);
});

test('QA: inspecting never names a winner the game would not', () => {
  const q = csv(['Common,abcdefg,', 'Common,abcdefh,', 'Rare,abcdefx yz,']);
  const plain = matchAll(q, 'abcdefx');
  const all = matchAll(q, 'abcdefx', { inspect: true });
  assert.equal(plain.matched, false);
  assert.equal(all.matched, false, 'a tie stops later steps in inspect mode too');
});

test('QA: fuzzyIndex in the passed config is honoured', () => {
  const q = csv(['Common,Jingle Bells,']);
  const a = matchAll(q, 'jingel bels', { cfg: cfgWith({ fuzzyIndex: 'bktree' }) });
  const b = matchAll(q, 'jingel bels');
  assert.equal(a.canonical, 'Jingle Bells');
  assert.equal(b.canonical, 'Jingle Bells');
});

test('QA: no typo edits means no sound-alike edits either', () => {
  const q = csv(['Common,Fillip,']);
  assert.equal(m(q, 'Philip', { ...LOOSE, fuzzyMaxEdits: [[Infinity, 0]] }), null);
});

test('QA: generated aliases only count when typed exactly', () => {
  const q = csv(['Common,Warm Ocean Ruins,', 'Common,Wordle,']);
  q.generatedAliases = { 'Warm Ocean Ruins': ['WOR'] };
  assert.equal(m(q, 'WOR'), 'looseExact:alias:Warm Ocean Ruins');
  assert.equal(m(q, 'work', { steps: { token: false } }), null, 'no typo match on an initialism');
});
