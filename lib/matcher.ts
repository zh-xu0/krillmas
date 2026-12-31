// The answer-matching pipeline. Turns a guess into the answer it most likely means,
// as forgiving as `generosity` (lib/generosity.ts) allows.
//
//   matchAll(question, text, { cfg, inspect }) -> result object (see bottom of file)
//
// lib/match.ts wraps this in the old findMatch(question, text) -> { row, distance, kind }
// shape, so the server and client did not change.

import { normalize, findKeywordMatch } from './match.ts';
import type { MatchKind } from './match.ts';
import { generosity, editsFor } from './generosity.ts';
import type { Generosity, StepName } from './generosity.ts';
import { BKTree, LengthIndex, dlDistance, toCodes } from './fuzzy-index.ts';
import type { FuzzyIndex } from './fuzzy-index.ts';
import { doubleMetaphone } from './phonetic.ts';
import type { Answer, Question } from './questions.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Where a name came from: the answer itself, a CSV alias, or gen-aliases. */
export type Source = 'answer' | 'alias' | 'generated';
/** What a candidate matched: a whole name (by its source) or one word of one. */
export type Via = Source | 'word';

/** The loose form of a text (see looseNormalize). rawTokens is missing for non-strings. */
export interface LooseForm {
  tokens: string[];
  rawTokens?: string[];
  key: string;
  fullKey: string;
  rawKey: string;
}

export interface KeyEntry {
  key: string;
  len: number;
  digits: string;
  codes: string[];
  codes32: Int32Array;
  rows: Map<Answer, Source>;
  /** also searchable by typo/sound (false for generated-only keys) */
  fuzzy?: boolean;
}

export interface RawKeyEntry {
  key: string;
  len: number;
  rows: Map<Answer, Source>;
}

export interface TokenEntry {
  token: string;
  len: number;
  digits: string;
  codes: string[];
  codes32: Int32Array;
  rows: Set<Answer>;
}

export interface AnswerInfo {
  answerId: string;
  index: number;
  key: string;
}

/** The per-question lookups buildIndex() precomputes. */
export interface MatchIndex {
  keys: Map<string, KeyEntry>;
  rawKeys: Map<string, RawKeyEntry>;
  tokens: Map<string, TokenEntry>;
  info: Map<Answer, AnswerInfo>;
  keyTree: FuzzyIndex;
  tokenTree: FuzzyIndex;
  phoneticKeys: Map<string, Set<string>>;
  phoneticTokens: Map<string, Set<string>>;
  sortedRaw: string[];
}

/** One possible meaning of a guess, found by one pipeline step. */
export interface Candidate {
  row: Answer;
  step: StepName;
  distance: number;
  phonetic: boolean;
  lenDiff: number;
  via: Via;
  /** the key or word that matched */
  matched: string;
  asWritten?: boolean;
  sharedStart?: number;
  blocked?: boolean;
}

/** One form of the guess (normalized, as written, or with its article). */
export interface GuessForm {
  key: string;
  chars: string[];
  codes32: Int32Array;
  len: number;
  digits: string;
  codes: string[];
  asWritten: boolean;
  wholeOnly: boolean;
}

/** The guess as the steps see it: its loose form, its main form, and all forms. */
export interface Guess extends LooseForm, GuessForm {
  forms: GuessForm[];
  tokensAllowed: boolean;
}

/** What matchAll returns. */
export interface MatchAllResult {
  matched: boolean;
  answerId: string | null;
  canonical: string | null;
  input: string;
  normalizedInput: string;
  step: StepName | 'keyword' | null;
  distance: number | null;
  /** the old findMatch kind (| ambiguous for keyword lists) */
  kind: MatchKind | 'ambiguous' | null;
  row: Answer | null;
  /** the tied rows of an "ambiguous" keyword hit */
  rows?: Answer[];
  reason: string;
  candidates: Candidate[];
  /** a real tie: later steps never get a say */
  tied?: boolean;
}

export interface MatchAllOptions {
  cfg?: Generosity;
  /** run every step and keep every candidate (scripts/inspect-match.ts) */
  inspect?: boolean;
}

