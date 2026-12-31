// Krillmas pixel art: every sprite is a grid of characters plus a palette.
// spriteSVG() turns one into crisp inline SVG for the page; spriteCanvas() into a canvas for the scene.

export interface Sprite {
  palette: Record<string, string>;
  rows: string[];
}

const P: Record<string, string> = {
  // krill
  R: '#ff4d6d', r: '#b8304f', p: '#ff9aae', a: '#ff8fa3', l: '#d23a5c',
  W: '#ffffff', K: '#1a0d1a',
  // santa hat
  H: '#e8263b', h: '#a3162b', w: '#f2f2f2',
};

export const SPRITES = {
  // The mascot: a krill in a Santa hat, facing left.
  krill: {
    palette: P,
    rows: [
      '.......hHHHHHw....................',
      '......hHHHHHHHw...................',
      '.....hHHHHHHHH....................',
      '....wwwwwwwwwww...................',
      'a...RRppppRRRRRR..................',
      '.aaRRWWRRRRRRrRRRRR...............',
      '...RRWKRRRRRRrRRRRrRRRRR..........',
      'aaaRRRRRRRRRRrRRRRrRRRRrRRR.......',
      '...pRRRRRRRRRrRRRRrRRRRrRRRRrR....',
      '....pRRRRRRRRrRRRRrRRRRrRRRRrRRR..',
      '.....rRRRRRRRrRRRRrRRRRrRRRRrRRRR.',
      '......rrRRRRRRRRRRRRRRRRRRRRRRRRRR',
      '.......l.rrrrRRRRRRRRRRRRRRRRRRRRR',
      '......l.l.l..l.rrrrrrrrrrRRRRRRRRR',
      '.....l.l.l..l..l.l.l.......rRRRRR.',
      '....l.l.l..l..l.l.l.........rRRR..',
      '............................RR.RR.',
      '...........................RRR.RRR',
      '..........................RRR...RR',
    ],
  },
  // Small krill without a hat: the One in a Krillmas tier.
  krillTier: {
    palette: P,
    rows: [
      'a.............',
      '.aRRRR........',
      '..RWKRRRR.....',
      'aRRRRRRRRRR...',
      '..rRRRRpRRRRR.',
      '...l.l.rrrRRRR',
      '..l.l.l....RRR',
      '..........RR.R',
    ],
  },
  // Tiny krill in a hat, riding the boat.
  krillMini: {
    palette: P,
    rows: [
      '...hHHw......',
      '..wwwww......',
      '.RRWKRRRR....',
      'RRRRRRRRRRR..',
      '.rRRRRRRRRRR.',
      '..l.l.l.rRRRR',
      '..........R.R',
    ],
  },
  plankton: {
    palette: { X: '#a3abb8', x: '#646c7a' },
    rows: [
      '...X.....',
      '..XXX..x.',
      '...X.....',
      '......X..',
      '.x...XXX.',
      '......X..',
      '..X......',
      '.XXX...x.',
      '..X......',
    ],
  },
  school: {
    palette: { F: '#4fd8e8', K: '#06202a' },
    rows: [
      '..FFF.F.......',
      '.FKFFFF.......',
      '..FFF.F.FFF.F.',
      '.......FKFFFF.',
      '..FFF.F.FFF.F.',
      '.FKFFFF.......',
      '..FFF.F.......',
    ],
  },
  rare: {
    palette: { F: '#ff5c5c', s: '#b8323a', K: '#2a0a0e', w: '#ffe0e0' },
    rows: [
      '.....FF......',
      '....FFFF....F',
      '..FFFFFFFF.FF',
      '.FKFFsFsFFFFF',
      'FFwFFsFsFFFF.',
      '.FFFFsFsFFFFF',
      '..FFFFFFFF.FF',
      '....FFFF....F',
    ],
  },
  angler: {
    palette: { A: '#a98bff', a: '#6b4fc8', K: '#160d33', W: '#f3eeff', Y: '#fff3a0', y: '#ffd84d', l: '#6b4fc8' },
    rows: [
      '..y...........',
      '.yYy..........',
      '..y.l.........',
      '....l.........',
      '.....lAAAA....',
      '...AAAAAAAAA.A',
      '..AAKAAAAAAAAA',
      '.AAAAAAaAAAAA.',
      '.WAWAWAaAAAAAA',
      '..AAAAAAAAAA.A',
      '....AAAAAA....',
    ],
  },
  none: {
    palette: { X: '#56627e' },
    rows: [
      '..XX.XX..',
      '.........',
      'X.......X',
      'X...X...X',
      '...XXX...',
      'X...X...X',
      'X.......X',
      '.........',
      '..XX.XX..',
    ],
  },
  // The boat (silhouette), bow on the right. Lights are added by the scene.
  boat: {
    palette: { B: '#090d16', b: '#1b2436', M: '#090d16', F: '#ff4d6d', f: '#b8304f', Y: '#ffcf6b', G: '#2f8f4e', g: '#1d5e34', S: '#ffd84d', T: '#3a2416' },
    rows: [
      '............FFF..........................',
      '............MFFFF........................',
      '............MFFf.........................',
      '............M............................',
      '............M............................',
      '............M............................',
      '............M.........S..................',
      '............M........GGG.................',
      '............M.......GGgGG................',
      '.....BBBBBBBMBB....GgGGGGG...............',
      '.....BYYBYYBMYB...GGGGgGGGG...........BB.',
      '.....BYYBYYBBYB......TT..............BBB.',
      '.....BBBBBBBBBB......TT.............BBBB.',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      '.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB.',
      '..BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB..',
      '...BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB...',
      '.....BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB.....',
    ],
  },
  // A coral Christmas tree for the krill's party in the deep (lights and star are added by the scene).
  coralTree: {
    palette: { G: '#2aa38a', g: '#1b6f5f', d: '#124a40', T: '#7a3b52', t: '#4f2335' },
    rows: [
      '.................',
      '.................',
      '........G........',
      '.......gGG.......',
      '......GGGGg......',
      '.....dgGGGGG.....',
      '......dGGdg......',
      '.....ggGGGdG.....',
      '....GGGGGggGG....',
      '...GdgGGGGGGGg...',
      '..GGGdGGdgGGGGG..',
      '....ggGGGdGGd....',
      '...GGGGGggGGGd...',
      '..GdgGGGGGGGggG..',
      '.GGGdGGdgGGGGGGG.',
      'GGGggGGGdGGdgGGGG',
      '.ddddddddddddddd.',
      '.......TTT.......',
      '.......TtT.......',
    ],
  },
  fish: {
    palette: { S: '#000000' },
    rows: [
      '..SSSS.S',
      '.SSSSSSS',
      '..SSSS.S',
    ],
  },
  jelly: {
    palette: { J: '#ff8fd0', j: '#b85c9c', w: '#ffd6ef' },
    rows: [
      '..JJJ..',
      '.JwJJJ.',
      'JJJJJJJ',
      'JjJjJjJ',
      '.j.j.j.',
      '.j..j..',
      'j..j..j',
    ],
  },
  chest: {
    palette: { B: '#6b3f1d', b: '#4a2a12', Y: '#ffd84d', y: '#c99a2e', K: '#1a0f06' },
    rows: [
      '.bbbbbbbbbb.',
      'bBBBBYYBBBBb',
      'bBBBBYYBBBBb',
      'yyyyyKKyyyyy',
      'bBBBBYYBBBBb',
      'bBBBBBBBBBBb',
      'bbbbbbbbbbbb',
    ],
  },
  // UI icons (drawn in currentColor)
  iconSoundOn: {
    palette: { X: 'currentColor' },
    rows: [
      '....X.....',
      '...XX..X..',
      'XXXXX...X.',
      'XXXXX.X.X.',
      'XXXXX.X.X.',
      'XXXXX...X.',
      '...XX..X..',
      '....X.....',
    ],
  },
  iconSoundOff: {
    palette: { X: 'currentColor' },
    rows: [
      '....X.....',
      '...XX.....',
      'XXXXX.X..X',
      'XXXXX..XX.',
      'XXXXX..XX.',
      'XXXXX.X..X',
      '...XX.....',
      '....X.....',
    ],
  },
  iconGear: {
    palette: { X: 'currentColor' },
    rows: [
      '...X.X...',
      '.XXXXXXX.',
      '.XX...XX.',
      'XX..X..XX',
      '.X.XXX.X.',
      'XX..X..XX',
      '.XX...XX.',
      '.XXXXXXX.',
      '...X.X...',
    ],
  },
  iconMenu: {
    palette: { X: 'currentColor' },
    rows: [
      'XXXXXXXXX',
      'XXXXXXXXX',
      '.........',
      'XXXXXXXXX',
      'XXXXXXXXX',
      '.........',
      'XXXXXXXXX',
      'XXXXXXXXX',
    ],
  },
  iconTree: {
    palette: { S: '#ffd84d', G: '#3ccf7a', g: '#1d8a4e', R: '#ff4d6d', B: '#4fd8e8', T: '#8a5a2b' },
    rows: [
      '....S....',
      '...GGG...',
      '..GgRGG..',
      '...GGG...',
      '..GGBgG..',
      '.GRGGGgG.',
      '..GGGGG..',
      '.GgGGRGG.',
      'GGGBGGGgG',
      '....T....',
    ],
  },
  iconClose: {
    palette: { X: 'currentColor' },
    rows: [
      'XX.....XX',
      '.XX...XX.',
      '..XX.XX..',
      '...XXX...',
      '..XX.XX..',
      '.XX...XX.',
      'XX.....XX',
    ],
  },
} satisfies Record<string, Sprite>;

