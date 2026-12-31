#!/usr/bin/env node
/** pro-amv.mjs — automatic AMV accent placement for OpenMotion Pro.
 *
 * buildAmvSfxCues(): edits a cue sheet (openmotion.sfx-cues.v1) from video cuts and
 * an audio timeline:
 *   - cut on a strong low onset / beat -> impact + heavy whoosh
 *   - plain cut                      -> fast whoosh
 *   - strong low onsets off cuts     -> softer impact accents (spaced)
 *   - buildup/drop section start     -> cymbal riser into the boundary
 *   - high onsets                    -> bell shimmer (spaced)
 *   - every 4th beat                 -> subtle swish
 * All cue files use the bundled CC0 bank keys (@impact, @whoosh-heavy, ...), so the
 * result plugs straight into `openmotion-pro --sfx <cues.json>` / pro-sfx.
 *
 * suggestAmvAccents(): a non-overlapping visual timeline that keeps a base preset and
 * adds a short flash/whip accent right after each cut (for `--timeline`).
 *
 * CLI:
 *   node pro-amv.mjs cues --audio-timeline t.json [--video clip.mp4] --cuts "0.5,1.2" [--duration 2]
 *        [--intensity .6] --out cues.json
 *   node pro-amv.mjs plan --audio-timeline t.json --cuts "0.5,1.2" [--duration 2]
 *        --out-dir dir          (writes timeline.json + sfx-cues.json)
 * --video runs FFmpeg scene detection (threshold 0.28 by default) and merges the
 * detected cuts with --cuts; when no audio timeline is given the video duration
 * drives the plan.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SFX_CUE_SCHEMA, listSfxLibrary } from './pro-sfx.mjs';
import { detectScenes } from './pro-montage.mjs';

export const AMV_PLAN_SCHEMA = 'openmotion.amv-auto.v1';
export const AMV_CUTS_SCHEMA = 'openmotion.amv-cuts.v1';
const round = (v, n = 3) => Number(Number(v).toFixed(n));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Sound palettes: which key fills each AMV role. 'mixed' pairs the sampled
 *  metal impact with a synthesized heavy whoosh, etc. Synth keys are generated
 *  on demand by pro-sfx-synth (`@synth:<recipe>`). */
export const SFX_PALETTES = Object.freeze({
  bank: { impactCut: '@impact', whooshHeavy: '@whoosh-heavy', whooshFast: '@whoosh-fast', lowImpact: '@impact',
    riser: '@cymbal-rise', bell: '@bell', swish: '@swish' },
  synth: { impactCut: '@synth:impact-sub', whooshHeavy: '@synth:whoosh-heavy', whooshFast: '@synth:whoosh-air', lowImpact: '@synth:punch',
    riser: '@synth:riser', bell: '@synth:bell', swish: '@synth:snap' },
  mixed: { impactCut: '@impact', whooshHeavy: '@synth:whoosh-heavy', whooshFast: '@whoosh-fast', lowImpact: '@synth:punch',
    riser: '@cymbal-rise', bell: '@bell', swish: '@synth:snap' },
});
let sfxMetaCache = null;
function sfxMeta(key) {
  if (!sfxMetaCache) sfxMetaCache = new Map(listSfxLibrary({ includeSynth: true }).map(e => [e.key, e]));
  return sfxMetaCache.get(key) ?? null;
}

/** Cue start time that places a sound's sync point (transient/peak, `syncAt`
 *  from its metadata) on `target`. Unknown sounds just start on the target. */
export function cueStartForSync(key, target, { clipDuration = null, duration = null } = {}) {
  const meta = sfxMeta(key);
  const dur = Number(clipDuration ?? duration ?? meta?.duration ?? 0);
  const sync = Number(meta?.syncAt);
  if (!Number.isFinite(sync) || !(dur > 0)) return Number(target);
  return round(Number(target) - sync * dur);
}

