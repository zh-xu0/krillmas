// Double Metaphone (Lawrence Philips, 2000): turns a word into one or two codes
// for how it sounds in English, so "Smith"/"Schmidt" or "Kristmas"/"Christmas"
// share a code. Written from the published algorithm; no dependency.
//
// doubleMetaphone('Schmidt') -> ['XMT', 'SMT'] (primary, alternate)

const VOWELS = new Set(['A', 'E', 'I', 'O', 'U', 'Y']);

/** [primary, alternate] codes for one word. Non-letters are ignored. */
export function doubleMetaphone(input: unknown): [primary: string, alternate: string] {
  const value = String(input ?? '')
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .toUpperCase().replace(/[^A-Z]/g, '');
  if (!value) return ['', ''];
  // Padding so lookahead/behind never goes out of range.
  const w = value + '     ';
  const last = value.length - 1;
  let primary = '';
  let secondary = '';
  let i = 0;

  const at = (pos: number, ...subs: string[]): boolean => {
    if (pos < 0) return false;
    return subs.some((s) => w.startsWith(s, pos));
  };
  const isVowel = (pos: number): boolean => pos >= 0 && VOWELS.has(w[pos]);
  const add = (p: string, s: string = p): void => { primary += p; secondary += s; };
  // Slavo-Germanic words keep some letters other words would soften.
  const slavoGermanic = /W|K|CZ|WITZ/.test(value);

  // Skip these when at the start of the word.
  if (at(0, 'GN', 'KN', 'PN', 'WR', 'PS')) i = 1;
  // An initial X sounds like S ("Xavier").
  if (w[0] === 'X') { add('S'); i = 1; }

  while (i <= last) {
    const c = w[i];
    switch (c) {
      case 'A': case 'E': case 'I': case 'O': case 'U': case 'Y':
        if (i === 0) add('A'); // vowels only count at the start
        i += 1;
        break;

      case 'B':
        add('P');
        i += w[i + 1] === 'B' ? 2 : 1;
        break;

      case 'C':
        // Various Germanic: "bacher", "macher"
        if (i > 1 && !isVowel(i - 2) && at(i - 1, 'ACH') && w[i + 2] !== 'I'
            && (w[i + 2] !== 'E' || at(i - 2, 'BACHER', 'MACHER'))) {
          add('K'); i += 2; break;
        }
        if (i === 0 && at(i, 'CAESAR')) { add('S'); i += 2; break; }
        if (at(i, 'CHIA')) { add('K'); i += 2; break; } // "Chianti"
        if (at(i, 'CH')) {
          if (i > 0 && at(i, 'CHAE')) { add('K', 'X'); i += 2; break; } // "Michael"
          // Greek roots at the start: "chemistry", "chorus"
          if (i === 0 && (at(i + 1, 'HARAC', 'HARIS') || at(i + 1, 'HOR', 'HYM', 'HIA', 'HEM'))
              && !at(0, 'CHORE')) { add('K'); i += 2; break; }
          // Germanic, Greek, or otherwise "CH" for "kh" sound
          if (at(0, 'VAN ', 'VON ', 'SCH') || at(i - 2, 'ORCHES', 'ARCHIT', 'ORCHID')
              || at(i + 2, 'T', 'S')
              || ((at(i - 1, 'A', 'O', 'U', 'E') || i === 0)
                && at(i + 2, 'L', 'R', 'N', 'M', 'B', 'H', 'F', 'V', 'W', ' '))) {
            add('K');
          } else if (i > 0) {
            if (at(0, 'MC')) add('K'); // "McHugh"
            else add('X', 'K');
          } else {
            add('X');
          }
          i += 2; break;
        }
        if (at(i, 'CZ') && !at(i - 2, 'WICZ')) { add('S', 'X'); i += 2; break; } // "Czerny"
        if (at(i + 1, 'CIA')) { add('X'); i += 3; break; } // "focaccia"
        // Double C, but not "McClellan"
        if (at(i, 'CC') && !(i === 1 && w[0] === 'M')) {
          if (at(i + 2, 'I', 'E', 'H') && !at(i + 2, 'HU')) {
            if ((i === 1 && w[0] === 'A') || at(i - 1, 'UCCEE', 'UCCES')) add('KS'); // "accident"
            else add('X'); // "bacci", "bertucci"
            i += 3; break;
          }
          add('K'); i += 2; break; // Pierce's rule
        }
        if (at(i, 'CK', 'CG', 'CQ')) { add('K'); i += 2; break; }
        if (at(i, 'CI', 'CE', 'CY')) {
          if (at(i, 'CIO', 'CIE', 'CIA')) add('S', 'X'); // Italian vs English
          else add('S');
          i += 2; break;
        }
        add('K');
        if (at(i + 1, ' C', ' Q', ' G')) i += 3; // "Mac Caffrey", "Mac Gregor"
        else if (at(i + 1, 'C', 'K', 'Q') && !at(i + 1, 'CE', 'CI')) i += 2;
        else i += 1;
        break;

      case 'D':
        if (at(i, 'DG')) {
          if (at(i + 2, 'I', 'E', 'Y')) { add('J'); i += 3; } // "edge"
          else { add('TK'); i += 2; } // "Edgar"
          break;
        }
        add('T');
        i += at(i, 'DT', 'DD') ? 2 : 1;
        break;

      case 'F':
        add('F');
        i += w[i + 1] === 'F' ? 2 : 1;
        break;

      case 'G':
        if (w[i + 1] === 'H') {
          if (i > 0 && !isVowel(i - 1)) { add('K'); i += 2; break; }
          if (i === 0) {
            // "ghislane", "ghiradelli"
            if (w[i + 2] === 'I') add('J'); else add('K');
            i += 2; break;
          }
          // Parker's rule (with some further refinements): "hugh"
          if ((i > 1 && at(i - 2, 'B', 'H', 'D')) || (i > 2 && at(i - 3, 'B', 'H', 'D'))
              || (i > 3 && at(i - 4, 'B', 'H'))) { i += 2; break; }
          // "laugh", "McLaughlin", "cough", "gough", "rough", "tough"
          if (i > 2 && w[i - 1] === 'U' && at(i - 3, 'C', 'G', 'L', 'R', 'T')) add('F');
          else if (i > 0 && w[i - 1] !== 'I') add('K');
          i += 2; break;
        }
        if (w[i + 1] === 'N') {
          if (i === 1 && isVowel(0) && !slavoGermanic) add('KN', 'N');
          else if (!at(i + 2, 'EY') && w[i + 1] !== 'Y' && !slavoGermanic) add('N', 'KN');
          else add('KN');
          i += 2; break;
        }
        if (at(i + 1, 'LI') && !slavoGermanic) { add('KL', 'L'); i += 2; break; } // "tagliaro"
        // -ges-, -gep-, -gel-, -gie- at the beginning
        if (i === 0 && (w[i + 1] === 'Y' || at(i + 1, 'ES', 'EP', 'EB', 'EL', 'EY', 'IB', 'IL', 'IN', 'IE', 'EI', 'ER'))) {
          add('K', 'J'); i += 2; break;
        }
        // -ger-, -gy-
        if ((at(i + 1, 'ER') || w[i + 1] === 'Y') && !at(0, 'DANGER', 'RANGER', 'MANGER')
            && !at(i - 1, 'E', 'I') && !at(i - 1, 'RGY', 'OGY')) {
          add('K', 'J'); i += 2; break;
        }
        // Italian: "biaggi"
        if (at(i + 1, 'E', 'I', 'Y') || at(i - 1, 'AGGI', 'OGGI')) {
          if (at(0, 'VAN ', 'VON ', 'SCH') || at(i + 1, 'ET')) add('K'); // Germanic
          else if (at(i + 1, 'IER ')) add('J');
          else add('J', 'K');
          i += 2; break;
        }
        add('K');
        i += w[i + 1] === 'G' ? 2 : 1;
        break;

      case 'H':
        // Only keep if first and before a vowel, or between two vowels.
        if ((i === 0 || isVowel(i - 1)) && isVowel(i + 1)) { add('H'); i += 2; }
        else i += 1;
        break;

      case 'J':
        if (at(i, 'JOSE') || at(0, 'SAN ')) { // Spanish "Jose", "San Jacinto"
          if ((i === 0 && w[i + 4] === ' ') || at(0, 'SAN ')) add('H');
          else add('J', 'H');
          i += 1; break;
        }
        if (i === 0 && !at(i, 'JOSE')) add('J', 'A'); // "Yankelovich", "Jankelowicz"
        else if (isVowel(i - 1) && !slavoGermanic && (w[i + 1] === 'A' || w[i + 1] === 'O')) add('J', 'H');
        else if (i === last) add('J', '');
        else if (!at(i + 1, 'L', 'T', 'K', 'S', 'N', 'M', 'B', 'Z') && !at(i - 1, 'S', 'K', 'L')) add('J');
        i += w[i + 1] === 'J' ? 2 : 1;
        break;

      case 'K':
        add('K');
        i += w[i + 1] === 'K' ? 2 : 1;
        break;

      case 'L':
        if (w[i + 1] === 'L') {
          // Spanish: "cabrillo", "gallegos"
          if ((i === last - 2 && at(i - 1, 'ILLO', 'ILLA', 'ALLE'))
              || ((at(last - 1, 'AS', 'OS') || at(last, 'A', 'O')) && at(i - 1, 'ALLE'))) {
            add('L', ''); i += 2; break;
          }
          add('L'); i += 2; break;
        }
        add('L'); i += 1;
        break;

      case 'M':
        add('M');
        // "dumb", "thumb"
        if ((at(i - 1, 'UMB') && (i + 1 === last || at(i + 2, 'ER'))) || w[i + 1] === 'M') i += 2;
        else i += 1;
        break;

      case 'N':
        add('N');
        i += w[i + 1] === 'N' ? 2 : 1;
        break;

      case 'P':
        if (w[i + 1] === 'H') { add('F'); i += 2; break; }
        add('P');
        i += at(i + 1, 'P', 'B') ? 2 : 1; // "Campbell", "raspberry"
        break;

      case 'Q':
        add('K');
        i += w[i + 1] === 'Q' ? 2 : 1;
        break;

      case 'R':
        // French: "Rogier", but not "Hochmeier"
        if (i === last && !slavoGermanic && at(i - 2, 'IE') && !at(i - 4, 'ME', 'MA')) add('', 'R');
        else add('R');
        i += w[i + 1] === 'R' ? 2 : 1;
        break;

      case 'S':
        if (at(i - 1, 'ISL', 'YSL')) { i += 1; break; } // "island", "carlysle"
        if (i === 0 && at(i, 'SUGAR')) { add('X', 'S'); i += 1; break; }
        if (at(i, 'SH')) {
          if (at(i + 1, 'HEIM', 'HOEK', 'HOLM', 'HOLZ')) add('S'); // Germanic
          else add('X');
          i += 2; break;
        }
        if (at(i, 'SIO', 'SIA') || at(i, 'SIAN')) { // Italian and Armenian
          if (!slavoGermanic) add('S', 'X'); else add('S');
          i += 3; break;
        }
        // German and anglicisations: "Smith"/"Schmidt", "Snider"/"Schneider"
        if ((i === 0 && at(i + 1, 'M', 'N', 'L', 'W')) || at(i + 1, 'Z')) {
          add('S', 'X');
          i += at(i + 1, 'Z') ? 2 : 1;
          break;
        }
        if (at(i, 'SC')) {
          if (w[i + 2] === 'H') {
            // Dutch origin: "school", "schooner"
            if (at(i + 3, 'OO', 'ER', 'EN', 'UY', 'ED', 'EM')) {
              if (at(i + 3, 'ER', 'EN')) add('X', 'SK'); // "Schermerhorn", "Schenker"
              else add('SK');
              i += 3; break;
            }
            if (i === 0 && !isVowel(3) && w[3] !== 'W') add('X', 'S');
            else add('X');
            i += 3; break;
          }
          if (at(i + 2, 'I', 'E', 'Y')) { add('S'); i += 3; break; }
          add('SK'); i += 3; break;
        }
        // French: "resnais", "artois"
        if (i === last && at(i - 2, 'AI', 'OI')) add('', 'S');
        else add('S');
        i += at(i + 1, 'S', 'Z') ? 2 : 1;
        break;

      case 'T':
        if (at(i, 'TION')) { add('X'); i += 3; break; }
        if (at(i, 'TIA', 'TCH')) { add('X'); i += 3; break; }
        if (at(i, 'TH') || at(i, 'TTH')) {
          // "Thomas", "Thames", or Germanic
          if (at(i + 2, 'OM', 'AM') || at(0, 'VAN ', 'VON ', 'SCH')) add('T');
          else add('0', 'T'); // '0' stands for the "th" sound
          i += 2; break;
        }
        add('T');
        i += at(i + 1, 'T', 'D') ? 2 : 1;
        break;

      case 'V':
        add('F');
        i += w[i + 1] === 'V' ? 2 : 1;
        break;

      case 'W':
        if (at(i, 'WR')) { add('R'); i += 2; break; } // can also be in the middle
        if (i === 0 && (isVowel(i + 1) || at(i, 'WH'))) {
          // "Wasserman" should match "Vasserman"
          if (isVowel(i + 1)) add('A', 'F'); else add('A');
        }
        // "Arnow" should match "Arnoff"
        if ((i === last && isVowel(i - 1)) || at(i - 1, 'EWSKI', 'EWSKY', 'OWSKI', 'OWSKY') || at(0, 'SCH')) {
          add('', 'F'); i += 1; break;
        }
        if (at(i, 'WICZ', 'WITZ')) { add('TS', 'FX'); i += 4; break; } // Polish
        i += 1;
        break;

      case 'X':
        // French: "breaux"
        if (!(i === last && (at(i - 3, 'IAU', 'EAU') || at(i - 2, 'AU', 'OU')))) add('KS');
        i += at(i + 1, 'C', 'X') ? 2 : 1;
        break;

      case 'Z':
        if (w[i + 1] === 'H') { add('J'); i += 2; break; } // Chinese pinyin: "Zhao"
        if (at(i + 1, 'ZO', 'ZI', 'ZA') || (slavoGermanic && i > 0 && w[i - 1] !== 'T')) add('S', 'TS');
        else add('S');
        i += w[i + 1] === 'Z' ? 2 : 1;
        break;

      default:
        i += 1;
    }
  }
  return [primary, secondary];
}

/** Do two words share a Double Metaphone code (primary or alternate)? */
export function soundsAlike(a: unknown, b: unknown): boolean | '' {
  const [pa, sa] = doubleMetaphone(a);
  const [pb, sb] = doubleMetaphone(b);
  if (!pa && !sa) return false;
  return pa === pb || pa === sb || (sa && (sa === pb || sa === sb));
}
