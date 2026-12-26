#!/usr/bin/env node
/** Automatic visual QA for compositing output (pure RGBA analysis).
 * analyzeFrame(rgba, {width,height,mask}) -> metrics + issues; auditFrames(dir, timeline) -> report.
 * Metrics: Highlight Clipping, Edge Wrap Contrast (needs an alpha mask), Border Integrity,
 * Dynamic Range / Contrast. Thresholds are defaults; pass `thresholds` to override.
 * CLI: node pro-qa.mjs <framesDir> [--out qa-report.json]  (framesDir needs index.json, see README). */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const PRO_QA_SCHEMA = 'openmotion.qa-report.v1';

export const DEFAULT_THRESHOLDS = {
  clipLuma: 0.93, clipShare: 0.05, impactClipShare: 0.25,
  edgeContrast: 0.32, edgeColor: 0.45, edgeBandPx: 4,
  borderDarkShare: 0.02, borderRatioMin: 0.45, borderPx: 2,
  rangeMin: 0.25, p90Min: 0.22, p10Max: 0.86,
  sharpnessDrop: 0.35, sharpnessRefMin: 0.0005,
  // Presets whose look intentionally uses DOF / zoom / spin optical blur.
  sharpnessExemptPresets: ['parallax25D', 'softRomantic', 'goldenSunset', 'dreamyAnime', 'bassDropShake', 'whipZoomIn', 'whipZoomOut', 'spinTransition'],
};

const lumaOf = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

function quantile(sorted, q) { return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * q)))]; }

/** 4-neighbour Laplacian variance of a 0..1 luma plane (higher = crisper). */
export function laplacianVarianceFromLuma(luma, width, height) {
  if (width < 3 || height < 3) return 0;
  let sum = 0, sumSq = 0, count = 0;
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x;
    const lap = 4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - width] - luma[i + width];
    sum += lap; sumSq += lap * lap; count++;
  }
  if (!count) return 0;
  const mean = sum / count;
  return Math.max(0, sumSq / count - mean * mean);
}

/** Laplacian variance of an RGBA frame, luma from Rec.709 (same weights as the luma checks). */
export function laplacianVariance(rgba, { width, height }) {
  const luma = new Float32Array(width * height);
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) luma[i] = lumaOf(rgba[p], rgba[p + 1], rgba[p + 2]);
  return laplacianVarianceFromLuma(luma, width, height);
}

