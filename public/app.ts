// Krillmas: front-end game logic (vanilla ES module, no build step).

import { spriteSVG } from './pixel.js';
import { initScene } from './scene.js';
import { sfx, setSound, soundOn } from './sound.js';
import type { SpriteName } from './pixel.js';
import type { SceneApi } from './scene.js';
import type {
  AnswerItem, AnswersQuestion, AnswersResponse, ApiErrorBody, DiveQuestion, DiveResponse, FinishResponse,
  GuessAccepted, GuessResponse, LeaderboardEntry, LeaderboardResponse, LeaderboardResult, StartResponse, TierList,
} from './types.js';

const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T => root.querySelector(sel) as T;
const app = $('#app');
const liveRegion = $('#live');
const root = document.documentElement;

const params = new URLSearchParams(location.search);
const DEMO = params.get('demo');            // intro|title|question|results|leaderboard (reveal = results)
const DEMO_STATE = params.get('state');     // optional sub-state for screenshots
const DEMO_OPEN = params.get('open');       // results demo: first|all opens the answer lists
const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
const LS_SETTINGS = 'krillmas:settings';
const settings: { reduceMotion: boolean } = (() => {
  const base = { reduceMotion: false };
  try { return { ...base, ...JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}') }; } catch { return base; }
})();
const reducedMotion = (): boolean => motionQuery.matches || settings.reduceMotion;

const MAX_DEPTH = 7000;
const LS_INTRO = 'krillmas:introSeen';
const LS_NAME = 'krillmas:name';

const DEFAULT_MESSAGE = `Merry Christmas! 🎄

Seven questions, 25 seconds each, and the rarer your answer, the deeper you dive.

Some answers are obvious, some are deep cuts, and every list hides one answer that's one in a Krillmas.

Good luck down there.`;

/* ------------------------------------------------------------------ */
/* Tiers                                                                */
/* ------------------------------------------------------------------ */

type TierIcon = 'plankton' | 'school' | 'rare' | 'angler' | 'krill';
interface Tier { name: string; cls: string; points: number; icon: TierIcon; blurb: string }

const TIERS: Tier[] = [
  { name: 'Common',            cls: 't-common',   points: 10,  icon: 'plankton', blurb: 'Plankton' },
  { name: 'Schooler',          cls: 't-schooler', points: 30,  icon: 'school',   blurb: 'A school of fish' },
  { name: 'Rare',              cls: 't-rare',     points: 60,  icon: 'rare',     blurb: 'A rare fish' },
  { name: 'Deep Cut',          cls: 't-deep',     points: 85,  icon: 'angler',   blurb: 'Anglerfish territory' },
  { name: 'One in a Krillmas', cls: 't-krillmas', points: 100, icon: 'krill',    blurb: 'The one in a Krillmas' },
];

function tierInfo(name: string | null | undefined): Tier | null {
  if (!name) return null;
  const n = String(name).toLowerCase();
  if (/krillmas|krillion/.test(n)) return TIERS[4];
  return TIERS.find((t) => t.name.toLowerCase() === n) || null;
}
const tierIndex = (name: string | null | undefined): number => {
  const t = tierInfo(name);
  return t ? TIERS.indexOf(t) : 99;
};
const isLegendary = (name: string | null | undefined): boolean => tierInfo(name) === TIERS[4];

/* ------------------------------------------------------------------ */
/* Helpers                                                              */
/* ------------------------------------------------------------------ */

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => (
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]
));
const fmt = (n: number | null | undefined): string => Math.round(n || 0).toLocaleString('en-US');
const meters = (n: number | null | undefined): string => `${fmt(n)} m`;
const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
const sleep = (ms: number): Promise<unknown> => new Promise((r) => setTimeout(r, ms));
const safeColor = (c: string): string => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#5ad1ff');

function announce(text: string): void {
  liveRegion.textContent = '';
  // A tick later so screen readers notice the change.
  setTimeout(() => { liveRegion.textContent = text; }, 30);
}

function zoneFor(depth: number): string {
  if (depth >= 6000) return 'Hadal Zone';
  if (depth >= 4000) return 'Abyssal Zone';
  if (depth >= 1000) return 'Midnight Zone';
  if (depth >= 200) return 'Twilight Zone';
  return 'Sunlight Zone';
}

function storage(key: string, value?: string): string | null {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch { /* private mode etc. */ }
  return null;
}

/* ------------------------------------------------------------------ */
/* SVG art                                                              */
/* ------------------------------------------------------------------ */

function krillSVG({ hat = true, cls = '' }: { hat?: boolean; cls?: string } = {}): string {
  return spriteSVG(hat ? 'krill' : 'krillTier', { cls: `krill ${cls}` });
}

const TIER_SPRITES: Record<TierIcon, SpriteName> = { plankton: 'plankton', school: 'school', rare: 'rare', angler: 'angler', krill: 'krillTier' };

function tierIcon(name: string | null | undefined): string {
  const t = tierInfo(name);
  return spriteSVG(t ? TIER_SPRITES[t.icon] : 'none', { cls: 'ticon' });
}

function tierChip(name: string | null | undefined, extra = ''): string {
  const t = tierInfo(name);
  return `<span class="tier-chip ${t ? t.cls : 't-none'}">${tierIcon(name)}${esc(t ? t.name : name || 'No answer')}${extra}</span>`;
}

/* ------------------------------------------------------------------ */
/* Background: depth, snow, bioluminescence, string lights              */
/* ------------------------------------------------------------------ */

const meterEl = $('#meter');
const meterLabel = $('#meter-label');
const meterNow = $('#meter-now');
let shownDepth = 0;
let labelAnim = 0;
let scene: SceneApi = { setTarget() {}, refresh() {} };

function setDepth(depth: number, { instant = false }: { instant?: boolean } = {}): void {
  const d = clamp(depth, 0, MAX_DEPTH);
  const frac = d / MAX_DEPTH;
  // Ease the camera so early points already feel like sinking.
  meterEl.style.setProperty('--meter', frac.toFixed(4));
  meterEl.setAttribute('aria-label', `Current depth ${meters(d)}, ${zoneFor(d)}`);
  scene.setTarget(Math.pow(frac, 0.7), { instant: instant || reducedMotion() });
  if (!instant && d > shownDepth && !DEMO) sfx('bubbles');
  cancelAnimationFrame(labelAnim);
  const from = shownDepth;
  const label = (v: number): string => (v > 0 ? `-${meters(v)}` : '0 m');
  if (instant || reducedMotion() || from === d) {
    shownDepth = d;
    meterLabel.textContent = label(d);
    meterNow.textContent = label(d);
    return;
  }
  const start = performance.now();
  const dur = 1400;
  const step = (now: number): void => {
    const k = clamp((now - start) / dur, 0, 1);
    const e = 1 - Math.pow(1 - k, 3);
    shownDepth = from + (d - from) * e;
    meterLabel.textContent = label(shownDepth);
    meterNow.textContent = label(shownDepth);
    if (k < 1) labelAnim = requestAnimationFrame(step);
  };
  labelAnim = requestAnimationFrame(step);
}

function setAccent(color: string): void {
  root.style.setProperty('--accent', safeColor(color));
}

/* ------------------------------------------------------------------ */
/* Corner UI: menu, sound, settings, how-to dialog                      */
/* ------------------------------------------------------------------ */

function saveSettings() {
  try { localStorage.setItem(LS_SETTINGS, JSON.stringify(settings)); } catch { /* ignore */ }
}

function applySettings() {
  // Turning reduced motion on and off would otherwise restart every entrance animation
  // (the screen fades in again from invisible). Mark the ones on screen as already played.
  if (reducedMotion()) settleAnimations();
  root.classList.toggle('rm', reducedMotion());
  scene.refresh();
}

// One-time animations: once played, they must never replay (e.g. when an `animation: none`
// override is lifted). Entrances get .anim-done; shake/pulse lose their class so they can run again.
const ONE_SHOT: Record<string, string> = { 'screen-in': 'done', pop: 'done', shake: 'shake', pulse: 'pulse' };
document.addEventListener('animationend', (e) => {
  const what = ONE_SHOT[e.animationName];
  if (!what) return;
  if (what === 'done') (e.target as Element).classList.add('anim-done');
  else (e.target as Element).classList.remove(what);
});
function settleAnimations() {
  document.querySelectorAll('.screen, .tier-badge').forEach((n) => n.classList.add('anim-done'));
  document.querySelectorAll('.shake').forEach((n) => n.classList.remove('shake'));
  document.querySelectorAll('.pulse').forEach((n) => n.classList.remove('pulse'));
  document.querySelectorAll('.burst').forEach((n) => n.remove());
}

let diving = false; // true while a dive is in progress (leaving asks first)

// Refreshing, going Back or closing the tab mid-dive asks first, like the in-app menu does.
window.addEventListener('beforeunload', (e) => {
  if (diving && !DEMO) e.preventDefault();
});
// Phones: a dark strip behind the corner buttons once the page scrolls (see body::before in styles.css)
window.addEventListener('scroll', () => {
  document.body.classList.toggle('scrolled', window.scrollY > 24);
}, { passive: true });

function leaveDive() {
  if (!diving || DEMO) return true;
  // eslint-disable-next-line no-alert
  return window.confirm('Leave this dive? Your progress will be lost.');
}