export type SpriteName = keyof typeof SPRITES;

const cache = new Map<string, string | HTMLCanvasElement>();

// Tell CSS the device pixel ratio, so svg.px can round each art pixel to whole device pixels.
// It changes with browser zoom and when the window moves to another screen.
function trackDPR() {
  const dpr = window.devicePixelRatio || 1;
  document.documentElement.style.setProperty('--dpr', String(dpr));
  matchMedia(`(resolution: ${dpr}dppx)`).addEventListener('change', trackDPR, { once: true });
}
if (typeof window !== 'undefined') trackDPR();

function grid(name: SpriteName): { s: Sprite; w: number; h: number } {
  const s: Sprite = SPRITES[name];
  const w = Math.max(...s.rows.map((r) => r.length));
  return { s, w, h: s.rows.length };
}

/** Inline SVG for a sprite. Width/height come from CSS unless `scale` is given. */
export function spriteSVG(name: SpriteName, { cls = '', scale = 0, title = '' }: { cls?: string; scale?: number; title?: string } = {}): string {
  const key = `${name}|${cls}|${scale}|${title}`;
  if (cache.has(key)) return cache.get(key) as string;
  const { s, w, h } = grid(name);
  let rects = '';
  s.rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      if (ch === '.' || ch === ' ' || !s.palette[ch]) { x += 1; continue; }
      let end = x + 1;
      while (end < row.length && row[end] === ch) end += 1;
      rects += `<rect x="${x}" y="${y}" width="${end - x}" height="1" fill="${s.palette[ch]}"/>`;
      x = end;
    }
  });
  // No scale: CSS sizes it from --w/--h and the context's --px (see svg.px in styles.css).
  const size = scale ? ` width="${w * scale}" height="${h * scale}"` : ` style="--w:${w};--h:${h}"`;
  const svg = `<svg class="px ${cls}" viewBox="0 0 ${w} ${h}"${size} shape-rendering="crispEdges" ${title ? `role="img" aria-label="${title}"` : 'aria-hidden="true" focusable="false"'}>${rects}</svg>`;
  cache.set(key, svg);
  return svg;
}

/** A 1:1 canvas of a sprite, optionally recolored with one color (for silhouettes). */
export function spriteCanvas(name: SpriteName, tint: string | null = null): HTMLCanvasElement {
  const key = `canvas|${name}|${tint}`;
  if (cache.has(key)) return cache.get(key) as HTMLCanvasElement;
  const { s, w, h } = grid(name);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  s.rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const col = s.palette[row[x]];
      if (!col || row[x] === '.') continue;
      g.fillStyle = tint || col;
      g.fillRect(x, y, 1, 1);
    }
  });
  cache.set(key, c);
  return c;
}

export function spriteSize(name: SpriteName): { w: number; h: number } {
  const { w, h } = grid(name);
  return { w, h };
}
