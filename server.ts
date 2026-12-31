// Krillmas server: serves the game page (public/) and the JSON API.
// Run with:  node server.ts     (then open http://localhost:8787)

import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { pipeline } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadQuestions, TIERS } from './lib/questions.ts';
import type { Answer, Logger, Question, TierName } from './lib/questions.ts';
import { findMatch } from './lib/match.ts';
import { openDb } from './lib/db.ts';
import type { LeaderboardEntry } from './lib/db.ts';

/** A rate limit: at most `max` requests per `windowMs` per client IP. */
export interface RateLimit {
  max: number;
  windowMs: number;
}

/** createApp() options; everything has a default. */
export interface AppOptions {
  questionsDir?: string;
  publicDir?: string;
  dbPath?: string;
  timeLimitMs?: number;
  graceMs?: number;
  rateLimits?: Record<string, RateLimit>;
  log?: Logger | null;
}

/** What createApp() returns. */
export interface App {
  server: http.Server;
  questions: Question[];
  errors: string[];
}

/** One question of a dive, as the server tracks it. */
export interface Slot {
  question: Question;
  endsAt: number | null;
  locked: boolean;
  result: Answer | null;
}

/** One dive (a game of DIVE_SIZE questions). */
export interface Session {
  id: string;
  createdAt: number;
  finished: boolean;
  slots: Slot[];
}

/** A parsed JSON request body (always an object). */
export type JsonBody = Record<string, unknown>;

/** POST /api/dive response. */
export interface DiveResponse {
  diveId: string;
  timeLimit: number;
  questions: { q: number; id: string; topic: string; prompt: string; color: string; answerCount: number }[];
}

/** POST /api/dive/:id/start response. */
export interface StartResponse {
  ok: true;
  endsAt: number;
  timeLimit: number;
}

/** POST /api/dive/:id/guess response. */
export type GuessResponse =
  | { accepted: false; reason: 'not_started' | 'locked' | 'time_up' | 'empty' | 'not_found' | 'ambiguous' }
  | { accepted: false; reason: 'suggest'; suggestion: string }
  | { accepted: true; answer: string; tier: TierName; points: number; depth: number; note: string; funFact?: string };

/** One tier of a revealed answer list. */
export interface AnswerListTier {
  tier: TierName;
  points: number;
  answers: { answer: string; note: string; funFact?: string }[];
}

/** POST /api/dive/:id/answers response. */
export interface AnswersResponse {
  questions: {
    q: number;
    topic: string;
    prompt: string;
    color: string;
    yourAnswer: string | null;
    yourTier: TierName | null;
    points: number;
    tiers: AnswerListTier[];
  }[];
}

/** One question's result in a finished dive. */
export interface DiveResult {
  topic: string;
  prompt: string;
  answer: string | null;
  tier: TierName | null;
  points: number;
}

/** POST /api/dive/:id/finish response. */
export interface FinishResponse {
  totalDepth: number;
  rank: number;
  yourBest: number;
  percentile: number;
  results: DiveResult[];
  leaderboard: LeaderboardEntry[];
}

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.webmanifest': 'application/manifest+json',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; font-src 'self' data:; media-src 'self'; connect-src 'self'; " +
    "base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

const DIVE_SIZE = 7;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;
const BODY_LIMIT = 10 * 1024;

class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function shuffle<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Questions seen recently are less likely to come up again.
// REPEAT_WEIGHTS[0] applies to the last dive, [1] to the one before, and so on back 5 dives:
// 5% as likely right after you saw it, easing back to 75% four dives later.
// Older dives are back to normal (weight 1).
export const REPEAT_WEIGHTS = [0.05, 0.15, 0.3, 0.5, 0.75];

/** Clean the client's "recent dives" list: up to REPEAT_WEIGHTS.length dives of question ids. */
function cleanRecent(recent: unknown): string[][] {
  if (!Array.isArray(recent)) return [];
  return recent.slice(0, REPEAT_WEIGHTS.length).map((dive) =>
    Array.isArray(dive) ? dive.filter((id): id is string => typeof id === 'string' && id.length <= 64).slice(0, 20) : []);
}

/**
 * Pick `size` questions at random, weighting down ones from recent dives.
 * Weighted sampling without replacement (Efraimidis-Spirakis): each question
 * gets the key u^(1/weight) and the highest keys win.
 */
