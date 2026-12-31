import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadQuestions, parseCsv } from '../lib/questions.ts';
import type { Answer, Question } from '../lib/questions.ts';
import type { MatchKind } from '../lib/match.ts';
import { findMatch } from '../lib/match.ts';
import { runTypoCheck } from '../scripts/typo-check.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, 'fixtures');
const quiet = { log: null };

/** findMatch's result, read the way the tests read it: `row` is simply missing on an "ambiguous" hit. */
type Found = { row: Answer; rows?: Answer[]; distance: number; kind: MatchKind | 'ambiguous' } | null;

test('parseCsv handles quotes, escaped quotes, CRLF and multi-line fields', () => {
  const rows = parseCsv('a,"b,c","say ""hi"""\r\n1,"two\nlines",3\n\n');
  assert.deepEqual(rows.map((r) => r.cells), [
    ['a', 'b,c', 'say "hi"'],
    ['1', 'two\nlines', '3'],
  ]);
  assert.equal(rows[1].line, 2);
});

test('valid fixtures load with metadata, points and aliases', () => {
  const { questions, errors } = loadQuestions(path.join(FIX, 'valid'), quiet);
  assert.deepEqual(errors, []);
  assert.equal(questions.length, 3);
  const dl = questions.find((q) => q.id === 'deadlock')!;
  assert.equal(dl.prompt, 'Name a Deadlock ultimate');
  assert.equal(dl.topic, 'Deadlock');
  assert.equal(dl.color, '#e8a33d');
  assert.equal(dl.answers.length, 6);
  assert.equal(dl.answers.find((a) => a.answer === 'Combo')!.points, 100);
  assert.equal(dl.answers.find((a) => a.answer === 'Rule, Ratannia!')!.tier, 'Deep Cut');

  const mc = questions.find((q) => q.id === 'minecraft')!;
  assert.equal(mc.color, '#4fd8e8', 'bad color falls back to default');
  assert.equal(mc.prompt, 'Name a Minecraft status effect', 'BOM and CRLF handled');
  assert.equal(mc.answers.find((a) => a.answer === 'Breath of the Nautilus')!.tier, 'One in a Krillmas');
  assert.deepEqual(mc.answers.find((a) => a.answer === 'Instant Health')!.aliases, ['Healing']);

  const fr = questions.find((q) => q.id === 'frieren')!;
  assert.equal(fr.topic, 'frieren', 'topic defaults to file name');
  assert.equal(fr.answers.find((a) => a.answer === '#QWER')!.note, 'multi\nline note');
});

