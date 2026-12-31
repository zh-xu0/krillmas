// Dev-only "gameability" check: how often does a made-up word land on an answer?
// Throws random pronounceable 4-7 letter strings ("bonos", "telupa") at a list and
// reports the share that matched, which step caught them, and the tiers they hit.
//
//   node scripts/gameability.ts <question-id|all> [--n 1000] [--seed 1]
//   node scripts/gameability.ts christmas-songs
//   node scripts/gameability.ts all --n 500
//
// High match % or lots of hits in the top tiers = easy to farm points with nonsense.
// Tune lib/generosity.ts and run again.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadQuestions, TIERS } from '../lib/questions.ts';
import { matchAll } from '../lib/matcher.ts';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name: string, dflt: number): number => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : dflt;
};
const target = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const N = opt('n', 1000);
const SEED = opt('seed', 1);

/** Small seeded PRNG (mulberry32), so runs are repeatable. */
function rng(seed: number): (n: number) => number {
  return (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

/** A pronounceable made-up word of 4-7 letters, from consonant-vowel(-consonant) syllables. */
export function makeWord(rand: (n: number) => number): string {
  const C = 'bcdfghjklmnprstvwyz';
  const V = 'aeiou';
  const len = 4 + rand(4);
  let s = '';
  while (s.length < len) {
    s += C[rand(C.length)] + V[rand(V.length)];
    if (rand(3) === 0) s += C[rand(C.length)];
  }
  return s.slice(0, len);
}

const dir = process.env.QUESTIONS_DIR ? path.resolve(process.env.QUESTIONS_DIR) : path.join(ROOT, 'questions');
const { questions } = loadQuestions(dir, { log: null });
const list = target === 'all' ? questions : questions.filter((q) => q.id === target);
if (!list.length) {
  console.error('usage: node scripts/gameability.ts <question-id|all> [--n 1000] [--seed 1]');
  console.error('question ids: ' + questions.map((q) => q.id).join(', '));
  process.exit(1);
}

const pct = (a: number, b: number): string => `${((100 * a) / (b || 1)).toFixed(1)}%`;
interface Row {
  id: string;
  answers: number;
  hits: number;
  steps: Record<string, number>;
  tiers: Record<string, number>;
  points: number;
  examples: string[];
}
const rows: Row[] = [];
for (const q of list) {
  const rand = rng(SEED);
  const steps: Record<string, number> = {};
  const tiers: Record<string, number> = Object.fromEntries(TIERS.map((t) => [t.name, 0]));
  let hits = 0;
  let points = 0;
  const examples: string[] = [];
  for (let i = 0; i < N; i++) {
    const w = makeWord(rand);
    const r = matchAll(q, w);
    if (!r.matched) continue;
    hits += 1;
    points += r.row!.points;
    steps[r.step!] = (steps[r.step!] ?? 0) + 1;
    tiers[r.row!.tier] += 1;
    if (examples.length < 6) examples.push(`${w} -> ${r.canonical}`);
  }
  rows.push({ id: q.id, answers: q.answers.length, hits, steps, tiers, points, examples });
}

if (list.length === 1) {
  const r = rows[0];
  console.log(`${r.id} (${r.answers} answers), ${N} made-up words, seed ${SEED}`);
  console.log(`matched: ${r.hits} (${pct(r.hits, N)}), average ${(r.points / (r.hits || 1)).toFixed(0)} points per hit`);
  console.log('by step:', Object.entries(r.steps).map(([k, v]) => `${k} ${v}`).join(', ') || '-');
  console.log('tiers hit:');
  for (const [t, v] of Object.entries(r.tiers)) console.log(`  ${t.padEnd(18)} ${String(v).padStart(5)}  ${pct(v, r.hits)}`);
  console.log('examples:', r.examples.join(', ') || '-');
} else {
  console.table(rows.map((r) => ({
    list: r.id, answers: r.answers, matched: pct(r.hits, N),
    ...Object.fromEntries(TIERS.map((t) => [t.name, r.tiers[t.name]])),
  })));
  const hits = rows.reduce((a, r) => a + r.hits, 0);
  console.log(`overall: ${pct(hits, N * rows.length)} of ${N * rows.length} made-up words matched`);
}