/** Detect scene cuts for AMV planning (FFmpeg `select=gt(scene,threshold)`). */
export function detectAmvCuts({ video, threshold = 0.28, ffmpeg = undefined, duration = null } = {}) {
  if (!video) throw new Error('pro-amv: video is required for cut detection');
  const t = Number(threshold);
  const detection = detectScenes(video, { ffmpeg: ffmpeg || process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg',
    threshold: Number.isFinite(t) && t > 0 && t < 1 ? t : 0.28,
    ...(Number.isFinite(Number(duration)) && Number(duration) > 0 ? { duration: Number(duration) } : {}) });
  return { schema: AMV_CUTS_SCHEMA, video: path.resolve(video), threshold: Number.isFinite(t) ? t : 0.28,
    duration: detection.duration, cuts: detection.cuts, scenes: detection.scenes };
}

function toTime(c) {
  if (Number.isFinite(Number(c))) return Number(c);
  if (c && typeof c === 'object') {
    for (const k of ['t', 'time', 'start', 'cut', 'frame']) {
      if (Number.isFinite(Number(c[k]))) return Number(c[k]);
    }
  }
  return NaN;
}

/** Strongest low events from onsets + hardImpact peaks, deduped within 80 ms. */
function collectLowEvents(audioTimeline, duration) {
  const out = [];
  const low = audioTimeline?.onsets?.low ?? [];
  for (const o of Array.isArray(low) ? low : []) {
    const t = toTime(o); if (!Number.isFinite(t)) continue;
    out.push({ t, strength: Number.isFinite(Number(o?.strength)) ? clamp(Number(o.strength), 0, 1) : 0.5, source: 'low-onset' });
  }
  for (const e of Array.isArray(audioTimeline?.timeline) ? audioTimeline.timeline : []) {
    if (e?.preset !== 'hardImpact') continue;
    const t = toTime(e.peak); if (!Number.isFinite(t)) continue;
    out.push({ t, strength: clamp(Number(e.intensity) || 0.5, 0, 1), source: 'hardImpact' });
  }
  out.sort((a, b) => a.t - b.t || b.strength - a.strength);
  const merged = [];
  for (const e of out) {
    if (e.t < 0 || e.t > duration) continue;
    const prev = merged[merged.length - 1];
    if (prev && Math.abs(prev.t - e.t) <= 0.08) { if (e.strength > prev.strength) Object.assign(prev, e); }
    else merged.push({ ...e });
  }
  return merged;
}

