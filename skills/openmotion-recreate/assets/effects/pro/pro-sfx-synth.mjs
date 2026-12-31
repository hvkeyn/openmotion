#!/usr/bin/env node
/** pro-sfx-synth.mjs — procedural, dependency-free SFX synthesis for OpenMotion Pro.
 *
 * Every sound is generated from math (noise, swept filters, sine/saw partials,
 * envelopes) so the whole palette is original CC0-like material with no downloads.
 * Recipes follow published motion-design sound design targets:
 *   - a whoosh is band-swept noise with an accelerating rise and a faster fall;
 *   - an impact is transient (noise > 1 kHz) + body + sub (30-60 Hz) + tail;
 *   - a riser is an exponential sweep that ends on the cut;
 *   - a sub drop is a sine gliding 64 -> 38 Hz with added harmonics for phones;
 *   - syncAt records the fraction of the sound where the main peak/transient lands.
 *
 * API:
 *   generateSfx({ recipe, out, duration?, seed?, key?, peak? }) -> metadata
 *   generateSfxPack(outDir, { recipes?, seed? }) -> { files, manifestPath, ... }
 *   resolveSynthKey('@synth:impact-sub?duration=1.2&seed=2') -> cached WAV path
 *   listSynthRecipes() -> metadata entries keyed as @synth:<name>
 *
 * CLI:
 *   node pro-sfx-synth.mjs --list
 *   node pro-sfx-synth.mjs --recipe whoosh-air --out whoosh.wav [--duration 0.6] [--seed 1] [--key 44] [--peak 0.89]
 *   node pro-sfx-synth.mjs --pack <dir> [--recipes a,b,c] [--seed 1]
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SFX_SYNTH_PACK_SCHEMA = 'openmotion.sfx-synth-pack.v1';
export const SFX_SYNTH_GENERATOR = 'pro-sfx-synth/1';
export const SFX_SYNTH_SAMPLE_RATE = 48000;
export const SYNTH_CACHE_DIR = path.join(os.tmpdir(), 'openmotion-sfx-synth');
const SR = SFX_SYNTH_SAMPLE_RATE;
const TAU = Math.PI * 2;

function rng(seed = 1) {
  let s = (Number(seed) >>> 0) || 0x9e3779b9;
  return () => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}
const clamp01 = v => Math.max(0, Math.min(1, v));
const peakOf = a => { let p = 0; for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > p) p = v; } return p; };

/** One-pole coefficient for a cutoff in Hz. */
const coef = hz => 1 - Math.exp(-TAU * Math.max(5, hz) / SR);

/** Swept band-limit: one-pole LP minus a lower HP state -> soft band-pass. */
function sweptBand(out, rngFn, { fromHz, peakHz, toHz, peakAt = 0.55, env, lpOnly = false }) {
  const n = out.length; let lp = 0, hpLow = 0;
  for (let i = 0; i < n; i++) {
    const x = n > 1 ? i / (n - 1) : 0;
    const k = x < peakAt ? Math.pow(x / Math.max(1e-6, peakAt), 0.85) : 1 - 2 * (x - peakAt) / Math.max(1e-6, 1 - peakAt);
    const hz = k >= 0 ? fromHz * Math.pow(peakHz / fromHz, k) : peakHz * Math.pow(toHz / peakHz, -k);
    const w = rngFn();
    const aL = coef(hz); lp += aL * (w - lp);
    let band = lp;
    if (!lpOnly) { const aH = coef(Math.max(30, hz * 0.38)); hpLow += aH * (lp - hpLow); band = lp - hpLow; }
    out[i] = band * env(x, i, n);
  }
}