export function pickQuestions<Q extends { id: string }>(
  questions: Q[],
  recent: unknown = [],
  size: number = DIVE_SIZE,
  rand: () => number = () => crypto.randomInt(1, 2 ** 31) / 2 ** 31,
): Q[] {
  const weightOf = new Map<string, number>();
  cleanRecent(recent).forEach((dive, i) => {
    for (const id of dive) if (!weightOf.has(id)) weightOf.set(id, REPEAT_WEIGHTS[i]);
  });
  const picked = questions
    .map((q) => ({ q, key: Math.pow(rand(), 1 / (weightOf.get(q.id) ?? 1)) }))
    .sort((a, b) => b.key - a.key)
    .slice(0, size)
    .map((x) => x.q);
  return shuffle(picked);
}

// Everyone's first-ever dive includes this question (its file name without .csv), at a
// random position other than first. '' turns it off.
export const FIRST_DIVE_QUESTION: string = '';

/** Put `id` into a picked dive at a random position, but never first. */
export function withFirstDiveQuestion<Q extends { id: string }>(picked: Q[], questions: Q[], id: string = FIRST_DIVE_QUESTION): Q[] {
  const special = id && questions.find((q) => q.id === id);
  if (!special || picked.length < 2) return picked;
  const rest = picked.filter((q) => q !== special);
  if (rest.length >= picked.length) rest.pop(); // make room: drop one so the size stays the same
  const at = 1 + crypto.randomInt(rest.length); // positions 1..end, never 0
  rest.splice(at, 0, special);
  return rest;
}

/** Fixed-window counters per client IP. */
function makeRateLimiter(rules: Record<string, RateLimit>): { hit(rule: string, ip: string): boolean; stop(): void } {
  const buckets = new Map<string, { count: number; resetAt: number }>(); // `${rule}:${ip}` -> { count, resetAt }
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
  }, 60_000);
  timer.unref();
  return {
    hit(rule: string, ip: string): boolean {
      const r = rules[rule];
      if (!r) return true;
      const now = Date.now();
      const k = `${rule}:${ip}`;
      let b = buckets.get(k);
      if (!b || b.resetAt <= now) {
        b = { count: 0, resetAt: now + r.windowMs };
        buckets.set(k, b);
      }
      b.count++;
      return b.count <= r.max;
    },
    stop(): void {
      clearInterval(timer);
    },
  };
}

function clientIp(req: IncomingMessage): string {
  const cf = req.headers['cf-connecting-ip'];
  const ip = typeof cf === 'string' && cf ? cf.trim() : (req.socket.remoteAddress ?? 'unknown');
  // One IPv6 user usually holds a whole /64 (billions of addresses), so limit by that prefix.
  if (ip.includes(':') && !ip.startsWith('::ffff:')) {
    const halves = ip.split('::');
    const head = halves[0] ? halves[0].split(':') : [];
    const tail = halves.length > 1 && halves[1] ? halves[1].split(':') : [];
    const full = halves.length > 1 ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
    return full.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
  }
  return ip;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(data),
  });
  res.end(data);
}

function readJson(req: IncomingMessage): Promise<JsonBody> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > BODY_LIMIT) {
      req.resume(); // drain without buffering; the 413 goes out right away
      return reject(new HttpError(413, 'body_too_large'));
    }
    let size = 0;
    const chunks: Buffer[] = [];
    let tooBig = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (tooBig) return;
      if (size > BODY_LIMIT) {
        tooBig = true;
        chunks.length = 0;
        reject(new HttpError(413, 'body_too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) return;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        const v = JSON.parse(text);
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
      } catch {
        reject(new HttpError(400, 'bad_json'));
      }
    });
    req.on('error', reject);
  });
}

function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // strip control characters (incl. bidi overrides), collapse whitespace
  // also invisible "letters" like U+3164 Hangul filler and U+2800 braille blank
  const s = raw
    .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length < 1 || Array.from(s).length > 20) return null;
  if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(s)) return null; // must show at least one visible character
  if (/\p{M}{3,}/u.test(s)) return null; // stacked accents ("Zalgo" text) spill over other rows
  return s;
}

/**
 * Build the server. Everything configurable so tests can run it in isolation.
 */
