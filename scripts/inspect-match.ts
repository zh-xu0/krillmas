// Dev-only match inspector: shows every candidate the matcher considered for a
// guess, which step found it, and why the winner beat the rest.
//
//   node scripts/inspect-match.ts <question-id> "<guess>" [more guesses...]
//   node scripts/inspect-match.ts christmas-songs "jingel bels" "silnt nite"

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadQuestions } from '../lib/questions.ts';
import { matchAll, looseNormalize } from '../lib/matcher.ts';
import { doubleMetaphone } from '../lib/phonetic.ts';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const [id, ...guesses] = process.argv.slice(2);
const dir = process.env.QUESTIONS_DIR ? path.resolve(process.env.QUESTIONS_DIR) : path.join(ROOT, 'questions');
const { questions } = loadQuestions(dir, { log: null });
const q = questions.find((x) => x.id === id);
if (!q || !guesses.length) {
  console.error('usage: node scripts/inspect-match.ts <question-id> "<guess>" [...]');
  console.error('question ids: ' + questions.map((x) => x.id).join(', '));
  process.exit(1);
}

for (const text of guesses) {
  const fast = matchAll(q, text); // what the game does (stops at the first step with a hit)
  const all = matchAll(q, text, { inspect: true }); // every step, every candidate
  const { key, tokens } = looseNormalize(text);
  console.log(`\n"${text}"  ->  normalized "${key}" [${tokens.join(' ')}]  phonetic ${doubleMetaphone(key).join('/')}`);
  if (fast.matched) {
    console.log(`  WINNER: "${fast.canonical}" (${fast.row!.tier})  step=${fast.step} kind=${fast.kind} distance=${fast.distance}`);
    console.log(`  why:    ${fast.reason}`);
  } else {
    console.log(`  no match (${fast.reason})`);
  }
  const rows = all.candidates
    .map((c) => ({
      step: c.step, answer: c.row.answer, tier: c.row.tier, dist: c.distance,
      phonetic: c.phonetic ? 'yes' : '', lenDiff: c.lenDiff, via: c.via, matched: c.matched,
      note: c.blocked ? 'BLOCKED (top-tier patch)' : '',
    }));
  if (rows.length) console.table(rows.slice(0, 40));
  if (rows.length > 40) console.log(`  … ${rows.length - 40} more`);
}
