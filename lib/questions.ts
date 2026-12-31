// Loads the question lists from questions/*.csv.
//
// File format:
//   # prompt: Name a Deadlock ultimate
//   # topic: Deadlock
//   # color: #e8a33d   (optional; leave it out to use the game accent)
//   tier,answer,also_accept,note
//   Common,Bullet Dance,,Haze
//
// A file with a mistake is skipped as a whole (and the mistake is logged),
// so one broken list never takes the whole game down.

import fs from 'node:fs';
import path from 'node:path';
import { normalize, words } from './match.ts';
import { buildIndex } from './matcher.ts';

/** The five tiers, from most to least common. */
export type TierName = 'Common' | 'Schooler' | 'Rare' | 'Deep Cut' | 'One in a Krillmas';

export interface Tier {
  name: TierName;
  points: number;
}

/** One answer row of a question list. */
export interface Answer {
  answer: string;
  tier: TierName;
  points: number;
  note: string;
  funFact: string;
  aliases: string[];
  /** Keyword lists only: each keyword as its words ("gum on the MRT" -> ["gum", "on", "the", "mrt"]). */
  keywords?: string[][];
}

/** A normalized key (answer, alias or "the" form) and the row it belongs to. */
export interface QuestionKey {
  key: string;
  row: Answer;
}

/** One question list, as parsed from questions/<id>.csv. */
export interface Question {
  id: string;
  prompt: string;
  topic: string;
  color: string;
  answers: Answer[];
  keys: QuestionKey[];
  /** normalize()d answer/alias -> its row */
  exact: Map<string, Answer>;
  keywordMode: boolean;
  /** questions/generated/<id>.aliases.json: answer -> extra aliases */
  generatedAliases?: Record<string, string[]>;
}

/** Where load/parse messages go (console by default; null for silence). */
export interface Logger {
  log?(...args: unknown[]): void;
  warn?(...args: unknown[]): void;
  error?(...args: unknown[]): void;
}

/** A CSV row and the 1-based line it starts on. */
export interface CsvRow {
  cells: string[];
  line: number;
}

export const TIERS: Tier[] = [
  { name: 'Common', points: 10 },
  { name: 'Schooler', points: 30 },
  { name: 'Rare', points: 60 },
  { name: 'Deep Cut', points: 85 },
  { name: 'One in a Krillmas', points: 100 },
];

const TIER_ALIASES = new Map<string, TierName>([
  ['common', 'Common'],
  ['plankton', 'Common'],
  ['schooler', 'Schooler'],
  ['rare', 'Rare'],
  ['deep cut', 'Deep Cut'],
  ['deepcut', 'Deep Cut'],
  ['one in a krillmas', 'One in a Krillmas'],
  ['one in a krillion', 'One in a Krillmas'],
]);

const DEFAULT_COLOR = '#4fd8e8'; // same as --accent in public/styles.css; used when a list sets no # color

export function tierInfo(name: string): Tier | undefined {
  return TIERS.find((t) => t.name === name);
}

function canonicalTier(raw: unknown): TierName | null {
  const k = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return TIER_ALIASES.get(k) ?? null;
}

class QuestionFileError extends Error {
  file: string;
  line: number | null;

  constructor(file: string, line: number | null, message: string) {
    super(`${file}${line ? `:${line}` : ''}: ${message}`);
    this.file = file;
    this.line = line;
  }
}

/**
 * Minimal RFC 4180 CSV parser. Returns rows as { cells, line } where line is
 * the 1-based line number (offset by `firstLine`) the row starts on.
 */