export function createApp(options: AppOptions = {}): App {
  const {
    questionsDir = path.join(ROOT, 'questions'),
    publicDir = path.join(ROOT, 'public'),
    dbPath = path.join(ROOT, 'data', 'krillmas.db'),
    timeLimitMs = 25_000,
    graceMs = 3_000,
    rateLimits = {
      dive: { max: 60, windowMs: 10 * 60_000 },
      api: { max: 40, windowMs: 1_000 },
    },
    log = console,
  } = options;

  const { questions, errors } = loadQuestions(questionsDir, { log });
  if (questions.length === 0) {
    throw new Error(`no valid question files in ${questionsDir}`);
  }
  log?.log?.(
    `[questions] loaded ${questions.length} list(s): ${questions.map((q) => q.id).join(', ')}` +
      (errors.length ? ` (${errors.length} skipped)` : ''),
  );

  const db = openDb(dbPath);
  const limiter = makeRateLimiter(rateLimits);
  const sessions = new Map<string, Session>();
  const publicRoot = path.resolve(publicDir);

  function sweepSessions() {
    const now = Date.now();
    for (const [id, s] of sessions) if (now - s.createdAt > SESSION_TTL_MS) sessions.delete(id);
    if (sessions.size < MAX_SESSIONS) return;
    // Full: first drop dives nobody is playing (finished, or no question started yet), oldest first.
    for (const [id, s] of sessions) {
      if (sessions.size < MAX_SESSIONS) return;
      if (s.finished || s.slots.every((slot) => slot.endsAt === null)) sessions.delete(id);
    }
  }
  const sweepTimer = setInterval(sweepSessions, 5 * 60_000);
  sweepTimer.unref();

  function getSession(id: string): Session {
    const s = sessions.get(id);
    if (!s || Date.now() - s.createdAt > SESSION_TTL_MS) {
      sessions.delete(id);
      throw new HttpError(404, 'dive_not_found');
    }
    return s;
  }

  function getSlot(session: Session, q: unknown): Slot {
    if (!Number.isInteger(q) || (q as number) < 0 || (q as number) >= session.slots.length) {
      throw new HttpError(400, 'bad_question');
    }
    return session.slots[q as number];
  }

  // ---- API handlers ----

  function createDive(body: JsonBody = {}): DiveResponse {
    sweepSessions();
    // Still full of dives in progress: refuse a new one rather than end someone's game.
    if (sessions.size >= MAX_SESSIONS) throw new HttpError(503, 'busy');
    let picked = pickQuestions(questions, body.recent);
    if (body.first === true) picked = withFirstDiveQuestion(picked, questions);
    const id = crypto.randomUUID();
    const session: Session = {
      id,
      createdAt: Date.now(),
      finished: false,
      slots: picked.map((question) => ({
        question,
        endsAt: null,
        locked: false,
        result: null, // answer row once accepted
      })),
    };
    sessions.set(id, session);
    return {
      diveId: id,
      timeLimit: timeLimitMs / 1000,
      questions: session.slots.map((s, q) => ({
        q,
        id: s.question.id,
        topic: s.question.topic,
        prompt: s.question.prompt,
        color: s.question.color,
        answerCount: s.question.answers.length,
      })),
    };
  }

  function start(session: Session, body: JsonBody): StartResponse {
    const slot = getSlot(session, body.q);
    if (slot.endsAt === null) slot.endsAt = Date.now() + timeLimitMs;
    return { ok: true, endsAt: slot.endsAt, timeLimit: timeLimitMs / 1000 };
  }

  function guess(session: Session, body: JsonBody): GuessResponse {
    const slot = getSlot(session, body.q);
    if (slot.endsAt === null) return { accepted: false, reason: 'not_started' };
    if (slot.locked || session.finished) return { accepted: false, reason: 'locked' };
    if (Date.now() > slot.endsAt + graceMs) return { accepted: false, reason: 'time_up' };
    const text = typeof body.text === 'string' ? body.text.slice(0, 120) : '';
    if (!text.trim()) return { accepted: false, reason: 'empty' };
    const m = findMatch(slot.question, text);
    if (!m) return { accepted: false, reason: 'not_found' };
    // Keyword questions: the guess names more than one answer ("eating durian on the MRT").
    if (m.kind === 'ambiguous') return { accepted: false, reason: 'ambiguous' };
    // Close but not exact: offer "Did you mean …?" and keep the question open.
    // Confirming sends the canonical answer back, which is an exact match.
    if (m.kind !== 'exact') return { accepted: false, reason: 'suggest', suggestion: m.row.answer };
    slot.locked = true;
    slot.result = m.row;
    return {
      accepted: true,
      answer: m.row.answer,
      tier: m.row.tier,
      points: m.row.points,
      depth: m.row.points * 10,
      note: m.row.note,
      ...(m.row.funFact ? { funFact: m.row.funFact } : {}),
    };
  }

  function skip(session: Session, body: JsonBody): { ok: true } {
    const slot = getSlot(session, body.q);
    if (slot.endsAt === null) throw new HttpError(409, 'not_started');
    slot.locked = true; // gives up the question: 0 m, no more guesses
    return { ok: true };
  }

  function answerList(question: Question): AnswerListTier[] {
    return TIERS.map((t) => ({
      tier: t.name,
      points: t.points,
      answers: question.answers
        .filter((a) => a.tier === t.name)
        .map((a) => ({ answer: a.answer, note: a.note, ...(a.funFact ? { funFact: a.funFact } : {}) })),
    })).filter((t) => t.answers.length > 0);
  }

  // Every answer list, revealed together once the whole dive is over.
  // Every question answered, skipped or out of time.
  function allDone(session: Session): boolean {
    const now = Date.now();
    return session.slots.every((s) => s.locked || (s.endsAt !== null && now >= s.endsAt));
  }

  function answers(session: Session): AnswersResponse {
    if (!session.finished && !allDone(session)) throw new HttpError(403, 'not_finished');
    for (const s of session.slots) s.locked = true;
    return {
      questions: session.slots.map((s, q) => ({
        q,
        topic: s.question.topic,
        prompt: s.question.prompt,
        color: s.question.color,
        yourAnswer: s.result?.answer ?? null,
        yourTier: s.result?.tier ?? null,
        points: s.result?.points ?? 0,
        tiers: answerList(s.question),
      })),
    };
  }

  function finish(session: Session, body: JsonBody): FinishResponse {
    const name = cleanName(body.name);
    if (!name) throw new HttpError(400, 'name_required');
    if (session.finished) throw new HttpError(409, 'already_finished');
    if (!allDone(session)) throw new HttpError(403, 'not_finished');
    const results: DiveResult[] = session.slots.map((s) => ({
      topic: s.question.topic,
      prompt: s.question.prompt,
      answer: s.result?.answer ?? null,
      tier: s.result?.tier ?? null,
      points: s.result?.points ?? 0,
    }));
    const totalDepth = results.reduce((sum, r) => sum + r.points, 0) * 10;
    // Save first: if the database fails, the dive stays open so the player can retry.
    const { rank, best } = db.addRun(name, totalDepth, Date.now(), results);
    session.finished = true;
    for (const s of session.slots) s.locked = true;
    const percentile = db.percentile(totalDepth);
    return { totalDepth, rank, yourBest: best, percentile, results, leaderboard: db.leaderboard(20) };
  }

  // ---- static files ----

  // ---- cache busting ----
  // The page links its CSS/JS with ?v=<version> (and app.js imports its modules the same way),
  // where the version changes whenever any of those files change. A phone holding an old copy
  // then asks for a new URL instead of reusing it.
  let versionCache = { at: 0, v: '' };
  function assetVersion(): string {
    const now = Date.now();
    if (now - versionCache.at < 1000) return versionCache.v;
    const h = crypto.createHash('sha1');
    for (const name of fs.readdirSync(publicRoot).sort()) {
      if (!/\.(js|ts|css)$/.test(name)) continue;
      try { const st = fs.statSync(path.join(publicRoot, name)); h.update(`${name}:${st.size}:${st.mtimeMs};`); } catch { /* gone */ }
    }
    versionCache = { at: now, v: h.digest('hex').slice(0, 10) };
    return versionCache.v;
  }
  function stampVersions(text: string, ext: string): string {
    const v = assetVersion();
    if (ext === '.html') return text.replace(/(href|src)="((?:styles\.css|app\.js))"/g, `$1="$2?v=${v}"`);
    // static imports of sibling modules: from './scene.js' -> from './scene.js?v=...'
    return text.replace(/(from\s*['"]\.\/[\w-]+\.js)(['"])/g, `$1?v=${v}$2`);
  }

  // /refresh: tell the browser to drop its cached copy of the site, then load the game.
  function forceRefresh(res: ServerResponse): void {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Clear-Site-Data': '"cache"',
    });
    res.end('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/">' +
      '<title>Krillmas</title><p>Refreshing… <a href="/">Back to the game</a></p>');
  }

  // The browser client is written in TypeScript (public/*.ts) but the page asks for .js:
  // a request for x.js that does not exist is answered from x.ts with its types stripped.
  // Stripped output is kept per file until the file changes (mtime or size).
  const strippedCache = new Map<string, { stamp: string; js: string }>();
  function stripTypes(code: string): string {
    // stripTypeScriptTypes() warns once that it is experimental; keep that out of the log.
    const emitWarning = process.emitWarning;
    process.emitWarning = function (this: unknown, warning: string | Error, ...rest: unknown[]) {
      const type = typeof rest[0] === 'string' ? rest[0] : (rest[0] as { type?: string } | undefined)?.type;
      const message = typeof warning === 'string' ? warning : warning.message;
      if (type === 'ExperimentalWarning' && message.includes('stripTypeScriptTypes')) return;
      return (emitWarning as (...args: unknown[]) => void).call(process, warning, ...rest);
    } as typeof process.emitWarning;
    try {
      return stripTypeScriptTypes(code);
    } finally {
      process.emitWarning = emitWarning;
    }
  }

  function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): void {
    let rel: string;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      return sendText(res, 400, 'Bad request');
    }
    if (rel.includes('\0')) return sendText(res, 400, 'Bad request');
    let file = path.resolve(publicRoot, '.' + path.posix.normalize('/' + rel));
    if (file !== publicRoot && !file.startsWith(publicRoot + path.sep)) {
      return sendText(res, 403, 'Forbidden');
    }
    const requestedExt = path.extname(file).toLowerCase();
    // TypeScript sources are only served stripped, as .js (below).
    if (requestedExt === '.ts') return sendText(res, 404, 'Not found');
    fs.stat(file, (err, st) => {
      if (!err && st.isDirectory()) {
        file = path.join(file, 'index.html');
        return fs.stat(file, (err2, st2) => send(err2, st2));
      }
      // x.js missing: serve x.ts with its types stripped, if there is one.
      if (err && requestedExt === '.js') {
        const tsFile = file.slice(0, -'.js'.length) + '.ts';
        return fs.stat(tsFile, (err2, st2) => {
          if (err2 || !st2.isFile()) return send(err, st);
          sendStamped('.js', MIME['.js'], st2, tsFile);
        });
      }
      send(err, st);
    });
    function send(err: NodeJS.ErrnoException | null, st: fs.Stats) {
      if (err || !st.isFile()) return sendText(res, 404, 'Not found');
      const ext = path.extname(file).toLowerCase();
      const type = MIME[ext] ?? 'application/octet-stream';
      if (ext === '.html' || ext === '.js') return sendStamped(ext, type, st);
      // Validators let browsers and Cloudflare revalidate ("no-cache") with a cheap 304.
      const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
      const headers = {
        ...SECURITY_HEADERS,
        'Content-Type': type,
        'Cache-Control': 'no-cache',
        ETag: etag,
        'Last-Modified': st.mtime.toUTCString(),
      };
      const inm = req.headers['if-none-match'];
      if (typeof inm === 'string' && inm.split(',').some((t) => t.trim() === etag || t.trim() === '*')) {
        res.writeHead(304, headers);
        return res.end();
      }
      res.writeHead(200, { ...headers, 'Content-Length': st.size });
      if (req.method === 'HEAD') return res.end();
      // pipeline() cleans up if the client hangs up, and a read error (file removed
      // mid-request) just ends the response instead of crashing the server.
      pipeline(fs.createReadStream(file), res, () => {});
    }
    // HTML and JS go out with version stamps on their links/imports (small files, read whole).
    // With a .ts `source`, the file's types are stripped first (and the result cached).
    function sendStamped(ext: string, type: string, st: fs.Stats, source: string = file) {
      const fromTs = source !== file;
      const stamp = `${st.mtimeMs}:${st.size}`;
      const cached = fromTs ? strippedCache.get(source) : undefined;
      if (cached && cached.stamp === stamp) return respond(cached.js);
      fs.readFile(source, 'utf8', (err, text) => {
        if (err) return sendText(res, 404, 'Not found');
        if (fromTs) {
          try {
            text = stripTypes(text);
          } catch (stripErr) {
            log?.error?.(`[server] cannot strip types from ${path.relative(publicRoot, source)}:`, stripErr);
            return sendText(res, 500, 'Server error');
          }
          strippedCache.set(source, { stamp, js: text });
        }
        respond(text);
      });
      function respond(text: string) {
        const body = Buffer.from(stampVersions(text, ext));
        const etag = `W/"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 16)}"`;
        const headers = {
          ...SECURITY_HEADERS,
          'Content-Type': type,
          'Cache-Control': 'no-cache',
          ETag: etag,
          'Last-Modified': st.mtime.toUTCString(),
        };
        const inm = req.headers['if-none-match'];
        if (typeof inm === 'string' && inm.split(',').some((t) => t.trim() === etag || t.trim() === '*')) {
          res.writeHead(304, headers);
          return res.end();
        }
        res.writeHead(200, { ...headers, 'Content-Length': body.length });
        res.end(req.method === 'HEAD' ? undefined : body);
      }
    }
  }

  function sendText(res: ServerResponse, status: number, text: string): void {
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(text);
  }

  // ---- router ----

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url!, 'http://localhost');
    } catch {
      return sendText(res, 400, 'Bad request');
    }
    const p = url.pathname;
    const ip = clientIp(req);

    if (!p.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed');
      if (p === '/refresh') return forceRefresh(res);
      return serveStatic(req, res, p);
    }

    if (!limiter.hit('api', ip)) throw new HttpError(429, 'rate_limited');

    if (p === '/api/leaderboard') {
      if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed');
      return sendJson(res, 200, { entries: db.leaderboard(20) });
    }

    if (p === '/api/stats') {
      if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed');
      const out = db.stats();
      // ?depth=N also says what share of saved runs went less deep than N.
      const d = Number(url.searchParams.get('depth'));
      if (url.searchParams.has('depth') && Number.isFinite(d)) out.percentile = db.percentile(d);
      return sendJson(res, 200, out);
    }

    if (p === '/api/dive') {
      if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
      if (!limiter.hit('dive', ip)) throw new HttpError(429, 'rate_limited');
      const body = await readJson(req);
      return sendJson(res, 200, createDive(body && typeof body === 'object' ? body : {}));
    }

    const m = p.match(/^\/api\/dive\/([A-Za-z0-9-]{1,64})\/(start|guess|skip|answers|finish)$/);
    if (m) {
      if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
      const body = await readJson(req);
      const session = getSession(m[1]);
      const handler = { start, guess, skip, answers, finish }[m[2] as 'start' | 'guess' | 'skip' | 'answers' | 'finish'];
      return sendJson(res, 200, handler(session, body));
    }

    throw new HttpError(404, 'not_found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) return res.destroy();
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.code });
      log?.error?.('[server] error', err);
      sendJson(res, 500, { error: 'server_error' });
    });
  });

  server.on('close', () => {
    clearInterval(sweepTimer);
    limiter.stop();
    db.close();
  });

  return { server, questions, errors };
}