function initCorners() {
  const menuBtn = $<HTMLButtonElement>('#menu-btn'); const menu = $('#menu');
  const setBtn = $<HTMLButtonElement>('#settings-btn'); const setPop = $('#settings');
  const soundBtn = $<HTMLButtonElement>('#sound-btn');
  menuBtn.insertAdjacentHTML('afterbegin', spriteSVG('iconMenu', { cls: 'ico' }));
  setBtn.insertAdjacentHTML('afterbegin', spriteSVG('iconGear', { cls: 'ico' }));

  const renderSound = () => {
    soundBtn.querySelector('.ico')?.remove();
    soundBtn.insertAdjacentHTML('afterbegin', spriteSVG(soundOn() ? 'iconSoundOn' : 'iconSoundOff', { cls: 'ico' }));
    soundBtn.setAttribute('aria-pressed', String(soundOn()));
    soundBtn.title = soundOn() ? 'Sound on' : 'Sound off';
    soundBtn.querySelector('.sr-only')!.textContent = soundOn() ? 'Sound is on' : 'Sound is off';
  };
  renderSound();
  soundBtn.addEventListener('click', () => { setSound(!soundOn()); renderSound(); });

  const pops: [HTMLElement, HTMLElement][] = [[menuBtn, menu], [setBtn, setPop]];
  const close = (except?: HTMLElement): void => pops.forEach(([b, p]) => { if (p !== except) { p.hidden = true; b.setAttribute('aria-expanded', 'false'); } });
  for (const [btn, pop] of pops) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = pop.hidden;
      close(pop);
      pop.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      if (open) pop.querySelector<HTMLElement>('button, input')?.focus();
    });
  }
  document.addEventListener('click', (e) => { if (!(e.target as Element).closest('.corner')) close(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const openPop = pops.find(([, p]) => !p.hidden);
    if (openPop) { close(); openPop[0].focus(); }
  });

  menu.addEventListener('click', (e) => {
    const go = (e.target as Element).closest<HTMLElement>('[data-go]')?.dataset.go;
    if (!go) return;
    close();
    if (!leaveDive()) return;
    diving = false;
    if (go === 'message') introScreen();
    else if (go === 'leaderboard') leaderboardScreen();
    else titleScreen();
  });

  const motion = $<HTMLInputElement>('#set-motion');
  motion.checked = settings.reduceMotion;
  motion.addEventListener('change', () => { settings.reduceMotion = motion.checked; saveSettings(); applySettings(); });
  motionQuery.addEventListener?.('change', applySettings);
}

/* ------------------------------------------------------------------ */
/* API                                                                  */
/* ------------------------------------------------------------------ */

class ApiError extends Error {
  declare status: number;
  declare code: string;
  constructor(status: number, code: string, message?: string) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  if (DEMO) return demoApi(path, body as DemoBody | undefined) as Promise<T>;
  let res: Response;
  try {
    res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network', "Can't reach the server. Check your connection.");
  }
  let data: ApiErrorBody | null = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    const code = (data && data.error) || `http_${res.status}`;
    throw new ApiError(res.status, code, friendlyError(code, res.status));
  }
  return (data || {}) as T;
}

function friendlyError(code: string, status: number): string {
  const map: Record<string, string> = {
    network: "Can't reach the server. Check your connection.",
    dive_not_found: 'This dive expired. Start a new one!',
    not_found: 'This dive expired. Start a new one!',
    name_required: 'Type a name first.',
    already_finished: 'This dive is already on the leaderboard.',
    not_finished: 'The answers are still hidden.',
    rate_limited: 'Whoa, slow down! Try again in a moment.',
  };
  if (map[code]) return map[code];
  if (status === 429) return map.rate_limited;
  if (status >= 500) return 'The server hiccuped. Try again in a moment.';
  return 'Something went wrong.';
}

function errorBox(container: Element, err: { message?: string } | null | undefined, retry?: (() => void) | null, retryLabel = 'Try again'): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'error-box';
  box.setAttribute('role', 'alert');
  box.innerHTML = `<p>${esc(err?.message || 'Something went wrong.')}</p>`;
  if (retry) {
    const b = document.createElement('button');
    b.className = 'btn ghost';
    b.type = 'button';
    b.textContent = retryLabel;
    b.addEventListener('click', () => { box.remove(); retry(); });
    box.appendChild(b);
  }
  container.querySelector('.error-box')?.remove();
  container.appendChild(box);
  return box;
}

/* ------------------------------------------------------------------ */
/* Screen management                                                    */
/* ------------------------------------------------------------------ */

let screenToken = 0;
let cleanup: (() => void) | null = null;

function show(html: string, onMount?: (el: HTMLElement, alive: () => boolean) => void | (() => void)): HTMLElement {
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } }
  cleanup = null;
  const token = ++screenToken;
  const el = document.createElement('section');
  el.className = 'screen';
  el.innerHTML = html;
  // Let go of the focused field first: on iPhones an open keyboard keeps the visible part of
  // the page where it was, so the new screen would start scrolled down until the next tap.
  (document.activeElement as HTMLElement | null)?.blur?.();
  app.replaceChildren(el);
  const toTop = (): void => { if (token === screenToken) window.scrollTo({ top: 0, behavior: 'auto' }); };
  toTop();
  requestAnimationFrame(toTop);
  setTimeout(toTop, 350); // again once the keyboard has finished closing
  const alive = () => token === screenToken;
  const result = onMount ? onMount(el, alive) : null;
  if (typeof result === 'function') cleanup = result;
  return el;
}

function focusFirst(el: ParentNode, selector: string): void {
  const target = el.querySelector<HTMLElement>(selector);
  if (target) target.focus({ preventScroll: true });
}

/* ------------------------------------------------------------------ */
/* Game state                                                           */
/* ------------------------------------------------------------------ */

// One prompt's outcome. topic/prompt/color are missing in the demo's canned results.
interface QuestionResult {
  topic?: string;
  prompt?: string;
  color?: string;
  answer: string | null;
  tier: string | null;
  points: number;
  depth: number;
}

// What the results screen shows once saved: a finish response, or a rebuilt stand-in.
interface SavedData {
  leaderboard?: LeaderboardEntry[];
  rank?: number;
  yourBest?: number;
  totalDepth?: number;
}

const state: {
  dive: DiveResponse | null;
  qi: number;
  totalDepth: number;
  results: QuestionResult[];
  finished: (SavedData & { name: string }) | null;
} = {
  dive: null,          // {diveId, timeLimit, questions[]}
  qi: 0,
  totalDepth: 0,
  results: [],         // per question: {topic, prompt, color, answer, tier, points, depth}
  finished: null,      // finish response
};

function resetDive() {
  state.dive = null;
  state.qi = 0;
  state.totalDepth = 0;
  state.results = [];
  state.finished = null;
}

/* ------------------------------------------------------------------ */
/* Intro                                                                */
/* ------------------------------------------------------------------ */

async function loadMessage(): Promise<string> {
  if (DEMO) return DEFAULT_MESSAGE;
  try {
    const res = await fetch('message.txt', { cache: 'no-cache' });
    if (!res.ok) throw new Error();
    const text = (await res.text()).trim();
    return text || DEFAULT_MESSAGE;
  } catch {
    return DEFAULT_MESSAGE;
  }
}