// ---------- recipes ----------
function whooshAir(n, rnd) {
  const out = new Float32Array(n);
  sweptBand(out, rnd, { fromHz: 240, peakHz: 3300, toHz: 420, peakAt: 0.56,
    env: x => x < 0.56 ? Math.pow(x / 0.56, 2.4) : Math.pow(1 - (x - 0.56) / 0.44, 1.6) });
  return out;
}
function whooshHeavy(n, rnd) {
  const out = new Float32Array(n);
  sweptBand(out, rnd, { fromHz: 110, peakHz: 1300, toHz: 180, peakAt: 0.52,
    env: x => x < 0.52 ? Math.pow(x / 0.52, 2.1) : Math.pow(1 - (x - 0.52) / 0.48, 1.5) });
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1), t = i / SR;
    const e = x < 0.52 ? Math.pow(x / 0.52, 2.0) : Math.pow(1 - (x - 0.52) / 0.48, 1.6);
    const f = 46 + 16 * e; ph += TAU * f / SR;
    out[i] = out[i] * 0.85 + Math.sin(ph) * e * 0.55 + Math.sin(ph * 2) * e * 0.08 + Math.sin(TAU * 7 * t) * e * 0.02;
  }
  return out;
}
function slash(n, rnd) {
  const out = new Float32Array(n);
  sweptBand(out, rnd, { fromHz: 2200, peakHz: 8200, toHz: 1600, peakAt: 0.22,
    env: x => x < 0.22 ? Math.pow(x / 0.22, 2.2) : Math.pow(1 - (x - 0.22) / 0.78, 2.4) });
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1); out[i] += Math.sin(TAU * (1800 + 2600 * x) * (i / SR)) * Math.exp(-x * 9) * 0.05;
  }
  return out;
}
function swordDraw(n, rnd) {
  const out = new Float32Array(n);
  sweptBand(out, rnd, { fromHz: 900, peakHz: 5200, toHz: 1500, peakAt: 0.38,
    env: x => x < 0.38 ? Math.pow(x / 0.38, 2.0) : Math.pow(1 - (x - 0.38) / 0.62, 1.8) });
  const partials = [[1920, 0.40, 0.55], [2630, 0.28, 0.45], [3480, 0.22, 0.4], [4650, 0.16, 0.32], [5980, 0.10, 0.25]];
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1), t = x * (n / SR);
    let ring = 0;
    for (const [f, amp, tau] of partials) ring += Math.sin(TAU * f * t * (0.92 + 0.12 * x)) * amp * Math.exp(-t / tau);
    const e = x < 0.2 ? x / 0.2 : Math.max(0, 1 - (x - 0.2) / 0.8);
    out[i] = out[i] * 0.5 + ring * e * 0.5;
  }
  return out;
}
function metalClash(n, rnd) {
  const out = new Float32Array(n);
  const partials = [[620, 0.5, 0.42], [1040, 0.42, 0.34], [1710, 0.36, 0.30], [2490, 0.28, 0.24], [3460, 0.22, 0.19], [4980, 0.15, 0.14], [6640, 0.09, 0.1]];
  for (let i = 0; i < n; i++) {
    const t = i / SR, x = i / (n - 1);
    let s = 0;
    for (const [f, amp, tau] of partials) s += Math.sin(TAU * f * t + f * 0.01) * amp * Math.exp(-t / tau);
    const burst = (i < 0.012 * SR) ? rnd() * Math.exp(-i / (0.0025 * SR)) * 1.4 : 0;
    out[i] = (s * 0.62 + Math.sin(TAU * 92 * t) * 0.32 * Math.exp(-t / 0.08)) * (1 - Math.pow(x, 6)) + burst;
  }
  return out;
}
function impactSub(n, rnd, { keyHz = 46 } = {}) {
  const out = new Float32Array(n);
  const endF = keyHz, startF = endF * 3.2;
  let ph = 0, phBody = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, x = i / (n - 1);
    const f = endF + (startF - endF) * Math.exp(-t / 0.045);
    ph += TAU * f / SR;
    const bf = endF * 1.55 + (startF * 1.7 - endF * 1.55) * Math.exp(-t / 0.03);
    phBody += TAU * bf / SR;
    const subEnv = (1 - Math.exp(-t / 0.002)) * Math.exp(-t / 0.30);
    const bodyEnv = Math.exp(-t / 0.09);
    const click = (i < 0.009 * SR) ? rnd() * Math.exp(-i / (0.0018 * SR)) * 0.9 : 0;
    const crack = (i < 0.035 * SR) ? rnd() * Math.exp(-i / (0.008 * SR)) * 0.32 : 0;
    out[i] = Math.sin(ph) * subEnv * 0.95 + Math.sin(phBody) * bodyEnv * 0.35 + click + crack;
    if (x > 0.94) out[i] *= (1 - x) / 0.06; // soft gate at the end
  }
  return out;
}
function punch(n, rnd, { keyHz = 68 } = {}) {
  const out = new Float32Array(n);
  const endF = keyHz, startF = endF * 2.6; let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = endF + (startF - endF) * Math.exp(-t / 0.022); ph += TAU * f / SR;
    const env = (1 - Math.exp(-t / 0.0015)) * Math.exp(-t / 0.065);
    const click = i < 0.006 * SR ? rnd() * Math.exp(-i / (0.0012 * SR)) * 0.8 : 0;
    const smack = i < 0.02 * SR ? rnd() * Math.exp(-i / (0.004 * SR)) * 0.3 : 0;
    out[i] = Math.sin(ph) * env + Math.sin(ph * 1.9) * env * 0.2 + click + smack;
  }
  return out;
}
function subDrop(n, rnd, { keyHz = 38 } = {}) {
  const out = new Float32Array(n); let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, x = i / (n - 1);
    const gl = Math.min(1, t / 0.6);
    const f = keyHz * (1 + 0.85 * Math.pow(1 - gl, 2)); ph += TAU * f / SR;
    const env = (1 - Math.exp(-t / 0.004)) * (0.35 + 0.65 * Math.exp(-Math.max(0, t - 0.12) / 0.42));
    const s = Math.sin(ph) + 0.22 * Math.sin(2 * ph) + 0.09 * Math.sin(3 * ph);
    out[i] = Math.tanh(s * 1.15) * env * (x > 0.96 ? (1 - x) / 0.04 : 1);
  }
  return out;
}
function riser(n, rnd) {
  const out = new Float32Array(n); let ph = 0, lp = 0, hp = 0;
  let lpP = 0;
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1), t = i / SR;
    const fTone = 180 * Math.pow(1600 / 180, Math.pow(x, 1.7)); ph += TAU * fTone / SR;
    const fNoise = 180 * Math.pow(6500 / 180, Math.pow(x, 2.0));
    const w = rnd(); lp += coef(fNoise) * (w - lp); const aH = coef(Math.max(40, fNoise * 0.35)); hp += aH * (lp - hp);
    const band = lp - hp;
    const saw = (ph / TAU) % 1 * 2 - 1; lpP += coef(400 + 2500 * x * x) * (saw - lpP);
    const env = Math.pow(x, 2.4);
    out[i] = (band * 0.7 + lpP * 0.42 + Math.sin(ph) * 0.26) * env;
    if (x > 0.985) out[i] *= (1 - x) / 0.015;
  }
  return out;
}
function reverseWhoosh(n, rnd) {
  const out = new Float32Array(n);
  sweptBand(out, rnd, { fromHz: 300, peakHz: 5200, toHz: 900, peakAt: 0.9,
    env: x => x < 0.9 ? Math.pow(x / 0.9, 2.8) : Math.pow(1 - (x - 0.9) / 0.1, 0.9) });
  return out;
}
function braam(n, rnd, { keyHz = 43.65 } = {}) {
  const out = new Float32Array(n);
  const oscs = [[keyHz * 0.5, 0.32, -2], [keyHz, 0.5, 0], [keyHz * 1.004, 0.42, 3], [keyHz * 0.996, 0.38, -3], [keyHz * 2, 0.34, 5], [keyHz * 2.006, 0.22, -5], [keyHz * 3, 0.18, 2]];
  let lp = 0, lp2 = 0, phSub = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, x = i / (n - 1);
    let s = 0;
    for (const [f, amp, cents] of oscs) {
      const ff = f * Math.pow(2, cents / 1200);
      const p = (ff * t) % 1, saw = 2 * p - 1;
      s += saw * amp;
    }
    const cutoff = 760 + 1300 * Math.exp(-t / 0.11) + 140 * Math.sin(Math.min(1, t / 0.5) * Math.PI);
    lp += coef(cutoff) * (s - lp); lp2 += coef(cutoff * 0.7) * (lp - lp2);
    phSub += TAU * keyHz / SR;
    const env = Math.min(1, t / 0.07) * Math.max(0, 1 - Math.max(0, t - 0.9) / 0.95);
    const drive = 1.2 + 2.4 * Math.min(1, t / 0.35);
    out[i] = (Math.tanh((lp + lp2 * 0.5) * drive) * 0.8 + Math.sin(phSub) * 0.4) * env;
  }
  return out;
}
function blackFlashBoom(n, rnd, { keyHz = 46 } = {}) {
  const out = new Float32Array(n); const hitAt = 0.38 * SR;
  sweptBand(out.subarray(0, hitAt), rnd, { fromHz: 240, peakHz: 6000, toHz: 1200, peakAt: 0.93, env: x => Math.pow(x, 2.6) });
  let ph = 0;
  for (let i = hitAt; i < n; i++) {
    const t = (i - hitAt) / SR, x = (i - hitAt) / (n - hitAt);
    const f = keyHz + keyHz * 2.2 * Math.exp(-t / 0.05); ph += TAU * f / SR;
    const sub = Math.sin(ph) * Math.exp(-t / 0.42) * (1 - Math.exp(-t / 0.002));
    const noise = t < 0.09 ? rnd() * Math.exp(-t / 0.018) * 0.6 : 0;
    const tail = t < 0.9 ? rnd() * Math.exp(-t / 0.3) * 0.12 : 0;
    out[i] += (sub + noise + Math.sin(ph * 2.01) * Math.exp(-t / 0.12) * 0.2 + tail) * (x > 0.95 ? (1 - x) / 0.05 : 1);
  }
  return out;
}
function glitch(n, rnd) {
  const out = new Float32Array(n);
  let segStart = 0, freq = 700, hold = 0;
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    if (i - segStart > hold || hold === 0) {
      segStart = i; hold = Math.max(1, Math.round((0.012 + 0.028 * Math.abs(rnd()) / 1) * SR));
      freq = 180 * Math.pow(16, Math.abs(rnd()));
      const burst = Math.abs(rnd()) > 0.35 ? 1 : 0;
      out[i] = burst * rnd() * 0.7;
    } else {
      const p = ((i - segStart) / SR * freq) % 1;
      out[i] = (p < 0.5 ? 1 : -1) * 0.22 + rnd() * 0.28;
    }
    out[i] *= 0.5 + 0.5 * Math.exp(-x * 3.5);
  }
  return out;
}
function sparkle(n, rnd) {
  const out = new Float32Array(n);
  const scale = [2093, 2349, 2637, 3136, 3520, 4186, 4699, 5274, 6272, 7040];
  const pings = 26;
  for (let p = 0; p < pings; p++) {
    const start = Math.floor(Math.abs(rnd()) * 0.8 * SR);
    const f = scale[Math.floor(Math.abs(rnd()) * scale.length) % scale.length];
    const tau = 0.03 + 0.09 * Math.abs(rnd()); const amp = 0.25 + 0.35 * Math.abs(rnd());
    const len = Math.min(n - start, Math.round(tau * 5 * SR));
    for (let i = 0; i < len; i++) {
      const t = i / SR; out[start + i] += Math.sin(TAU * f * t) * Math.exp(-t / tau) * amp;
    }
  }
  for (let i = 0; i < n; i++) out[i] += rnd() * 0.02 * Math.exp(-i / (0.5 * SR));
  return out;
}
function bell(n, rnd, { keyHz = 660 } = {}) {
  const out = new Float32Array(n);
  const partials = [[1, 1.0, 0.55], [2.76, 0.42, 0.35], [5.4, 0.24, 0.24], [8.93, 0.13, 0.16]];
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let s = 0;
    for (const [ratio, amp, tau] of partials) s += Math.sin(TAU * keyHz * ratio * t) * amp * Math.exp(-t / tau);
    const strike = t < 0.006 ? rnd() * Math.exp(-t / 0.0012) * 0.5 : 0;
    out[i] = s * 0.7 + strike;
  }
  return out;
}
function snap(n, rnd) {
  const out = new Float32Array(n);
  let prevNoise = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const nz = rnd();
    const hp = nz - prevNoise; prevNoise = nz; // crude high-pass via differencing
    let s = 0;
    s += hp * Math.exp(-t / 0.0012) * 0.9;
    s += Math.sin(TAU * 900 * t) * Math.exp(-t / 0.018) * 0.55;
    const t2 = Math.max(0, t - 0.011);
    if (t >= 0.011) s += Math.sin(TAU * 1320 * t2) * Math.exp(-t2 / 0.014) * 0.32;
    out[i] = s;
  }
  return out;
}