/** One RGBA frame (Uint8Array/Uint8ClampedArray of w*h*4) and optional alpha mask (w*h bytes, 0..255). */
export function analyzeFrame(rgba, { width, height, mask = null, preset = null, peak = false, thresholds = {}, referenceRgba = null, referenceSharpness = null, sharpnessExempt = false } = {}) {
  const t = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const n = width * height;
  const luma = new Float32Array(n);
  let clip = 0, darkBorder = 0, innerDark = 0, borderCount = 0, borderSum = 0, innerSum = 0, innerCount = 0;
  const hist = new Uint32Array(256);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const l = lumaOf(rgba[p], rgba[p + 1], rgba[p + 2]); luma[i] = l;
    if (l > t.clipLuma) clip++;
    hist[Math.min(255, Math.floor(l * 256))]++;
  }
  const sortedLuma = Float32Array.from(luma).sort();
  const p10 = quantile(sortedLuma, 0.10), p90 = quantile(sortedLuma, 0.90), median = quantile(sortedLuma, 0.5);
  const sharpness = laplacianVarianceFromLuma(luma, width, height);
  let refSharpness = null;
  if (referenceRgba && referenceRgba.length === rgba.length) {
    const refLuma = new Float32Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) refLuma[i] = lumaOf(referenceRgba[p], referenceRgba[p + 1], referenceRgba[p + 2]);
    refSharpness = laplacianVarianceFromLuma(refLuma, width, height);
  } else if (Number.isFinite(Number(referenceSharpness))) refSharpness = Number(referenceSharpness);
  const sharpnessRatio = refSharpness !== null && refSharpness >= t.sharpnessRefMin ? sharpness / Math.max(1e-9, refSharpness) : null;
  const x0 = t.borderPx, y0 = t.borderPx;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (x < x0 || y < y0 || x >= width - x0 || y >= height - y0) { borderCount++; borderSum += luma[i]; if (luma[i] < 0.02) darkBorder++; }
    else if (x < x0 + 10 || y < y0 + 10 || x >= width - x0 - 10 || y >= height - y0 - 10) { innerSum += luma[i]; innerCount++; if (luma[i] < 0.02) innerDark++; }
  }
  const clipShare = clip / n;
  const borderMean = borderSum / Math.max(1, borderCount), innerMean = innerSum / Math.max(1, innerCount);
  const borderRatio = borderMean / Math.max(1e-6, innerMean);
  const borderDarkShare = darkBorder / Math.max(1, borderCount);
  // Dark pixels that already exist 2-12 px inside are scene content, not a border hole: compare against the inner band.
  const innerDarkShare = innerDark / Math.max(1, innerCount);
  const borderDarkExcess = borderDarkShare - innerDarkShare;

  // Edge Wrap Contrast: along the feathered alpha edge, compare inside vs outside 4 px along the mask gradient.
  let edge = null;
  if (mask) {
    const diffs = [], colours = [];
    for (let y = t.edgeBandPx + 1; y < height - t.edgeBandPx - 1; y += 2) for (let x = t.edgeBandPx + 1; x < width - t.edgeBandPx - 1; x += 2) {
      const a = mask[y * width + x] / 255;
      if (a <= 0.05 || a >= 0.95) continue;
      const gx = mask[y * width + x + 1] - mask[y * width + x - 1];
      const gy = mask[(y + 1) * width + x] - mask[(y - 1) * width + x];
      const gl = Math.hypot(gx, gy); if (gl < 1) continue;
      const ux = gx / gl, uy = gy / gl;
      const ix = Math.round(x + ux * t.edgeBandPx), iy = Math.round(y + uy * t.edgeBandPx);
      const ox = Math.round(x - ux * t.edgeBandPx), oy = Math.round(y - uy * t.edgeBandPx);
      if (ix < 0 || iy < 0 || ix >= width || iy >= height || ox < 0 || oy < 0 || ox >= width || oy >= height) continue;
      const i = iy * width + ix, o = oy * width + ox;
      diffs.push(Math.abs(luma[i] - luma[o]));
      const dr = (rgba[i * 4] - rgba[o * 4]) / 255, dg = (rgba[i * 4 + 1] - rgba[o * 4 + 1]) / 255, db = (rgba[i * 4 + 2] - rgba[o * 4 + 2]) / 255;
      colours.push(Math.sqrt(dr * dr + dg * dg + db * db));
    }
    diffs.sort((a, b) => a - b); colours.sort((a, b) => a - b);
    if (diffs.length) edge = {
      samples: diffs.length, meanContrast: diffs.reduce((a, b) => a + b, 0) / diffs.length,
      p90Contrast: quantile(diffs, 0.9), meanColor: colours.reduce((a, b) => a + b, 0) / colours.length,
    };
  }

  const issues = [];
  const allowedClip = peak ? t.impactClipShare : t.clipShare;
  if (clipShare > allowedClip) issues.push({ code: 'BLOOM_OVEREXPOSURE', severity: 'WARN', value: Number(clipShare.toFixed(4)), limit: allowedClip,
    message: `${(clipShare * 100).toFixed(1)}% of pixels have luma > ${t.clipLuma} (limit ${(allowedClip * 100).toFixed(0)}%)`,
    recommendation: 'lower bloomIntensity or raise bloomThreshold (and check the S-curve contrast)' });
  if (edge && (edge.meanContrast > t.edgeContrast || edge.meanColor > t.edgeColor)) issues.push({ code: 'HARSH_CUTOUT', severity: 'WARN',
    value: { contrast: Number(edge.meanContrast.toFixed(3)), color: Number(edge.meanColor.toFixed(3)) }, limit: { contrast: t.edgeContrast, color: t.edgeColor },
    message: `edge luma jump ${edge.meanContrast.toFixed(2)}, colour jump ${edge.meanColor.toFixed(2)} along the alpha boundary`,
    recommendation: 'increase wrapIntensity or wrapSize (multi-scale Light Wrap), or soften the cutout' });
  // Require a meaningful excess: scanline patterns / dark texture raise both shares together and are not a border hole.
  const borderDarkThreshold = Math.max(0.02, innerDarkShare * 0.5);
  if ((borderDarkShare > t.borderDarkShare && borderDarkExcess > borderDarkThreshold) || borderRatio < t.borderRatioMin) issues.push({ code: 'BORDER_ARTIFACT', severity: 'WARN',
    value: { darkShare: Number(borderDarkShare.toFixed(3)), innerDarkShare: Number(innerDarkShare.toFixed(3)), borderRatio: Number(borderRatio.toFixed(3)) },
    message: `border dark share ${(borderDarkShare * 100).toFixed(1)}% (inner ${(innerDarkShare * 100).toFixed(1)}%), border/interior brightness ${borderRatio.toFixed(2)}`,
    recommendation: 'check mirrorUV at extreme zoom / shake: the frame edge is uncovered or repeating' });
  if (p90 - p10 < t.rangeMin) issues.push({ code: 'FLAT_CONTRAST', severity: 'WARN', value: Number((p90 - p10).toFixed(3)),
    message: `luma p10 ${p10.toFixed(2)} to p90 ${p90.toFixed(2)} is flat`, recommendation: 'add contrast / S-curve or check the source grade' });
  if (p90 < t.p90Min) issues.push({ code: 'DARK_FRAME', severity: 'WARN', value: Number(p90.toFixed(3)), message: `p90 luma ${p90.toFixed(2)} is very dark`,
    recommendation: 'raise exposure / lower vignette' });
  if (p10 > t.p10Max) issues.push({ code: 'WASHED_OUT', severity: 'WARN', value: Number(p10.toFixed(3)), message: `p10 luma ${p10.toFixed(2)} is white` });