export function parseCsv(text: string, firstLine: number = 1): CsvRow[] {
  const rows: CsvRow[] = [];
  let cells: string[] = [];
  let field = '';
  let inQuotes = false;
  let line = firstLine;
  let rowStart = firstLine;
  let fieldStarted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (c === '\n') line++;
        field += c;
      }
      continue;
    }
    if (c === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
    } else if (c === ',') {
      cells.push(field);
      field = '';
      fieldStarted = false;
    } else if (c === '\r') {
      // ignore; handled by \n
    } else if (c === '\n') {
      cells.push(field);
      rows.push({ cells, line: rowStart });
      cells = [];
      field = '';
      fieldStarted = false;
      line++;
      rowStart = line;
    } else {
      field += c;
      fieldStarted = true;
    }
  }
  if (inQuotes) throw new Error(`unclosed quote starting on line ${rowStart}`);
  if (field !== '' || cells.length > 0) {
    cells.push(field);
    rows.push({ cells, line: rowStart });
  }
  // drop completely blank rows
  return rows.filter((r) => r.cells.some((c) => c.trim() !== ''));
}

/** Parse one question file's text. Throws QuestionFileError on any problem. */
export function parseQuestionFile(text: string, file: string, { log = console }: { log?: Logger | null } = {}): Question {
  text = text.replace(/^﻿/, '');
  const lines = text.split('\n');
  const meta: Record<string, string> = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, '');
    const t = raw.trim();
    if (t === '') continue;
    if (t.startsWith('#')) {
      const m = t.match(/^#\s*([A-Za-z_]+)\s*:\s*(.*)$/);
      if (m) meta[m[1].toLowerCase()] = m[2].trim();
      continue;
    }
    break;
  }
  const headerLine = i + 1;
  let rows: CsvRow[];
  try {
    rows = parseCsv(lines.slice(i).join('\n'), headerLine);
  } catch (err) {
    throw new QuestionFileError(file, null, (err as Error).message);
  }
  if (!meta.prompt) throw new QuestionFileError(file, null, 'missing "# prompt: ..." line');
  if (rows.length === 0) throw new QuestionFileError(file, headerLine, 'missing header row');

  const header = rows[0].cells.map((h) => h.replace(/^﻿/, '').trim().toLowerCase());
  const col = (name: string): number => header.indexOf(name);
  const iTier = col('tier');
  const iAnswer = col('answer');
  const iAlso = col('also_accept');
  const iNote = col('note');
  const iFun = col('fun_fact');
  // "# match: keywords": a guess counts when it contains one of the answer's keywords
  const keywordMode = (meta.match || '').toLowerCase() === 'keywords';
  const iKeywords = col('keywords');
  if (keywordMode && iKeywords < 0) throw new QuestionFileError(file, headerLine, '"# match: keywords" needs a "keywords" column');
  const keywordOwner = new Map<string, string>(); // keyword text -> answer, to warn about shared keywords
  if (iTier < 0 || iAnswer < 0) {
    throw new QuestionFileError(file, rows[0].line, 'header must include "tier" and "answer" columns');
  }

  const answers: Answer[] = [];
  const keys: QuestionKey[] = [];
  const exact = new Map<string, Answer>();
  const seen = new Map<string, number>(); // key -> line it was first used on

  const addKey = (key: string, row: Answer, line: number, label: string): void => {
    if (!key) throw new QuestionFileError(file, line, `"${label}" has no letters or numbers`);
    if (seen.has(key)) {
      throw new QuestionFileError(
        file,
        line,
        `"${label}" is a duplicate of an answer on line ${seen.get(key)}`,
      );
    }
    seen.set(key, line);
    exact.set(key, row);
    keys.push({ key, row });
  };

  for (const { cells, line } of rows.slice(1)) {
    const get = (idx: number): string => (idx >= 0 && idx < cells.length ? cells[idx].trim() : '');
    const tier = canonicalTier(get(iTier));
    if (!tier) throw new QuestionFileError(file, line, `unknown tier "${get(iTier)}"`);
    const answer = get(iAnswer);
    if (!answer) throw new QuestionFileError(file, line, 'empty answer');
    const aliases = get(iAlso)
      .split('|')
      .map((a) => a.trim())
      .filter(Boolean);
    const row: Answer = {
      answer,
      tier,
      points: tierInfo(tier)!.points,
      note: get(iNote),
      funFact: get(iFun),
      aliases,
    };
    if (keywordMode) {
      row.keywords = get(iKeywords).split('|').map((k) => words(k)).filter((w) => w.length);
      if (!row.keywords.length) log?.warn?.(`[questions] ${path.basename(file)}:${line}: "${answer}" has no keywords`);
      for (const kw of row.keywords) {
        const k = kw.join(' ');
        if (keywordOwner.has(k) && keywordOwner.get(k) !== answer) {
          log?.warn?.(`[questions] ${path.basename(file)}:${line}: keyword "${k}" is also used by "${keywordOwner.get(k)}"`);
        }
        keywordOwner.set(k, answer);
      }
    }
    if (tier === TIERS[TIERS.length - 1].name && !row.funFact) {
      log?.warn?.(`[questions] ${path.basename(file)}:${line}: the "${tier}" answer "${answer}" has no fun_fact`);
    }
    answers.push(row);
    addKey(normalize(answer), row, line, answer);
    const ownKeys = new Set([normalize(answer)]);
    for (const alias of aliases) {
      const k = normalize(alias);
      if (ownKeys.has(k)) continue; // alias that only differs in punctuation/accents
      ownKeys.add(k);
      addKey(k, row, line, alias);
    }
    // "The Mimic" is keyed as "mimic"; also key "themimic" so "TheMimic" or
    // "Teh Mimic" still match. Skipped quietly if it would clash.
    for (const text of [answer, ...aliases]) {
      const k = normalize(text, { keepThe: true });
      if (ownKeys.has(k) || seen.has(k)) continue;
      ownKeys.add(k);
      seen.set(k, line);
      exact.set(k, row);
      keys.push({ key: k, row });
    }
  }
  if (answers.length === 0) throw new QuestionFileError(file, headerLine, 'no answers');

  const id = path.basename(file).replace(/\.csv$/i, '');
  const color: string = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(meta.color ?? '') ? meta.color : DEFAULT_COLOR;
  return {
    id,
    prompt: meta.prompt,
    topic: meta.topic || id,
    color,
    answers,
    keys,
    exact,
    keywordMode,
  };
}