function renderMessage(text: string): string {
  const paras = text.replace(/\r/g, '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (!paras.length) return '';
  const [first, ...rest] = paras;
  const lines = (p: string): string => p.split('\n').map(esc).join('<br>');
  return `<h2>${lines(first)}</h2>${rest.map((p) => `<p>${lines(p)}</p>`).join('')}`;
}

function introScreen() {
  diving = false;
  setDepth(0);
  setAccent('#ff4d6d');
  show(`
    <div class="intro">
      <p class="label">A Christmas present</p>
      <div class="dialog">
        <div class="dlg-portrait">${krillSVG({ hat: true, cls: 'glow' })}</div>
        <p class="dlg-name">A message from the surface</p>
        <div class="dlg-text" id="dlg-text"><p class="muted">…</p></div>
        <span class="dlg-more" aria-hidden="true">▼</span>
      </div>
      <button class="btn primary big" type="button" id="dive-in">Dive in</button>
    </div>`, (el) => {
    loadMessage().then((text) => { const box = el.querySelector('#dlg-text'); if (box) box.innerHTML = renderMessage(text); });
    el.querySelector('#dive-in')!.addEventListener('click', () => {
      storage(LS_INTRO, '1');
      sfx('dive');
      titleScreen();
    });
    focusFirst(el, '#dive-in');
  });
}

/* ------------------------------------------------------------------ */
/* Title                                                                */
/* ------------------------------------------------------------------ */

function leaderboardTable(
  entries: LeaderboardEntry[] | null | undefined,
  { limit = 20, highlight = null }: { limit?: number; highlight?: { name: string; depth: number | null } | null } = {},
): string {
  const list = (entries || []).slice(0, limit);
  if (!list.length) return '<p class="empty">No dives yet. Be the first to sink!</p>';
  let marked = false;
  const rows = list.map((e, i) => {
    let me = false;
    if (highlight && !marked && String(e.name).toLowerCase() === String(highlight.name).toLowerCase()
        && (highlight.depth == null || Math.round(e.depth) === Math.round(highlight.depth))) {
      me = true; marked = true;
    }
    const cls = ['lb-row', i < 3 ? `top${i + 1}` : '', me ? 'me' : ''].filter(Boolean).join(' ');
    const detailId = `lbd-${lbSeq}-${i}`;
    const name = `<button type="button" class="lb-toggle" aria-expanded="false" aria-controls="${detailId}">
        <span class="lb-caret" aria-hidden="true">▶</span>${esc(e.name)}</button>`;
    return `<tbody class="lb-entry"><tr class="${cls}"${me ? ' aria-current="true"' : ''}>
      <td class="rank">${i + 1}</td>
      <td class="name">${name}</td>
      <td class="score"><b>${fmt(Math.round(e.depth / 10))}</b><small>${meters(e.depth)}</small></td>
      <td class="date">${esc(shortDate(e.date))}</td>
    </tr>
    <tr class="lb-detail" id="${detailId}" hidden><td colspan="4">${lbDetailHTML(e.results)}</td></tr></tbody>`;
  }).join('');
  lbSeq += 1;
  return `<table class="lb">
    <thead><tr><th scope="col">#</th><th scope="col">Diver</th><th scope="col" class="r">Score</th><th scope="col" class="r date">Date</th></tr></thead>
    ${rows}</table>`;
}

let lbSeq = 0; // keeps detail-row ids unique when several tables are on screen

/** The drop-down under a leaderboard row: each prompt of that dive and the answer given. */
function lbDetailHTML(results: LeaderboardResult[] | null | undefined): string {
  if (!results || !results.length) return '<p class="empty lb-none">This dive was saved before answers were kept.</p>';
  return `<ol class="lb-runs">${results.map((r) => `<li>
      <span class="lb-q"><span class="lb-topic">${esc(r.topic)}</span>${esc(r.prompt)}</span>
      <span class="lb-a">${r.answer ? `“${esc(r.answer)}”` : '<span class="muted">No answer</span>'}
        ${tierChip(r.tier)}<b class="lb-pts">${r.points ? `+${fmt(r.points)}` : '0'}</b></span>
    </li>`).join('')}</ol>`;
}

// One listener for every leaderboard on the page: a name opens or closes its dive's answers.
document.addEventListener('click', (ev) => {
  const btn = (ev.target as Element | null)?.closest?.('.lb-toggle');
  if (!btn) return;
  const row = document.getElementById(btn.getAttribute('aria-controls') || '');
  if (!row) return;
  const open = btn.getAttribute('aria-expanded') !== 'true';
  btn.setAttribute('aria-expanded', String(open));
  row.hidden = !open;
});

function shortDate(d: string | null | undefined): string {
  if (!d) return '';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

const entriesOf = (
  data: LeaderboardEntry[] | { entries?: LeaderboardEntry[]; leaderboard?: LeaderboardEntry[] } | null | undefined,
): LeaderboardEntry[] => (Array.isArray(data) ? data : (data?.entries || data?.leaderboard || []));

function titleScreen() {
  diving = false;
  resetDive();
  setDepth(0);
  setAccent('#4fd8e8');
  show(`
    <header class="hero">
      <div class="hero-top">
        <div class="hero-krill">${krillSVG({ hat: true, cls: 'glow bob' })}</div>
        <h1 class="logo" data-text="KRILLMAS">KRILLMAS</h1>
        <p class="subtitle">The Christmas Dive</p>
        <p class="tagline">7 prompts · 25 seconds each · rarer answers sink deeper</p>
      </div>
      <div class="hero-actions">
        <button class="btn primary big" type="button" id="start">Start a dive</button>
        <div class="row">
          <button class="btn ghost" type="button" id="lb">Leaderboard</button>
          <button class="btn ghost" type="button" id="replay">${spriteSVG('iconTree', { cls: 'btn-ico' })} Message</button>
        </div>
      </div>
    </header>
    <section class="panel">
      <h2 class="label">Deepest divers</h2>
      <div id="lbp"><p class="empty">Loading…</p></div>
    </section>`, (el, alive) => {
    el.querySelector('#start')!.addEventListener('click', startDive);
    el.querySelector('#lb')!.addEventListener('click', leaderboardScreen);
    el.querySelector('#replay')!.addEventListener('click', introScreen);
    focusFirst(el, '#start');
    const slot = el.querySelector('#lbp')!;
    const load = async () => {
      try {
        const data = await api<LeaderboardResponse>('/api/leaderboard');
        if (!alive()) return;
        slot.innerHTML = leaderboardTable(entriesOf(data), { limit: 5 });
      } catch (err) {
        if (!alive()) return;
        slot.innerHTML = '';
        errorBox(slot, { message: 'The leaderboard is hiding right now.' }, load);
      }
    };
    load();
  });
}

// The question ids of your last 5 dives, newest first. The server uses them
// to make recently seen questions less likely to come up again.
const PREVIEW_MS = 3000; // how long each question shows on its own before the answer box appears
const RECENT_KEY = 'krillmas.recentDives';
const RECENT_DIVES = 5; // the server weights down questions from this many past dives
function recentDives(): string[][] {
  try {
    const v = JSON.parse(storage(RECENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter(Array.isArray).slice(0, RECENT_DIVES) : [];
  } catch { return []; }
}
function rememberDive(dive: DiveResponse): void {
  const ids = (dive.questions || []).map((q) => q.id).filter((id) => typeof id === 'string');
  if (ids.length) storage(RECENT_KEY, JSON.stringify([ids, ...recentDives()].slice(0, RECENT_DIVES)));
}

async function startDive(ev?: { currentTarget: EventTarget | null }): Promise<void> {
  const btn = ev?.currentTarget as HTMLButtonElement | null | undefined;
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = 'Preparing your dive…'; }
  // Float back up to the surface before the next dive starts (while the dive loads).
  const deep = shownDepth > 0;
  if (deep) setDepth(0);
  const surfacing = new Promise<void>((done) => setTimeout(done, deep && !reducedMotion() ? 1800 : 0));
  try {
    const dive = await api<DiveResponse>('/api/dive', { recent: recentDives(), first: storage(RECENT_KEY) === null });
    if (!dive?.diveId || !Array.isArray(dive.questions) || !dive.questions.length) {
      throw new ApiError(500, 'bad_dive', 'No questions came back. Is the question folder empty?');
    }
    if (!DEMO) rememberDive(dive);
    resetDive();
    state.dive = dive;
    diving = true;
    sfx('dive');
    await surfacing;
    questionScreen();
  } catch (err) {
    if (btn && btn.isConnected) {
      btn.disabled = false; btn.textContent = label!;
      errorBox(btn.parentElement || app, err as ApiError, () => startDive({ currentTarget: btn }));
    }
  }
}

/* ------------------------------------------------------------------ */
/* Question                                                             */
/* ------------------------------------------------------------------ */

function dotsHTML(): string {
  return state.dive!.questions.map((_, i) => {
    if (i < state.qi) {
      const r = state.results[i];
      const t = r && tierInfo(r.tier);
      return `<span class="dot done ${t ? t.cls : 't-none'}"></span>`;
    }
    return `<span class="dot${i === state.qi ? ' now' : ''}"></span>`;
  }).join('');
}

let demoFreeze = DEMO === 'question';

function questionScreen(): void {
  const dive = state.dive!;
  const q = dive.questions[state.qi];
  const total = dive.questions.length;
  const qid = q.q ?? state.qi;
  const isLast = state.qi >= total - 1;
  setAccent(q.color);
  const limitDefault = (dive.timeLimit || 25) * 1000;

  const segs = Array.from({ length: 25 }, () => '<i></i>').join('');
  show(`
    <div class="q-top">
      <span class="progress">Prompt <b>${state.qi + 1}</b>/${total}</span>
      <div class="dots" aria-hidden="true">${dotsHTML()}</div>
    </div>
    <div class="panel q-card">
      <div class="q-head">
        <span class="topic">${esc(q.topic)}</span>
        <span class="hint">${q.answerCount ? `${fmt(q.answerCount)} answers` : ''}</span>
      </div>
      <div class="timer" role="timer" aria-label="Time left">
        <div class="t-bar" aria-hidden="true">${segs}</div>
        <span class="t-num">${Math.round(limitDefault / 1000)}</span>
      </div>
      <h2 class="prompt" id="prompt">${esc(q.prompt)}</h2>
      <div class="timer q-ready" aria-hidden="true">
        <div class="t-bar" style="grid-template-columns: repeat(${Math.round(PREVIEW_MS / 1000)}, 1fr)">${'<i class="on"></i>'.repeat(Math.round(PREVIEW_MS / 1000))}</div>
        <span class="t-num">${Math.round(PREVIEW_MS / 1000)}</span>
      </div>
      <form class="guess" autocomplete="off" novalidate>
        <label class="sr-only" for="guess-input">Your answer</label>
        <span class="caret" aria-hidden="true">&gt;</span>
        <input class="field" id="guess-input" type="text" inputmode="text" enterkeyhint="go"
          autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="80"
          placeholder="Getting ready…" disabled aria-describedby="prompt feedback">
        <button class="btn primary" type="submit" disabled>Dive</button>
      </form>
      <div class="suggest-slot"></div>
      <p class="feedback" id="feedback"></p>
      <div class="tried" aria-label="Guesses not on the list"></div>
      <div class="result-slot"></div>
      <div class="q-foot"><button class="btn link" type="button" id="skip">Skip this one</button></div>
    </div>`, (el, alive) => {
    const form = el.querySelector<HTMLFormElement>('.guess')!;
    const input = el.querySelector<HTMLInputElement>('#guess-input')!;
    const submitBtn = form.querySelector('button')!;
    const feedback = el.querySelector<HTMLElement>('#feedback')!;
    const triedEl = el.querySelector<HTMLElement>('.tried')!;
    const slot = el.querySelector<HTMLElement>('.result-slot')!;
    const suggestSlot = el.querySelector<HTMLElement>('.suggest-slot')!;
    const timerEl = el.querySelector<HTMLElement>('.timer')!;
    const segEls = [...el.querySelectorAll<HTMLElement>('.t-bar i')];
    const num = el.querySelector<HTMLElement>('.t-num')!;
    const skipBtn = el.querySelector<HTMLButtonElement>('#skip')!;

    let endAt = 0; let limit = limitDefault; let raf = 0;
    let started = false; let done = false; let busy = false; let advanced = false;
    let lastSecond = -1;
    let suggestion: { text: string; forValue: string } | null = null; // {text, forValue}: Enter with an unchanged input submits text
    const timers: number[] = [];
    const later = (fn: () => void, ms: number): number => timers.push(setTimeout(() => { if (alive()) fn(); }, ms));
    const clearLater = () => { timers.splice(0).forEach(clearTimeout); };
    const tried: string[] = [];

    const setFeedback = (text: string, kind = ''): void => {
      feedback.textContent = text;
      feedback.className = `feedback${kind ? ` ${kind}` : ''}`;
    };

    let litSegs = -1;
    function renderTimer(left: number): void {
      const frac = clamp(left / limit, 0, 1);
      const lit = Math.ceil(frac * segEls.length);
      if (lit !== litSegs) {
        litSegs = lit;
        segEls.forEach((seg, k) => seg.classList.toggle('on', k < lit));
      }
      const secs = Math.ceil(left / 1000);
      if (secs !== lastSecond) {
        const first = lastSecond === -1;
        lastSecond = secs;
        num.textContent = String(secs);
        timerEl.classList.toggle('low', secs <= 10 && left > 0);
        timerEl.setAttribute('aria-label', `${secs} seconds left`);
        if (secs === 10 || secs === 5) announce(`${secs} seconds left`);
        if (!first && secs <= 10 && secs > 0 && started && !done) sfx('tick', secs <= 3 ? 1 : 0);
      }
    }

    function tick(): void {
      const left = Math.max(0, endAt - performance.now());
      renderTimer(left);
      if (left <= 0) { timeUp(); return; }
      raf = requestAnimationFrame(tick);
    }
    const stopTimer = () => cancelAnimationFrame(raf);

    function lockInputs(): void {
      input.disabled = true; submitBtn.disabled = true; skipBtn.disabled = true;
      skipBtn.hidden = true;
      clearSuggestion();
    }

    function record(answer: string | null, tier: string | null, points: number, depth: number): void {
      state.results[state.qi] = {
        topic: q.topic, prompt: q.prompt, color: q.color,
        answer: answer ?? null, tier: tier ?? null, points: points || 0, depth: depth || 0,
      };
    }

    /* Did-you-mean ------------------------------------------------- */
    function clearSuggestion(): void {
      suggestion = null;
      suggestSlot.replaceChildren();
    }
    function showSuggestion(text: string): void {
      suggestion = { text, forValue: input.value };
      suggestSlot.innerHTML = `<button type="button" class="suggest">
          <span class="s-text">Did you mean <b>${esc(text)}</b>?</span>
          <kbd aria-hidden="true">Enter</kbd>
        </button>`;
      const chip = suggestSlot.querySelector('.suggest')!;
      if (!reducedMotion()) chip.classList.add('pulse');
      chip.addEventListener('click', () => { input.value = text; if (suggestion) suggestion.forValue = text; form.requestSubmit(); });
      setFeedback('');
      sfx('suggest');
      announce(`Did you mean ${text}? Press Enter to confirm.`);
      input.focus({ preventScroll: true });
    }
    input.addEventListener('input', () => {
      if (suggestion && input.value !== suggestion.forValue) clearSuggestion();
      if (feedback.classList.contains('bad')) setFeedback('');
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && !e.shiftKey && suggestion && input.value === suggestion.forValue) {
        e.preventDefault();
        input.value = suggestion.text;
        suggestion.forValue = suggestion.text;
      }
    });

    /* Moving on ----------------------------------------------------- */
    function advance(): void {
      if (advanced || !alive()) return;
      advanced = true;
      clearLater();
      if (isLast) { diving = false; resultsScreen(); }
      else { state.qi += 1; questionScreen(); }
    }

    // Result card + Next button. Nothing moves on by itself: the next prompt (and its timer)
    // starts only when the player presses Next. The button arms after a short pause so a held Enter can't skip ahead.
    function finishCard(html: string): void {
      slot.innerHTML = `${html}
        <div class="next-row"><button class="btn primary" type="button" id="next" disabled>${isLast ? 'See the answers' : 'Next question'} →</button></div>`;
      const next = slot.querySelector<HTMLButtonElement>('#next')!;
      next.addEventListener('keydown', (e) => { if (e.repeat) e.preventDefault(); });
      next.addEventListener('click', advance);
      later(() => {
        next.disabled = false; next.focus({ preventScroll: true });
        // On small phones the result card can push Next below the screen's edge
        next.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
      }, 400);
    }

    async function begin(): Promise<void> {
      setFeedback('');
      try {
        const r = demoFreeze ? { ok: true, timeLimit: 25 } : await api<StartResponse>(`/api/dive/${encodeURIComponent(dive.diveId)}/start`, { q: qid });
        if (!alive()) return;
        limit = (r && r.timeLimit ? r.timeLimit * 1000 : limitDefault);
        started = true;
        input.disabled = false; submitBtn.disabled = false;
        input.placeholder = 'Type an answer…';
        input.focus({ preventScroll: true });
        if (demoFreeze) {
          demoFreeze = false;
          renderTimer(limit * 0.68); // frozen timer for screenshots
          applyDemoState();
          return;
        }
        endAt = performance.now() + limit;
        tick();
      } catch (err) {
        if (!alive()) return;
        errorBox(el.querySelector('.q-card')!, err as ApiError, begin);
      }
    }

    function timeUp(): void {
      if (done) return;
      done = true;
      stopTimer();
      renderTimer(0);
      lockInputs();
      record(null, null, 0, 0);
      setFeedback('');
      sfx('timeup');
      finishCard(`<div class="tier-badge miss">${tierIcon(null)}
        <div class="tb-text"><div class="tb-tier">Time's up!</div><div class="tb-ans">No answer this time.</div></div>
        <div class="tb-depth">0 m</div></div>`);
      announce("Time's up. Zero meters.");
    }

    function accept(r: GuessAccepted): void {
      clearLater();
      done = true;
      stopTimer();
      lockInputs();
      const t = tierInfo(r.tier);
      const points = r.points ?? (t ? t.points : 0);
      const depth = r.depth ?? points * 10;
      record(r.answer, r.tier, points, depth);
      state.totalDepth += depth;
      setDepth(state.totalDepth);
      const legendary = isLegendary(r.tier);
      setFeedback('');
      finishCard(`<div class="tier-badge ${t ? t.cls : ''}${legendary ? ' legendary' : ''}">
          ${tierIcon(r.tier)}
          <div class="tb-text"><div class="tb-tier">${esc(t ? t.name : r.tier)}${legendary ? '!' : ''}</div>
          <div class="tb-ans">“${esc(r.answer)}”${r.note ? ` <span class="muted">· ${esc(r.note)}</span>` : ''}</div></div>
          <div class="tb-depth">-${meters(depth)}</div>
        </div>${legendary ? '<p class="badge-fact">★ You found the One in a Krillmas! Its fun fact waits for you at the end.</p>' : ''}`,
      );
      announce(`${r.answer}: ${t ? t.name : r.tier}, plus ${depth} meters.${legendary ? ' You found the One in a Krillmas!' : ''}`);
      if (legendary) { burst(); sfx('fanfare'); } else sfx('accept', tierIndex(r.tier));
    }

    function wrong(text: string): void {
      form.classList.remove('shake');
      void form.offsetWidth; // restart the animation
      if (!reducedMotion()) form.classList.add('shake');
      const key = text.toLowerCase();
      if (!tried.includes(key)) {
        tried.push(key);
        const chip = document.createElement('span');
        chip.textContent = text;
        triedEl.appendChild(chip);
      }
      setFeedback('Not on the list. Keep guessing!', 'bad');
      sfx('wrong');
      input.focus({ preventScroll: true });
      input.select();
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!started || done || busy) return;
      let text = input.value.trim();
      if (suggestion && input.value === suggestion.forValue) {
        sfx('confirm');
        text = suggestion.text;
        input.value = text;
      }
      clearSuggestion();
      if (!text) {
        form.classList.remove('shake'); void form.offsetWidth;
        if (!reducedMotion()) form.classList.add('shake');
        setFeedback('Type something first!', 'bad');
        sfx('empty');
        input.focus({ preventScroll: true });
        return;
      }
      busy = true;
      submitBtn.disabled = true;
      try {
        const r = await api<GuessResponse>(`/api/dive/${encodeURIComponent(dive.diveId)}/guess`, { q: qid, text });
        if (!alive()) return;
        if (r.accepted) { accept(r); return; }
        if (done) return;
        switch (r.reason) {
          case 'suggest':
            if (r.suggestion) showSuggestion(r.suggestion); else wrong(text);
            break;
          case 'time_up': timeUp(); break;
          case 'locked': timeUp(); break;
          case 'not_started': started = false; await begin(); break;
          case 'empty': setFeedback('Type something first!', 'bad'); break;
          case 'ambiguous': setFeedback('That fits more than one answer. Be more specific!', 'bad'); sfx('hmm'); break;
          default: wrong(text);
        }
      } catch (err) {
        if (!alive()) return;
        if ((err as ApiError).code === 'dive_not_found' || (err as ApiError).status === 404) {
          done = true; stopTimer();
          errorBox(el.querySelector('.q-card')!, err as ApiError, titleScreen, 'Back to the surface');
        } else {
          setFeedback((err as ApiError).status === 0 ? 'Connection hiccup. Try that again!' : (err as ApiError).message, 'bad');
        }
      } finally {
        busy = false;
        if (!done) submitBtn.disabled = false;
      }
    });

    skipBtn.addEventListener('click', async () => {
      if (done || !started) return;
      done = true;
      sfx('skip');
      stopTimer();
      lockInputs();
      record(null, null, 0, 0);
      setFeedback('');
      announce('Skipped.');
      finishCard(`<div class="tier-badge miss">${tierIcon(null)}
        <div class="tb-text"><div class="tb-tier">Skipped</div><div class="tb-ans">You'll see what was down there at the end.</div></div>
        <div class="tb-depth">0 m</div></div>`);
      // If this fails, the question still closes when its clock runs out; the results screen waits for that.
      try { await api(`/api/dive/${encodeURIComponent(dive.diveId)}/skip`, { q: qid }); } catch { /* ignore */ }
    });

    function applyDemoState(): void {
      if (DEMO_STATE === 'wrong') {
        tried.push('paradox'); triedEl.innerHTML = '<span>Paradox</span><span>Big Ult</span>';
        input.value = 'Big Ult';
        wrong('Big Ult');
      } else if (DEMO_STATE === 'suggest') {
        input.value = 'Paradoxical Swpa';
        showSuggestion('Paradoxical Swap');
      } else if (DEMO_STATE === 'accepted' || DEMO_STATE === 'legendary') {
        const legendary = DEMO_STATE === 'legendary';
        state.totalDepth = 1450;
        accept(legendary
          ? { accepted: true, answer: 'Combo', tier: 'One in a Krillmas', points: 100, depth: 1000, note: 'Mo & Krill' }
          : { accepted: true, answer: 'Ira Domini', tier: 'Deep Cut', points: 85, depth: 850, note: 'Venator' });
        clearLater();
        const next = slot.querySelector<HTMLButtonElement>('#next');
        if (next) next.disabled = false;
      } else {
        input.value = 'Paradoxical Sw';
      }
    }

    // Show just the question for a moment; the timer, answer box and Skip appear after
    // PREVIEW_MS. The clock (on the server too) only starts then, so reading is free.
    const card = el.querySelector<HTMLElement>('.q-card')!;
    if (demoFreeze) begin();
    else {
      card.classList.add('preview');
      const ready = card.querySelector<HTMLElement>('.q-ready')!;
      const secs = Math.round(PREVIEW_MS / 1000);
      for (let n = secs; n > 0; n--) {
        later(() => {
          ready.querySelector('.t-num')!.textContent = String(n);
          ready.querySelectorAll('.t-bar i').forEach((seg, i) => seg.classList.toggle('on', i < n));
        }, (secs - n) * 1000);
      }
      later(() => { card.classList.remove('preview'); card.classList.add('revealed'); begin(); }, PREVIEW_MS);
    }
    return () => { stopTimer(); clearLater(); };
  });
}