// ---- run directly: node server.ts ----
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const env = process.env;
  // A typo like TIME_LIMIT_MS=abc would give NaN deadlines (= no time limit), so refuse it.
  const positiveNumber = (v: string | undefined, name: string): number | undefined => {
    if (!v) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) {
      console.error(`[server] cannot start: ${name} must be a non-negative number, got "${v}"`);
      process.exit(1);
    }
    return n;
  };
  const port = Number(env.PORT ?? 8787);
  const host = env.HOST ?? '127.0.0.1';
  let app: App;
  try {
    app = createApp({
      questionsDir: env.QUESTIONS_DIR ? path.resolve(env.QUESTIONS_DIR) : undefined,
      dbPath: env.DB_PATH ? path.resolve(env.DB_PATH) : undefined,
      timeLimitMs: positiveNumber(env.TIME_LIMIT_MS, 'TIME_LIMIT_MS'),
      graceMs: positiveNumber(env.GRACE_MS, 'GRACE_MS'),
    });
  } catch (err) {
    console.error(`[server] cannot start: ${(err as Error).message}`);
    process.exit(1);
  }
  app.server.on('error', (err) => {
    console.error(`[server] cannot listen on ${host}:${port}: ${err.message}`);
    process.exit(1);
  });
  app.server.listen(port, host, () => {
    const addr = app.server.address() as AddressInfo;
    console.log(`[server] Krillmas is running at http://${host}:${addr.port}`);
  });
  const shutdown = (sig: string): void => {
    console.log(`[server] ${sig} received, shutting down`);
    app.server.close(() => process.exit(0));
    app.server.closeAllConnections?.();
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