type GuardTarget = { digits: string; len: number; key?: string; token?: string };
type StepFn = (idx: MatchIndex, g: Guess, cfg: Generosity) => Candidate[];

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

const LEADING_ARTICLES = new Set(['the', 'a', 'an']);

/** Simple English singular for one word: "bells" -> "bell", "cherries" -> "cherry",
 *  "boxes" -> "box". Words under 4 letters, numbers and -ss/-us/-is endings stay.
 *  It only has to agree with itself, so endings that are ambiguous map to one form:
 *  "cookie"/"cookies" -> "cooky", "potato"/"potatoes" (and "shoe"/"shoes") -> "potato"/"sho". */
export function singular(word: string): string {
  if (word.length < 4 || /\d/.test(word)) return word;
  if (/[^aeiou]ies$/.test(word) && word.length > 4) return word.slice(0, -3) + 'y';
  if (/[^aeiou]ie$/.test(word)) return word.slice(0, -2) + 'y';
  if (/[^aeiou]oes$/.test(word) && word.length > 4) return word.slice(0, -2);
  if (/[^aeiou]oe$/.test(word)) return word.slice(0, -1);
  if (/(?:ss|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (/(?:ss|us|is)$/.test(word)) return word;
  if (word.endsWith('s')) return word.slice(0, -1);
  return word;
}

/**
 * The forgiving comparison form of an answer or guess:
 * accents removed, lowercase, "&" -> "and", punctuation dropped, a leading
 * "the"/"a"/"an" dropped, each word made singular.
 * Returns { tokens, key }, where key is the words joined without spaces
 * (spaces never matter, so "Bullet-Dance" and "bulletdance" agree).
 *   "The Bells & Whistles!" -> { tokens: ["bell", "and", "whistle"], key: "bellandwhistle",
 *                                fullKey: "thebellandwhistle", rawKey: "bellsandwhistles" }
 * fullKey keeps the article ("Teh Mimic" is one typo from "themimic"); rawKey skips
 * the singular step, for prefixes ("girls" starts "Girl's Day", "girl" is too short).
 */
export function looseNormalize(text: unknown): LooseForm {
  if (typeof text !== 'string') return { tokens: [], key: '', fullKey: '', rawKey: '' };
  let s = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss');
  s = s.replace(/&/g, ' and ').replace(/['’‘`]/gu, ''); // "Rockin'" -> "rockin", "it's" -> "its"
  const raw = s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const dropArticle = raw.length > 1 && LEADING_ARTICLES.has(raw[0]);
  const all = raw.map(singular);
  const tokens = dropArticle ? all.slice(1) : all;
  const rawTokens = dropArticle ? raw.slice(1) : raw;
  return { tokens, rawTokens, key: tokens.join(''), fullKey: all.join(''), rawKey: rawTokens.join('') };
}

const digitsOf = (s: string): string => s.replace(/\D/g, '');
const codesOf = (s: string): string[] => {
  const [p, a] = doubleMetaphone(s);
  return [...new Set([p, a].filter(Boolean))];
};

// ---------------------------------------------------------------------------
// Per-question index, built once (WeakMap keyed by the question object)
// ---------------------------------------------------------------------------

const indexes = new WeakMap<Question, Map<string, MatchIndex>>();

/**
 * Everything the pipeline needs, precomputed:
 *   keys:    loose key -> { key, len, digits, codes, rows: Map(row -> source) }
 *            source is "answer", "alias" or "generated"
 *   tokens:  word -> { token, len, digits, codes, rows: Set(row) }  (every word of every name)
 *   keyTree / tokenTree: fuzzy indexes over keys and words (lib/fuzzy-index.ts)
 *   phoneticKeys / phoneticTokens: Double Metaphone code -> Set of keys / words
 *   rawKeys / sortedRaw: unsingularized keys (sorted), for prefix lookups by binary search
 *   info:    row -> { answerId, index, key }
 * Generated aliases (scripts/gen-aliases.ts) only count when typed exactly (loose
 * exact): they are kept out of the fuzzy, phonetic, word and prefix lookups, so an
 * initialism like "WOR" never pulls "world" toward "Warm Ocean Ruins".
 * Built once per question and fuzzyIndex type; aliases attached to the question
 * after the first build are not seen.
 */
export function buildIndex(question: Question, cfg: Generosity = generosity): MatchIndex {
  const type = cfg.fuzzyIndex === 'bktree' ? 'bktree' : 'length';
  let perType = indexes.get(question);
  if (!perType) indexes.set(question, (perType = new Map()));
  if (perType.has(type)) return perType.get(type)!;

  const keys = new Map<string, KeyEntry>();
  const rawKeys = new Map<string, RawKeyEntry>(); // rawKey -> { key, len, rows: Map(row -> source) }
  const tokens = new Map<string, TokenEntry>();
  const info = new Map<Answer, AnswerInfo>();

  const rank: Record<Source, number> = { answer: 0, alias: 1, generated: 2 };
  const addKey = (key: string, row: Answer, source: Source): void => {
    let e = keys.get(key);
    if (!e) {
      e = { key, len: Array.from(key).length, digits: digitsOf(key), codes: codesOf(key), codes32: toCodes(key), rows: new Map() };
      keys.set(key, e);
    }
    // the strongest source wins: an answer's own name beats an alias of it
    if (!e.rows.has(row) || rank[source] < rank[e.rows.get(row)!]) e.rows.set(row, source);
    if (source !== 'generated') e.fuzzy = true; // also searchable by typo/sound
  };
  const addName = (text: unknown, row: Answer, source: Source): void => {
    const { tokens: singWords, rawTokens, key, fullKey, rawKey } = looseNormalize(text);
    const words = [...singWords, ...rawTokens!];
    if (!key) return;
    addKey(key, row, source);
    // "The Mimic" is also keyed "themimic", so typos in "The" still match
    if (fullKey !== key) addKey(fullKey, row, source);
    // and as written, without the singular step: "Happiest" must stay one typo from
    // "happies", even though "happies" itself becomes "happy"
    if (rawKey !== key) addKey(rawKey, row, source);
    if (source === 'generated') return; // exact only (see above)
    let r = rawKeys.get(rawKey);
    if (!r) rawKeys.set(rawKey, (r = { key: rawKey, len: Array.from(rawKey).length, rows: new Map() }));
    if (!r.rows.has(row) || rank[source] < rank[r.rows.get(row)!]) r.rows.set(row, source);
    for (const w of new Set(words)) {
      let t = tokens.get(w);
      if (!t) {
        t = { token: w, len: Array.from(w).length, digits: digitsOf(w), codes: codesOf(w), codes32: toCodes(w), rows: new Set() };
        tokens.set(w, t);
      }
      t.rows.add(row);
    }
  };

  const byAnswer = new Map<string, Answer>();
  question.answers.forEach((row, index) => {
    byAnswer.set(row.answer, row);
    info.set(row, { answerId: `${question.id}:${index}`, index, key: looseNormalize(row.answer).key });
    addName(row.answer, row, 'answer');
    for (const a of row.aliases ?? []) addName(a, row, 'alias');
  });
  // Extra aliases from scripts/gen-aliases.ts (questions/generated/<id>.aliases.json).
  for (const [answer, list] of Object.entries(question.generatedAliases ?? {})) {
    const row = byAnswer.get(answer);
    if (row && Array.isArray(list)) for (const a of list) addName(a, row, 'generated');
  }

  const Index = type === 'bktree' ? BKTree : LengthIndex;
  const keyTree: FuzzyIndex = new Index();
  const tokenTree: FuzzyIndex = new Index();
  const phoneticKeys = new Map<string, Set<string>>();
  const phoneticTokens = new Map<string, Set<string>>();
  const push = (map: Map<string, Set<string>>, code: string, value: string): void => {
    if (!map.has(code)) map.set(code, new Set());
    map.get(code)!.add(value);
  };
  for (const e of keys.values()) {
    if (!e.fuzzy) continue;
    keyTree.add(e.key);
    for (const c of e.codes) push(phoneticKeys, c, e.key);
  }
  for (const t of tokens.values()) {
    tokenTree.add(t.token);
    for (const c of t.codes) push(phoneticTokens, c, t.token);
  }
  const sortedRaw = [...rawKeys.keys()].sort();

  const index: MatchIndex = { keys, rawKeys, tokens, info, keyTree, tokenTree, phoneticKeys, phoneticTokens, sortedRaw };
  perType.set(type, index);
  return index;
}

// ---------------------------------------------------------------------------
// Pipeline steps. Each returns candidates: { row, step, distance, phonetic,
// lenDiff, via, matched } (via: "answer" | "alias" | "generated" | "word")
// ---------------------------------------------------------------------------

/** Is this word one the token steps may use? */
function significantToken(t: TokenEntry, cfg: Generosity): boolean {
  return t.len >= cfg.tokenMinLength
    && !cfg.stopwords.includes(t.token)
    && t.rows.size <= cfg.tokenMaxOwners;
}

/** The guards every typo-style match must pass (numbers, first letter, share). */
function passesGuards(g: GuessForm, target: GuardTarget, d: number, cfg: Generosity): boolean {
  if (cfg.digitsMustMatch && g.digits !== target.digits) return false;
  if (cfg.firstLetterGuard && d > 1 && Array.from((target.key ?? target.token)!)[0] !== g.chars[0]) return false;
  if (cfg.maxShare != null && d > Math.floor(target.len * cfg.maxShare)) return false;
  return true;
}

const shares = (a: string[], b: string[]): boolean => a.some((c) => b.includes(c));

function looseExactStep(idx: MatchIndex, g: Guess): Candidate[] {
  const e = idx.keys.get(g.key);
  if (!e) return [];
  return [...e.rows].map(([row, source]) => ({
    row, step: 'looseExact', distance: 0, phonetic: true, lenDiff: 0, via: source, matched: e.key,
  }));
}

function tokenStep(idx: MatchIndex, g: Guess, cfg: Generosity): Candidate[] {
  if (g.tokens.length !== 1 || !g.tokensAllowed) return [];
  const t = idx.tokens.get(g.key);
  if (!t || !significantToken(t, cfg)) return [];
  // a whole name a typo away is the likelier meaning: leave it to the fuzzy step
  if (cfg.tokenYieldsToNamesWithin > 0 && idx.keyTree.search(g.key, cfg.tokenYieldsToNamesWithin)
    .some(({ word, d }) => d > 0 && editsFor(g.len, cfg) >= d && passesGuards(g, idx.keys.get(word)!, d, cfg))) {
    return [];
  }
  return [...t.rows].map((row) => ({
    row, step: 'token', distance: 0, phonetic: true, lenDiff: 0, via: 'word', matched: t.token,
  }));
}

function fuzzyStep(idx: MatchIndex, g0: Guess, cfg: Generosity): Candidate[] {
  const out: Candidate[] = [];
  for (const f of g0.forms) {
    for (const c of fuzzyForm(idx, { ...g0, ...f }, cfg)) out.push({ ...c, asWritten: f.asWritten });
  }
  return out;
}

function fuzzyForm(idx: MatchIndex, g: Guess, cfg: Generosity): Candidate[] {
  const limit = editsFor(g.len, cfg);
  if (limit <= 0) return [];
  const out: Candidate[] = [];
  for (const { word, d } of idx.keyTree.search(g.key, limit)) {
    const e = idx.keys.get(word)!;
    if (d === 0 || !passesGuards(g, e, d, cfg)) continue;
    for (const [row, source] of e.rows) {
      out.push({ row, step: 'fuzzy', distance: d, phonetic: shares(g.codes, e.codes), lenDiff: Math.abs(g.len - e.len), via: source, matched: e.key });
    }
  }
  if (cfg.fuzzyTokens && g.tokensAllowed && !g.wholeOnly && g.tokens.length === 1) {
    for (const { word, d } of idx.tokenTree.search(g.key, limit)) {
      const t = idx.tokens.get(word)!;
      if (d === 0 || !significantToken(t, cfg) || !passesGuards(g, t, d, cfg)) continue;
      for (const row of t.rows) {
        out.push({ row, step: 'fuzzy', distance: d, phonetic: shares(g.codes, t.codes), lenDiff: Math.abs(g.len - t.len), via: 'word', matched: t.token });
      }
    }
  }
  return out;
}

function phoneticStep(idx: MatchIndex, g0: Guess, cfg: Generosity): Candidate[] {
  const out: Candidate[] = [];
  for (const f of g0.forms) {
    for (const c of phoneticForm(idx, { ...g0, ...f }, cfg)) out.push({ ...c, asWritten: f.asWritten });
  }
  return out;
}

function phoneticForm(idx: MatchIndex, g: Guess, cfg: Generosity): Candidate[] {
  if (g.len < cfg.phoneticMinLength || !g.codes.length) return [];
  // sound-alike widens the typo limit; where typos aren't allowed at all, neither is it
  const base = editsFor(g.len, cfg);
  if (base <= 0) return [];
  const limit = base + cfg.phoneticExtraEdits;
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const code of g.codes) {
    for (const key of idx.phoneticKeys.get(code) ?? []) {
      if (seen.has(key)) continue;
      seen.add(key);
      const e = idx.keys.get(key)!;
      const d = dlDistance(g.codes32, e.codes32, limit);
      if (d === 0 || d > limit || !passesGuards(g, e, d, cfg)) continue;
      for (const [row, source] of e.rows) {
        out.push({ row, step: 'phonetic', distance: d, phonetic: true, lenDiff: Math.abs(g.len - e.len), via: source, matched: key });
      }
    }
    if (!cfg.fuzzyTokens || !g.tokensAllowed || g.wholeOnly || g.tokens.length !== 1) continue;
    for (const token of idx.phoneticTokens.get(code) ?? []) {
      if (seen.has('w:' + token)) continue;
      seen.add('w:' + token);
      const t = idx.tokens.get(token)!;
      if (!significantToken(t, cfg)) continue;
      const d = dlDistance(g.codes32, t.codes32, limit);
      if (d === 0 || d > limit || !passesGuards(g, t, d, cfg)) continue;
      for (const row of t.rows) {
        out.push({ row, step: 'phonetic', distance: d, phonetic: true, lenDiff: Math.abs(g.len - t.len), via: 'word', matched: token });
      }
    }
  }
  return out;
}

function prefixStep(idx: MatchIndex, g: Guess, cfg: Generosity): Candidate[] {
  // compared without the singular step on both sides ("girls" starts "girlsday")
  const raw = g.rawKey;
  const rawLen = Array.from(raw).length;
  if (rawLen < cfg.prefixMinLength) return [];
  // binary search for the first key >= the guess, then walk while keys start with it
  const arr = idx.sortedRaw;
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < raw) lo = mid + 1; else hi = mid;
  }
  const hits: RawKeyEntry[] = [];
  for (let i = lo; i < arr.length && arr[i].startsWith(raw); i++) {
    const e = idx.rawKeys.get(arr[i])!;
    if (e.len > rawLen && rawLen >= e.len * cfg.prefixMinShare) hits.push(e);
  }
  const rows = new Set(hits.flatMap((e) => [...e.rows.keys()]));
  if (rows.size !== 1) return []; // must be the start of exactly one answer
  return hits.flatMap((e) => [...e.rows].map(([row, source]): Candidate => ({
    row, step: 'prefix', distance: e.len - rawLen, phonetic: false, lenDiff: e.len - rawLen, via: source, matched: e.key,
  })));
}

const STEPS: [Exclude<StepName, 'strictExact'>, StepFn][] = [
  ['looseExact', looseExactStep],
  ['token', tokenStep],
  ['fuzzy', fuzzyStep],
  ['phonetic', phoneticStep],
  ['prefix', prefixStep],
];

// ---------------------------------------------------------------------------
// Tie-breaking
// ---------------------------------------------------------------------------

const VIA_RANK: Record<Via, number> = { answer: 0, alias: 1, generated: 2, word: 3 };

/** Letters two strings share at the start. */
function sharedStart(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

// Each rule: [explanation for the inspector, score (lower is better)].
type Rule = [explanation: string, score: (c: Candidate, cfg?: Generosity) => number];
const RULES: Record<string, Rule> = {
  distance: ['fewer edits', (c) => c.distance],
  phonetic: ['sounds alike', (c) => (c.phonetic ? 0 : 1)],
  wholeName: ['matches a whole name, not one word', (c) => (c.via === 'word' ? 1 : 0)],
  asWritten: ['matches the guess as typed (not only its singular)', (c) => (c.asWritten === false ? 1 : 0)],
  lengthDiff: ['closer in length', (c) => c.lenDiff],
  sharedStart: ['more letters in common at the start', (c) => -c.sharedStart!],
  tier: ['', (c, cfg) => (cfg!.tieBreakFavors === 'rare' ? -c.row.points : c.row.points)],
};

/** The ordered rules for choosing between candidates; the first that differs decides. */
function rules(cfg: Generosity): Rule[] {
  return cfg.tieBreakOrder
    .filter((name) => RULES[name] && (name !== 'tier' || ['common', 'rare'].includes(cfg.tieBreakFavors)))
    .map((name): Rule => (name === 'tier'
      ? [cfg.tieBreakFavors === 'rare' ? 'rarer answer' : 'more common answer', (c) => RULES.tier[1](c, cfg)]
      : RULES[name]));
}

function compare(a: Candidate, b: Candidate, cfg: Generosity): number {
  for (const [, f] of rules(cfg)) {
    const d = f(a) - f(b);
    if (d) return d;
  }
  return VIA_RANK[a.via] - VIA_RANK[b.via];
}

/** Pick one row from one step's candidates, or explain why none could be picked. */
function pick(cands: Candidate[], cfg: Generosity, g: Guess): { winner: Candidate | null; reason: string } {
  for (const c of cands) c.sharedStart ??= Math.max(...g.forms.map((f) => sharedStart(f.key, c.matched)));
  // best candidate per row
  const best = new Map<Answer, Candidate>();
  for (const c of cands) {
    const cur = best.get(c.row);
    if (!cur || compare(c, cur, cfg) < 0) best.set(c.row, c);
  }
  const ranked = [...best.values()].sort((a, b) => compare(a, b, cfg));
  const [win, next] = ranked;
  if (!next) return { winner: win, reason: 'only candidate' };
  for (const [name, f] of rules(cfg)) {
    if (f(win) !== f(next)) return { winner: win, reason: `${name} than "${next.row.answer}"` };
  }
  return { winner: null, reason: `tie between "${win.row.answer}" and "${next.row.answer}"` };
}

// ---------------------------------------------------------------------------
// The pipeline
// ---------------------------------------------------------------------------

/**
 * Match a guess against a question.
 * Options: cfg (defaults to `generosity`), inspect (run every step and keep every
 * candidate, for scripts/inspect-match.ts).
 *
 * Returns {
 *   matched, answerId, canonical, input, normalizedInput, step, distance,
 *   kind,        the old findMatch kind: exact | alias | token | fuzzy | phonetic | prefix
 *                (| keyword | ambiguous for keyword lists)
 *   row, rows,   the matched answer row (rows: the tied rows of an "ambiguous" keyword hit)
 *   reason,      why the winner won (or why nothing did)
 *   candidates,  every candidate considered (all steps when inspecting)
 * }
 */
export function matchAll(question: Question, text: string, { cfg = generosity, inspect = false }: MatchAllOptions = {}): MatchAllResult {
  const loose = looseNormalize(text);
  const result: MatchAllResult = {
    matched: false, answerId: null, canonical: null,
    input: text, normalizedInput: loose.key,
    step: null, distance: null, kind: null, row: null, reason: 'no candidates', candidates: [],
  };
  const finish = (row: Answer, step: StepName | 'keyword', distance: number, kind: MatchKind, reason: string): MatchAllResult => {
    const idx = buildIndex(question, cfg);
    return Object.assign(result, {
      matched: true, row, step, distance, kind, reason,
      answerId: idx.info.get(row)?.answerId ?? null, canonical: row.answer,
    });
  };

  // Step 1-2a: the strict check the game always had ("The Doorman" == "doorman").
  if (cfg.steps.strictExact) {
    const strict = normalize(text);
    const row = strict && question.exact.get(strict);
    if (row) {
      const own = strict === normalize(row.answer) || strict === normalize(row.answer, { keepThe: true });
      result.candidates.push({ row, step: 'strictExact', distance: 0, phonetic: true, lenDiff: 0, via: own ? 'answer' : 'alias', matched: strict });
      finish(row, 'strictExact', 0, own ? 'exact' : 'alias', 'same letters');
      if (!inspect) return result;
    }
  }
  // Keyword lists (singapore-fines etc.) keep their own matching, unchanged.
  if (question.keywordMode && !result.matched) {
    const k = findKeywordMatch(question, text);
    if (k?.kind === 'ambiguous') {
      return Object.assign(result, { step: 'keyword', kind: 'ambiguous', rows: k.rows, distance: 0, reason: 'several answers share the keyword' });
    }
    if (k) return finish(k.row, 'keyword', k.distance, k.kind, 'keyword');
  }
  if (!loose.key) return result;

  const idx = buildIndex(question, cfg);
  // The guess is tried as normalized and as written (no singular step); the
  // closest form counts. g holds the main form, g.forms all of them.
  // Also with a leading article kept ("an cfe" is one typo from "ancafe"); that form
  // is only compared with whole names (wholeOnly), and only when something besides
  // articles was typed ("the the" is not a guess).
  const form = (key: string, asWritten: boolean, wholeOnly: boolean = false): GuessForm => {
    const c = Array.from(key);
    return { key, chars: c, codes32: toCodes(key), len: c.length, digits: digitsOf(key), codes: codesOf(key), asWritten, wholeOnly };
  };
  const forms = [form(loose.key, loose.key === loose.rawKey)];
  if (loose.rawKey !== loose.key) forms.push(form(loose.rawKey, true));
  const onlyArticles = loose.rawTokens!.every((t) => LEADING_ARTICLES.has(t));
  if (!onlyArticles && loose.fullKey !== loose.key && loose.fullKey !== loose.rawKey) forms.push(form(loose.fullKey, false, true));
  const g: Guess = {
    ...loose, ...forms[0], forms,
    tokensAllowed: !question.keywordMode || cfg.tokenOnKeywordLists,
  };

  // Exploit patch: some guess lengths may not land on the top tier by a loose match.
  const blocked = (c: Candidate): boolean => {
    const range = cfg.disableFuzzyForTopTierLengths;
    return !!range && c.step !== 'looseExact' && c.row.tier === cfg.topTier
      && g.len >= range[0] && g.len <= range[1];
  };

  for (const [name, step] of STEPS) {
    if (!cfg.steps[name]) continue;
    const all = step(idx, g, cfg);
    for (const c of all) if (blocked(c)) c.blocked = true;
    result.candidates.push(...all);
    if (result.matched || result.tied) continue; // inspecting: keep collecting, never re-pick
    const usable = all.filter((c) => !c.blocked);
    if (!usable.length) continue;
    const { winner, reason } = pick(usable, cfg, g);
    if (!winner) {
      result.reason = reason;
      result.tied = true; // later steps never get a say, as in the game
      if (inspect) continue;
      return result; // a real tie: suggest nothing rather than guess
    }
    let kind: MatchKind | typeof name = name;
    if (name === 'looseExact') {
      const single = new Set(usable.map((c) => c.row)).size === 1;
      kind = cfg.looseExactAccepts && single && winner.via === 'answer' ? 'exact' : 'alias';
    }
    finish(winner.row, name, winner.distance, kind as MatchKind, reason);
    if (!inspect) return result;
  }
  return result;
}
