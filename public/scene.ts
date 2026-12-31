// Krillmas background: a low-resolution pixel world drawn on one canvas and scaled up crisply.
// Every art pixel is a whole number of device pixels, so no sprite ever has uneven pixels.
// Winter-night sky with snow, a blocky moon and a snowy Christmas village on the ridge,
// a fishing boat in Christmas lights among drifting ice floes, and an ocean that gets darker and
// stranger as the camera sinks with your depth: decorated kelp, an anglerfish with a star on its
// lure, and the krill's secret Christmas party on a ledge in the One in a Krillmas depths.

import { SPRITES, spriteCanvas, spriteSize } from './pixel.js';

const SKY = ['#121827', '#161d2e', '#1b2336', '#212a3f', '#283149', '#2f3851', '#383f59', '#424761', '#4d4f68'];
const SEA = ['#1f3956', '#1a3250', '#162b47', '#12243e', '#0f1e35', '#0c192d', '#0a1426', '#08101f', '#060c18', '#040912', '#03060d', '#020409', '#010205'];
const LIGHTS = ['#ff4d6d', '#3ccf7a', '#ffd84d', '#4fd8e8', '#ff9ad5'];
const DEEP_SCREENS = 7;          // how many screen-heights of ocean there are
const SKY_FRAC = 0.6;            // where the waterline sits at the surface

export interface SceneApi {
  setTarget(frac: number, opts?: { instant?: boolean }): void;
  refresh(): void;
}

interface Cloud { x: number; y: number; w: number; h: number; v: number; seed: number }
interface Flake { x: number; y: number; v: number; s: number; ph: number }
interface School { x: number; y: number; dir: number; v: number; fish: { dx: number; dy: number }[] }
interface Jelly { x: number; y: number; ph: number; v: number }
interface Speck { x: number; y: number; c: string; ph: number; sp: number; big: boolean }
interface Angler { x: number; y: number; v: number }
interface Floe { x: number; w: number; v: number; seed: number }
interface Kelp { x: number; y: number; h: number; ph: number; leaf: number }
// A light in the village: a warm window or street lamp, a colored bulb on a string, or a star.
interface VillageLight { x: number; y: number; kind: 'window' | 'lamp' | 'bulb' | 'star'; c: string; n: number }

