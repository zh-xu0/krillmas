// Leaderboard storage, using Node's built-in SQLite (no install needed).

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** One prompt of a saved run: what was asked and what the player answered. */
export interface RunResult {
  topic: string;
  prompt: string;
  answer: string | null;
  tier: string | null;
  points: number;
}

/** One row of the leaderboard: a name's best run. */
export interface LeaderboardEntry {
  name: string;
  depth: number;
  /** ISO 8601 time of that run. */
  date: string;
  /** Each prompt of that run; null for runs saved before answers were kept. */
  results: RunResult[] | null;
}

/** One histogram bucket: runs with from <= depth < to (the last bucket also holds deeper runs). */
export interface HistogramBin {
  from: number;
  to: number;
  count: number;
}

/** What db.stats() returns (the server adds `percentile` for /api/stats?depth=N). */
export interface RunStats {
  runs: number;
  histogram: HistogramBin[];
  percentile?: number;
}

/** What addRun() returns: the name's rank by its best run, and that best depth. */
export interface AddRunResult {
  rank: number;
  best: number;
}

/** The leaderboard database returned by openDb(). */
export interface Db {
  percentile(depth: number): number;
  stats(options?: { bins?: number; size?: number }): RunStats;
  addRun(name: string, depth: number, now?: number, results?: RunResult[] | null): AddRunResult;
  leaderboard(limit?: number): LeaderboardEntry[];
  close(): void;
}

function parseResults(json: string | null): RunResult[] | null {
  if (!json) return null;
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? (v as RunResult[]) : null;
  } catch {
    return null;
  }
}

export function nameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase();
}

export function openDb(dbPath: string): Db {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL,
      depth INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS runs_name_key ON runs(name_key);
    CREATE INDEX IF NOT EXISTS runs_depth ON runs(depth);
    CREATE INDEX IF NOT EXISTS runs_name_best ON runs(name_key, depth DESC, created_at, id);
  `);
  // Added later: each run's prompts and answers as JSON (older runs keep NULL).
  const cols = db.prepare('PRAGMA table_info(runs)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'results')) db.exec('ALTER TABLE runs ADD COLUMN results TEXT');

  const insert = db.prepare(
    'INSERT INTO runs (name, name_key, depth, created_at, results) VALUES (?, ?, ?, ?, ?)',
  );
  // Best run per name (case-insensitive), ties broken by whoever got there first.
  const top = db.prepare(`
    SELECT name, depth, created_at, results FROM (
      SELECT name, depth, created_at, results,
        ROW_NUMBER() OVER (PARTITION BY name_key ORDER BY depth DESC, created_at ASC, id ASC) AS rn
      FROM runs
    ) WHERE rn = 1
    ORDER BY depth DESC, created_at ASC
    LIMIT ?
  `);
  // This name's best run (the one the leaderboard shows).
  const bestOf = db.prepare(`
    SELECT depth, created_at FROM runs WHERE name_key = ?
    ORDER BY depth DESC, created_at ASC, id ASC LIMIT 1
  `);
  // How many other names have a strictly better (or equal but earlier) best run.
  const better = db.prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT name_key, depth, created_at,
        ROW_NUMBER() OVER (PARTITION BY name_key ORDER BY depth DESC, created_at ASC, id ASC) AS rn
      FROM runs
    ) WHERE rn = 1 AND name_key <> ? AND (depth > ? OR (depth = ? AND created_at < ?))
  `);

  const countAll = db.prepare('SELECT COUNT(*) AS n FROM runs');
  const countBelow = db.prepare('SELECT COUNT(*) AS n FROM runs WHERE depth < ?');
  const histogramOf = db.prepare(`
    SELECT MIN(MAX(CAST(depth / :size AS INTEGER), 0), :last) AS bin, COUNT(*) AS n FROM runs GROUP BY bin
  `);

  // Share of all saved runs (0-100) that went less deep than `depth`.
  // The leaderboard and histogram scan every run, and they only change when a run is saved,
  // so keep the last answers until then (a flood of /api/leaderboard requests stays cheap).
  const boardCache = new Map<number, LeaderboardEntry[]>();
  const statsCache = new Map<string, RunStats>();

  const percentileOf = (depth: number): number => {
    const { n } = countAll.get() as { n: number };
    if (!n) return 0;
    return Math.round(((countBelow.get(depth) as { n: number }).n / n) * 100);
  };

  return {
    percentile: percentileOf,
    // Histogram of every saved run: `bins` buckets of `size` meters from 0.
    stats({ bins = 14, size = 500 }: { bins?: number; size?: number } = {}): RunStats {
      const ck = `${bins}:${size}`;
      const hit = statsCache.get(ck);
      if (hit) return structuredClone(hit);
      const histogram = Array.from({ length: bins }, (_, i) => ({ from: i * size, to: (i + 1) * size, count: 0 }));
      let runs = 0;
      for (const { bin, n } of histogramOf.all({ size, last: bins - 1 }) as { bin: number; n: number }[]) {
        runs += n;
        histogram[bin].count += n;
      }
      const out = { runs, histogram };
      statsCache.set(ck, structuredClone(out));
      return out;
    },
    addRun(name: string, depth: number, now: number = Date.now(), results: RunResult[] | null = null): AddRunResult {
      const key = nameKey(name);
      insert.run(name, key, depth, now, results ? JSON.stringify(results) : null);
      statsCache.clear(); boardCache.clear();
      // Rank by the name's best run, so it matches its row on the leaderboard.
      const best = bestOf.get(key) as { depth: number; created_at: number };
      const { n } = better.get(key, best.depth, best.depth, best.created_at) as { n: number };
      return { rank: n + 1, best: best.depth };
    },
    leaderboard(limit: number = 20): LeaderboardEntry[] {
      const hit = boardCache.get(limit);
      if (hit) return hit.map((e) => structuredClone(e));
      const rows = (top.all(limit) as { name: string; depth: number; created_at: number; results: string | null }[]).map((r) => ({
        name: r.name,
        depth: r.depth,
        date: new Date(r.created_at).toISOString(),
        results: parseResults(r.results),
      }));
      boardCache.set(limit, rows);
      return rows.map((e) => structuredClone(e));
    },
    close(): void {
      db.close();
    },
  };
}