function fadeEdges(out, fadeInMs = 1.5, fadeOutMs = 3) {
  const a = Math.min(out.length, Math.round(fadeInMs * SR / 1000)), b = Math.min(out.length, Math.round(fadeOutMs * SR / 1000));
  for (let i = 0; i < a; i++) out[i] *= i / a;
  for (let i = 0; i < b; i++) out[out.length - 1 - i] *= i / b;
  return out;
}

/** Recipe table. All durations in seconds; keyHz is the tonal foundation when used. */
export const SFX_SYNTH_RECIPES = Object.freeze({
  'whoosh-air': { title: 'Air Whoosh', category: 'whoosh', duration: 0.5, syncAt: 0.56, bpmRange: [80, 200], energy: 3, tags: ['cut', 'transition', 'air'], description: 'Band-swept noise whoosh with accelerating rise and fast release.', fn: whooshAir },
  'whoosh-heavy': { title: 'Heavy Whoosh', category: 'whoosh', duration: 0.75, syncAt: 0.52, bpmRange: [60, 170], energy: 4, tags: ['cut', 'transition', 'low'], description: 'Low whoosh with a sine weight sweeping under the noise.', fn: whooshHeavy },
  'slash': { title: 'Slash', category: 'fx', duration: 0.32, syncAt: 0.22, bpmRange: [90, 200], energy: 3, tags: ['sword', 'anime', 'fast'], description: 'Bright fast blade slash whoosh.', fn: slash },
  'sword-draw': { title: 'Sword Draw', category: 'fx', duration: 0.65, syncAt: 0.34, bpmRange: [70, 180], energy: 3, tags: ['sword', 'anime', 'metal'], description: 'Metallic ring with a rising air sweep for a draw.', fn: swordDraw },
  'metal-clash': { title: 'Metal Clash', category: 'impact', duration: 0.9, syncAt: 0.02, bpmRange: [60, 180], energy: 4, tags: ['sword', 'clang', 'metal'], description: 'Inharmonic metal partials with a noise transient.', fn: metalClash },
  'impact-sub': { title: 'Sub Impact', category: 'impact', duration: 1.1, syncAt: 0.015, bpmRange: [60, 180], energy: 5, tags: ['cinematic', 'sub', 'hit', 'cut'], description: 'Transient + body + pitch-dropping sub, tuned by --key.', fn: impactSub, keyHz: 46 },
  'punch': { title: 'Punch', category: 'impact', duration: 0.32, syncAt: 0.005, bpmRange: [70, 190], energy: 4, tags: ['hit', 'body', 'short'], description: 'Dry punchy body hit with a fast sub drop.', fn: punch, keyHz: 68 },
  'sub-drop': { title: 'Sub Drop', category: 'bass', duration: 1.5, syncAt: 0.06, bpmRange: [60, 180], energy: 4, tags: ['sub', 'drop', 'boom'], description: 'Sine glide with 2nd/3rd harmonics so it survives phone speakers.', fn: subDrop, keyHz: 38 },
  'riser': { title: 'Riser', category: 'riser', duration: 1.3, syncAt: 0.98, bpmRange: [60, 180], energy: 4, tags: ['build', 'drop', 'riser'], description: 'Rising tone + opening noise that ends hard on the cut.', fn: riser },
  'reverse-whoosh': { title: 'Reverse Whoosh', category: 'whoosh', duration: 0.55, syncAt: 0.96, bpmRange: [80, 200], energy: 3, tags: ['build', 'suck', 'transition'], description: 'Swell that rises into the cut (reverse-style).', fn: reverseWhoosh },
  'braam': { title: 'Braam', category: 'brass', duration: 2.0, syncAt: 0.04, bpmRange: [60, 160], energy: 5, tags: ['trailer', 'brass', 'low'], description: 'Detuned saw stack with a brass filter blip and sub; key-tunable.', fn: braam, keyHz: 43.65 },
  'black-flash-boom': { title: 'Black Flash Boom', category: 'impact', duration: 1.6, syncAt: 0.26, bpmRange: [60, 180], energy: 5, tags: ['impact-frame', 'boom', 'anime'], description: 'Reverse noise swell into a sub boom for a black-white impact frame.', fn: blackFlashBoom, keyHz: 46 },
  'glitch': { title: 'Glitch', category: 'glitch', duration: 0.3, syncAt: 0.05, bpmRange: [80, 180], energy: 3, tags: ['digital', 'stutter'], description: 'Stepped sample-hold bursts for glitch cuts.', fn: glitch },
  'sparkle': { title: 'Sparkle', category: 'shimmer', duration: 1.0, syncAt: 0.2, bpmRange: [60, 160], energy: 2, tags: ['shimmer', 'high', 'magic'], description: 'Scattered high pentatonic pings.', fn: sparkle },
  'bell': { title: 'FM Bell', category: 'shimmer', duration: 0.9, syncAt: 0.01, bpmRange: [60, 170], energy: 2, tags: ['bell', 'accent', 'high'], description: 'Inharmonic bell partials with a soft strike; key-tunable.', fn: bell, keyHz: 660 },
  'snap': { title: 'Snap', category: 'percussion', duration: 0.16, syncAt: 0.01, bpmRange: [80, 200], energy: 3, tags: ['beat', 'accent', 'short'], description: 'Tight click + body snap for the off-beat.', fn: snap },
});