function burst(): void {
  if (reducedMotion()) return;
  const el = document.createElement('div');
  el.className = 'burst';
  const colors = ['#ffd84d', '#fff3a0', '#ffc533', '#ffffff', '#ffe9a8', '#f5b700']; // gold confetti for the One in a Krillmas
  let html = '';
  for (let i = 0; i < 46; i++) {
    const a = Math.random() * Math.PI * 2;
    const dist = 140 + Math.random() * 320;
    const size = 4 * (1 + Math.floor(Math.random() * 3));
    html += `<i style="--c:${colors[i % colors.length]};--x:${(Math.cos(a) * dist).toFixed(0)}px;--y:${(Math.sin(a) * dist).toFixed(0)}px;width:${size.toFixed(1)}px;height:${size.toFixed(1)}px;animation-delay:${(Math.random() * 0.15).toFixed(2)}s"></i>`;
  }
  el.innerHTML = html;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2200);
}

/* ------------------------------------------------------------------ */
/* Results + the big reveal                                             */
/* ------------------------------------------------------------------ */

// One question's card in the end-of-dive reveal: your answer, the fun fact, and the full list.
function answerCardHTML(item: AnswersQuestion, i: number, { open = false }: { open?: boolean } = {}): string {
  const t = tierInfo(item.yourTier);
  const depth = (item.points || 0) * 10;
  const mineKey = item.yourAnswer ? String(item.yourAnswer).toLowerCase() : null;
  // Rarest first: the One in a Krillmas at the top, Common at the bottom.
  const tiers = (item.tiers || []).slice().sort((a, b) => tierIndex(b.tier) - tierIndex(a.tier));
  const count = tiers.reduce((s, tr) => s + (tr.answers || []).length, 0);
  const searchText = (a: AnswerItem): string => esc(searchKey(`${a.answer} ${a.note || ''}`));

  const factCard = (a: AnswerItem): string => {
    const found = mineKey && String(a.answer).toLowerCase() === mineKey;
    return `<aside class="fact-card${found ? ' found' : ''}" data-s="${searchText(a)}" aria-label="One in a Krillmas: ${esc(a.answer)}">
      <div class="fact-icon">${tierIcon(TIERS[4].name)}</div>
      <div class="fact-body">
        ${found ? '<p class="fact-cheer">You found it!</p>' : ''}
        <p class="eyebrow">${a.funFact ? 'Fun fact · ' : ''}One in a Krillmas</p>
        <h4 class="fact-answer">${esc(a.answer)}${a.note ? ` <span class="note">· ${esc(a.note)}</span>` : ''}</h4>
        ${a.funFact ? `<p class="fact-text">${esc(a.funFact)}</p>` : ''}
      </div>
    </aside>`;
  };

  const sections = tiers.map((tier) => {
    const ti = tierInfo(tier.tier);
    const top = ti === TIERS[4];
    const list = tier.answers || [];
    const body = top
      ? `<div class="facts">${list.map(factCard).join('')}</div>`
      : `<ul class="answers">${list.map((a) => {
        const mine = mineKey && String(a.answer).toLowerCase() === mineKey;
        const label = `${esc(a.answer)}${a.note ? ` <span class="note">· ${esc(a.note)}</span>` : ''}`;
        if (a.funFact) {
          return `<li class="has-fact${mine ? ' mine' : ''}" data-s="${searchText(a)}"><details><summary>${label} <span class="fact-q" aria-label="Fun fact">?</span></summary><p class="mini-fact">${esc(a.funFact)}</p></details></li>`;
        }
        return `<li${mine ? ' class="mine"' : ''} data-s="${searchText(a)}">${label}</li>`;
      }).join('')}</ul>`;
    return `<section class="tier-sec ${ti ? ti.cls : 't-none'}" data-tier="${ti ? ti.cls : 't-none'}">
      <header>${tierIcon(tier.tier)}<h4>${esc(ti ? ti.name : tier.tier)}</h4>
        <span class="meta">${meters((tier.points ?? (ti ? ti.points : 0)) * 10)} · ${list.length}</span></header>
      ${body}
    </section>`;
  }).join('');

  const filters = [{ cls: 'all', name: 'All' }, ...TIERS.slice().reverse()]
    .map((f, k) => `<button type="button" class="af-btn${k === 0 ? ' on' : ` ${f.cls}`}" data-f="${f.cls}" aria-pressed="${k === 0}">${esc(f.name)}</button>`)
    .join('');

  return `<article class="card a-card ${t ? t.cls : 't-none'}" style="--qc:${safeColor(item.color)}" id="a-${i}">
    <div class="a-head">
      <span class="topic" style="--accent:${safeColor(item.color)}">${esc(item.topic)}</span>
      <span class="a-num">${i + 1}</span>
    </div>
    <h3 class="a-prompt">${esc(item.prompt)}</h3>
    <div class="a-you">
      ${item.yourAnswer
        ? `<span class="a-ans">“${esc(item.yourAnswer)}”</span>${tierChip(item.yourTier)}<strong>-${meters(depth)}</strong>`
        : `<span class="a-ans none">No answer</span>${tierChip(null)}<strong>0 m</strong>`}
    </div>
    <details class="a-all"${open ? ' open' : ''}>
      <summary>See all ${fmt(count)} answers</summary>
      ${sections ? `<div class="a-filter">
        <div class="af-btns" role="group" aria-label="Show tier">${filters}</div>
        <label class="sr-only" for="af-q-${i}">Search answers</label>
        <input class="field af-search" id="af-q-${i}" type="search" placeholder="Search answers…" autocomplete="off" autocapitalize="off" spellcheck="false">
      </div>` : ''}
      <div class="tiers">${sections || '<p class="empty">No answers came back.</p>'}</div>
      <p class="empty af-none" hidden>No answers match.</p>
    </details>
  </article>`;
}

