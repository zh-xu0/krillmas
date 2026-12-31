// Generates extra aliases for the question lists, without touching the CSVs.
//
//   node scripts/gen-aliases.ts            write questions/generated/<id>.aliases.json
//   node scripts/gen-aliases.ts --dry-run  only print what would be added
//
// Output per list: { "<answer as in the CSV>": ["alias", ...] }. The loader
// (lib/questions.ts) picks it up; generated aliases only ever give "Did you mean",
// never an outright accept. Re-run after editing a list (the file is rebuilt).
//
// Variants tried: with/without "The"/"A"/"An", "&" <-> "and", hyphen <-> space <-> joined,
// a sequel number as a word ("Home Alone 2" <-> "Home Alone Two"),
// a Roman numeral as digits ("Rocky IV" -> "Rocky 4"), common abbreviations (Saint/St,
// Doctor/Dr, Mister/Mr, Mount/Mt, versus/vs, Junior/Jr, featuring/ft; names of 2+ words
// only, so the alias "ST" never becomes "Saint"), and a trailing "(…)" dropped when 2+
// words remain ("f(x)" and "chocolate (cookies)" keep theirs).
// Plural/singular is not listed: the matcher already treats "Bells"/"Bell" alike.
// A variant is kept only if, after the matcher's own normalization, it is new (the
// matcher already treats most of these as the same) and clashes with no other answer
// or alias in the list. Latin letters only.
// Generated aliases only count when typed exactly (the matcher keeps them out of typo,
// sound-alike and word matching). Lists with nothing to add get no file, and files for
// lists that are gone or became keyword lists are removed.
// Not done on purpose: initials ("When the Squad Hops into Town" -> "WSHIT"), too generous;
// abbreviations people really use go in also_accept by hand. Also "'n'" for "and" (odd results, and "rock n roll" is already a typo
// match); dropping ": subtitle" ("Mobile Suit Gundam: The Witch from
// Mercury" -> "Mobile Suit Gundam" would name a different show).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseQuestionFile } from '../lib/questions.ts';
import type { Question, Answer } from '../lib/questions.ts';
import { looseNormalize } from '../lib/matcher.ts';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.QUESTIONS_DIR ? path.resolve(process.env.QUESTIONS_DIR) : path.join(ROOT, 'questions');
const OUT = path.join(DIR, 'generated');
const dryRun = process.argv.includes('--dry-run');

// word <-> replacement pairs, both directions, whole words, case-insensitive
const SWAPS: [string, string][] = [
  ['saint', 'st'], ['doctor', 'dr'], ['mister', 'mr'], ['mount', 'mt'], ['versus', 'vs'],
  ['junior', 'jr'], ['senior', 'sr'], ['featuring', 'ft'],
];
// only as the last word (a sequel number), both ways
const NUMBERS: [string, string][] = [['2', 'two'], ['3', 'three'], ['4', 'four'], ['5', 'five'], ['6', 'six'], ['7', 'seven'], ['8', 'eight'], ['9', 'nine']];
// only as the last word, Roman -> digits
const ROMAN: [string, string][] = [['ii', '2'], ['iii', '3'], ['iv', '4'], ['v', '5'], ['vi', '6'], ['vii', '7'], ['viii', '8']];
const keepCase = (orig: string, repl: string): string => (/^[A-Z]/.test(orig) ? repl[0].toUpperCase() + repl.slice(1) : repl);
const ARTICLES = ['the', 'a', 'an'];

