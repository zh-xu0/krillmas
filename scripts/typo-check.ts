// The slow half of `npm test`: types every answer and alias with one typo in every
// position, and records which answer each one lands on. Used by test/questions.test.ts.
//
// The work is cut into small chunks and shared out over the CPU cores with worker
// threads: this same file is both the main side (runTypoCheck) and the worker side
// (the part at the bottom). KRILLMAS_TEST_THREADS=2 uses fewer cores.

import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { loadQuestions } from '../lib/questions.ts';
import type { Answer, Question } from '../lib/questions.ts';
import { findMatch } from '../lib/match.ts';

export interface TypoResult {
  total: number;
  hits: number;
  /** name lists only: typos that landed on another answer */
  wrong: string[];
  /** keyword questions: a typo can fall back to a broader answer */
  keywordStats: Record<string, { total: number; wrongAccepted: number }>;
}

const CHUNK = 20; // names per chunk

/** Every name (answer or alias) to check, in file order. The same list in every thread. */
function namesOf(questions: Question[]): { q: Question; row: Answer; text: string }[] {
  return questions.flatMap((q) => q.answers.flatMap((row) => [row.answer, ...row.aliases].map((text) => ({ q, row, text }))));
}

/** Every one-typo version of a name: a dropped, swapped or wrong letter (never the first). */
function typosOf(text: string): Set<string> {
  const chars = Array.from(text.toLowerCase());
  const variants = new Set<string>();
  if (chars.filter((c) => /[\p{L}\p{N}]/u.test(c)).length < 6) return variants;
  for (let i = 1; i < chars.length; i++) {
    if (!/\p{L}/u.test(chars[i])) continue; // typos change letters; a changed number is a different answer
    variants.add([...chars.slice(0, i), ...chars.slice(i + 1)].join('')); // dropped letter
    if (i + 1 < chars.length && chars[i] !== chars[i + 1] && !/\p{N}/u.test(chars[i + 1])) {
      const s = chars.slice();
      [s[i], s[i + 1]] = [s[i + 1], s[i]];
      variants.add(s.join('')); // swapped neighbours
    }
    const s = chars.slice();
    s[i] = s[i] === 'q' ? 'w' : 'q';
    variants.add(s.join('')); // wrong letter
  }
  return variants;
}

function checkNames(names: ReturnType<typeof namesOf>): TypoResult {
  const out: TypoResult = { total: 0, hits: 0, wrong: [], keywordStats: {} };
  for (const { q, row, text } of names) {
    for (const v of typosOf(text)) {
      const m = findMatch(q, v);
      out.total += 1;
      if (!m || m.kind === 'ambiguous') continue; // "be more specific" is not a wrong answer
      if (q.keywordMode) {
        const st = (out.keywordStats[q.id] ??= { total: 0, wrongAccepted: 0 });
        st.total += 1;
        if (m.row !== row && m.kind === 'exact') st.wrongAccepted += 1;
        if (m.row === row) out.hits += 1;
        continue;
      }
      if (m.row === row) out.hits += 1;
      else out.wrong.push(`${q.id}: "${v}" (typo of "${text}") -> "${m.row.answer}"`);
    }
  }
  return out;
}

/** Check every list in `dir`, on every core. Rejects if any worker fails. */
export async function runTypoCheck(dir: string): Promise<TypoResult> {
  const count = Math.ceil(namesOf(loadQuestions(dir, { log: null }).questions).length / CHUNK);
  const threads = Math.max(1, Math.min(count, Number(process.env.KRILLMAS_TEST_THREADS) || os.availableParallelism()));
  const results: TypoResult[] = new Array(count);
  let next = 0;
  const workers: Worker[] = [];
  try {
    await Promise.all(Array.from({ length: threads }, () => new Promise<void>((resolve, reject) => {
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { typoCheckDir: dir } });
      workers.push(w);
      // Each worker asks for its next chunk when it's done with one, so slow lists don't leave cores idle.
      const give = () => { if (next < count) w.postMessage(next++); else { w.postMessage(null); resolve(); } };
      w.on('message', (m: { chunk: number; result: TypoResult } | 'ready') => {
        if (m !== 'ready') results[m.chunk] = m.result;
        give();
      });
      w.on('error', reject);
      w.on('exit', (code) => reject(new Error(`typo-check worker stopped early (exit code ${code})`))); // ignored once resolved
    })));
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
  }
  // Merge in file order, so the report is the same however the chunks were shared out.
  const all: TypoResult = { total: 0, hits: 0, wrong: [], keywordStats: {} };
  for (const r of results) {
    all.total += r.total;
    all.hits += r.hits;
    all.wrong.push(...r.wrong);
    for (const [id, st] of Object.entries(r.keywordStats)) {
      const sum = (all.keywordStats[id] ??= { total: 0, wrongAccepted: 0 });
      sum.total += st.total;
      sum.wrongAccepted += st.wrongAccepted;
    }
  }
  return all;
}

if (!isMainThread && workerData?.typoCheckDir) {
  const names = namesOf(loadQuestions(workerData.typoCheckDir, { log: null }).questions);
  parentPort!.on('message', (chunk: number | null) => {
    if (chunk === null) return parentPort!.close();
    parentPort!.postMessage({ chunk, result: checkNames(names.slice(chunk * CHUNK, (chunk + 1) * CHUNK)) });
  });
  parentPort!.postMessage('ready');
}