export function listSynthRecipes() {
  return Object.entries(SFX_SYNTH_RECIPES).map(([name, r]) => ({
    key: '@synth:' + name, recipe: name, title: r.title, category: r.category, duration: r.duration, syncAt: r.syncAt,
    bpmRange: r.bpmRange, energy: r.energy, tags: r.tags, description: r.description, keyHz: r.keyHz ?? null,
    available: true, source: 'synth',
  }));
}

/** Generate one sound as Float32Array (mono, 48 kHz), normalized to `peak`. */
export function synthSfxSamples({ recipe, duration = null, seed = 1, key = null, peak = 0.89 } = {}) {
  const def = SFX_SYNTH_RECIPES[recipe];
  if (!def) throw new Error('unknown synth recipe "' + recipe + '" (available: ' + Object.keys(SFX_SYNTH_RECIPES).join(', ') + ')');
  const dur = Number(duration ?? def.duration);
  if (!(dur > 0.005 && dur <= 12)) throw new Error('synth duration must be in 0.005..12 s');
  const n = Math.max(1, Math.round(dur * SR));
  const rnd = rng(seed);
  const opts = key !== null && key !== undefined && Number.isFinite(Number(key)) ? { keyHz: Math.max(20, Math.min(6000, Number(key))) } : (def.keyHz ? { keyHz: def.keyHz } : {});
  const out = def.fn(n, rnd, opts);
  fadeEdges(out, 1.5, 3); // edge fade before normalisation so a t=0 burst cannot steal the peak
  const p = peakOf(out) || 1, target = Math.max(0.05, Math.min(0.99, Number(peak) || 0.89));
  for (let i = 0; i < out.length; i++) out[i] = out[i] / p * target;
  return { samples: out, sampleRate: SR, duration: n / SR, syncAt: def.syncAt, recipe, title: def.title, category: def.category, keyHz: opts.keyHz ?? null };
}

