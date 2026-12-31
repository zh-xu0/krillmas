// Finding every stored word within N edits of a guess, without a full
// Damerau-Levenshtein comparison against every word.
//
// Two interchangeable indexes with the same add()/search() interface
// (generosity.fuzzyIndex picks one; tests check both against brute force):
//   LengthIndex (default): words bucketed by length, each with letter counts. A search
//     only looks at buckets within N of the guess's length, skips words whose letter
//     counts already differ too much, and stops each comparison once it passes N.
//   BKTree: the classic metric tree. Measured slower here: for short names and a
//     radius of 2-3 edits it still visits about a third of the words, and each visit
//     needs an uncapped distance (10,000 names: ~2.3 ms vs ~0.7 ms per search).
// (A SymSpell deletion index was ruled out: at 3 edits it stores hundreds of
// deletions per name, which grows very large.)

// The BK-tree needs a true metric (triangle inequality). The game's old osaDistance
// ("optimal string alignment") is not one: "ca" -> "abc" is 3 under OSA but 2 under
// true Damerau-Levenshtein. So the tree uses full Damerau-Levenshtein, which is never
// larger than OSA: everything within N edits before is still within N edits now.

/** One search hit: a stored word and its distance from the guess. */
export interface FuzzyHit {
  word: string;
  d: number;
}

/** What BKTree and LengthIndex have in common. */
export interface FuzzyIndex {
  size: number;
  /** Words compared by the last search (for measuring). */
  visited: number;
  add(word: string): void;
  search(word: string, maxD: number): FuzzyHit[];
}

interface BKNode {
  word: string;
  chars: Int32Array;
  hist: Uint8Array;
  kids: Map<number, BKNode>;
  maxKid: number;
}

interface LengthEntry {
  word: string;
  chars: Int32Array;
  hist: Uint8Array;
}

// Reused work memory (the server is single-threaded and these never yield).
let matrix = new Int32Array(0);
const lastRowBmp = new Int32Array(0x10000); // code point -> stamp + last row of A it was in
let stamp = 0; // bumped per call so lastRowBmp never needs clearing

/** A string as an array of Unicode code points (what dlDistance compares). */
export function toCodes(s: string): Int32Array {
  const out: number[] = [];
  for (const ch of s) out.push(ch.codePointAt(0)!);
  return Int32Array.from(out);
}

/**
 * Unrestricted Damerau-Levenshtein distance (Lowrance-Wagner): insert, delete,
 * substitute and swapping two neighbouring letters all cost 1, even when other
 * edits touch the swapped letters. Takes strings or code-point arrays (toCodes).
 * With `limit`, stops as soon as the answer must exceed it and returns limit + 1
 * (safe: every row's smallest value is at least the previous row's smallest).
 */
export function dlDistance(a: string | Int32Array, b: string | Int32Array, limit: number = Infinity): number {
  const A = typeof a === 'string' ? toCodes(a) : a;
  const B = typeof b === 'string' ? toCodes(b) : b;
  const n = A.length;
  const m = B.length;
  if (Math.abs(n - m) > limit) return limit + 1;
  if (n === 0) return m;
  if (m === 0) return n;
  const INF = n + m;
  const W = m + 2;
  const size = (n + 2) * W;
  if (matrix.length < size) matrix = new Int32Array(Math.max(size, matrix.length * 2));
  const d = matrix;
  // d is (n+2) x (m+2), row-major; cell (i+1, j+1) holds the distance for A[0..i), B[0..j).
  d[0] = INF;
  for (let i = 0; i <= n; i++) { d[(i + 1) * W] = INF; d[(i + 1) * W + 1] = i; }
  for (let j = 0; j <= m; j++) { d[j + 1] = INF; d[W + j + 1] = j; }
  // Last row each character was seen in: BMP code points use a stamped array
  // (values below `base` are from older calls and read as 0); others a small Map.
  stamp += 1;
  if (stamp > 0x7fff) { lastRowBmp.fill(0); stamp = 1; }
  const base = stamp * 0x10000;
  let astral: Map<number, number> | null = null;
  for (let i = 1; i <= n; i++) {
    let lastCol = 0;
    let rowMin = INF;
    const ai = A[i - 1];
    const up = i * W;
    const here = (i + 1) * W;
    for (let j = 1; j <= m; j++) {
      const bj = B[j - 1];
      let i1: number;
      if (bj < 0x10000) { i1 = lastRowBmp[bj] - base; if (i1 < 0) i1 = 0; } else i1 = astral?.get(bj) ?? 0;
      const j1 = lastCol;
      let v = d[up + j]; // substitute / match
      if (ai === bj) lastCol = j; else v += 1;
      const ins = d[here + j] + 1;
      if (ins < v) v = ins;
      const del = d[up + j + 1] + 1;
      if (del < v) v = del;
      const tr = d[i1 * W + j1] + (i - i1 - 1) + 1 + (j - j1 - 1); // transpose
      if (tr < v) v = tr;
      d[here + j + 1] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > limit) return limit + 1;
    if (ai < 0x10000) lastRowBmp[ai] = base + i;
    else (astral ??= new Map()).set(ai, i);
  }
  const res = d[(n + 1) * W + m + 1];
  return res > limit ? limit + 1 : res;
}