/** Every variant of one name (may include the name itself; filtered later). */
export function variantsOf(text: string): string[] {
  const out = new Set<string>();
  const words = text.trim().split(/\s+/);
  const lower = words.map((w) => w.toLowerCase());
  const add = (s: string) => out.add(s.replace(/\s+/g, ' ').trim());

  // articles
  if (ARTICLES.includes(lower[0]) && words.length > 1) add(words.slice(1).join(' '));
  else add(`The ${text}`);
  // & / and / 'n'
  add(text.replace(/\s*&\s*/g, ' and '));
  add(text.replace(/\band\b/gi, '&'));
  // hyphens and spaces
  if (text.includes('-')) { add(text.replace(/-/g, ' ')); add(text.replace(/-/g, '')); }
  if (words.length === 2) add(words.join('-'));
  // abbreviations, keeping the capital letter (only inside names of 2+ words)
  for (const [a, b] of words.length > 1 ? SWAPS : []) {
    for (const [from, to] of [[a, b], [b, a]]) {
      const re = new RegExp(`(^|\\s)(${from})\\.?(?=\\s|$)`, 'gi');
      if (re.test(text)) add(text.replace(re, (_: string, pre: string, w: string) => pre + keepCase(w, to)));
    }
  }
  // sequel numbers and Roman numerals, last word only
  const last = lower[lower.length - 1];
  const head = words.slice(0, -1).join(' ');
  if (words.length > 1) {
    for (const [digit, word] of NUMBERS) {
      if (last === digit) add(`${head} ${keepCase(words[0], word)}`);
      if (last === word) add(`${head} ${digit}`);
    }
    for (const [roman, digit] of ROMAN) if (last === roman) add(`${head} ${digit}`);
  }
  // a trailing "(...)"
  const bare = text.replace(/\s*\([^)]*\)\s*$/, '');
  if (bare !== text && bare.trim().split(/\s+/).length >= 2) add(bare);
  out.delete(text);
  return [...out].filter((v) => v && /^[\p{Script=Latin}\d\s'&.,:!?()-]+$/u.test(v));
}

/** Aliases to add for one parsed question: { answer: [alias...] }. */
export function generateFor(question: Question): Record<string, string[]> {
  // every comparison key the list already has, and who owns it
  const owner = new Map<string, Answer | null>();
  const claim = (text: string, row: Answer) => {
    for (const k of new Set([looseNormalize(text).key, looseNormalize(text).rawKey])) {
      if (!k) continue;
      if (owner.has(k) && owner.get(k) !== row) owner.set(k, null); // shared -> nobody's
      else owner.set(k, row);
    }
  };
  for (const row of question.answers) for (const t of [row.answer, ...row.aliases]) claim(t, row);
  const taken = new Set(owner.keys());

  // proposals: key -> { row, text } (null when two answers propose the same key)
  const proposed = new Map<string, { row: Answer; text: string } | null>();
  for (const row of question.answers) {
    for (const t of [row.answer, ...row.aliases]) {
      for (const v of variantsOf(t)) {
        const k = looseNormalize(v).key;
        if (!k || taken.has(k)) continue; // the matcher already treats it as an existing name
        const cur = proposed.get(k);
        if (cur === undefined) proposed.set(k, { row, text: v });
        else if (cur && cur.row !== row) proposed.set(k, null); // would clash between answers
      }
    }
  }
  const result: Record<string, string[]> = {};
  for (const p of proposed.values()) {
    if (!p) continue;
    (result[p.row.answer] ??= []).push(p.text);
  }
  for (const list of Object.values(result)) list.sort();
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = fs.readdirSync(DIR).filter((f) => f.toLowerCase().endsWith('.csv')).sort();
  if (!dryRun) fs.mkdirSync(OUT, { recursive: true });
  let total = 0;
  const keep = new Set<string>();
  for (const f of files) {
    let q;
    try {
      q = parseQuestionFile(fs.readFileSync(path.join(DIR, f), 'utf8'), f, { log: null });
    } catch (err) {
      console.warn(`skipped ${f}: ${(err as Error).message}`);
      continue;
    }
    if (q.keywordMode) continue; // keyword lists match by keywords, not names
    const gen = generateFor(q);
    const n = Object.values(gen).reduce((a, l) => a + l.length, 0);
    total += n;
    console.log(`${q.id}: ${n} new aliases`);
    if (dryRun) {
      for (const [a, l] of Object.entries(gen)) console.log(`  ${a}: ${l.join(' | ')}`);
    } else if (n > 0) {
      fs.writeFileSync(path.join(OUT, `${q.id}.aliases.json`), JSON.stringify(gen, null, 2) + '\n');
      keep.add(`${q.id}.aliases.json`);
    }
  }
  if (!dryRun) {
    for (const f of fs.readdirSync(OUT)) {
      if (f.endsWith('.aliases.json') && !keep.has(f)) {
        fs.rmSync(path.join(OUT, f));
        console.log(`removed stale ${f}`);
      }
    }
  }
  console.log(`${total} aliases ${dryRun ? 'would be written' : `written to ${path.relative(ROOT, OUT)}/`}`);
}
