// Tiny 8-bit sound effects made on the fly with the Web Audio API (no sound files).
// On by default; turning it off is remembered. Browsers only allow audio after a click or key press.

const LS_SOUND = 'krillmas:sound';
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let enabled = true;

try { enabled = localStorage.getItem(LS_SOUND) !== '0'; } catch { /* private mode */ }

function ensure(): AudioContext | null {
  if (!enabled) return null;
  if (!ctx) {
    const AC = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.18;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

// Unlock audio on the first interaction if sound was left on last time.
const unlock = () => { if (enabled) ensure(); };
window.addEventListener('pointerdown', unlock, { once: true });
window.addEventListener('keydown', unlock, { once: true });

export const soundOn = () => enabled;

export function setSound(on: unknown): void {
  enabled = !!on;
  try { localStorage.setItem(LS_SOUND, enabled ? '1' : '0'); } catch { /* ignore */ }
  if (enabled) { ensure(); tone(880, 0.06, { type: 'square', vol: 0.5 }); }
}

const NOTE = (n: number): number => 440 * Math.pow(2, (n - 69) / 12); // MIDI note -> Hz

interface ToneOpts { type?: OscillatorType; vol?: number; at?: number; slide?: number }

function tone(freq: number, dur: number, { type = 'square', vol = 1, at = 0, slide = 0 }: ToneOpts = {}): void {
  const c = ensure();
  if (!c) return;
  const t0 = c.currentTime + at;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slide) osc.frequency.linearRampToValueAtTime(Math.max(30, freq + slide), t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.008);
  g.gain.setValueAtTime(vol, t0 + Math.max(0.01, dur - 0.03));
  g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g); g.connect(master!);
  osc.start(t0); osc.stop(t0 + dur + 0.02);
}

// Jingle Bells, the first two lines: for finding the One in a Krillmas.
const JINGLE: [number, number][] = [
  [64, 1], [64, 1], [64, 2], [64, 1], [64, 1], [64, 2],
  [64, 1], [67, 1], [60, 1.5], [62, 0.5], [64, 4],
];

export type SfxName = 'skip' | 'confirm' | 'hmm' | 'bloop' | 'saved' | 'bells' | 'bubbles' | 'tick' | 'wrong' | 'empty' | 'suggest' | 'accept' | 'fanfare' | 'timeup' | 'dive' | 'click';

export function sfx(name: SfxName, arg = 0): void {
  if (!enabled) return;
  switch (name) {
    // arg 1: the last 3 seconds, higher and a little louder
    case 'tick': tone(arg ? 1760 : 1320, 0.035, { type: 'square', vol: arg ? 0.35 : 0.25 }); break;
    case 'skip': tone(880, 0.18, { type: 'triangle', vol: 0.5, slide: -620 }); break;
    case 'confirm': tone(1175, 0.07, { type: 'triangle', vol: 0.7 }); break;
    case 'hmm': // a questioning "hmm?" for a guess that fits several answers
      tone(392, 0.09, { type: 'triangle', vol: 0.6 });
      tone(523, 0.14, { type: 'triangle', vol: 0.6, at: 0.1, slide: 40 });
      break;
    case 'bloop': { // a dive-log marker landing; arg 0-100 = how deep (deeper = lower)
      const f = 760 - Math.max(0, Math.min(100, arg)) * 5;
      tone(f, 0.12, { type: 'sine', vol: 0.8, slide: -f * 0.45 });
      break;
    }
    case 'saved':
      [67, 72, 76].forEach((n, i) => tone(NOTE(n), 0.09, { type: 'square', vol: 0.45, at: i * 0.08 }));
      break;
    case 'bells': { // sleigh bells; arg = how many shakes
      const n = Math.max(4, arg || 6);
      for (let i = 0; i < n; i++) {
        tone(2637 + (i % 2) * 523, 0.045, { type: 'square', vol: 0.18, at: 0.3 + i * 0.075 });
        tone(3520, 0.03, { type: 'triangle', vol: 0.12, at: 0.32 + i * 0.075 });
      }
      break;
    }
    case 'bubbles': // a few small bubbles rising as the camera sinks
      for (let i = 0; i < 4; i++) {
        const f = 500 + Math.random() * 500;
        tone(f, 0.06, { type: 'sine', vol: 0.35, at: i * 0.07 + Math.random() * 0.04, slide: f * 0.6 });
      }
      break;
    case 'wrong':
      tone(196, 0.09, { type: 'sawtooth', vol: 0.45 });
      tone(147, 0.14, { type: 'sawtooth', vol: 0.45, at: 0.09 });
      break;
    case 'empty': // a softer "nope" for an empty guess
      tone(330, 0.05, { type: 'square', vol: 0.3 });
      tone(247, 0.08, { type: 'square', vol: 0.3, at: 0.06 });
      break;
    case 'suggest':
      tone(988, 0.06, { type: 'triangle', vol: 0.8 });
      tone(1319, 0.09, { type: 'triangle', vol: 0.8, at: 0.07 });
      break;
    case 'accept': {
      // Deeper tiers play longer, lower arpeggios.
      const base = [79, 76, 72, 67][Math.max(0, Math.min(3, arg))];
      const steps = [0, 4, 7, 12, 16].slice(0, 2 + Math.min(3, arg));
      steps.forEach((s, i) => tone(NOTE(base + s), 0.08, { type: 'square', vol: 0.6, at: i * 0.07 }));
      break;
    }
    case 'fanfare': {
      let at = 0;
      const beat = 0.14;
      for (const [n, len] of JINGLE) {
        tone(NOTE(n + 12), beat * len * 0.9, { type: 'square', vol: 0.55, at });
        at += beat * len;
      }
      tone(NOTE(48), beat * 8, { type: 'triangle', vol: 0.6 });
      tone(NOTE(55), beat * 8, { type: 'triangle', vol: 0.6, at: beat * 8 });
      break;
    }
    case 'timeup':
      tone(523, 0.1, { type: 'square', vol: 0.4 });
      tone(392, 0.1, { type: 'square', vol: 0.4, at: 0.1 });
      tone(262, 0.22, { type: 'square', vol: 0.4, at: 0.2 });
      break;
    case 'dive': tone(660, 0.35, { type: 'triangle', vol: 0.5, slide: -480 }); break;
    case 'click': tone(1046, 0.03, { type: 'square', vol: 0.3 }); break;
    default: break;
  }
}