/** 16-bit mono PCM WAV buffer. */
export function wavBuffer(samples, { sampleRate = SR } = {}) {
  const n = samples.length, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return buf;
}

/** Synthesize and write one WAV file. Returns metadata (including file path). */
export function generateSfx({ recipe, out, duration = null, seed = 1, key = null, peak = 0.89 } = {}) {
  if (!out) throw new Error('generateSfx: out path is required');
  const r = synthSfxSamples({ recipe, duration, seed, key, peak });
  const file = path.resolve(out); mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, wavBuffer(r.samples, { sampleRate: r.sampleRate }));
  return { schema: 'openmotion.sfx-synth-file.v1', generator: SFX_SYNTH_GENERATOR, recipe, title: r.title, category: r.category,
    file, duration: Number(r.duration.toFixed(3)), sampleRate: r.sampleRate, channels: 1, syncAt: r.syncAt, seed: Number(seed), keyHz: r.keyHz, peak: Number(peak) };
}

/** Build a ready-to-use pack (WAVs + manifest with sync points) in outDir. */
export function generateSfxPack(outDir, { recipes = null, seed = 1 } = {}) {
  const dir = path.resolve(outDir || path.join(SYNTH_CACHE_DIR, 'pack')); mkdirSync(dir, { recursive: true });
  const names = Array.isArray(recipes) && recipes.length ? recipes : Object.keys(SFX_SYNTH_RECIPES);
  const files = [], keys = {};
  for (const name of names) {
    if (!SFX_SYNTH_RECIPES[name]) throw new Error('unknown synth recipe ' + name);
    const out = path.join(dir, name + '.wav');
    const meta = generateSfx({ recipe: name, out, seed });
    files.push(meta);
    keys['@synth:' + name] = { file: name + '.wav', category: meta.category, duration: meta.duration, syncAt: meta.syncAt, seed: Number(seed),
      bpmRange: SFX_SYNTH_RECIPES[name].bpmRange, energy: SFX_SYNTH_RECIPES[name].energy, tags: SFX_SYNTH_RECIPES[name].tags, description: SFX_SYNTH_RECIPES[name].description };
  }
  const manifest = { schema: SFX_SYNTH_PACK_SCHEMA, generator: SFX_SYNTH_GENERATOR, seed: Number(seed), recipes: names, keys };
  const manifestPath = path.join(dir, 'manifest.json'); writeFileSync(manifestPath, JSON.stringify(manifest, null, 1));
  return { schema: SFX_SYNTH_PACK_SCHEMA, dir, manifestPath, files, count: files.length };
}

