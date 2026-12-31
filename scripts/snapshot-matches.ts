// Dev-only: records what findMatch returns today, so a regression test can prove
// that every guess that matched before still matches the same answer later.
//
//   node scripts/snapshot-matches.ts           (refuses to overwrite an existing snapshot)
//   node scripts/snapshot-matches.ts --force   (re-record: only do this on purpose!)
//
// Corpus per question: every answer and alias, plus three one-typo variants of each
// (a dropped letter, two swapped neighbours, a wrong letter), picked at fixed spots.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findMatch } from '../lib/match.ts';
import { loadQuestions } from '../lib/questions.ts';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test', 'fixtures', 'regression-before.json');
const DIRS = { real: 'questions', valid: 'test/fixtures/valid', keywords: 'test/fixtures/keywords' };

/** The corpus of guesses for one answer/alias text (shared with the regression test). */
export function corpusFor(text: string): string[] {
  const out = [text];
  const chars = Array.from(text.toLowerCase());
  const letters = chars.map((c, i) => (/\p{L}/u.test(c) ? i : -1)).filter((i) => i > 0);
  if (letters.length < 5) return out; // short answers: typos are too ambiguous to pin down
  const mid = letters[Math.floor(letters.length / 2)];
  const third = letters[Math.floor(letters.length / 3)];
  out.push([...chars.slice(0, mid), ...chars.slice(mid + 1)].join(''));
  if (mid + 1 < chars.length && /\p{L}/u.test(chars[mid + 1]) && chars[mid] !== chars[mid + 1]) {
    const s = chars.slice();
    [s[mid], s[mid + 1]] = [s[mid + 1], s[mid]];
    out.push(s.join(''));
  }
  const s = chars.slice();
  s[third] = s[third] === 'q' ? 'w' : 'q';
  out.push(s.join(''));
  return out;
}

function snapshot(): Record<string, [string, string, string][]> {
  const result: Record<string, [string, string, string][]> = {};
  for (const [set, rel] of Object.entries(DIRS)) {
    const { questions } = loadQuestions(path.join(ROOT, rel), { log: null });
    for (const q of questions) {
      const rows: [string, string, string][] = [];
      for (const row of q.answers) {
        for (const text of [row.answer, ...row.aliases]) {
          for (const guess of corpusFor(text)) {
            const m = findMatch(q, guess);
            if (m && 'row' in m && m.row) rows.push([guess, m.row.answer, m.kind]);
          }
        }
      }
      result[`${set}/${q.id}`] = rows;
    }
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (fs.existsSync(OUT) && !process.argv.includes('--force')) {
    console.error(`${path.relative(ROOT, OUT)} already exists; pass --force to re-record it.`);
    process.exit(1);
  }
  const snap = snapshot();
  fs.writeFileSync(OUT, JSON.stringify(snap) + '\n');
  const n = Object.values(snap).reduce((a, r) => a + r.length, 0);
  console.log(`recorded ${n} matching guesses across ${Object.keys(snap).length} questions -> ${path.relative(ROOT, OUT)}`);
}