/** Build a deterministic AMV SFX cue sheet. Returns an openmotion.sfx-cues.v1 object. */
export function buildAmvSfxCues({ duration, cuts = [], audioTimeline = null, intensity = 0.6, seed = 1, loudnessTarget = -14, palette = 'bank' } = {}) {
  const dur = Number(duration ?? audioTimeline?.duration);
  if (!Number.isFinite(dur) || dur <= 0) throw new Error('pro-amv: duration must be > 0');
  if (!SFX_PALETTES[palette]) throw new Error('pro-amv: palette must be bank, synth or mixed');
  const pal = SFX_PALETTES[palette];
  const synthPalette = palette === 'synth';
  const inten = clamp(Number.isFinite(Number(intensity)) ? Number(intensity) : 0.6, 0, 1);
  const gain = base => Math.round((base + (inten - 0.6) * 4) * 2) / 2; // -0.6 -> -2.4 dB, 1.0 -> +1.6 dB
  const cutList = [...new Set((Array.isArray(cuts) ? cuts : []).map(toTime).filter(t => Number.isFinite(t) && t >= 0.02 && t <= dur - 0.02).map(t => round(t)))].sort((a, b) => a - b);
  const lowEvents = collectLowEvents(audioTimeline, dur);
  const beats = [...new Set((Array.isArray(audioTimeline?.beats) ? audioTimeline.beats : []).map(toTime).filter(t => Number.isFinite(t) && t >= 0 && t < dur).map(t => round(t)))].sort((a, b) => a - b);
  const highs = (Array.isArray(audioTimeline?.onsets?.high) ? audioTimeline.onsets.high : []).map(o => ({ t: toTime(o), strength: Number.isFinite(Number(o?.strength)) ? Number(o.strength) : 0.5 })).filter(o => Number.isFinite(o.t) && o.t > 0 && o.t < dur);
  const sections = Array.isArray(audioTimeline?.sections) ? audioTimeline.sections : [];
  const cues = [];
  const used = new Set();
  const add = c => {
    const t = round(clamp(c.t, 0, Math.max(0, dur - 0.001)));
    const key = `${t}|${c.file}`;
    if (used.has(key)) return;
    used.add(key);
    cues.push({ ...c, t });
  };
  const nearCue = (t, win, file = null) => cues.some(c => Math.abs(c.t - t) <= win && (!file || c.file === file));
  const strengthThreshold = clamp(0.85 - 0.4 * inten, 0.35, 0.85);

  // 1) Cuts: every cut gets a whoosh; beat/low-driven cuts also get a metal impact.
  for (const cut of cutList) {
    const hit = lowEvents.some(e => Math.abs(e.t - cut) <= 0.10 && e.strength >= strengthThreshold) || beats.some(b => Math.abs(b - cut) <= 0.055);
    if (hit) {
      add({ t: cueStartForSync(pal.impactCut, cut), file: pal.impactCut, gainDb: gain(-6), duckDb: -4,
        clipDuration: synthPalette ? 0.55 : 0.2, name: 'cut-impact', reason: 'cut-on-beat' });
      add({ t: cueStartForSync(pal.whooshHeavy, cut), file: pal.whooshHeavy, gainDb: gain(-8), fadeInMs: 10, fadeOutMs: 130,
        name: 'cut-whoosh-heavy', reason: 'cut-on-beat' });
    } else {
      add({ t: cueStartForSync(pal.whooshFast, cut), file: pal.whooshFast, gainDb: gain(-8), fadeOutMs: 110, name: 'cut-whoosh', reason: 'cut' });
    }
  }
  // 2) Risers into buildup/drop section starts.
  for (const sec of sections) {
    if (!['buildup', 'drop'].includes(sec?.type)) continue;
    const b = toTime(sec.start);
    if (!Number.isFinite(b) || b < 0.5 || b > dur - 0.08) continue;
    const riserTotal = Number(sfxMeta(pal.riser)?.duration) || 1.9;
    const riserClip = round(Math.min(0.58, b));
    const t = round(Math.max(0, b - riserClip));
    const riserTrim = round(Math.max(0, riserTotal - riserClip));
    if (nearCue(t, 0.3) || cues.some(c => Math.abs(c.t - b) < 0.35 && String(c.name).startsWith('riser-'))) continue;
    add({ t, file: pal.riser, gainDb: gain(-9), trimStart: riserTrim, clipDuration: riserClip, fadeInMs: 30, fadeOutMs: 100,
      name: 'riser-into-' + sec.type, reason: 'section' + sec.type });
  }
  // 3) Strong low accents away from cuts (spaced by intensity).
  const minGap = clamp(0.7 - 0.3 * inten, 0.32, 0.8);
  const lowSorted = [...lowEvents].sort((a, b) => b.strength - a.strength || a.t - b.t);
  let lowCount = 0; const maxLow = Math.max(1, Math.ceil(dur / minGap));
  for (const e of lowSorted) {
    if (lowCount >= maxLow) break;
    if (e.strength < strengthThreshold) continue;
    if (e.t < 0.08 || e.t > dur - 0.05) continue;
    if (cutList.some(c => Math.abs(c - e.t) <= 0.12)) continue;
    if (cues.some(c => c.file === '@impact' && Math.abs(c.t - e.t) < minGap)) continue;
    add({ t: cueStartForSync(pal.lowImpact, e.t), file: pal.lowImpact, gainDb: gain(-10), duckDb: -3,
      clipDuration: synthPalette ? 0.4 : 0.18, name: 'low-impact', reason: e.source });
    lowCount++;
  }
  // 4) Bell shimmer on the strongest high onsets (at most one per ~1.2 s).
  const highSorted = [...highs].sort((a, b) => b.strength - a.strength || a.t - b.t);
  let highCount = 0; const maxHigh = Math.max(1, Math.floor(dur / 1.2));
  for (const h of highSorted) {
    if (highCount >= maxHigh) break;
    if (h.strength < strengthThreshold) continue;
    if (cues.some(c => c.file === '@bell' && Math.abs(c.t - h.t) < 1.0)) continue;
    add({ t: cueStartForSync(pal.bell, h.t), file: pal.bell, gainDb: gain(-13), fadeOutMs: 150, name: 'high-shimmer', reason: 'high-onset' });
    highCount++;
  }
  // 5) Subtle swish every 4th beat on longer clips.
  if (dur >= 1.2 && beats.length) {
    for (let i = 0; i < beats.length; i += 4) {
      const b = beats[i];
      if (b < 0.08 || b > dur - 0.08) continue;
      if (nearCue(b, 0.12)) continue;
      add({ t: cueStartForSync(pal.swish, b), file: pal.swish, gainDb: gain(-16), name: 'beat-swish', reason: 'beat' });
      if (cues.filter(c => c.file === '@swish').length >= 4) break;
    }
  }
  cues.sort((a, b) => a.t - b.t || a.name.localeCompare(b.name));
  const stats = {
    cuts: cutList.length, lowEvents: lowEvents.length, beats: beats.length, cueCount: cues.length,
    byFile: Object.fromEntries([...new Set(cues.map(c => c.file))].sort().map(f => [f, cues.filter(c => c.file === f).length])),
  };
  const hasLoudness = loudnessTarget !== null && loudnessTarget !== undefined && loudnessTarget !== '' && Number.isFinite(Number(loudnessTarget));
  return { schema: SFX_CUE_SCHEMA, generator: 'pro-amv/2', seed, duration: round(dur), intensity: inten, palette,
    ...(hasLoudness ? { loudnessTarget: Math.max(-31, Math.min(-8, Number(loudnessTarget))) } : {}), cues, stats };
}