/** Resolve `@synth:<recipe>[?duration=..&seed=..&key=..&peak=..]` to a cached WAV, generating it on demand. */
export function resolveSynthKey(key) {
  if (typeof key !== 'string' || !key.startsWith('@synth:')) return null;
  const body = key.slice('@synth:'.length);
  const [name, query = ''] = body.split('?');
  if (!SFX_SYNTH_RECIPES[name]) return null;
  const q = new URLSearchParams(query);
  const def = SFX_SYNTH_RECIPES[name];
  const duration = q.get('duration') !== null ? Number(q.get('duration')) : def.duration;
  const seed = q.get('seed') !== null ? Number(q.get('seed')) : 1;
  const keyHz = q.get('key') !== null ? Number(q.get('key')) : (def.keyHz ?? null);
  const peak = q.get('peak') !== null ? Number(q.get('peak')) : 0.89;
  const tag = `${name}-d${Number(duration).toFixed(3)}-s${Number(seed)}-k${keyHz ?? 'x'}-p${Number(peak).toFixed(2)}`;
  const file = path.join(SYNTH_CACHE_DIR, tag.replace(/[^a-zA-Z0-9._-]/g, '_') + '.wav');
  if (!existsSync(file)) generateSfx({ recipe: name, out: file, duration, seed, key: keyHz, peak });
  return file;
}