/** Lowercase, accents stripped, letters/digits only: for the answer search box. */
function searchKey(text: unknown): string {
  return String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Tier buttons + search box inside each "See all answers" panel (one listener for all cards). */
function wireAnswerFilters(root: HTMLElement): void {
  const apply = (card: Element): void => {
    const f = card.querySelector<HTMLElement>('.af-btn.on')?.dataset.f || 'all';
    const q = searchKey(card.querySelector<HTMLInputElement>('.af-search')?.value);
    let shown = 0;
    for (const sec of card.querySelectorAll<HTMLElement>('.tier-sec')) {
      let hits = 0;
      for (const it of sec.querySelectorAll<HTMLElement>('[data-s]')) {
        const ok = !q || it.dataset.s!.includes(q);
        it.hidden = !ok;
        if (ok) hits += 1;
      }
      const vis = (f === 'all' || sec.dataset.tier === f) && hits > 0;
      sec.hidden = !vis;
      if (vis) shown += 1;
    }
    const none = card.querySelector<HTMLElement>('.af-none');
    if (none) none.hidden = shown > 0;
  };
  root.addEventListener('click', (e) => {
    const b = (e.target as Element).closest('.af-btn');
    if (!b) return;
    const card = b.closest('.a-card')!;
    for (const x of card.querySelectorAll('.af-btn')) {
      x.classList.toggle('on', x === b);
      x.setAttribute('aria-pressed', String(x === b));
    }
    apply(card);
  });
  root.addEventListener('input', (e) => {
    if ((e.target as Element).classList.contains('af-search')) apply((e.target as Element).closest('.a-card')!);
  });
}

/* The bearing: where your total depth leaves you. */
const BEARING: { from: number; to: number; icon: SpriteName; text: string }[] = [
  { from: 0, to: 1500, icon: 'plankton', text: 'Plankton. Still within sight of the boat.' },
  { from: 1501, to: 2500, icon: 'school', text: 'Schooler. Swimming with the school, fins a little frozen.' },
  { from: 2501, to: 3500, icon: 'rare', text: 'Rare. Even the reindeer can\'t follow you down here.' },
  { from: 3501, to: 4499, icon: 'angler', text: 'Deep cut. Santa doesn\'t deliver this far down.' },
  { from: 4500, to: Infinity, icon: 'krillTier', text: 'One in a Krillmas. You crashed the krill\'s secret Christmas party.' },
];

function bearingHTML(total: number): string {
  const t = Math.round(total);
  return `<ol class="bearing">${BEARING.map((b) => {
    const here = t >= b.from && t <= b.to;
    return `<li class="${here ? 'here' : ''}"${here ? ' aria-current="true"' : ''}>
      ${spriteSVG(b.icon, { cls: 'b-ico' })}
      <span class="b-range">${b.to === Infinity ? `${fmt(b.from)}+` : `${fmt(b.from)}–${fmt(b.to)}`} m</span>
      <span class="b-text">${esc(b.text)}</span>
      ${here ? '<span class="b-you">◀ You</span>' : ''}
    </li>`;
  }).join('')}</ol>`;
}

function diveLogHTML(results: QuestionResult[], questions: DiveQuestion[]): string {
  const cols = questions.map((qq, i) => {
    const r = results[i] || ({} as Partial<QuestionResult>);
    const t = tierInfo(r.tier);
    const depth = r.depth || (r.points || 0) * 10;
    const d = clamp(depth / 1000, 0, 1);
    const label = `Prompt ${i + 1}, ${qq.topic}: ${r.answer ? `${r.answer}, ${t ? t.name : r.tier}, ${meters(depth)} down` : 'no answer'}`;
    return `<button type="button" class="dl-col ${t ? t.cls : 't-none'}${r.answer ? '' : ' miss'}" style="--d:${d.toFixed(3)};--i:${i}" aria-label="${esc(label)}">
      <span class="dl-line"></span>
      <span class="dl-sprite">${tierIcon(r.tier)}</span>
      <span class="dl-tip" role="tooltip"><b>${esc(qq.topic)}</b><br>${r.answer ? `“${esc(r.answer)}”<br>${esc(t ? t.name : r.tier)} · -${meters(depth)}` : 'No answer · 0 m'}</span>
      <span class="dl-n">${i + 1}</span>
    </button>`;
  }).join('');
  return `<div class="divelog">
    <div class="dl-axis" aria-hidden="true"><span>0m</span><span>-250</span><span>-500</span><span>-750</span><span>-1000</span></div>
    <div class="dl-plot">${cols}</div>
  </div>`;
}

function resultsScreen(): void {
  const dive = state.dive!;
  setAccent('#5ad1ff');
  show(`<div class="loading" aria-busy="true">${krillSVG({ hat: true, cls: 'glow bob' })}
      <p id="ans-wait">Surfacing everything that was down there…</p></div>`, (el, alive) => {
    let attempts = 0;
    const timers: number[] = [];

    const load = async () => {
      try {
        const data = await api<AnswersResponse>(`/api/dive/${encodeURIComponent(dive.diveId)}/answers`, {});
        if (!alive()) return;
        render(Array.isArray(data?.questions) ? data.questions : []);
      } catch (err) {
        if (!alive()) return;
        // The last question's clock (or a failed skip) may still be running on the server: wait for it.
        if (((err as ApiError).status === 403 || (err as ApiError).code === 'not_finished') && attempts < 35) {
          attempts += 1;
          const msg = el.querySelector('#ans-wait');
          if (msg && attempts > 3) msg.textContent = 'Waiting for the last clock to run out…';
          timers.push(setTimeout(() => { if (alive()) load(); }, 1000));
          return;
        }
        // Couldn't get the answers: still let them save their score.
        render(null, err as ApiError);
      }
    };

    function render(items: AnswersQuestion[] | null, err: ApiError | null = null): void {
      // Trust the server's record of each question, so totals always match the leaderboard.
      if (items) {
        for (const it of items) {
          const i = dive.questions.findIndex((qq, k) => (qq.q ?? k) === it.q);
          if (i < 0) continue;
          const qq = dive.questions[i];
          state.results[i] = {
            topic: qq.topic, prompt: qq.prompt, color: qq.color,
            answer: it.yourAnswer ?? null, tier: it.yourTier ?? null,
            points: it.points || 0, depth: (it.points || 0) * 10,
          };
        }
        state.totalDepth = state.results.reduce((s, r) => s + ((r && r.depth) || 0), 0);
      }
      const total = state.totalDepth;
      setDepth(total);
      const cards = items
        ? dive.questions.map((qq, i) => {
          const it = items.find((x) => x.q === (qq.q ?? i));
          return it ? answerCardHTML({ ...it, topic: it.topic ?? qq.topic, prompt: it.prompt ?? qq.prompt, color: it.color ?? qq.color }, i, { open: DEMO_OPEN === 'all' || (DEMO_OPEN === 'first' && i === 0) }) : '';
        }).join('')
        : '';
      const lastName = storage(LS_NAME) || '';
      const found = state.results.filter((r) => r && isLegendary(r.tier)).length;

      const points = Math.round(total / 10);
      el.innerHTML = `
        <div class="results">
          <div class="res-head">
            <span class="logo logo-sm" data-text="KRILLMAS">KRILLMAS</span>
            <span class="label">Dive complete</span>
          </div>
          <div class="score" aria-label="Score ${fmt(points)}, total depth ${meters(total)}">
            <span class="score-num" id="count">0</span>
            <span class="score-side"><span class="score-depth">${total > 0 ? '-' : ''}${meters(total)}</span><span class="score-zone">${zoneFor(total)}</span></span>
          </div>
          ${found ? `<p class="found-line">${spriteSVG('krillTier', { cls: 'fl-ico' })} ${found} One in a Krillmas ${found > 1 ? 'answers' : 'answer'} found!</p>` : ''}
          <section class="block">
            <h2 class="label">Dive log <small>deeper = rarer</small></h2>
            ${diveLogHTML(state.results, dive.questions)}
          </section>
          <section class="block">
            <h2 class="label">The bearing</h2>
            ${bearingHTML(total)}
          </section>
          <div id="save-area">
            <form class="panel save" id="save-form" autocomplete="off">
              <label class="label" for="name-input">Put your dive on the leaderboard</label>
              <div class="row">
                <input class="field" id="name-input" type="text" maxlength="20" placeholder="Your name"
                  autocapitalize="words" enterkeyhint="done" value="${esc(lastName.slice(0, 20))}" required>
                <button class="btn primary" type="submit">Save</button>
              </div>
            </form>
          </div>
          <div class="row actions">
            <button class="btn primary big" type="button" id="again">Dive again</button>
            <button class="btn ghost" type="button" id="home">Surface</button>
          </div>
          <h2 class="reveal-title">What was down there</h2>
          <p class="reveal-sub">Your answers, and everything else that was down there.</p>
          <div class="a-cards" id="a-cards"></div>
          ${cards ? '<div class="row actions"><button class="btn primary big" type="button" id="again2">Dive again</button></div>' : ''}
        </div>`;
      const cardsEl = el.querySelector<HTMLElement>('#a-cards')!;
      if (cards) { cardsEl.innerHTML = cards; wireAnswerFilters(cardsEl); }
      else if (err) errorBox(cardsEl, err, () => { attempts = 0; el.innerHTML = `<div class="loading">${krillSVG({ hat: true, cls: 'glow bob' })}<p id="ans-wait">Surfacing everything that was down there…</p></div>`; load(); });

      const countEl = el.querySelector<HTMLElement>('#count')!;
      if (reducedMotion() || DEMO === 'results') countEl.textContent = fmt(points);
      else {
        const start = performance.now();
        const dur = 1600;
        const step = (now: number): void => {
          if (!alive()) return;
          const k = clamp((now - start) / dur, 0, 1);
          countEl.textContent = fmt(points * (1 - Math.pow(1 - k, 3)));
          if (k < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }
      announce(`Dive complete. Total depth ${meters(total)}. All answers are revealed below.`);
      // The dive-log markers drop in one by one (styles.css); each lands with a bloop, deeper = lower.
      if (!DEMO) {
        el.querySelectorAll<HTMLElement>('.dl-col:not(.miss)').forEach((col) => {
          const i = Number(col.style.getPropertyValue('--i')) || 0;
          const d = Number(col.style.getPropertyValue('--d')) || 0;
          setTimeout(() => { if (alive()) sfx('bloop', d * 100); }, reducedMotion() ? i * 90 : 300 + i * 140 + 380);
        });
      }

      el.querySelector('#again')!.addEventListener('click', startDive);
      el.querySelector('#again2')?.addEventListener('click', startDive);
      el.querySelector('#home')!.addEventListener('click', titleScreen);

      const area = el.querySelector<HTMLElement>('#save-area')!;
      const form = el.querySelector<HTMLFormElement>('#save-form')!;
      const input = el.querySelector<HTMLInputElement>('#name-input')!;
      const btn = form.querySelector('button')!;
      if (!lastName) input.focus({ preventScroll: true });

      const showSaved = (data: SavedData, name: string): void => {
        const entries = entriesOf(data.leaderboard ?? data);
        const rank = data.rank;
        area.innerHTML = `<div class="panel save">
          <p class="rank-line">${rank ? `You're <b>#${fmt(rank)}</b> on the leaderboard!` : 'Saved to the leaderboard!'}</p>
          ${leaderboardTable(entries, { limit: 20, highlight: { name, depth: data.yourBest ?? data.totalDepth ?? total } })}
        </div>`;
      };

      if (state.finished) { showSaved(state.finished, state.finished.name); }

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = input.value.trim().slice(0, 20);
        if (!name) { input.focus(); errorBox(form, { message: 'Type a name first.' }); return; }
        btn.disabled = true; btn.textContent = 'Saving…';
        try {
          const data = await api<FinishResponse>(`/api/dive/${encodeURIComponent(dive.diveId)}/finish`, { name });
          if (!alive()) return;
          storage(LS_NAME, name);
          state.finished = { ...data, name };
          showSaved(data, name);
          sfx('saved');
          if (data.rank && data.rank <= 20) sfx('bells', data.rank === 1 ? 14 : 6);
        } catch (err2) {
          if (!alive()) return;
          btn.disabled = false; btn.textContent = 'Save';
          if ((err2 as ApiError).code === 'already_finished') {
            try {
              const lb = await api<LeaderboardResponse>('/api/leaderboard');
              if (!alive()) return;
              showSaved({ leaderboard: entriesOf(lb), totalDepth: total }, name);
            } catch { errorBox(form, err2 as ApiError); }
            return;
          }
          errorBox(form, err2 as ApiError, () => form.requestSubmit());
        }
      });
    }

    load();
    return () => { timers.forEach(clearTimeout); };
  });
}


/* ------------------------------------------------------------------ */
/* Leaderboard                                                          */
/* ------------------------------------------------------------------ */

function leaderboardScreen(): void {
  diving = false;
  setAccent('#ffd84d');
  show(`
    <div class="center lb-head">
      <p class="label">Hall of the deep</p>
      <h1 class="logo logo-md" data-text="DEEPEST DIVERS">DEEPEST DIVERS</h1>
    </div>
    <section class="panel"><div id="lb-full"><p class="empty">Loading…</p></div></section>
    <div class="row actions center-row">
      <button class="btn primary big" type="button" id="start">Start a dive</button>
      <button class="btn ghost" type="button" id="home">Back</button>
    </div>`, (el, alive) => {
    el.querySelector('#start')!.addEventListener('click', startDive);
    el.querySelector('#home')!.addEventListener('click', titleScreen);
    focusFirst(el, '#home');
    const slot = el.querySelector('#lb-full')!;
    const load = async () => {
      try {
        const data = await api<LeaderboardResponse>('/api/leaderboard');
        if (!alive()) return;
        const name = storage(LS_NAME);
        slot.innerHTML = leaderboardTable(entriesOf(data), { limit: 20, highlight: name ? { name, depth: null } : null });
      } catch (err) {
        if (!alive()) return;
        slot.innerHTML = '';
        errorBox(slot, err as ApiError, load);
      }
    };
    load();
  });
}

/* ------------------------------------------------------------------ */
/* Demo data (no network)                                               */
/* ------------------------------------------------------------------ */

const DEMO_DIVE: DiveResponse = {
  diveId: 'demo',
  timeLimit: 25,
  questions: [
    { q: 0, topic: 'Frieren', prompt: 'Name a character from the First-Class Mage Exam arc', color: '#28c2be', answerCount: 31 },
    { q: 1, topic: 'QWER', prompt: 'Name a QWER song', color: '#ffb1c8', answerCount: 32 },
    { q: 2, topic: 'Deadlock', prompt: 'Name a Deadlock ultimate', color: '#f7c243', answerCount: 44 },
    { q: 3, topic: 'Minecraft', prompt: 'Name a Minecraft status effect', color: '#96d448', answerCount: 41 },
    { q: 4, topic: 'Risk of Rain 2', prompt: 'Name a Risk of Rain 2 stage', color: '#48d7fe', answerCount: 48 },
    { q: 5, topic: 'K-pop', prompt: 'Name a K-pop girl group', color: '#a787f6', answerCount: 50 },
    { q: 6, topic: 'Fortnite', prompt: 'Name a Fortnite collab character', color: '#e7b4fe', answerCount: 676 },
  ],
};

const DEMO_DEADLOCK: { tiers: TierList[] } = {
  tiers: [
    { tier: 'Common', points: 10, answers: ['Bullet Dance|Haze', 'Storm Cloud|Seven', 'Hyper Beam|Bebop', 'Death Slam|Lash', 'Singularity|Dynamo', 'Assassinate|Vindicta', 'Goo Ball|Viscous', 'Frozen Shelter|Kelvin', 'Killing Blow|Shiv'] },
    { tier: 'Schooler', points: 30, answers: ['Seismic Impact|Abrams', 'Last Stand|Warden', 'Soul Exchange|Lady Geist', 'Guided Owl|Grey Talon', 'Concussive Combustion|Infernus', 'Air Drop|Ivy', 'Telekinesis|Wraith', 'Heavy Barrage|McGinnis', 'Shadow Transformation|Yamato', 'Affliction|Pocket'] },
    { tier: 'Rare', points: 60, answers: ['Spirit Lasso|Holliday', 'Return to Shadows|Calico', 'Hotel Guest|The Doorman', 'Eternal Night|Drifter', 'Chain Gang|Billy', 'Naptime|Rem', 'Lycan Curse|Silver', 'Nox Nostra|Mina', 'Rallying Charge|Paige', 'Petrifying Bola|Vyper', 'Traveler|Mirage'] },
    { tier: 'Deep Cut', points: 85, answers: ['Paradoxical Swap|Paradox', 'Audience Participation|Sinclair', 'Borrowed Decree|Graves', 'Shining Wonder|Celeste', 'Ira Domini|Venator', 'Itani Lo Sahn|Apollo', 'Shocking Reanimation|Victor', 'Feed The Birds|Baba', 'Close The Deal|Deadman Danny', 'Lurking Terrors|Nurse Harrow', 'Rule, Ratannia!|Rat King', 'Develop Queen|Solomon', 'Abstract Landscape|Violet'] },
    { tier: 'One in a Krillmas', points: 100, answers: ['Combo|Mo & Krill|In a game named after krill, the deepest answer had to belong to the hero with Krill in his name.'] },
  ].map((t) => ({ ...t, answers: t.answers.map((s) => { const [answer, note, funFact] = s.split('|'); return funFact ? { answer, note, funFact } : { answer, note }; }) })),
};


// Small sample lists for the other demo questions: [common, schooler, rare, deep, 'Top|note|fun fact'].
const demoTiers = (lists: string[][]): TierList[] => ['Common', 'Schooler', 'Rare', 'Deep Cut', 'One in a Krillmas'].map((tier, i) => ({
  tier,
  points: [10, 30, 60, 85, 100][i],
  answers: lists[i].map((str) => { const [answer, note, funFact] = str.split('|'); return funFact ? { answer, note, funFact } : (note ? { answer, note } : { answer }); }),
}));
const DEMO_LISTS: Record<string, TierList[]> = {
  Frieren: demoTiers([['Frieren|Examinee', 'Fern|Examinee', 'Stark'], ['Übel|Examinee', 'Serie|Examiner', 'Denken|Examinee'], ['Lawine|Examinee', 'Methode|Examinee', 'Genau|Examiner'], ['Edel|Examinee', 'Blei|Examinee', 'Länge|Examinee'],
    ['Dünste|Examinee|Dünste was in Party 17 with Edel and Blei, made it all the way to Serie\'s final interview, and failed it.']]),
  QWER: demoTiers([['T.B.H', 'Discord', 'Dear'], ['Soda', 'Manito', 'Harmony of Stars'], ['Ferris Wheel', 'Rebound', 'Overdrive'], ['Secret Diary', 'G9JB', 'Pioneer'],
    ['Blue Whale|2025|A remake of YB\'s 2011 song. Fitting answer: on a feeding day, a real blue whale eats about 16 tonnes of krill.']]),
  Deadlock: DEMO_DEADLOCK.tiers,
  Minecraft: demoTiers([['Speed', 'Strength', 'Poison'], ['Slowness', 'Haste', 'Wither'], ['Nausea', 'Levitation', "Dolphin's Grace|Java only"], ['Conduit Power', 'Oozing', 'Trial Omen'],
    ['Breath of the Nautilus||Added in 2025: while you ride a nautilus, your oxygen bar freezes so you can\'t drown.']]),
  'Risk of Rain 2': demoTiers([['Distant Roost', 'Titanic Plains', 'Sky Meadow'], ['Sundered Grove', 'Void Fields', 'Gilded Coast'], ['Void Locus', 'Bulwark\'s Ambry'], ['Conduit Canyon', 'Neural Sanctum'],
    ['A Moment, Whole|Base game|You only get here by carrying Beads of Fealty to the Obelisk, and it drops you into a fight with a Twisted Scavenger.']]),
  'K-pop': demoTiers([['BLACKPINK', 'TWICE', 'aespa'], ['MAMAMOO', 'ILLIT', 'STAYC'], ['Dreamcatcher', 'tripleS', 'KARA'], ['Billlie', 'Rocket Punch', 'PURPLE KISS'],
    ['QWER|Band, debuted 2023|The name comes from the Q, W, E and R keys gamers know from League of Legends.']]),
  Fortnite: demoTiers([['Batman', 'Spider-Man', 'Goku'], ['Kratos', 'Master Chief', 'Naruto'], ['Zuko', 'Katara', 'Korra'], ['Neytiri', 'Cobra Kai Fighter'],
    ['The Foundation|Chapter 3|The Foundation\'s mask came off to reveal he\'s played by Dwayne \'The Rock\' Johnson.']]),
};

function demoAnswers(): AnswersResponse {
  return {
    questions: DEMO_DIVE.questions.map((qq, i) => {
      const r = state.results[i] || DEMO_RESULTS[i] || ({} as Partial<QuestionResult>);
      return { q: qq.q, topic: qq.topic, prompt: qq.prompt, color: qq.color, yourAnswer: r.answer ?? null, yourTier: r.tier ?? null, points: r.points || 0, tiers: structuredClone(DEMO_LISTS[qq.topic] || []) };
    }),
  };
}

const DEMO_RESULTS: QuestionResult[] = [
  { answer: 'Dünste', tier: 'One in a Krillmas', points: 100, depth: 1000 },
  { answer: 'T.B.H', tier: 'Common', points: 10, depth: 100 },
  { answer: 'Ira Domini', tier: 'Deep Cut', points: 85, depth: 850 },
  { answer: 'Dolphin\'s Grace', tier: 'Rare', points: 60, depth: 600 },
  { answer: null, tier: null, points: 0, depth: 0 },
  { answer: 'Billlie', tier: 'Deep Cut', points: 85, depth: 850 },
  { answer: 'The Foundation', tier: 'One in a Krillmas', points: 100, depth: 1000 },
];

const DEMO_LEADERBOARD: LeaderboardEntry[] = [
  { name: 'Sleigher', depth: 5220, date: '2026-12-25', results: [
    { topic: 'Fortnite', prompt: 'Name a Fortnite collab character', answer: 'The Foundation', tier: 'One in a Krillmas', points: 100 },
    { topic: 'Frieren', prompt: 'Name a character from the First-Class Mage Exam arc', answer: 'Dünste', tier: 'One in a Krillmas', points: 100 },
    { topic: 'QWER', prompt: 'Name a QWER song', answer: 'T.B.H', tier: 'Common', points: 10 },
    { topic: 'Deadlock', prompt: 'Name a Deadlock ultimate', answer: 'Ira Domini', tier: 'Deep Cut', points: 85 },
    { topic: 'Minecraft', prompt: 'Name a Minecraft status effect', answer: "Dolphin's Grace", tier: 'Rare', points: 60 },
    { topic: 'Risk of Rain 2', prompt: 'Name a Risk of Rain 2 stage', answer: null, tier: null, points: 0 },
    { topic: 'K-pop', prompt: 'Name a K-pop girl group', answer: 'Billlie', tier: 'Deep Cut', points: 85 },
  ] },
  { name: 'Blitzen', depth: 4400, date: '2026-12-24' },
  { name: 'xX_ChestGoblin_Xx', depth: 3910, date: '2026-12-25' },
  { name: 'Fern', depth: 3350, date: '2026-12-23' },
  { name: 'Mo & Krill', depth: 2870, date: '2026-12-22' },
  { name: 'Denken', depth: 2400, date: '2026-12-22' },
  { name: 'Stark', depth: 1930, date: '2026-12-21' },
  { name: 'Lemurian', depth: 1210, date: '2026-12-21' },
];

// The request bodies the demo looks at.
interface DemoBody { text?: string; name?: string }

let demoGuessCount = 0;
async function demoApi(path: string, body?: DemoBody): Promise<unknown> {
  if (path.endsWith('/guess') || path.endsWith('/finish')) await sleep(150);
  if (path === '/api/leaderboard') return { entries: DEMO_LEADERBOARD };
  if (path === '/api/dive') return structuredClone(DEMO_DIVE);
  if (path.endsWith('/start')) return { ok: true, timeLimit: 25, endsAt: Date.now() + 25000 };
  if (path.endsWith('/guess')) {
    demoGuessCount += 1;
    const text = String(body?.text || '').trim().toLowerCase();
    if (!text) return { accepted: false, reason: 'empty' };
    if (text.length > 4 && text.startsWith('paradoxical') && text !== 'paradoxical swap') return { accepted: false, reason: 'suggest', suggestion: 'Paradoxical Swap' };
    for (const tier of DEMO_DEADLOCK.tiers) {
      const hit = tier.answers.find((a) => a.answer.toLowerCase() === text);
      if (hit) return { accepted: true, answer: hit.answer, tier: tier.tier, points: tier.points, depth: tier.points * 10, note: hit.note, ...(hit.funFact ? { funFact: hit.funFact } : {}) };
    }
    // Make the demo playable for any prompt: every third guess is accepted.
    if (demoGuessCount % 3 === 0) {
      const tier = DEMO_DEADLOCK.tiers[demoGuessCount % DEMO_DEADLOCK.tiers.length];
      return { accepted: true, answer: body!.text, tier: tier.tier, points: tier.points, depth: tier.points * 10 };
    }
    return { accepted: false, reason: 'not_found' };
  }
  if (path.endsWith('/skip')) return { ok: true };
  if (path.endsWith('/answers')) return demoAnswers();
  if (path.endsWith('/finish')) {
    if (!String(body?.name || '').trim()) throw new ApiError(400, 'name_required', 'Type a name first.');
    const entries = [...DEMO_LEADERBOARD, { name: body!.name, depth: state.totalDepth, date: new Date().toISOString() }]
      .sort((a, b) => b.depth - a.depth);
    const rank = entries.findIndex((e) => e.name === body!.name && e.depth === state.totalDepth) + 1;
    return { totalDepth: state.totalDepth, rank, yourBest: state.totalDepth, results: [], leaderboard: entries };
  }
  throw new ApiError(404, 'not_found', 'Unknown demo endpoint.');
}

function runDemo(screen: string): void {
  switch (screen) {
    case 'intro': introScreen(); break;
    case 'question':
      state.dive = structuredClone(DEMO_DIVE);
      state.qi = 2;
      state.results = DEMO_RESULTS.slice(0, 2).map((r, i) => ({ ...r, topic: DEMO_DIVE.questions[i].topic }));
      state.totalDepth = 1100;
      setDepth(state.totalDepth, { instant: true });
      questionScreen();
      break;
    case 'reveal': // the per-question reveal moved to the end of the dive
    case 'results': {
      state.dive = structuredClone(DEMO_DIVE);
      state.qi = 6;
      state.results = DEMO_RESULTS.slice();
      state.totalDepth = DEMO_RESULTS.reduce((s, r) => s + r.depth, 0);
      setDepth(state.totalDepth, { instant: true });
      if (DEMO_STATE === 'found') state.results[2] = { answer: 'Combo', tier: 'One in a Krillmas', points: 100, depth: 1000 };
      state.totalDepth = state.results.reduce((sum, r) => sum + r.depth, 0);
      if (DEMO_STATE === 'saved') {
        const entries = [...DEMO_LEADERBOARD, { name: 'Sleigher', depth: state.totalDepth, date: '2026-12-25' }].sort((a, b) => b.depth - a.depth);
        state.finished = { name: 'Sleigher', totalDepth: state.totalDepth, rank: entries.findIndex((e) => e.name === 'Sleigher' && e.depth === state.totalDepth) + 1, leaderboard: entries };
      }
      resultsScreen();
      break;
    }
    case 'leaderboard': leaderboardScreen(); break;
    default: titleScreen();
  }
}

/* ------------------------------------------------------------------ */
/* Boot                                                                 */
/* ------------------------------------------------------------------ */

scene = initScene($('#scene'), { reducedMotion });
initCorners();
applySettings();
setDepth(0, { instant: true });

if (DEMO) { root.classList.add('demo'); runDemo(DEMO); }
else if (!storage(LS_INTRO)) introScreen();
else titleScreen();
