// Answer normalization and typo-tolerant matching.
// findMatch is the entry point the game uses; the pipeline itself is in ./matcher.ts.

import { matchAll } from './matcher.ts';
import type { Answer, Question } from './questions.ts';

/** How a guess matched an answer (see findMatch). */
export type MatchKind = 'exact' | 'alias' | 'token' | 'fuzzy' | 'phonetic' | 'prefix' | 'keyword';

/** What findMatch returns (null: nothing close). */
export type MatchResult =
  | { row: Answer; distance: number; kind: MatchKind }
  | { rows: Answer[]; distance: number; kind: 'ambiguous' }
  | null;

/** What findKeywordMatch returns (null: nothing). */
export type KeywordMatchResult =
  | { row: Answer; distance: number; kind: 'keyword' | 'fuzzy' }
  | { rows: Answer[]; distance: number; kind: 'ambiguous' }
  | null;

/**
 * Turn any answer or guess into a comparison key:
 * accents removed, lowercase, leading "the" dropped, and only letters/digits kept.
 * "The Doorman" -> "doorman", "Dünste" -> "dunste", "Rule, Ratannia!" -> "ruleratannia"
 */
export function normalize(text: unknown, { keepThe = false }: { keepThe?: boolean } = {}): string {
  if (typeof text !== 'string') return '';
  let s = text.normalize('NFKD').replace(/\p{M}/gu, '');
  s = s.toLowerCase().replace(/ß/g, 'ss').trim();
  if (!keepThe) s = s.replace(/^the\s+/u, '');
  return s.replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * How many typos keyword matching may fix in a keyword, by its length:
 * 1-4 letters none, 5-7 one, 8-11 two, 12+ three. (Name matching uses
 * generosity.fuzzyMaxEdits in lib/generosity.ts instead, which allows two from 6 letters:
 * keywords are single words, so made-up words hit them more easily.)
 */
export function maxDistance(length: number): number {
  if (length >= 12) return 3;
  if (length >= 8) return 2;
  if (length >= 5) return 1;
  return 0;
}

/** Keyword matching never fixes more than this share of a keyword. (Name matching
 *  takes all its limits from lib/generosity.ts.) */
export const MAX_SHARE = 0.4;

// Reused work rows (the server is single-threaded and this function never yields).
// osaDistance is still used by keyword matching; the new pipeline uses true
// Damerau-Levenshtein (lib/fuzzy-index.ts), which is never larger than this.
let bufSize = 0;
let bufs: [Int32Array, Int32Array, Int32Array] | null = null;

/**
 * Damerau-Levenshtein distance (optimal string alignment): insertions,
 * deletions, substitutions and swaps of two neighbouring letters each cost 1.
 * Stops early and returns limit + 1 once the distance must exceed `limit`.
 */
export function osaDistance(a: string | readonly string[], b: string | readonly string[], limit: number = Infinity): number {
  // Accepts strings or ready-made arrays of characters (so callers can reuse them).
  const A = typeof a === 'string' ? Array.from(a) : a;
  const B = typeof b === 'string' ? Array.from(b) : b;
  const n = A.length;
  const m = B.length;
  if (Math.abs(n - m) > limit) return limit + 1;
  if (n === 0) return m;
  if (m === 0) return n;
  if (m + 1 > bufSize) {
    bufSize = Math.max(m + 1, bufSize * 2);
    bufs = [new Int32Array(bufSize), new Int32Array(bufSize), new Int32Array(bufSize)];
  }
  let [prev2, prev, cur] = bufs!;
  for (let j = 0; j <= m; j++) {
    prev[j] = j;
    prev2[j] = 0;
  }
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    let rowMin = i;
    const ai = A[i - 1];
    const aPrev = i > 1 ? A[i - 2] : undefined;
    for (let j = 1; j <= m; j++) {
      const cost = ai === B[j - 1] ? 0 : 1;
      let v = prev[j - 1] + cost;
      const del = prev[j] + 1;
      const ins = cur[j - 1] + 1;
      if (del < v) v = del;
      if (ins < v) v = ins;
      if (i > 1 && j > 1 && ai === B[j - 2] && aPrev === B[j - 1]) {
        const t = prev2[j - 2] + 1;
        if (t < v) v = t;
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > limit) return limit + 1;
    const tmp = prev2;
    prev2 = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[m];
}

/**
 * Find which answer row a guess refers to. Kept with its original signature and
 * return shape; the work is done by the pipeline in lib/matcher.ts, tuned by
 * lib/generosity.ts.
 *
 * Returns null when nothing is close, otherwise { row, distance, kind }:
 *   kind "exact":    the answer itself                     -> accept it
 *   kind "alias":    an alternate name (or the answer with
 *                    a/an, plural or "&" changed)          -> suggest the answer
 *   kind "token":    one distinctive word of the answer    -> suggest it
 *   kind "fuzzy":    a few typos away                      -> suggest it
 *   kind "phonetic": sounds like the answer                -> suggest it
 *   kind "prefix":   the start of a longer answer          -> suggest it
 * (keyword lists can also return "keyword", or { rows, kind: "ambiguous" }).
 * The server accepts only "exact"; every other kind becomes "Did you mean …?".
 * When candidates tie completely it returns null rather than guess.
 */
export function findMatch(question: Question, text: string): MatchResult {
  const r = matchAll(question, text);
  if (r.kind === 'ambiguous') return { rows: r.rows!, distance: 0, kind: 'ambiguous' };
  if (!r.matched) return null;
  return { row: r.row!, distance: r.distance!, kind: r.kind! };
}

/**
 * Split text into comparison words: accents removed, lowercase, letters/digits only.
 * "Durians on the MRT!" -> ["durians", "on", "the", "mrt"]
 */
export function words(text: unknown): string[] {
  if (typeof text !== 'string') return [];
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss')
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Does every word of `keyword` start one of the guess's words (in any order)?
 *  So "durian" matches "durians" and "flush" matches "flushing". */
function hasKeyword(guess: string[], keyword: string[]): boolean {
  return keyword.every((k) => guess.some((w) => wordHas(w, k)));
}
/** Keywords of 4+ letters match any word they start ("flush" -> "flushing"). Shorter ones
 *  ("ns", "dui", "pet") must be the whole word, or the word plus "s", so typos don't hit them. */
function wordHas(w: string, k: string): boolean {
  return k.length >= 4 ? w.startsWith(k) : w === k || w === k + 's';
}

/**
 * Keyword questions (a file with "# match: keywords"): answers are things you can word many
 * ways ("Chewing gum", "selling gum", "gum on the MRT"), so a guess counts when it contains
 * one of an answer's keywords. Returns:
 * A keyword is one or more words; every word must start a word of the guess, in any order.
 *   { row, kind: "keyword" }      one answer has the most specific keyword in the guess -> suggest it
 *   { rows, kind: "ambiguous" }   several answers tie -> ask to be more specific
 *   { row, kind: "fuzzy" }        a guess word is a typo of exactly one answer's keyword -> suggest
 *   null                          nothing (the normal typo/prefix check runs next)
 */
export function findKeywordMatch(question: Pick<Question, 'answers'>, text: string): KeywordMatchResult {
  // Two copies of a word are all a keyword can use, so drop further repeats: a pasted
  // "singing battle singing battle …" would otherwise cost a lot of typo checks for nothing.
  const seen = new Map<string, number>();
  const guess = words(text).filter((w) => {
    const n = (seen.get(w) ?? 0) + 1;
    seen.set(w, n);
    return n <= 2;
  });
  if (!guess.length) return null;
  const gchars = guess.map((w) => Array.from(w));

  // Typos for guess word i to contain keyword word k (Infinity if too many). Typo fixes need
  // 4+ letter keyword words and the same first letter ("feeding" is not "weed").
  const cost = (i: number, k: string, kchars: string[]): number => {
    if (wordHas(guess[i], k)) return 0;
    const w = gchars[i];
    if (kchars.length < 4 || w[0] !== kchars[0]) return Infinity;
    const limit = Math.min(maxDistance(kchars.length), Math.floor(kchars.length * MAX_SHARE));
    let bestD = Infinity;
    // keywords are word starts, so also compare the start of the guess word ("fushing" ~ "flush")
    for (const L of new Set([w.length, kchars.length - 1, kchars.length, kchars.length + 1])) {
      if (L < 1 || L > w.length) continue;
      const d = osaDistance(L === w.length ? w : w.slice(0, L), kchars, limit);
      if (d <= limit && d < bestD) bestD = d;
    }
    return bestD;
  };
  // The cost of keyword word k in each guess word, or null if it fits none. Many keywords share
  // words ("waving hand", "waving arm"), so each distinct word is only worked out once per guess.
  const costCache = new Map<string, number[] | null>();
  const costs = (k: string): number[] | null => {
    let row = costCache.get(k);
    if (row === undefined) {
      const kc = Array.from(k);
      row = guess.map((_, i) => cost(i, k, kc));
      if (row.every((c) => c === Infinity)) row = null;
      costCache.set(k, row);
    }
    return row;
  };
  // Fewest typos to find every word of a keyword, each in a DIFFERENT guess word.
  const keywordCost = (kw: string[]): number => {
    const table: number[][] = [];
    for (const k of kw) {
      const row = costs(k);
      if (!row) return Infinity; // this word is nowhere in the guess, so the keyword can't match
      table.push(row);
    }
    const used = new Array(guess.length).fill(false);
    const go = (j: number): number => {
      if (j === kw.length) return 0;
      let best = Infinity;
      for (let i = 0; i < guess.length; i++) {
        if (used[i] || table[j][i] === Infinity) continue;
        used[i] = true;
        best = Math.min(best, table[j][i] + go(j + 1));
        used[i] = false;
      }
      return best;
    };
    return go(0);
  };

  // Score every answer: its most specific keyword found exactly, and its best near miss.
  let exactTop = 0; let exactRows: Answer[] = [];
  let fuzzy: { size: number; typos: number; rows: Set<Answer> } | null = null; // { size, typos, rows: Set }
  for (const row of question.answers) {
    let exactSize = 0;
    for (const kw of row.keywords ?? []) {
      const typos = keywordCost(kw);
      if (typos === Infinity || typos > 2) continue;
      if (typos === 0) { if (kw.length > exactSize) exactSize = kw.length; continue; }
      const size = kw.length;
      if (!fuzzy || size > fuzzy.size || (size === fuzzy.size && typos < fuzzy.typos)) fuzzy = { size, typos, rows: new Set([row]) };
      else if (size === fuzzy.size && typos === fuzzy.typos) fuzzy.rows.add(row);
    }
    if (exactSize > exactTop) { exactTop = exactSize; exactRows = [row]; }
    else if (exactSize && exactSize === exactTop) exactRows.push(row);
  }

  // A near miss that's more specific than anything found exactly wins: "kiler litter" is
  // probably Killer litter (suggest it), not plain Littering.
  if (fuzzy && fuzzy.size > exactTop) {
    for (const r of exactRows) fuzzy.rows.delete(r);
    if (fuzzy.rows.size === 1) return { row: [...fuzzy.rows][0], distance: fuzzy.typos, kind: 'fuzzy' };
    if (!exactTop) return null;
  }
  // A keyword hit is only a guess at what the player meant, so it is suggested, never accepted outright.
  if (exactRows.length === 1) return { row: exactRows[0], distance: 0, kind: 'keyword' };
  if (exactRows.length > 1) return { rows: exactRows, distance: 0, kind: 'ambiguous' };
  return null;
}