/** Non-overlapping visual accent timeline: base preset plus a short accent after each cut.
 *  `accentPresets` cycles several accents (e.g. ['flashImpact','monoImpact']) across cuts. */
export function suggestAmvAccents({ duration, cuts = [], intensity = 0.6, basePreset = 'smoothFlow', accentPreset = 'flashImpact', accentPresets = null, accentWindow = 0.12 } = {}) {
  const dur = Number(duration);
  if (!Number.isFinite(dur) || dur <= 0) throw new Error('pro-amv: duration must be > 0');
  const accentList = Array.isArray(accentPresets) && accentPresets.length ? accentPresets.map(String) : [accentPreset];
  const inten = clamp(Number(intensity) || 0.6, 0, 1);
  const cutList = [...new Set((Array.isArray(cuts) ? cuts : []).map(toTime).filter(t => Number.isFinite(t) && t > 0.12 && t < dur - 0.08).map(t => round(t)))].sort((a, b) => a - b);
  const timeline = [];
  const push = (preset, start, end, peak, intensityValue) => {
    const s = round(Math.max(0, start)), e = round(Math.min(dur, end));
    if (e - s < 0.02) return;
    const p = round(clamp(Number.isFinite(peak) ? peak : (s + e) / 2, s, e));
    timeline.push({ preset, start: s, end: e, peak: p, intensity: intensityValue, triggerBand: 'low' });
  };
  let cursor = 0;
  let cutIndex = 0;
  for (const cut of cutList) {
    const accentName = accentList[cutIndex % accentList.length]; cutIndex++;
    // invertImpact/monoImpact are single-frame flashes at the cut itself, so the
    // segment starts exactly on the cut (p=0 on the cut frame); flashImpact may
    // lead the cut by 20 ms.
    const startsOnCut = accentName === 'invertImpact' || accentName === 'monoImpact';
    const accentStart = Math.max(cursor, cut - (startsOnCut ? 0 : 0.02));
    const accentEnd = Math.min(dur, cut + clamp(Number(accentWindow) || 0.12, 0.04, 0.6));
    if (accentStart > cursor + 0.04) {
      // keep base in chunks of at most 0.9 s so its ease/zoom restarts don't drift too far
      let s = cursor;
      while (s < accentStart - 0.001) {
        const e = Math.min(accentStart, s + 0.9);
        push(basePreset, s, e, (s + e) / 2, 0.5);
        s = e;
      }
    }
    push(accentName, accentStart, accentEnd, cut, round(0.45 + 0.3 * inten));
    cursor = accentEnd;
  }
  if (cursor < dur - 0.001) {
    let s = cursor;
    while (s < dur - 0.001) {
      const e = Math.min(dur, s + 0.9);
      push(basePreset, s, e, (s + e) / 2, 0.5);
      s = e;
    }
  }
  return { schema: 'openmotion.amv-accents.v1', generator: 'pro-amv/2', duration: round(dur), basePreset,
    accentPreset: accentList[0], accentPresets: accentList,
    timeline, stats: { cuts: cutList.length, segments: timeline.length } };
}