export function initScene(root: HTMLElement, { reducedMotion }: { reducedMotion: () => boolean }): SceneApi {
  const canvas = root.querySelector('canvas') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;  // null is still checked just below
  if (!ctx) return { setTarget() {}, refresh() {} };

  let DEV = 4;   // device pixels per world pixel
  let W = 0; let H = 0; let skyH = 0; let deep = 0;
  let skyCanvas: HTMLCanvasElement | null = null; let seaCanvas: HTMLCanvasElement | null = null;
  let raf = 0; let running = false;
  let depth = 0; let target = 0;
  let clouds: Cloud[] = []; let flakes: Flake[] = []; let schools: School[] = []; let jellies: Jelly[] = []; let specks: Speck[] = []; let angler: Angler | null = null;
  let floes: Floe[] = []; let kelps: Kelp[] = []; let villageLights: VillageLight[] = [];
  // Lights that shine through the depth fog: drawn after it, every frame (see draw()).
  let glows: (() => void)[] = [];
  const rand = (a: number, b: number): number => a + Math.random() * (b - a);
  const ri = (a: number, b: number): number => Math.floor(rand(a, b));

  const moonX = () => Math.round(W * (W < 200 ? 0.86 : 0.78));

  /* ---------- static layers (rebuilt on resize) ---------- */

  function bandFill(g: CanvasRenderingContext2D, colors: string[], x: number, y: number, w: number, h: number): void {
    // Banded gradient with a checkerboard dither between bands: the classic pixel-art sky.
    const n = colors.length;
    for (let row = 0; row < h; row++) {
      const t = (row / h) * (n - 1);
      const i = Math.floor(t);
      const frac = t - i;
      const a = colors[i]; const b = colors[Math.min(n - 1, i + 1)];
      if (frac < 0.66) { g.fillStyle = a; g.fillRect(x, y + row, w, 1); }
      else { g.fillStyle = b; g.fillRect(x, y + row, w, 1); }
      if (frac > 0.33 && frac < 0.66) {
        g.fillStyle = b;
        for (let cx = x + (row % 2); cx < x + w; cx += 2) g.fillRect(cx, y + row, 1, 1);
      }
    }
  }

  function buildSky() {
    skyCanvas = document.createElement('canvas');
    skyCanvas.width = W; skyCanvas.height = skyH;
    const g = skyCanvas.getContext('2d')!;
    bandFill(g, SKY, 0, 0, W, skyH);
    // stars
    for (let i = 0; i < W * skyH / 260; i++) {
      const y = ri(0, skyH * 0.55);
      g.fillStyle = Math.random() < 0.2 ? '#cfd8ea' : '#6d7894';
      g.fillRect(ri(0, W), y, 1, 1);
    }
    // the moon: a blocky disc with a dithered halo
    const narrow = W < 200;
    const r = narrow ? 6 : Math.max(7, Math.round(Math.min(W, skyH) * 0.09));
    const mx = moonX(); const my = Math.round(skyH * (narrow ? 0.34 : 0.3));
    for (let y = -r * 2; y <= r * 2; y++) {
      for (let x = -r * 2; x <= r * 2; x++) {
        const d = Math.sqrt(x * x + y * y);
        if (d <= r) {
          const crater = ((x + r) * 7 + (y + r) * 13) % 23 === 0 || (Math.abs(x + r * 0.3) < r * 0.22 && Math.abs(y - r * 0.2) < r * 0.18);
          g.fillStyle = crater ? '#bfb48e' : (x + y > r * 0.6 ? '#d6caa0' : '#e9dcb0');
          g.fillRect(mx + x, my + y, 1, 1);
        } else if (d <= r * 1.5 && (x + y) % 2 === 0) {
          g.fillStyle = 'rgba(233,220,176,0.10)'; g.fillRect(mx + x, my + y, 1, 1);
        } else if (d <= r * 2 && (x + y) % 4 === 0) {
          g.fillStyle = 'rgba(233,220,176,0.05)'; g.fillRect(mx + x, my + y, 1, 1);
        }
      }
    }
    // a far mountain/ice ridge on the horizon, with snow on its crest
    const ridge: number[] = [];
    let hgt = 3;
    for (let x = 0; x < W; x++) {
      hgt += ri(-1, 2); hgt = Math.max(1, Math.min(9, hgt));
      ridge.push(hgt);
      g.fillStyle = '#2a3045'; g.fillRect(x, skyH - hgt, 1, hgt);
      g.fillStyle = '#4a5472'; g.fillRect(x, skyH - hgt, 1, 1);
    }
    g.fillStyle = '#353c55';
    for (let x = 0; x < W; x += 1) if ((x * 31) % 7 === 0) g.fillRect(x, skyH - 1, 1, 1);
    buildVillage(g, ridge);
  }

  // A snowy Christmas village on the ridge: houses with lit windows and strings of colored
  // lights along their roofs, a big town Christmas tree, snowmen, street lamps and pines.
  // Everything that glows is drawn (and twinkles) in draw(), so only its spot is kept here.
  function buildVillage(g: CanvasRenderingContext2D, ridge: number[]): void {
    villageLights = [];
    let bulbN = 0;
    const light = (x: number, y: number, kind: VillageLight['kind'], c = ''): void => {
      villageLights.push({ x, y, kind, c, n: bulbN++ });
    };
    const groundAt = (x0: number, w: number): number => {
      let top = 0; // the highest ridge under the footprint, so nothing floats
      for (let x = x0; x < x0 + w; x++) top = Math.max(top, ridge[Math.max(0, Math.min(W - 1, x))]);
      return skyH - top;
    };
    const flatten = (x0: number, w: number, base: number): void => {
      // a bit of snowy ground under the footprint, so the village sits on level snow
      for (let x = x0 - 1; x <= x0 + w; x++) {
        const top = skyH - ridge[Math.max(0, Math.min(W - 1, x))];
        if (top > base) { g.fillStyle = '#2a3045'; g.fillRect(x, base, 1, top - base); }
        g.fillStyle = '#5d6886'; g.fillRect(x, base, 1, 1);
      }
    };
    const pine = (x: number, h: number): number => {
      const base = groundAt(x - 2, 5);
      flatten(x - 2, 5, base);
      for (let r = 0; r < h; r++) {
        const half = Math.floor(((h - r) / h) * 2.6 + (r % 2 ? 0 : 0.4));
        g.fillStyle = '#1b2236'; g.fillRect(x - half, base - 1 - r, half * 2 + 1, 1);
        if (r % 2 === 1) { g.fillStyle = '#7b87a6'; g.fillRect(x - half, base - 1 - r, 1, 1); }
      }
      g.fillStyle = '#8f9bb8'; g.fillRect(x, base - h, 1, 1); // snowy tip
      return 5;
    };
    const house = (x: number, w: number, wallH: number, wall: string): number => {
      const base = groundAt(x, w);
      flatten(x, w, base);
      g.fillStyle = wall; g.fillRect(x, base - wallH, w, wallH);
      g.fillStyle = '#10141f'; g.fillRect(x + 1, base - 2, 1, 2);            // door
      // snowy pitched roof
      const roofH = Math.ceil(w / 2);
      for (let r = 0; r < roofH; r++) {
        if (w - r * 2 <= 0) break;
        g.fillStyle = r === roofH - 1 || r === 0 ? '#d4dcec' : '#a6b2cc';
        g.fillRect(x + r - (r === 0 ? 1 : 0), base - wallH - 1 - r, w - r * 2 + (r === 0 ? 2 : 0), 1);
      }
      g.fillStyle = '#2b2230'; g.fillRect(x + w - 2, base - wallH - roofH, 1, 2); // chimney
      // windows
      for (let wx = x + 3; wx < x + w - 1; wx += 2) light(wx, base - wallH + 1, 'window');
      if (wallH >= 5) for (let wx = x + 3; wx < x + w - 1; wx += 2) light(wx, base - 2, 'window');
      // a string of colored lights along the eaves
      for (let bx = x - 1; bx <= x + w; bx += 2) light(bx, base - wallH, 'bulb', LIGHTS[(bx + x) % LIGHTS.length]);
      return w;
    };
    const townTree = (x: number, h: number): number => {
      const base = groundAt(x - 4, 9);
      flatten(x - 4, 9, base);
      g.fillStyle = '#3a2416'; g.fillRect(x, base - 1, 1, 1);
      for (let r = 1; r < h; r++) {
        const half = Math.max(0, Math.floor(((h - r) / h) * 4.4 + (r % 3 === 0 ? -0.6 : 0.2)));
        g.fillStyle = r % 2 ? '#1f5a3a' : '#25704a'; g.fillRect(x - half, base - 1 - r, half * 2 + 1, 1);
        g.fillStyle = '#8f9bb8'; if (r % 3 === 1 && half > 0) g.fillRect(x - half, base - 1 - r, 1, 1);
        if (r % 2 === 0 && half > 0) {
          light(x - half + (r % 4 === 0 ? 0 : 1), base - 1 - r, 'bulb', LIGHTS[r % LIGHTS.length]);
          light(x + half - (r % 4 === 0 ? 1 : 0), base - 1 - r, 'bulb', LIGHTS[(r + 2) % LIGHTS.length]);
        }
      }
      light(x, base - h - 1, 'star');
      return 9;
    };
    const snowman = (x: number): number => {
      const base = groundAt(x - 1, 3);
      flatten(x - 1, 3, base);
      g.fillStyle = '#dfe6f2';
      g.fillRect(x - 1, base - 2, 3, 2);       // body
      g.fillRect(x, base - 3, 1, 1);           // head
      g.fillStyle = '#ff9a3c'; g.fillRect(x + 1, base - 3, 1, 1);   // carrot nose
      g.fillStyle = '#10141f'; g.fillRect(x - 1, base - 4, 3, 1); g.fillRect(x, base - 5, 1, 1); // hat
      g.fillStyle = '#c23a55'; g.fillRect(x - 1, base - 3, 1, 1);   // scarf
      return 3;
    };
    const lamp = (x: number): number => {
      const base = groundAt(x, 1);
      flatten(x, 1, base);
      g.fillStyle = '#10141f'; g.fillRect(x, base - 5, 1, 5);
      light(x, base - 6, 'lamp');
      return 1;
    };
    const WALLS = ['#2a2438', '#22293d', '#2d2a3a', '#262f45'];
    const place = (cx: number, plan: string): void => {
      let x = Math.round(cx);
      for (const p of plan) {
        if (p === 'p') x += pine(x + 2, ri(6, 10)) + 1;
        else if (p === 'h') x += house(x, ri(7, 11), ri(4, 6), WALLS[ri(0, WALLS.length)]) + ri(2, 4);
        else if (p === 'T') x += townTree(x + 4, ri(13, 16)) + 2;
        else if (p === 's') x += snowman(x + 1) + 2;
        else if (p === 'l') x += lamp(x) + 2;
      }
    };
    if (W < 200) place(W * 0.45, 'hsTlh');
    else {
      // The title and buttons cover the middle (about 37-63% of the width), so the main village
      // with the town tree sits on the right, under the moon, and a small hamlet left of center.
      place(W * 0.28, 'php'); place(W * 0.65, 'hlsTshlhp'); place(W * 0.93, 'ps');
    }
  }

  function buildSea() {
    seaCanvas = document.createElement('canvas');
    seaCanvas.width = W; seaCanvas.height = deep;
    const g = seaCanvas.getContext('2d')!;
    bandFill(g, SEA, 0, 0, W, deep);
    // light shafts near the surface
    for (let i = 0; i < 5; i++) {
      const x0 = ri(0, W); const len = ri(H * 0.4, H * 0.9); const wdt = ri(3, 8);
      for (let y = 0; y < len; y++) {
        const a = 0.06 * (1 - y / len);
        g.fillStyle = `rgba(140,190,230,${a.toFixed(3)})`;
        g.fillRect(Math.round(x0 + y * 0.35), y, wdt, 1);
      }
    }
    // sea floor at the very bottom
    const floor = deep - 8;
    g.fillStyle = '#05070c';
    let hgt = 4;
    for (let x = 0; x < W; x++) {
      hgt += ri(-1, 2); hgt = Math.max(2, Math.min(10, hgt));
      g.fillRect(x, floor - hgt + 8, 1, hgt + 8);
    }
    // the ledge where the krill hold their secret Christmas party (see drawParty)
    const py = partyY();
    const lx = partyX();
    let bump = 0;
    for (let x = lx - 3; x < W; x++) {
      const k = Math.max(0, (x - lx) / Math.max(1, W - lx));
      bump = Math.max(-1, Math.min(1, bump + ri(-1, 2)));
      const lip = x < lx ? lx - x : 0;            // a rounded front edge
      const thick = Math.round(5 + k * 16 + bump) - lip * 2;
      if (thick <= 0) continue;
      g.fillStyle = '#16213a'; g.fillRect(x, py + lip, 1, thick);
      g.fillStyle = '#3a4c74'; g.fillRect(x, py + lip, 1, 1);
      if ((x * 7) % 5 === 0) { g.fillStyle = '#22304f'; g.fillRect(x, py + lip + 2 + ((x * 3) % 4), 1, 1); }
    }
    // presents under the tree
    const gifts: [number, string, string][] = [[-12, '#c23a55', '#ffd84d'], [-8, '#4a7fd6', '#ff9ad5'], [9, '#2f8f4e', '#ff9ad5'], [13, '#c23a55', '#ffd84d']];
    const tx = partyTreeX();
    for (const [dx, box, ribbon] of gifts) {
      g.fillStyle = box; g.fillRect(tx + dx, py - 3, 3, 3);
      g.fillStyle = ribbon; g.fillRect(tx + dx + 1, py - 3, 1, 3); g.fillRect(tx + dx, py - 2, 3, 1);
    }
    const chest = spriteCanvas('chest');
    g.drawImage(chest, Math.round(W * 0.62), floor - 4);
    // a faint glow around the chest (the Pirate Token is down here)
    for (let y = -10; y < 12; y++) {
      for (let x = -14; x < 26; x++) {
        if ((x + y) % 2) continue;
        const d = Math.hypot(x - 6, y - 2);
        if (d < 13) { g.fillStyle = `rgba(255,216,77,${(0.07 * (1 - d / 13)).toFixed(3)})`; g.fillRect(Math.round(W * 0.62) + x, floor - 4 + y, 1, 1); }
      }
    }
  }

  function populate() {
    clouds = Array.from({ length: Math.max(4, Math.round(W / 70)) }, (_, i) => makeCloud(i));
    flakes = Array.from({ length: Math.round((W * skyH) / 260) }, () => ({ x: rand(0, W), y: rand(-skyH, 0), v: rand(0.06, 0.2), s: Math.random() < 0.15 ? 2 : 1, ph: rand(0, 6) }));
    schools = Array.from({ length: Math.round(W / 45) + 3 }, () => makeSchool());
    jellies = Array.from({ length: 4 }, () => ({ x: rand(0, W), y: rand(H * 1.0, H * 3.4), ph: rand(0, 6), v: rand(0.02, 0.05) }));
    specks = Array.from({ length: Math.round(W * DEEP_SCREENS * 0.5) }, () => {
      const y = H * 1.2 + Math.pow(Math.random(), 0.6) * (deep - H * 1.4);
      const c = ['#4fd8e8', '#b49cff', '#3ccf7a', '#ff9ad5'][ri(0, 4)];
      return { x: rand(0, W), y, c, ph: rand(0, 6), sp: rand(0.5, 1.6), big: Math.random() < 0.12 };
    });
    angler = { x: W * 0.3, y: deep - H * 0.55, v: 0.04 };
    floes = Array.from({ length: Math.max(3, Math.round(W / 110)) }, () => {
      const dir = Math.random() < 0.5 ? -1 : 1;
      return { x: rand(0, W), w: ri(6, 15), v: rand(0.008, 0.025) * dir, seed: ri(0, 1000) };
    });
    // kelp grows on the side walls between the twilight zone and the party ledge
    kelps = Array.from({ length: Math.max(8, Math.round(W / 24)) }, (_, i) => {
      const left = i % 2 === 0;
      const edge = Math.max(10, W * 0.1);
      return { x: Math.round(left ? rand(5, edge) : rand(W - edge, W - 5)), y: Math.round(rand(H * 1.25, H * 4.5)), h: ri(16, 34), ph: rand(0, 6), leaf: ri(5, 8) };
    });
  }

  // The krill's Christmas party: on a ledge that first comes into view around the
  // One in a Krillmas depths of the bearing (about 4,500 m).
  const partyY = (): number => Math.round(H * 4.72);
  const partyX = (): number => Math.round(W - Math.max(64, W * 0.32));
  const partyTreeX = (): number => partyX() + Math.round((W - partyX()) * 0.45);

  function makeCloud(i: number): Cloud {
    const w = ri(18, 46);
    return { x: rand(-20, W), y: rand(skyH * 0.08, skyH * 0.62), w, h: ri(4, 8), v: rand(0.01, 0.04) * (i % 2 ? 1 : 0.6), seed: ri(0, 1000) };
  }

  function makeSchool(): School {
    const count = ri(4, 10);
    const y = rand(10, H * 3.2);
    const dir = Math.random() < 0.5 ? -1 : 1;
    return { x: rand(0, W), y, dir, v: rand(0.05, 0.16) * dir, fish: Array.from({ length: count }, () => ({ dx: ri(-14, 14), dy: ri(-6, 6) })) };
  }

  function resize() {
    // Size from the #scene box itself (CSS height 100lvh), not window.innerHeight, which
    // changes whenever iOS Safari's toolbar moves. And only rebuild when the size really changes:
    // a rebuild re-randomizes the stars, clouds, hills and snow.
    const cssW = root.clientWidth || window.innerWidth;
    const cssH = root.clientHeight || window.innerHeight;
    const dpr = window.devicePixelRatio || 1;
    const phone = cssW < 700;
    // ~3 CSS px per pixel on phones, 4 elsewhere, rounded to whole device pixels
    const dev = Math.max(1, Math.round((phone ? 3 : 4) * dpr));
    // whole pixels only: the canvas runs a little past the right/bottom edge (#scene clips it)
    const w = Math.ceil((cssW * dpr) / dev);
    const h = Math.ceil((cssH * dpr) / dev);
    if (w === W && h === H && dev === DEV) return;
    DEV = dev; W = w; H = h;
    canvas.width = W; canvas.height = H;
    canvas.style.width = `${(W * DEV) / dpr}px`;
    canvas.style.height = `${(H * DEV) / dpr}px`;
    skyH = Math.round(H * SKY_FRAC) + 30;
    deep = Math.round(H * DEEP_SCREENS);
    buildSky(); buildSea(); populate();
    draw(performance.now(), false);
  }

  /* ---------- per frame ---------- */

  function drawCloud(cl: Cloud, sy: number): void {
    const { x, y, w, h, seed } = cl;
    const yy = Math.round(sy + y);
    const xx = Math.round(x);
    for (let row = 0; row < h; row++) {
      const inset = Math.round(Math.abs(row - h * 0.6) * 1.6) + ((seed + row * 7) % 3);
      const col = row === 0 ? '#56617d' : row < 2 ? '#47506b' : row > h - 2 ? '#2b3249' : '#3a4360';
      ctx.fillStyle = col;
      ctx.fillRect(xx + inset, yy + row, Math.max(2, w - inset * 2), 1);
    }
    // a second puff on top
    const pw = Math.round(w * 0.45);
    const px = xx + Math.round(w * 0.2) + (seed % 6);
    for (let row = 0; row < Math.round(h * 0.7); row++) {
      const inset = Math.round(Math.abs(row - h * 0.5) * 1.4);
      ctx.fillStyle = row === 0 ? '#56617d' : '#47506b';
      ctx.fillRect(px + inset, yy - Math.round(h * 0.6) + row, Math.max(2, pw - inset * 2), 1);
    }
  }

  function waveRaw(x: number, t: number): number {
    return Math.sin(x * 0.16 + t * 0.0016) * 1.1 + Math.sin(x * 0.045 - t * 0.0009) * 1.2;
  }
  function waveAt(x: number, t: number): number { return Math.round(waveRaw(x, t)); }

  // move = how many 60 Hz ticks of motion to apply (0 = draw a still frame).
  function draw(t: number, move: number | boolean = 1): void {
    move = Number(move) || 0;
    if (move) depth += (target - depth) * (1 - Math.pow(0.975, move));
    else depth = target;
    ctx.imageSmoothingEnabled = false;
    // camera: top of the screen in world rows (waterline is world row 0)
    const camTop = Math.round(-H * SKY_FRAC + depth * (deep - H * (1 - SKY_FRAC) - H * 0.45));
    const sy = -camTop; // screen y of world row 0

    ctx.fillStyle = '#010205';
    ctx.fillRect(0, 0, W, H);

    glows = [];

    // sky
    if (sy > 0) {
      ctx.drawImage(skyCanvas!, 0, sy - skyH);
      // village lights: warm windows and lamps, chasing strings of bulbs, the town tree's star
      for (const l of villageLights) {
        const yy = sy - skyH + l.y;
        if (yy < 1 || yy >= H) continue;
        if (l.kind === 'window') {
          const on = Math.sin(t / 1900 + l.n * 7.3) > -0.85;
          ctx.fillStyle = on ? '#ffcf6b' : '#5a4a2a';
        } else if (l.kind === 'lamp') {
          ctx.globalAlpha = 0.25; ctx.fillStyle = '#ffe39a'; ctx.fillRect(l.x - 1, yy - 1, 3, 3); ctx.globalAlpha = 1;
          ctx.fillStyle = '#fff1c2';
        } else if (l.kind === 'bulb') {
          if ((Math.floor(t / 520) + l.n) % 3 === 0) continue;
          ctx.fillStyle = l.c;
        } else {
          const tw = 0.75 + 0.25 * Math.sin(t / 500);
          ctx.globalAlpha = tw; ctx.fillStyle = '#ffd84d';
          ctx.fillRect(l.x - 1, yy, 3, 1); ctx.fillRect(l.x, yy - 1, 1, 3);
          ctx.globalAlpha = 1; ctx.fillStyle = '#fff6c4';
        }
        ctx.fillRect(l.x, yy, 1, 1);
      }
      for (const cl of clouds) {
        if (move) { cl.x += cl.v * move; if (cl.x > W + 10) { Object.assign(cl, makeCloud(0)); cl.x = -cl.w - 20; } }
        drawCloud(cl, sy - skyH);
      }
      // snow
      for (const f of flakes) {
        if (move) {
          f.y += f.v * move; f.x += Math.sin(t / 1400 + f.ph) * 0.05 * move;
          if (f.y > 0) { f.y = -skyH + rand(0, 10); f.x = rand(0, W); }
        }
        const fy = Math.round(sy + f.y);
        if (fy < 0 || fy >= sy - 1) continue;
        ctx.fillStyle = f.s > 1 ? '#e8eef8' : 'rgba(220,230,245,0.75)';
        ctx.fillRect(Math.round(f.x), fy, f.s, f.s);
      }
    }

    // sea
    if (sy < H) {
      ctx.drawImage(seaCanvas!, 0, sy);
      // waves: fill crests above row 0, cut troughs below it, add a highlight
      if (sy > -6) {
        for (let x = 0; x < W; x++) {
          const wv = waveAt(x, t);
          if (wv < 0) { ctx.fillStyle = SEA[0]; ctx.fillRect(x, sy + wv, 1, -wv); }
          else if (wv > 0) { ctx.fillStyle = SKY[SKY.length - 1]; ctx.fillRect(x, sy, 1, wv); }
          ctx.fillStyle = (x + Math.round(t / 220)) % 9 === 0 ? '#b9cbe3' : '#5f7fa6';
          ctx.fillRect(x, sy + wv, 1, 1);
        }
        // moonlight glints on the water
        const mx = moonX();
        for (let i = 0; i < 7; i++) {
          const gy = sy + 3 + i * 2;
          const gw = Math.max(1, 6 - i + Math.round(Math.sin(t / 400 + i) * 2));
          ctx.fillStyle = `rgba(233,220,176,${(0.35 - i * 0.04).toFixed(2)})`;
          ctx.fillRect(mx - Math.round(gw / 2) + Math.round(Math.sin(t / 700 + i * 2) * 2), gy, gw, 1);
        }
        // small ice floes riding the waves
        for (const f of floes) {
          if (move) { f.x += f.v * move; if (f.x < -f.w - 4) f.x = W + 4; else if (f.x > W + 4) f.x = -f.w - 4; }
          const fx = Math.round(f.x);
          const fy = sy + Math.round(waveRaw(fx + f.w / 2, t)) - 1;
          ctx.fillStyle = 'rgba(150,185,220,0.35)'; ctx.fillRect(fx + 1, fy + 2, f.w - 2, 2);  // under the water
          ctx.fillStyle = '#b7c6dc'; ctx.fillRect(fx, fy + 1, f.w, 1);
          ctx.fillStyle = '#e6eef9'; ctx.fillRect(fx + 1 + (f.seed % 2), fy, f.w - 2 - (f.seed % 3), 1);
          if (f.w > 10) { ctx.fillStyle = '#f5f9ff'; ctx.fillRect(fx + 2 + (f.seed % 4), fy - 1, 3 + (f.seed % 3), 1); }
        }
      }

      // fish schools (dark silhouettes near the top, invisible in the dark)
      const fishImg = spriteCanvas('fish', 'rgba(3,7,15,0.55)');
      for (const s of schools) {
        if (move) {
          s.x += s.v * move;
          if (s.x < -40) s.x = W + 40; else if (s.x > W + 40) s.x = -40;
        }
        const yy = sy + s.y;
        if (yy < -20 || yy > H + 20) continue;
        for (const f of s.fish) {
          const fx = Math.round(s.x + f.dx + Math.sin(t / 900 + f.dy) * 1);
          const fy = Math.round(yy + f.dy);
          if (s.dir > 0) {
            ctx.save(); ctx.translate(fx + 8, fy); ctx.scale(-1, 1); ctx.drawImage(fishImg, 0, 0); ctx.restore();
          } else ctx.drawImage(fishImg, fx, fy);
        }
      }

      // jellyfish in the twilight zone
      const jelly = spriteCanvas('jelly');
      for (const j of jellies) {
        if (move) { j.y -= j.v * move; if (j.y < H * 0.8) j.y = H * 3.4; }
        const yy = Math.round(sy + j.y + Math.sin(t / 1300 + j.ph) * 2);
        if (yy < -10 || yy > H + 10) continue;
        ctx.globalAlpha = 0.55 + 0.25 * Math.sin(t / 900 + j.ph);
        ctx.drawImage(jelly, Math.round(j.x + Math.sin(t / 2000 + j.ph) * 3), yy);
        ctx.globalAlpha = 1;
      }

      // decorated kelp: little swaying seaweed trees with blinking beads
      for (const k of kelps) {
        const base = Math.round(sy + k.y);
        if (base - k.h > H + 4 || base < -4) continue;
        ctx.fillStyle = '#0a0f1a'; ctx.fillRect(k.x - 4, base + 1, 9, 2); ctx.fillRect(k.x - 2, base, 5, 1);
        for (let r = 0; r < k.h; r++) {
          const f = r / k.h;
          const sway = Math.round(Math.sin(t / 1700 + k.ph + f * 2) * f * 3);
          const x = k.x + sway; const y = base - r;
          ctx.fillStyle = '#2b8a4f'; ctx.fillRect(x, y, 1, 1);
          if (r > 1 && r % 2 === 0) {
            // fronds: long at the bottom, short at the top, so each kelp is shaped like a little tree
            const len = Math.max(1, Math.round((1 - f) * k.leaf + (r % 4 === 0 ? 1 : 0)));
            ctx.fillStyle = '#1e6a3d';
            ctx.fillRect(x - len, y, len, 1); ctx.fillRect(x + 1, y, len, 1);
            ctx.fillStyle = '#2f9455';
            ctx.fillRect(x - len, y - 1, 1, 1); ctx.fillRect(x + len, y - 1, 1, 1);
            if (r % 6 === 0) {
              const c = LIGHTS[(r / 6 + Math.round(k.ph)) % LIGHTS.length];
              const on = Math.sin(t / 650 + r + k.ph) > -0.3;
              const bx = (r / 3) % 2 ? x - len - 1 : x + len + 1;
              if (on) glows.push(() => { ctx.globalAlpha = 0.85; ctx.fillStyle = c; ctx.fillRect(bx, y, 1, 1); ctx.globalAlpha = 1; });
            }
          }
        }
        const tipX = k.x + Math.round(Math.sin(t / 1700 + k.ph + 2) * 3);
        glows.push(() => { ctx.fillStyle = '#ffd84d'; ctx.fillRect(tipX, base - k.h, 1, 1); });
      }

      drawParty(t, sy);

      // bioluminescent specks, more of them the deeper you go
      for (const s of specks) {
        const yy = Math.round(sy + s.y);
        if (yy < 0 || yy >= H) continue;
        const pulse = 0.5 + 0.5 * Math.sin(t / 1000 * s.sp + s.ph);
        ctx.globalAlpha = 0.25 + pulse * 0.6;
        ctx.fillStyle = s.c;
        const xx = Math.round(s.x + (move ? Math.sin(t / 3000 + s.ph) * 1.5 : 0));
        ctx.fillRect(xx, yy, 1, 1);
        if (s.big && pulse > 0.6) {
          ctx.globalAlpha = 0.18 * pulse;
          ctx.fillRect(xx - 1, yy, 3, 1); ctx.fillRect(xx, yy - 1, 1, 3);
        }
      }
      ctx.globalAlpha = 1;

      // the anglerfish lurking in the abyss
      if (angler) {
        if (move) { angler.x += angler.v * move; if (angler.x > W * 0.75 || angler.x < W * 0.15) angler.v *= -1; }
        const ax = Math.round(angler.x); const ay = Math.round(sy + angler.y + Math.sin(t / 1600) * 2);
        if (ay > -30 && ay < H + 30) {
          const glow = 0.6 + 0.4 * Math.sin(t / 700);
          for (let r = 9; r > 0; r -= 1) {
            ctx.fillStyle = `rgba(255,230,140,${(0.035 * glow * (10 - r) / 3).toFixed(3)})`;
            ctx.fillRect(ax + 2 - r, ay + 1 - r, r * 2 + 1, r * 2 + 1);
          }
          ctx.drawImage(spriteCanvas('angler', '#120d0a'), ax, ay);
          // its lure is a little Christmas star
          glows.push(() => drawStar(ax + 2, ay + 1, glow, t));
        }
      }
    }

    // the boat, bobbing on the waterline, strung with Christmas lights
    if (sy > -30 && sy < H + 30) drawBoat(t, sy);

    // depth fog: the deeper, the darker everything gets
    const fog = Math.min(0.55, depth * 0.6);
    if (fog > 0.01) { ctx.fillStyle = `rgba(1,2,6,${fog.toFixed(3)})`; ctx.fillRect(0, 0, W, H); }
    // lights shine through the fog
    for (const g of glows) g();
  }

  // A 5-point pixel star centered on (cx, cy), twinkling with `bright` (0-1).
  function drawStar(cx: number, cy: number, bright: number, t: number): void {
    const pts = [[0, -2], [-1, -1], [0, -1], [1, -1], [-2, 0], [-1, 0], [1, 0], [2, 0], [-1, 1], [0, 1], [1, 1], [-1, 2], [1, 2]];
    ctx.globalAlpha = 0.7 + 0.3 * bright;
    ctx.fillStyle = '#ffd84d';
    for (const [dx, dy] of pts) ctx.fillRect(cx + dx, cy + dy, 1, 1);
    ctx.fillStyle = '#fff6c4'; ctx.fillRect(cx, cy, 1, 1);
    // now and then a sparkle
    if (Math.sin(t / 380) > 0.8) {
      ctx.globalAlpha = 0.6; ctx.fillStyle = '#fff6c4';
      ctx.fillRect(cx, cy - 4, 1, 1); ctx.fillRect(cx - 4, cy, 1, 1); ctx.fillRect(cx + 4, cy, 1, 1);
    }
    ctx.globalAlpha = 1;
  }

  // The krill's secret Christmas party: a coral tree with lights and a star, presents
  // (in the sea canvas), and krill bopping around it in a warm glow.
  function drawParty(t: number, sy: number): void {
    const py = Math.round(sy + partyY());
    if (py < -30 || py > H + 20) return;
    const tree = spriteCanvas('coralTree');
    const { w: tw, h: th } = spriteSize('coralTree');
    const tx = partyTreeX();
    const treeLeft = tx - Math.floor(tw / 2);
    const top = py - th;
    // warm glow behind it all
    // (stacked ellipses, drawn row by row, so it's round rather than boxy)
    ctx.fillStyle = 'rgb(255,190,120)';
    for (let r = 22; r > 0; r -= 2) {
      ctx.globalAlpha = 0.022;
      for (let dy = -r; dy <= r; dy++) {
        const half = Math.round(r * 1.7 * Math.sqrt(1 - (dy / r) ** 2));
        if (half > 0) ctx.fillRect(tx - half, py - 8 + dy, half * 2, 1);
      }
    }
    ctx.globalAlpha = 1;
    ctx.drawImage(tree, treeLeft, top);
    // lights on the tree, chasing: every few needles of the sprite
    const spots: [number, number][] = [];
    SPRITES.coralTree.rows.forEach((row, dy) => {
      for (let dx = 0; dx < row.length; dx++) if ('Gg'.includes(row[dx]) && (dx * 3 + dy * 5) % 7 === 0) spots.push([dx, dy]);
    });
    spots.forEach(([dx, dy], i) => {
      const on = (Math.floor(t / 420) + i) % 3 !== 0;
      if (!on) return;
      const c = LIGHTS[i % LIGHTS.length];
      glows.push(() => { ctx.fillStyle = c; ctx.fillRect(treeLeft + dx, top + dy, 1, 1); });
    });
    glows.push(() => drawStar(treeLeft + Math.floor(tw / 2), top + 1, 0.6 + 0.4 * Math.sin(t / 600), t));
    // krill dancing around the tree: hopping in turn, two on each side facing it
    const krill = spriteCanvas('krillMini');
    const { w: kw, h: kh } = spriteSize('krillMini');
    const spotsX = [-kw * 2 - 3, -kw - 4, tw + 2, tw + kw + 3];
    spotsX.forEach((dx, i) => {
      const x = treeLeft + dx;
      if (x < partyX() - 2 || x + kw > W + 2) return;
      const hop = Math.max(0, Math.round(Math.sin(t / 260 + i * 1.6) * 2));
      const y = py - kh - hop;
      if (dx < 0) { // left of the tree: face right
        ctx.save(); ctx.translate(x + kw, y); ctx.scale(-1, 1); ctx.drawImage(krill, 0, 0); ctx.restore();
      } else ctx.drawImage(krill, x, y);
    });
  }

  function drawBoat(t: number, sy: number): void {
    const boat = spriteCanvas('boat');
    const { w: bw, h: bh } = spriteSize('boat');
    const bx = Math.round(W * (W < 200 ? 0.06 : 0.16));
    // float on the water actually under the hull: average the wave height across it
    // (the same wave the sea draws), so the boat rises and falls with the swell
    const hx0 = bx + 4, hx1 = bx + bw - 4;
    let sum = 0;
    for (let x = hx0; x <= hx1; x++) sum += waveRaw(x, t);
    const wv = Math.round(sum / (hx1 - hx0 + 1));
    const by = sy + wv - bh + 3;
    ctx.drawImage(boat, bx, by);
    // the krill passenger
    ctx.drawImage(spriteCanvas('krillMini'), bx + 26, by + 6);
    // light strings: masthead to stern and masthead to bow, with a little sag
    const top = { x: bx + 12, y: by + 1 };
    const ends = [{ x: bx + 1, y: by + 13 }, { x: bx + 39, y: by + 10 }];
    let n = 0;
    for (const e of ends) {
      const steps = Math.round(Math.hypot(e.x - top.x, e.y - top.y) / 3);
      for (let i = 1; i <= steps; i++) {
        const k = i / steps;
        const x = Math.round(top.x + (e.x - top.x) * k);
        const y = Math.round(top.y + (e.y - top.y) * k + Math.sin(k * Math.PI) * 2);
        const on = (Math.floor(t / 520) + n) % 3 !== 0;
        const c = LIGHTS[n % LIGHTS.length];
        n += 1;
        ctx.fillStyle = '#0f141f';
        ctx.fillRect(x, y - 1, 1, 1);
        if (on) {
          ctx.globalAlpha = 0.25; ctx.fillStyle = c; ctx.fillRect(x - 1, y - 1, 3, 3); ctx.globalAlpha = 1;
        }
        ctx.fillStyle = on ? c : '#2a3040';
        ctx.fillRect(x, y, 1, 1);
      }
    }
    // reflection shimmer under the hull
    ctx.fillStyle = 'rgba(255,207,107,0.18)';
    ctx.fillRect(bx + 6, sy + wv + 3, 8, 1);
    ctx.fillRect(bx + 8, sy + wv + 5, 4, 1);
  }

  /* ---------- loop ---------- */

  // Draw at a steady ~30 fps whatever the monitor's refresh rate, and move
  // things by elapsed time so speed is the same on 60, 120 or 144 Hz screens.
  const FRAME_MS = 1000 / 30;
  let last = 0;
  function loop(t: number): void {
    raf = requestAnimationFrame(loop);
    if (!last) last = t;
    const dt = t - last;
    if (dt < FRAME_MS - 2) return;
    last = t;
    draw(t, Math.min(dt, 250) / (1000 / 60));
  }
  function start(): void {
    cancelAnimationFrame(raf);
    running = false;
    if (reducedMotion() || document.hidden) { draw(performance.now(), false); return; }
    running = true;
    last = 0;
    raf = requestAnimationFrame(loop);
  }

  window.addEventListener('resize', (() => {
    let tm = 0;
    return () => { clearTimeout(tm); tm = setTimeout(resize, 120); };
  })());
  document.addEventListener('visibilitychange', start);
  resize();
  start();

  return {
    /** frac: 0 = surface, 1 = the abyss. */
    setTarget(frac, { instant = false } = {}) {
      target = Math.max(0, Math.min(1, frac));
      if (instant) depth = target;
      if (!running) draw(performance.now(), false);
    },
    refresh: start,
  };
}