const presetSharpnessExempt = Array.isArray(t.sharpnessExemptPresets) && t.sharpnessExemptPresets.includes(preset);
if (sharpnessRatio !== null && !sharpnessExempt && !presetSharpnessExempt && sharpnessRatio < 1 - t.sharpnessDrop) issues.push({ code: 'SHARPNESS_DROP', severity: 'WARN',
    value: { ratio: Number(sharpnessRatio.toFixed(4)), sharpness: Number(sharpness.toFixed(6)), reference: Number(refSharpness.toFixed(6)) },
    limit: Number((1 - t.sharpnessDrop).toFixed(3)),
    message: `Laplacian sharpness dropped ${((1 - sharpnessRatio) * 100).toFixed(1)}% vs source (${sharpness.toFixed(5)} vs ${refSharpness.toFixed(5)})`,
    recommendation: 'set dofBlurRadius=0 and raise sharpenStrength (pro-healer does this automatically)' });

  return { preset, peak, status: issues.length ? 'WARN' : 'PASS',
    metrics: { clipShare: Number(clipShare.toFixed(4)), borderDarkShare: Number(borderDarkShare.toFixed(4)), innerDarkShare: Number(innerDarkShare.toFixed(4)), borderMean: Number(borderMean.toFixed(3)),
      innerMean: Number(innerMean.toFixed(3)), borderRatio: Number(borderRatio.toFixed(3)), p10: Number(p10.toFixed(3)), p50: Number(median.toFixed(3)),
      p90: Number(p90.toFixed(3)), dynamicRange: Number((p90 - p10).toFixed(3)), sharpness: Number(sharpness.toFixed(6)),
      ...(refSharpness !== null ? { referenceSharpness: Number(refSharpness.toFixed(6)) } : {}),
      ...(sharpnessRatio !== null ? { sharpnessRatio: Number(sharpnessRatio.toFixed(4)) } : {}), ...(edge ? { edge } : {}) },
    issues };
}

/** Audit raw RGBA frames in framesDir. The directory holds index.json:
 * {width,height,mask?:'mask.rgba', frames:[{file,preset?,t?}]}.
 * presetTimeline = [{preset,start,end,peak?}] maps a frame time to its preset and peak state. */