function parseCuts(value) {
  if (!value) return [];
  return String(value).split(',').map(x => Number(x.trim())).filter(Number.isFinite);
}

function loadTimeline(file) {
  if (!file) return null;
  return JSON.parse(readFileSync(path.resolve(file), 'utf8'));
}

async function main() {
  const argv = process.argv.slice(2), value = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const cmd = argv[0];
  if (!cmd || argv.includes('--help') || !['cues', 'plan'].includes(cmd)) {
    console.log('Usage: node pro-amv.mjs cues --audio-timeline <t.json> [--video clip.mp4] [--cuts "0.5,1.2"] [--duration s] [--intensity .6] [--palette bank|synth|mixed] --out cues.json');
    console.log('       node pro-amv.mjs plan --audio-timeline <t.json> [--video clip.mp4] [--cuts "0.5,1.2"] [--duration s] [--palette bank|synth|mixed] [--accent-preset flashImpact|invertImpact|monoImpact] [--accent-presets "flashImpact,monoImpact"] [--base-preset amvSfx] --out-dir dir');
    return;
  }
  const audioTimeline = loadTimeline(value('--audio-timeline'));
  let cuts = parseCuts(value('--cuts'));
  let detected = null;
  const video = value('--video');
  if (video) {
    detected = detectAmvCuts({ video, threshold: Number(value('--scene-threshold') || 0.28), ffmpeg: value('--ffmpeg') || undefined });
    cuts = [...new Set([...cuts, ...detected.cuts])].sort((a, b) => a - b);
  }
  const duration = Number(value('--duration') || audioTimeline?.duration || detected?.duration || 0);
  if (!(duration > 0)) throw new Error('duration is required: pass --duration, --audio-timeline or --video');
  const intensity = Number(value('--intensity') || 0.6);
  const palette = value('--palette') || 'bank';
  const loudnessRaw = value('--loudness-target');
  const loudnessOption = loudnessRaw === undefined ? {} : { loudnessTarget: loudnessRaw === 'none' ? null : Number(loudnessRaw) };
  if (cmd === 'cues') {
    const out = value('--out');
    if (!out) throw new Error('--out is required');
    const result = buildAmvSfxCues({ duration, cuts, audioTimeline, intensity, ...loudnessOption, palette });
    writeFileSync(path.resolve(out), JSON.stringify(result, null, 1));
    console.log(JSON.stringify({ schema: result.schema, out: path.resolve(out), ...result.stats,
      ...(detected ? { detectedCuts: detected.cuts } : {}) }));
  } else {
    const dir = value('--out-dir');
    if (!dir) throw new Error('--out-dir is required');
    mkdirSync(path.resolve(dir), { recursive: true });
    const cues = buildAmvSfxCues({ duration, cuts, audioTimeline, intensity, ...loudnessOption, palette });
    const accents = suggestAmvAccents({ duration, cuts, intensity,
      ...(value('--base-preset') ? { basePreset: value('--base-preset') } : {}),
      ...(value('--accent-preset') ? { accentPreset: value('--accent-preset') } : {}),
      ...(value('--accent-presets') ? { accentPresets: value('--accent-presets').split(',').map(s => s.trim()).filter(Boolean) } : {}),
      ...(value('--accent-window') ? { accentWindow: Number(value('--accent-window')) } : {}) });
    writeFileSync(path.join(path.resolve(dir), 'sfx-cues.json'), JSON.stringify(cues, null, 1));
    writeFileSync(path.join(path.resolve(dir), 'timeline.json'), JSON.stringify(accents.timeline, null, 1));
    if (detected) writeFileSync(path.join(path.resolve(dir), 'cuts.json'), JSON.stringify(detected, null, 1));
    console.log(JSON.stringify({ schema: AMV_PLAN_SCHEMA, outDir: path.resolve(dir), cues: cues.stats.cueCount, segments: accents.stats.segments,
      ...(detected ? { detectedCuts: detected.cuts } : {}) }));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(error => { console.error('PRO_AMV_ERROR: ' + error.message); process.exitCode = 1; });
}
