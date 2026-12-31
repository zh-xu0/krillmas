// Shapes of the JSON the server's API sends back (see server.ts), as the client reads them.
// Type-only: import with `import type`.

/** One row of the leaderboard. `date` is an ISO timestamp. */
export interface LeaderboardEntry {
  name: string;
  depth: number;
  date: string;
  /** Each prompt of that dive; null/missing for dives saved before answers were kept. */
  results?: LeaderboardResult[] | null;
}

/** One prompt of a leaderboard dive. */
export interface LeaderboardResult {
  topic: string;
  prompt: string;
  answer: string | null;
  tier: string | null;
  points: number;
}

/** GET /api/leaderboard */
export interface LeaderboardResponse {
  entries: LeaderboardEntry[];
}

/** One prompt of a dive, as POST /api/dive sends it (the answers stay on the server). */
export interface DiveQuestion {
  q: number;
  id?: string;          // the question list's id (the demo dive has none)
  topic: string;
  prompt: string;
  color: string;
  answerCount: number;
}

/** POST /api/dive */
export interface DiveResponse {
  diveId: string;
  timeLimit: number;    // seconds per prompt
  questions: DiveQuestion[];
}

/** POST /api/dive/:id/start */
export interface StartResponse {
  ok: true;
  endsAt: number;
  timeLimit: number;
}

/** POST /api/dive/:id/guess, when the guess is on the list. */
export interface GuessAccepted {
  accepted: true;
  answer: string;
  tier: string;
  points: number;
  depth: number;
  note?: string;
  funFact?: string;
}

/** POST /api/dive/:id/guess, when it isn't (yet). */
export interface GuessRejected {
  accepted: false;
  reason: 'not_started' | 'locked' | 'time_up' | 'empty' | 'not_found' | 'ambiguous' | 'suggest';
  suggestion?: string;  // with reason 'suggest': the answer to offer
}

export type GuessResponse = GuessAccepted | GuessRejected;

/** One answer in a revealed list. */
export interface AnswerItem {
  answer: string;
  note?: string;
  funFact?: string;
}

/** One tier of a revealed list. */
export interface TierList {
  tier: string;
  points: number;
  answers: AnswerItem[];
}

/** One prompt of POST /api/dive/:id/answers: what you said and the full list. */
export interface AnswersQuestion {
  q: number;
  topic: string;
  prompt: string;
  color: string;
  yourAnswer: string | null;
  yourTier: string | null;
  points: number;
  tiers: TierList[];
}

/** POST /api/dive/:id/answers */
export interface AnswersResponse {
  questions: AnswersQuestion[];
}

/** One prompt's result in POST /api/dive/:id/finish. */
export interface FinishResult {
  topic: string;
  prompt: string;
  answer: string | null;
  tier: string | null;
  points: number;
}

/** POST /api/dive/:id/finish */
export interface FinishResponse {
  totalDepth: number;
  rank: number;
  yourBest: number;
  percentile?: number;  // the demo leaves it out
  results: FinishResult[];
  leaderboard: LeaderboardEntry[];
}

/** The body of any API error response. */
export interface ApiErrorBody {
  error?: string;
}