/**
 * Load every *.csv in `dir`. Broken files are skipped and reported in `errors`.
 * Returns { questions, errors }.
 */
export function loadQuestions(dir: string, { log = console }: { log?: Logger | null } = {}): { questions: Question[]; errors: string[] } {
  const questions: Question[] = [];
  const errors: string[] = [];
  let files: string[] = [];
  try {
    files = fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.csv'))
      .sort();
  } catch (err) {
    errors.push(`${dir}: ${(err as Error).message}`);
    log?.error?.(`[questions] cannot read ${dir}: ${(err as Error).message}`);
    return { questions, errors };
  }
  for (const f of files) {
    const full = path.join(dir, f);
    try {
      const q = parseQuestionFile(fs.readFileSync(full, 'utf8'), f, { log });
      // Extra aliases made by scripts/gen-aliases.ts, kept apart from the CSV.
      const extra = path.join(dir, 'generated', `${q.id}.aliases.json`);
      if (fs.existsSync(extra)) {
        try {
          q.generatedAliases = JSON.parse(fs.readFileSync(extra, 'utf8'));
          const known = new Set(q.answers.map((a) => a.answer));
          const stale = Object.keys(q.generatedAliases ?? {}).filter((a) => !known.has(a));
          if (stale.length) {
            log?.warn?.(`[questions] generated/${q.id}.aliases.json names answers not in the list (re-run npm run aliases): ${stale.join(', ')}`);
          }
        } catch (err) {
          log?.warn?.(`[questions] ignored ${path.join('generated', `${q.id}.aliases.json`)}: ${(err as Error).message}`);
        }
      }
      buildIndex(q); // precompute the matcher's lookups once, at load
      questions.push(q);
    } catch (err) {
      const msg = err instanceof QuestionFileError ? err.message : `${f}: ${(err as Error).message}`;
      errors.push(msg);
      log?.error?.(`[questions] skipped ${msg}`);
    }
  }
  return { questions, errors };
}