function main() {
  const a = process.argv.slice(2), value = n => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
  if (!a.length || a.includes('--help')) {
    console.log('Usage: node pro-sfx-synth.mjs --list');
    console.log('       node pro-sfx-synth.mjs --recipe <name> --out file.wav [--duration s] [--seed n] [--key Hz] [--peak 0..0.99]');
    console.log('       node pro-sfx-synth.mjs --pack <dir> [--recipes a,b,c] [--seed n]');
    console.log('Recipes: ' + Object.keys(SFX_SYNTH_RECIPES).join(', '));
    return;
  }
  if (a.includes('--list')) { console.log(JSON.stringify(listSynthRecipes(), null, 1)); return; }
  if (value('--pack')) {
    const recipes = value('--recipes') ? value('--recipes').split(',').map(s => s.trim()).filter(Boolean) : null;
    const r = generateSfxPack(value('--pack'), { recipes, seed: Number(value('--seed') || 1) });
    console.log(JSON.stringify({ schema: r.schema, dir: r.dir, files: r.count, manifestPath: r.manifestPath }));
    return;
  }
  if (!value('--recipe') || !value('--out')) throw new Error('--recipe and --out are required');
  const r = generateSfx({ recipe: value('--recipe'), out: value('--out'), duration: value('--duration') ? Number(value('--duration')) : null,
    seed: Number(value('--seed') || 1), key: value('--key') ? Number(value('--key')) : null, peak: value('--peak') ? Number(value('--peak')) : 0.89 });
  console.log(JSON.stringify(r));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try { main(); } catch (error) { console.error('PRO_SFX_SYNTH_ERROR: ' + error.message); process.exitCode = 1; }
}