// Letter counts (code points folded into 32 buckets) give a cheap lower bound on
// the distance: a swap changes no counts, an insert/delete changes one, a
// substitution two. So distance >= ceil(sum of |count differences| / 2).
const BUCKETS = 32;
function histogram(codes: Int32Array): Uint8Array {
  const h = new Uint8Array(BUCKETS);
  for (const c of codes) h[c & (BUCKETS - 1)] += 1;
  return h;
}
function lowerBound(h1: Uint8Array, h2: Uint8Array): number {
  let sum = 0;
  for (let k = 0; k < BUCKETS; k++) sum += Math.abs(h1[k] - h2[k]);
  return (sum + 1) >> 1;
}

export class BKTree implements FuzzyIndex {
  root: BKNode | null;
  size: number;
  declare visited: number; // set by search()

  constructor() {
    this.root = null;
    this.size = 0;
  }

  /** Add a word (a string). Duplicates are ignored. */
  add(word: string): void {
    const chars = toCodes(word);
    if (!this.root) {
      this.root = { word, chars, hist: histogram(chars), kids: new Map(), maxKid: 0 };
      this.size = 1;
      return;
    }
    let node = this.root;
    for (;;) {
      const d = dlDistance(chars, node.chars);
      if (d === 0) return;
      const next = node.kids.get(d);
      if (!next) {
        node.kids.set(d, { word, chars, hist: histogram(chars), kids: new Map(), maxKid: 0 });
        if (d > node.maxKid) node.maxKid = d;
        this.size += 1;
        return;
      }
      node = next;
    }
  }

  /** Every stored word within `maxD` edits of `word`, as [{ word, d }]. */
  search(word: string, maxD: number): FuzzyHit[] {
    const out: FuzzyHit[] = [];
    if (!this.root || maxD < 0) return out;
    const chars = toCodes(word);
    const hist = histogram(chars);
    const stack = [this.root];
    this.visited = 0;
    while (stack.length) {
      const node = stack.pop()!;
      this.visited += 1;
      // The exact distance decides which child bands to visit, but past
      // maxKid + maxD no band can be in range, so the computation may stop there,
      // and if the cheap lower bound is already past it, the node is skipped.
      const cap = node.maxKid + maxD;
      if (Math.abs(chars.length - node.chars.length) > cap || lowerBound(hist, node.hist) > cap) continue;
      const d = dlDistance(chars, node.chars, cap);
      if (d <= maxD) out.push({ word: node.word, d });
      if (d > node.maxKid + maxD) continue;
      for (const [k, kid] of node.kids) {
        if (k >= d - maxD && k <= d + maxD) stack.push(kid);
      }
    }
    return out;
  }
}

/** Words bucketed by length, scanned with cheap filters (see the top of this file). */
export class LengthIndex implements FuzzyIndex {
  buckets: LengthEntry[][];
  words: Set<string>;
  size: number;
  declare visited: number; // set by search()

  constructor() {
    this.buckets = []; // length -> [{ word, chars, hist }]
    this.words = new Set();
    this.size = 0;
  }

  add(word: string): void {
    if (this.words.has(word)) return;
    this.words.add(word);
    const chars = toCodes(word);
    (this.buckets[chars.length] ??= []).push({ word, chars, hist: histogram(chars) });
    this.size += 1;
  }

  search(word: string, maxD: number): FuzzyHit[] {
    const out: FuzzyHit[] = [];
    if (maxD < 0) return out;
    const chars = toCodes(word);
    const hist = histogram(chars);
    this.visited = 0;
    const lo = Math.max(0, chars.length - maxD);
    const hi = Math.min(this.buckets.length - 1, chars.length + maxD);
    for (let len = lo; len <= hi; len++) {
      for (const e of this.buckets[len] ?? []) {
        if (lowerBound(hist, e.hist) > maxD) continue;
        this.visited += 1;
        const d = dlDistance(chars, e.chars, maxD);
        if (d <= maxD) out.push({ word: e.word, d });
      }
    }
    return out;
  }
}
