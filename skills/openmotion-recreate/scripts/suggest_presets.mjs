#!/usr/bin/env node
/** First-pass preset selection from a reference profile (openmotion.reference-profile.v1).
 * Rules are deliberately conservative: they name candidates and where to look, with a reason.
 * The author confirms them on frames; a suggestion is not an instruction.
 * Usage: node suggest_presets.mjs <reference-profile.json> [--out suggestions.json] */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PRESET_SUGGESTIONS_SCHEMA = 'openmotion.preset-suggestions.v1';
const here = path.dirname(fileURLToPath(import.meta.url));
const catalogPath = path.join(here, '../assets/effects/amv-core.json');

export function suggestPresets(profile, catalog) {
  const catalogIds = new Set(catalog.presets.map(preset => preset.id));
  const suggestions = [];
  const add = (preset, times, params, why, confidence) => {
    if (catalogIds.has(preset)) suggestions.push({ preset, at: times, params, why, confidence });
  };
  const source = profile.source ?? {}, look = profile.look ?? {}, counts = profile.events?.counts ?? {};
  const fps = Number(source.fps) || 30, frameMs = 1000 / fps;
  const cuts = profile.cuts ?? [], shots = profile.shots ?? [];
  const avgShot = shots.length ? (Number(source.duration) || 0) / shots.length : null;
  const sorted = [...cuts].sort((a, b) => (b.change ?? 0) - (a.change ?? 0));
  const top = (fraction, min = 1, max = 4) => sorted.slice(0, Math.max(min, Math.min(max, Math.round(cuts.length * fraction)))).map(cut => cut.t);
  const strongest = top(0.3, 1, 5);

  // Mapped outline names a flash inside a window even when the plain event pass does not.
  for (const window of profile.events?.flashWindows ?? []) {
    const frames = /(\d+)\s*f\b/.exec(window.text ?? '')?.[1];
    add('flash', [window.start], { holdMs: frames ? Math.round(Number(frames) * frameMs) : Math.round(2 * frameMs), color: '#ffffff' },
      `outline window ${window.start}–${window.end} reports "${window.text}"; find the frame inside it`, 'medium');
  }
  if ((counts.flash ?? 0) > 0 && !(profile.events?.flashWindows ?? []).length) {
    add('flash', [], {}, `events count ${counts.flash} flash(es), but no window time: locate the frame in the evidence strip`, 'low');
  }
  if (cuts.length) {
    add('punch-zoom-in', strongest, { scale: 1.12 }, `highest-change cuts (${strongest.join(', ')} s) are the strongest accents; keep scale small until measured`, 'medium');
  }
  if (avgShot !== null && avgShot < 1.2 && cuts.length >= 4) {
    add('camera-shake', top(0.2, 1, 3), { amplitudePx: 8, rotationDeg: 0.5, decayMs: 200 },
      `fast cutting: average shot ${avgShot.toFixed(2)} s over ${shots.length} shots`, 'low');
  }
  if (look.contrast !== undefined && look.contrast >= 55) {
    add('vignette', [0], { strength: 0.25, radiusPct: 75 }, `look contrast ${look.contrast} is high; a light vignette can match the depth`, 'low');
  }
  if (look.warmth !== undefined && look.warmth <= -30) {
    add('light-leak', [], { color: '#59d8ff', opacity: 0.3, sweepMs: 500 },
      `look warmth ${look.warmth} is strongly cool; a blue leak only if a sweep is seen in the frames`, 'low');
  }
  if (source.audio === false) {
    // A muted Coub file: no beat grid is available from this file.
  }

  const temperature = look.warmth === undefined ? 'unknown' : look.warmth <= -30 ? 'cool' : look.warmth >= 30 ? 'warm' : 'neutral';
  const exposure = look.luma === undefined ? 'unknown' : look.luma < 80 ? 'dark' : look.luma > 170 ? 'bright' : 'mid';
  const saturation = look.saturation === undefined ? 'unknown' : look.saturation < 0.35 ? 'muted' : look.saturation > 0.65 ? 'vivid' : 'mid';
  return {
    schema: PRESET_SUGGESTIONS_SCHEMA,
    reference: source.video,
    summary: { shots: shots.length, cuts: cuts.length, duration: source.duration, fps, averageShotSeconds: avgShot, audio: Boolean(source.audio) },
    style: { temperature, exposure, saturation, measured: { luma: look.luma, contrast: look.contrast, saturation: look.saturation, warmth: look.warmth } },
    suggestions,
    notes: [
      'Suggestions come only from the profile numbers; confirm each on the evidence frames before authoring.',
      source.audio === false ? 'source.audio is false: the reference has no sound track, so no beat grid is measurable from this file.' : 'No beat file was read: sound beats need measure events --map on a file with audio.',
      'The profile has no per-element motion; use measure curve/energy before choosing speed-ramp or shake amplitudes.',
    ],
  };
}

async function main() {
  const [file, ...rest] = process.argv.slice(2);
  if (!file) { console.error('Usage: node suggest_presets.mjs <reference-profile.json> [--out suggestions.json]'); process.exitCode = 1; return; }
  const outIndex = rest.indexOf('--out');
  const out = outIndex >= 0 ? rest[outIndex + 1] : undefined;
  const profile = JSON.parse(await readFile(file, 'utf8'));
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
  const result = suggestPresets(profile, catalog);
  if (out) { await writeFile(out, JSON.stringify(result, null, 1)); console.log(`Wrote ${out}`); } else console.log(JSON.stringify(result, null, 1));
  if (out) for (const item of result.suggestions) console.log(`${item.preset} @ ${item.at.join(', ') || '?'} (${item.confidence}) — ${item.why}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error('PRESET_SUGGESTIONS_ERROR: ' + (error?.message ?? error)); process.exitCode = 1; });
}