export async function auditFrames(framesDir, presetTimeline = [], options = {}) {
  const index = JSON.parse(await readFile(path.join(framesDir, 'index.json'), 'utf8'));
  const { width, height } = index;
  const mask = index.mask ? new Uint8Array(await readFile(path.join(framesDir, index.mask))) : null;
  const frames = [];
  for (const frame of index.frames) {
    const rgba = new Uint8Array(await readFile(path.join(framesDir, frame.file)));
    // A video's alpha mask moves: index.frames[].mask selects a per-frame mask file when needed.
    const frameMask = frame.mask ? new Uint8Array(await readFile(path.join(framesDir, frame.mask))) : mask;
    const referenceRgba = frame.referenceFile ? new Uint8Array(await readFile(path.join(framesDir, frame.referenceFile))) : null;
    const slot = presetTimeline.find(item => (frame.t ?? 0) >= item.start && (frame.t ?? 0) < item.end);
    const preset = frame.preset ?? slot?.preset ?? null, peak = frame.peak ?? slot?.peak ?? false;
    frames.push({ file: frame.file, t: frame.t ?? null, ...analyzeFrame(rgba, { width, height, mask: frameMask, preset, peak, thresholds: options.thresholds, referenceRgba, sharpnessExempt: Boolean(frame.sharpnessExempt) }),
      thresholds: options.thresholds ?? {} });
  }
  const byPreset = {};
  for (const frame of frames) {
    if (!frame.preset) continue;
    const bucket = byPreset[frame.preset] ??= { status: 'PASS', frames: 0, warnFrames: 0, codes: [], clipShareMax: 0, edgeContrastMax: 0, dynamicRangeMin: 1, sharpnessRatioMin: null };
    bucket.frames++; if (frame.status === 'WARN') bucket.warnFrames++;
    for (const issue of frame.issues) if (!bucket.codes.includes(issue.code)) bucket.codes.push(issue.code);
    bucket.clipShareMax = Math.max(bucket.clipShareMax, frame.metrics.clipShare);
    if (frame.metrics.edge) bucket.edgeContrastMax = Math.max(bucket.edgeContrastMax, frame.metrics.edge.meanContrast);
    bucket.dynamicRangeMin = Math.min(bucket.dynamicRangeMin, frame.metrics.dynamicRange);
    if (frame.metrics.sharpnessRatio !== undefined) bucket.sharpnessRatioMin = Math.min(bucket.sharpnessRatioMin ?? 1, frame.metrics.sharpnessRatio);
  }
  for (const bucket of Object.values(byPreset)) bucket.status = bucket.warnFrames ? 'WARN' : 'PASS';
  return { schema: PRO_QA_SCHEMA, framesDir, frames, presets: byPreset,
    summary: { frames: frames.length, pass: frames.filter(f => f.status === 'PASS').length, warn: frames.filter(f => f.status === 'WARN').length } };
}

async function main() {
  const args = process.argv.slice(2);
  const dir = args.find(a => !a.startsWith('--')) ?? process.argv[2];
  if (!dir) { console.error('Usage: node pro-qa.mjs <framesDir> [--out qa-report.json]'); process.exitCode = 1; return; }
  const outIndex = args.indexOf('--out');
  const out = outIndex >= 0 ? args[outIndex + 1] : path.join(dir, 'qa-report.json');
  let timeline = [];
  try { timeline = JSON.parse(await readFile(path.join(dir, 'timeline.json'), 'utf8')); } catch {}
  const report = await auditFrames(dir, timeline);
  await writeFile(out, JSON.stringify(report, null, 1));
  console.log(`QA ${report.summary.frames} frames: ${report.summary.pass} PASS, ${report.summary.warn} WARN -> ${out}`);
  for (const [name, bucket] of Object.entries(report.presets)) console.log(`${name}: ${bucket.status} (clip max ${bucket.clipShareMax}, edge max ${bucket.edgeContrastMax.toFixed(2)}, range min ${bucket.dynamicRangeMin.toFixed(2)}) ${bucket.codes.join(', ')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  main().catch(error => { console.error('PRO_QA_ERROR: ' + (error?.message ?? error)); process.exitCode = 1; });
}

/** Select up to `max` representative times for the Fast Pre-Flight Audit:
 * priority = strong beat peaks, preset boundaries, then section midpoints. */
export function selectPreflightTimes(timeline = [], duration = 0, { max = 12 } = {}) {
  const picked = []; const add = t => {
    const x = Math.max(0, Math.min(duration - 0.02, Number(t)));
    if (!Number.isFinite(x)) return; if (picked.some(p => Math.abs(p - x) < 0.08)) return; picked.push(Number(x.toFixed(3)));
  };
  const entries = Array.isArray(timeline) ? timeline : [];
  for (const e of entries) if (Number.isFinite(e.peak)) add(e.peak);
  for (const e of entries) add(e.start + 0.04);
  for (const e of entries) add((e.start + e.end) / 2);
  if (!picked.length) add(duration / 2);
  while (picked.length > max) picked.pop();
  return picked.sort((a, b) => a - b);
}

