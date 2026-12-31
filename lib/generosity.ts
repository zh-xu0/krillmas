// How forgiving answer matching is. Every threshold and switch lives here, so an
// exploit can be patched by changing a number instead of the matching logic
// (lib/matcher.ts). Tests pass their own copy via { ...generosity, ... }.
//
// The pipeline runs these steps in order and stops at the first one with a hit:
//   strictExact  the answer itself, same as always ("Dünste", "BULLET-DANCE")
//   looseExact   also ignores a/an, plurals and "&" vs "and" ("bullet dances")
//   token        one distinctive word of a longer answer ("haggard" -> "Merle Haggard")
//   fuzzy        a few typos away (Damerau-Levenshtein: a swap of neighbours is 1 edit)
//   phonetic     sounds the same (Double Metaphone) and is at most 1 edit further
//   prefix       an unfinished answer ("paradoxi" -> "Paradoxical Swap")
// Anything but strictExact (and looseExact on the answer itself) is shown as
// "Did you mean …?", which the player confirms.

/** The pipeline steps generosity.steps can switch on and off, in the order they run. */
export type StepName = 'strictExact' | 'looseExact' | 'token' | 'fuzzy' | 'phonetic' | 'prefix';
/** Tie-break rules for generosity.tieBreakOrder. */
export type TieBreakRule = 'distance' | 'wholeName' | 'asWritten' | 'phonetic' | 'lengthDiff' | 'sharedStart' | 'tier';

/** Every threshold and switch of answer matching (see the comments on `generosity`). */
export interface Generosity {
  steps: Record<StepName, boolean>;
  fuzzyMaxEdits: [upTo: number, edits: number][];
  fuzzyIndex: 'length' | 'bktree';
  fuzzyTokens: boolean;
  digitsMustMatch: boolean;
  firstLetterGuard: boolean;
  maxShare: number | null;
  phoneticExtraEdits: number;
  phoneticMinLength: number;
  tokenMinLength: number;
  tokenMaxOwners: number;
  tokenYieldsToNamesWithin: number;
  tokenOnKeywordLists: boolean;
  stopwords: string[];
  prefixMinLength: number;
  prefixMinShare: number;
  tieBreakOrder: TieBreakRule[];
  tieBreakFavors: 'common' | 'rare' | 'none';
  looseExactAccepts: boolean;
  disableFuzzyForTopTierLengths: [min: number, max: number] | null;
  topTier: string;
}

export const generosity: Generosity = {
  steps: {
    strictExact: true,
    looseExact: true,
    token: true,
    fuzzy: true,
    phonetic: true,
    prefix: true,
  },

  // Typos allowed by the guess's length (letters/digits only): [up to length, edits].
  // 1-4: exact only | 5: 1 | 6-11: 2 ("orchid" -> Orchard) | 12+: 3
  // Looser than this and made-up words ("bonos", "navem") start landing on answers;
  // check any change with scripts/gameability.ts. Keyword lists are a bit
  // stricter: maxDistance in match.ts.
  fuzzyMaxEdits: [[4, 0], [5, 1], [11, 2], [Infinity, 3]],
  // How fuzzy lookups find candidates (lib/fuzzy-index.ts): 'length' (faster on these
  // short names) or 'bktree'. Each type's index is built once per question.
  fuzzyIndex: 'length',
  // Fuzzy and phonetic also compare the guess with single distinctive words of longer
  // answers. Off: one word of an answer only counts when spelled right (the token step).
  fuzzyTokens: false,
  // A typo never changes a number: "Home Alone 3" is not "Home Alone 2".
  digitsMustMatch: true,
  firstLetterGuard: true, // 2+ typos must keep the first letter
  // Off by default (set a share like 0.4 to switch it on):
  maxShare: null, // never change more than this share of the answer

  // Phonetic: codes must match and the distance may be this much above the fuzzy limit
  // (only at lengths where fuzzyMaxEdits allows any typos at all).
  phoneticExtraEdits: 1,
  // Phonetic needs at least this many letters (shorter guesses sound like everything).
  phoneticMinLength: 6,

  // Token step: a word counts if it has at least this many letters, is not a
  // stopword, and belongs to at most this many answers (1 = only unique words).
  tokenMinLength: 4,
  tokenMaxOwners: 1,
  // A word match steps aside when a whole name is within this many edits, so
  // "beers" suggests "Beerus" rather than "Madison Beer". 0 = never step aside.
  tokenYieldsToNamesWithin: 1,
  // Keyword lists ("# match: keywords") need every word of a multi-word keyword,
  // so single-word matching is off for them unless this is true.
  tokenOnKeywordLists: false,
  stopwords: [
    'and', 'the', 'for', 'from', 'with', 'into', 'onto', 'your', 'you', 'this', 'that',
    'what', 'when', 'where', 'who', 'all', 'are', 'was', 'were', 'not', 'but', 'its',
    'our', 'out', 'over', 'under', 'upon', 'about', 'like', 'just', 'have', 'has',
    'been', 'they', 'them', 'their', 'there', 'here', 'his', 'her', 'she', 'him',
  ],

  // Prefix: the guess needs this many letters and must cover this share of the answer
  // (0.5 is the old rule; 0 lets "seabed" stop matching "Seabed Eden" because
  // "Seabed Eden (French version)" also starts with it).
  prefixMinLength: 5,
  prefixMinShare: 0.5,

  // Choosing between answers found by the same step: the first rule that tells
  // them apart decides. Rules (remove or reorder freely):
  //   distance     fewer edits
  //   wholeName    matched a whole name, not one word of a longer name
  //   asWritten    matched the guess as typed, not only its singular/article-free form
  //   phonetic     sounds like the guess (Double Metaphone)
  //   lengthDiff   closer in length to the guess
  //   sharedStart  more letters in common at the start ("christmas coo…" -> Cookies)
  //   tier         by tier, as tieBreakFavors says
  tieBreakOrder: ['distance', 'wholeName', 'asWritten', 'phonetic', 'lengthDiff', 'sharedStart', 'tier'],
  // When the closeness rules can't tell answers apart:
  //   'common' suggest the more common answer (lower tier), the likelier meaning
  //   'rare'   suggest the rarer answer (higher tier): more gameable, more points
  //   'none'   suggest nothing, like the old matcher
  tieBreakFavors: 'common',

  // A loose-exact hit on the answer itself (not an alias) is accepted outright,
  // e.g. "Bullet Dances" or "Mo and Krill" for "Mo & Krill".
  looseExactAccepts: true,

  // Patch for exploits: for guesses whose length is in [min, max], fuzzy, phonetic,
  // token and prefix may not land on the top tier ("One in a Krillmas").
  // Example: [5, 10]. null = off.
  disableFuzzyForTopTierLengths: null,
  topTier: 'One in a Krillmas',
};

/** Edits allowed for a guess of `length` letters under `cfg`. */
export function editsFor(length: number, cfg: Generosity = generosity): number {
  for (const [upTo, edits] of cfg.fuzzyMaxEdits) if (length <= upTo) return edits;
  return 0;
}