test('broken files are skipped and reported with file:line', () => {
  const { questions, errors } = loadQuestions(path.join(FIX, 'mixed'), quiet);
  assert.deepEqual(questions.map((q) => q.id).sort(), ['good', 'tie']);
  assert.equal(errors.length, 3);
  assert.ok(errors.some((e) => /^bad_tier\.csv:4: unknown tier "Legendary"/.test(e)), errors.join('\n'));
  assert.ok(errors.some((e) => /^dupe\.csv:4: .*duplicate of an answer on line 3/.test(e)), errors.join('\n'));
  assert.ok(errors.some((e) => /^no_prompt\.csv: missing "# prompt/.test(e)), errors.join('\n'));
});

test('missing folder reports an error instead of crashing', () => {
  const { questions, errors } = loadQuestions(path.join(FIX, 'nope'), quiet);
  assert.equal(questions.length, 0);
  assert.equal(errors.length, 1);
});

// Checks the real question lists in ../questions, if they exist yet.
const REAL = path.join(HERE, '..', 'questions');
const hasReal = fs.existsSync(REAL) && fs.readdirSync(REAL).some((f) => f.endsWith('.csv'));

test('real question files: all load', { skip: !hasReal && 'no questions/*.csv yet' }, () => {
  const { errors } = loadQuestions(REAL, quiet);
  assert.deepEqual(errors, []);
});

test('real question files: every answer and alias matches its own row', { skip: !hasReal && 'no questions/*.csv yet' }, () => {
  const { questions } = loadQuestions(REAL, quiet);
  const problems: string[] = [];
  for (const q of questions) {
    for (const row of q.answers) {
      for (const text of [row.answer, ...row.aliases]) {
        const m = findMatch(q, text) as Found;
        if (m?.row !== row) problems.push(`${q.id}: "${text}" -> ${m ? `"${m.row.answer}"` : 'no match'}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('real question files: every answer is an exact accept, every alias suggests its answer', { skip: !hasReal && 'no questions/*.csv yet' }, () => {
  const { questions } = loadQuestions(REAL, quiet);
  const problems: string[] = [];
  for (const q of questions) {
    for (const row of q.answers) {
      if (findMatch(q, row.answer)?.kind !== 'exact') problems.push(`${q.id}: "${row.answer}"`);
      for (const text of row.aliases) {
        const m = findMatch(q, text) as Found;
        if (m?.row !== row || !['exact', 'alias'].includes(m.kind)) problems.push(`${q.id}: alias "${text}"`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

// Since the generosity overhaul, a typo exactly as close to another answer gets
// settled by the tie-break rules (lib/generosity.ts tieBreakOrder) instead of
// suggesting nothing; "tampines est" is one edit from both East and West. So a few
// land on the other answer. They are listed as a diagnostic and capped at 0.1%.
test('real question files: one-typo variants suggest the right answer (almost) always', { skip: !hasReal && 'no questions/*.csv yet' }, async (t) => {
  // Hundreds of thousands of guesses, so they are shared out over the CPU cores.
  const { total, hits, wrong, keywordStats } = await runTypoCheck(REAL);
  t.diagnostic(`one-typo variants: ${hits}/${total} suggest the right answer (${((100 * hits) / total).toFixed(1)}%), ${wrong.length} wrong`);
  for (const w of wrong) t.diagnostic(`tie settled elsewhere: ${w}`);
  assert.ok(wrong.length <= total * 0.001, `${wrong.length} wrong of ${total}:\n${wrong.join('\n')}`);
  for (const [id, st] of Object.entries(keywordStats)) {
    t.diagnostic(`${id}: ${st.wrongAccepted}/${st.total} typos accepted as another answer`);
    assert.ok(st.wrongAccepted / st.total < 0.01, `${id}: too many typos land on another answer`);
  }
});

test('real question files: "Did you mean" on real misspellings', { skip: !hasReal && 'no questions/*.csv yet' }, () => {
  const { questions } = loadQuestions(REAL, quiet);
  const by: Record<string, Question> = Object.fromEntries(questions.map((q) => [q.id, q]));
  const res = (id: string, text: string): string | null => {
    if (!by[id]) return 'missing';
    const m = findMatch(by[id], text) as Found;
    return m ? `${m.kind}:${m.row.answer}` : null;
  };
  const cases: [string, string, string | null][] = [
    ['kpop-girl-groups', 'QSWER', 'fuzzy:QWER'],
    ['deadlock-ultimates', 'Sesimic Impact', 'fuzzy:Seismic Impact'],
    ['frieren-mage-exam', 'Dunset', 'fuzzy:Dünste'],
    ['deadlock-ultimates', 'Paradoxicl Swpa', 'fuzzy:Paradoxical Swap'],
    ['deadlock-ultimates', 'Paradoxical', 'token:Paradoxical Swap'], // a distinctive word of it
    ['deadlock-ultimates', 'Paradoxi', 'prefix:Paradoxical Swap'],
    ['minecraft-effects', 'Breath of Nautilus', 'fuzzy:Breath of the Nautilus'],
    ['ichiko-aoba-songs', 'Seabed', 'prefix:Seabed Eden'],
    ['minecraft-effects', 'Rad Omen', 'fuzzy:Raid Omen'], // one edit from both; Raid Omen sounds alike
    ['qwer-songs', 'Huinsuyeom Gorae', 'alias:Blue Whale'],
    ['kpop-girl-groups', 'NJZ', 'alias:NewJeans'],
    ['kpop-girl-groups', 'IV', null],
    ['minecraft-effects', 'Fire', 'token:Fire Resistance'], // token step ("merle" -> "Merle Haggard")
    ['kpop-girl-groups', 'Girls', null], // starts several groups, and 2 typos from "gidle" is too far
  ];
  for (const [id, text, want] of cases) assert.equal(res(id, text), want, `${id}: ${text}`);
});
