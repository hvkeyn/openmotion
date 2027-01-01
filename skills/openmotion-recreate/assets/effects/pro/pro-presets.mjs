/** Four tuned AMV/edit presets for ProCompositor (WebGL2) + pro-math curves.
 * Each preset: { id, title, description, duration, evaluate(progress, {width,height}, overrides) } -> render options.
 * `overrides` (from pro-healer / healPresetOverrides) are multipliers/offsets applied to the preset output. */
import { EASES, shakeSample, clamp01 } from './pro-math.mjs';
import { normalizeToneCurve } from './pro-color.mjs';

const wrapBase = { wrapSize: 0.02, wrapTint: [0.8, 0.95, 1], wrapMode: 'screen' };
const gradeBase = { contrast: 0.3, saturation: 1.06, vignette: 0.25, grain: 0.008 };
export const CLEAN_STRONG_BEAT_MIN = 0.75;
/** Transient full-frame effect presets: QA skips their frames (the effect is the look). */
export const EFFECT_FRAME_PRESETS = Object.freeze(['invertImpact', 'monoImpact']);

/** 0 outside real strong beats; one short snap envelope per chosen beat.
 *  Time is absolute output time, so a styled timeline's overlaps cannot hide a
 *  beat or create shake on the weak 0.39–0.47 hits. */
export function cleanBeatEnergy(time, beats = []) {
  let energy = 0;
  for (const beat of beats) {
    const at = typeof beat === 'number' ? beat : Number(beat?.t ?? beat?.peak);
    const intensity = typeof beat === 'number' ? 1 : Number(beat?.intensity ?? 0);
    if (!Number.isFinite(at) || intensity < CLEAN_STRONG_BEAT_MIN) continue;
    const dt = time - at;
    if (dt < -0.05 || dt > 0.32) continue;
    const env = dt < 0 ? EASES.snap(clamp01(1 + dt / 0.05)) : 1 - EASES.expoOut(clamp01(dt / 0.32));
    energy = Math.max(energy, env);
  }
  return clamp01(energy);
}

/** Apply a heal override object without mutating the preset defaults. */
export function applyPresetOverrides(options, o = {}) {
  const out = { ...options };
  for (const k of ['sharpenStrength', 'clarity', 'halation', 'anamorphicStreak', 'glitchAmount', 'rgbSplitDir', 'zoomBlurStrength', 'spinBlurAngle', 'letterboxRatio', 'blackLift']) if (out[k] === undefined) out[k] = 0;
  if (out.colorLutPreset === undefined) out.colorLutPreset = 'none';
  if (o.bloomIntensityMul !== undefined) out.bloomIntensity = (out.bloomIntensity ?? 0.5) * o.bloomIntensityMul;
  if (o.bloomThresholdAdd !== undefined) out.bloomThreshold = Math.min(0.95, Math.max(0.05, (out.bloomThreshold ?? 0.55) + o.bloomThresholdAdd));
  if (o.bloomKneeMul !== undefined) out.bloomKnee = (out.bloomKnee ?? 0.2) * o.bloomKneeMul;
  if (o.shakeScale !== undefined) { out.shakeX = (out.shakeX ?? 0) * o.shakeScale; out.shakeY = (out.shakeY ?? 0) * o.shakeScale; out.rotate = (out.rotate ?? 0) * o.shakeScale; }
  if (o.zoomBulgeScale !== undefined) out.zoom = 1 + ((out.zoom ?? 1) - 1) * o.zoomBulgeScale;
  if (o.barrelScale !== undefined) out.distort = (out.distort ?? 0) * o.barrelScale;
  if (o.chromaScale !== undefined) out.chroma = (out.chroma ?? 0) * o.chromaScale;
  if (o.wrapIntensityMul !== undefined) out.wrapIntensity = (out.wrapIntensity ?? 0.5) * o.wrapIntensityMul;
  if (o.wrapSizeAdd !== undefined) out.wrapSize = Math.min(0.12, (out.wrapSize ?? 0.02) + o.wrapSizeAdd);
  if (o.contrastMul !== undefined) out.contrast = Math.min(1, Math.max(0, (out.contrast ?? 0.3) * o.contrastMul));
  if (o.saturationMul !== undefined) out.saturation = (out.saturation ?? 1.05) * o.saturationMul;
  if (o.vignetteMul !== undefined) out.vignette = (out.vignette ?? 0.25) * o.vignetteMul;
  if (o.exposureMul !== undefined) out.exposure = (out.exposure ?? 1) * o.exposureMul;
  if (o.invertMul !== undefined) out.invert = clamp01((out.invert ?? 0) * Number(o.invertMul) || 0);
  if (o.invertAdd !== undefined) out.invert = clamp01((out.invert ?? 0) + (Number(o.invertAdd) || 0));
  if (o.monoImpactMul !== undefined) out.monoImpact = clamp01((out.monoImpact ?? 0) * Number(o.monoImpactMul) || 0);
  if (o.monoThresholdAdd !== undefined) out.monoThreshold = Math.max(0.05, Math.min(0.95, (out.monoThreshold ?? 0.48) + (Number(o.monoThresholdAdd) || 0)));
  // Stage 39: Colorista-class grading overrides (absolute values) so any timeline
  // can tune a look without adding a new preset: overrides: { filmPrint: { temperature: 0.3, ... } }.
  for (const k of ['temperature', 'tint', 'highlights', 'shadows', 'vibrance', 'hue']) {
    if (o[k] !== undefined && Number.isFinite(Number(o[k]))) out[k] = Number(o[k]);
  }
  for (const k of ['lift', 'gamma', 'gain', 'splitShadow', 'splitHighlight']) {
    if (Array.isArray(o[k]) && o[k].length >= 3 && o[k].slice(0, 3).every(v => Number.isFinite(Number(v)))) out[k] = o[k].slice(0, 3).map(Number);
  }
  if (typeof o.colorLutPreset === 'string') out.colorLutPreset = o.colorLutPreset;
  // Stage 40: Lightroom/Adobe-style absolute grading fields. Values keep the same
  // normalised units as ProCompositor; see help/color-systems.md for slider mapping.
  for (const k of ['exposureEv', 'whites', 'blacks', 'dehaze', 'texture', 'colorGradeBlending', 'colorGradeBalance']) {
    if (o[k] !== undefined && Number.isFinite(Number(o[k]))) out[k] = Number(o[k]);
  }
  if (Array.isArray(o.toneCurveRegions) && o.toneCurveRegions.length >= 4
    && o.toneCurveRegions.slice(0, 4).every(v => Number.isFinite(Number(v)))) out.toneCurveRegions = o.toneCurveRegions.slice(0, 4).map(Number);
  for (const k of ['hslHue', 'hslSaturation', 'hslLuminance']) {
    if (Array.isArray(o[k]) && o[k].length >= 8 && o[k].slice(0, 8).every(v => Number.isFinite(Number(v)))) out[k] = o[k].slice(0, 8).map(Number);
  }
  for (const k of ['colorGradeShadow', 'colorGradeMidtone', 'colorGradeHighlight']) {
    if (Array.isArray(o[k]) && o[k].length >= 3 && o[k].slice(0, 3).every(v => Number.isFinite(Number(v)))) out[k] = o[k].slice(0, 3).map(Number);
  }
  for (const k of ['toneCurve', 'toneCurveR', 'toneCurveG', 'toneCurveB']) {
    if (o[k] !== undefined) {
      const curve = normalizeToneCurve(o[k]);
      if (curve) out[k] = curve;
    }
  }
  // A finished master sometimes needs the animated look without any synthetic
  // film grain: grainAdd/grainMul let a timeline switch it off per preset
  // instead of baking noise into clean line art or causing bloom speckle.
  if (o.grainMul !== undefined) out.grain = Math.max(0, (out.grain ?? 0) * o.grainMul);
  if (o.grainAdd !== undefined) out.grain = Math.max(0, Number(o.grainAdd) || 0);
  for (const [k, f] of [['sharpenStrength', 'sharpenMul'], ['clarity', 'clarityMul'], ['halation', 'halationMul'], ['anamorphicStreak', 'anamorphicMul']]) if (o[f] !== undefined) out[k] = (out[k] ?? 0) * o[f];
  if (o.sharpenAdd !== undefined) out.sharpenStrength = (out.sharpenStrength ?? 0) + o.sharpenAdd;
  // Healing can disable DOF outright (SHARPNESS_DROP). Parallel to multiply-style
  // bloom/exposure overrides these are absolute values, clamped to sane ranges.
  for (const k of ['dofBlurRadius', 'dofAperture', 'zoomBlurStrength']) if (o[k] !== undefined) out[k] = Math.max(0, Number(o[k]) || 0);
  return out;
}

/** Presets whose own evaluate() explicitly asks for camera/layer DOF.
 *  `dreamyAnime` is intentional future-facing membership: its evaluate() may
 *  opt into DOF with dofBlurRadius/dofAperture; it is never forced on. */
export const DOF_PRESET_NAMES = Object.freeze(['parallax25D', 'softRomantic', 'goldenSunset', 'dreamyAnime']);
export const DOF_MASK_ALPHA_MAX = 0.55;
export const DOF_MASK_BOUNDARY_MIN = 0.12;

/** Optional camera/gauze blur is allowed only when BOTH the preset explicitly
 *  asked for it and the matte is trustworthy. With weak/soft mattes the frame
 *  stays 100% sharp: a blurry background is not worth a blurry whole frame.
 *  Returns a copy; preset evaluation results are never mutated. */
export function applyDofGate(preset, options, { hasMatting = false, alphaMean = 1, boundaryConfidence = 0 } = {}) {
  const out = { ...options };
  const explicit = DOF_PRESET_NAMES.includes(preset)
    && Number(out.dofBlurRadius ?? 0) > 0.25 && Number(out.dofAperture ?? 0) > 0;
  const trusted = Boolean(hasMatting)
    && Number.isFinite(Number(alphaMean)) && Number(alphaMean) < DOF_MASK_ALPHA_MAX
    && Number.isFinite(Number(boundaryConfidence)) && Number(boundaryConfidence) >= DOF_MASK_BOUNDARY_MIN;
  if (!(explicit && trusted)) {
    out.dofFocusDistance = 0; out.dofBlurRadius = 0; out.dofAperture = 0;
    return out;
  }
  out.dofFocusDistance = out.dofFocusDistance ?? 0.25;
  out.dofBgDepth = out.dofBgDepth ?? 1;
  return out;
}

export const PRO_PRESETS = {
  hardImpact: {
    id: 'hardImpact', title: 'Hard Impact',
    description: 'Snap zoom, decaying Perlin shake, bloom spike, chroma and barrel distortion on the impact peak.',
    duration: 2.0,
    evaluate(p, { width = 960, height = 540 } = {}, overrides = {}) {
      const t = p * 2.0;
      const pulse = EASES.snap(clamp01((p - 0.18) / 0.3));
      const entry = EASES.expoOut(clamp01(p / 0.25));
      const shake = shakeSample(t, { at: 0.36, amplitudePx: 26, rotationDeg: 1.6, frequency: 9, decay: 8, seed: 3 });
      return applyPresetOverrides({
        zoom: 1 + 0.05 * entry + 0.42 * Math.sin(Math.PI * pulse),
        rotate: shake.rotation, shakeX: shake.x / width, shakeY: shake.y / height,
        chroma: 0.012 * pulse, distort: -0.12 * pulse,
        bloomThreshold: 0.64, bloomKnee: 0.16, bloomRadius: 1, bloomIntensity: 0.18 + 0.42 * pulse,
        ...gradeBase, contrast: 0.36, saturation: 1.08, vignette: 0.28,
        ...wrapBase, wrapIntensity: 0.45, sharpenStrength: 0.2, clarity: 0.15,
      }, overrides);
    },
  },
  smoothFlow: {
    id: 'smoothFlow', title: 'Smooth Flow',
    description: 'Expo-out glide, gentle radial motion blur (camera-delta driven) and a soft filmic grade.',
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      const glide = EASES.expoOut(clamp01(p / 0.8));
      const drift = Math.sin(Math.PI * clamp01(p)) * 0.02;
      return applyPresetOverrides({
        zoom: 1 + 0.08 * glide, rotate: 0.15 * drift * 50, shakeX: 0, shakeY: 0,
        chroma: 0, distort: 0,
        bloomThreshold: 0.68, bloomKnee: 0.25, bloomRadius: 1, bloomIntensity: 0.2 + 0.08 * glide,
        contrast: 0.22, saturation: 1.04, vignette: 0.2, grain: 0.008,
        ...wrapBase, wrapIntensity: 0.4, wrapSize: 0.022,
      }, overrides);
    },
  },
  neonAnime: {
    id: 'neonAnime', title: 'Neon Anime',
    description: 'High S-curve contrast, low bloom threshold with a soft knee for glowing contours, saturated Light Wrap.',
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      const pulse = 0.5 + 0.5 * Math.sin(p * Math.PI * 2);
      return applyPresetOverrides({
        zoom: 1.02 + 0.01 * pulse, rotate: 0, shakeX: 0, shakeY: 0, chroma: 0.003, distort: 0,
        bloomThreshold: 0.42, bloomKnee: 0.3, bloomRadius: 1.25, bloomIntensity: 0.45 + 0.15 * pulse,
        contrast: 0.55, saturation: 1.28, vignette: 0.34, grain: 0.012,
        wrapSize: 0.03, wrapIntensity: 0.9, wrapTint: [0.6, 0.9, 1.0], wrapMode: 'screen',
      }, overrides);
    },
  },
  parallax25D: {
    id: 'parallax25D', title: '2.5D Parallax',
    description: 'Camera push with a shader DOF focus pull tied to layer Z-depth, soft wrap and light grain.',
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      const push = EASES.expoOut(clamp01(p / 0.9));
      const focus = 0.15 + 0.65 * EASES.softInOut(clamp01(p));
      return applyPresetOverrides({
        zoom: 1 + 0.12 * push, rotate: 0, shakeX: 0, shakeY: 0, chroma: 0, distort: 0,
        bloomThreshold: 0.66, bloomKnee: 0.22, bloomRadius: 1, bloomIntensity: 0.25,
        contrast: 0.32, saturation: 1.05, vignette: 0.3, grain: 0.012,
        ...wrapBase, wrapIntensity: 0.5, wrapSize: 0.026,
        dofFocusDistance: focus, dofBlurRadius: 14, dofAperture: 12, dofBgDepth: 1,
        bgParallaxScale: 0.93, fgScale: 1.08, fgOffset: [0, 0.012], rimIntensity: 0.25,
      }, overrides);
    },
  },
  vhsRetro: {
    id: 'vhsRetro', title: 'VHS Retro Glitch',
    description: 'Procedural scanlines, YIQ chroma bleed, micro jitter, warm vignette and heavy grain.',
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      const wobble = Math.sin(p * Math.PI * 2);
      return applyPresetOverrides({
        zoom: 1.015 + 0.006 * wobble, rotate: 0.2 * wobble, shakeX: 0.0015 * Math.sin(p * 31), shakeY: 0.0009 * Math.sin(p * 17),
        chroma: 0.004, distort: 0,
        bloomThreshold: 0.69, bloomKnee: 0.22, bloomRadius: 1, bloomIntensity: 0.22,
        contrast: 0.26, saturation: 0.95, vignette: 0.38, grain: 0.085,
        wrapSize: 0.022, wrapIntensity: 0.45, wrapTint: [1.0, 0.86, 0.68], wrapMode: 'screen',
        scanlineStrength: 0.22, scanlineCount: 240, chromaBleed: 0.0035, retroJitter: 0.0012, vignetteWarmth: 0.85,
        blackLift: 0.02,
      }, overrides);
    },
  },
  cyberpunkChromatic: {
    id: 'cyberpunkChromatic', title: 'Cyberpunk Chromatic',
    description: 'Aggressive radial + directional RGB split, neon magenta/cyan grade and bright dual-Kawase glow.',
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      const pulse = Math.sin(Math.PI * clamp01(p / 0.8));
      return applyPresetOverrides({
        zoom: 1.02 + 0.05 * pulse, rotate: -0.8 * pulse, shakeX: 0.002 * pulse, shakeY: 0.001 * pulse,
        chroma: 0.018 * pulse, distort: -0.05 * pulse, chromaBleed: 0.0025,
        bloomThreshold: 0.4, bloomKnee: 0.16, bloomRadius: 1.25, bloomIntensity: 0.5 + 0.28 * pulse,
        contrast: 0.5, saturation: 1.32, vignette: 0.3, grain: 0.015,
        wrapSize: 0.03, wrapIntensity: 0.85, wrapTint: [1.0, 0.28, 0.86], wrapMode: 'screen',
      }, overrides);
    },
  },
  softRomantic: {
    id: 'softRomantic', title: 'Soft Romantic Bokeh',
    description: 'Expo-out glide, wide 24-sample bokeh DOF, lifted blacks, golden-peach wrap and wide delicate bloom.',
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      const glide = EASES.expoOut(clamp01(p / 0.85));
      return applyPresetOverrides({
        zoom: 1 + 0.06 * glide, rotate: 0, shakeX: 0, shakeY: 0, chroma: 0, distort: 0,
        bloomThreshold: 0.68, bloomKnee: 0.3, bloomRadius: 2.2, bloomIntensity: 0.25 + 0.08 * glide,
        contrast: 0.18, saturation: 1.03, vignette: 0.22, grain: 0.008,
        wrapSize: 0.032, wrapIntensity: 0.7, wrapTint: [1.0, 0.82, 0.64], wrapMode: 'softlight',
        dofFocusDistance: 0.25, dofBlurRadius: 18, dofAperture: 14, dofBgDepth: 1, blackLift: 0,
      }, overrides);
    },
  },
  bassDropShake: {
    id: 'bassDropShake', title: 'Bass Drop Shake',
    description: "Heavy decaying shake with snap zoom, zoom blur and anamorphic streak.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1 + 0.12 * Math.sin(Math.PI * p), rotate: -0.6 * Math.sin(Math.PI * p), shakeX: 0.008 * Math.sin(p * 60), shakeY: 0.004 * Math.cos(p * 47), chroma: 0.006, distort: -0.06, bloomThreshold: 0.68, bloomKnee: 0.2, bloomRadius: 1.1, bloomIntensity: 0.45, contrast: 0.42, saturation: 1.1, vignette: 0.3, grain: 0.01, wrapIntensity: 0.45, wrapSize: 0.022, wrapTint: [0.8, 0.95, 1], wrapMode: 'screen', zoomBlurStrength: 0.8, anamorphicStreak: 0.45, sharpenStrength: 0.25, clarity: 0.2 }, overrides);
    },
  },
  whipZoomIn: {
    id: 'whipZoomIn', title: 'Whip Zoom In',
    description: "Snap-accelerated push-in with radial zoom blur.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1 + 1.1 * EASES.snap(Math.min(1, p / 0.55)), rotate: 0, shakeX: 0, shakeY: 0, chroma: 0.008, distort: -0.05, bloomThreshold: 0.7, bloomKnee: 0.2, bloomRadius: 1, bloomIntensity: 0.28, contrast: 0.32, saturation: 1.06, vignette: 0.22, grain: 0.008, wrapIntensity: 0.4, wrapSize: 0.02, wrapTint: [0.8, 0.95, 1], wrapMode: 'screen', zoomBlurStrength: 0.9, sharpenStrength: 0.2, clarity: 0.15 }, overrides);
    },
  },
  whipZoomOut: {
    id: 'whipZoomOut', title: 'Whip Zoom Out',
    description: "Snap-accelerated pull-back with radial zoom blur.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 2.1 - 1.1 * EASES.snap(Math.min(1, p / 0.55)), rotate: 0, shakeX: 0, shakeY: 0, chroma: 0.008, distort: -0.05, bloomThreshold: 0.7, bloomKnee: 0.2, bloomRadius: 1, bloomIntensity: 0.28, contrast: 0.32, saturation: 1.06, vignette: 0.22, grain: 0.008, wrapIntensity: 0.4, wrapSize: 0.02, wrapTint: [0.8, 0.95, 1], wrapMode: 'screen', zoomBlurStrength: 0.9, sharpenStrength: 0.2, clarity: 0.15 }, overrides);
    },
  },
  spinTransition: {
    id: 'spinTransition', title: 'Spin Transition',
    description: "Sharp camera spin with spin blur and chromatic aberration.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1.06, rotate: 28 * EASES.snap(Math.min(1, p / 0.6)), shakeX: 0, shakeY: 0, chroma: 0.01, distort: -0.03, bloomThreshold: 0.68, bloomKnee: 0.2, bloomRadius: 1, bloomIntensity: 0.3, contrast: 0.34, saturation: 1.06, vignette: 0.22, grain: 0.008, wrapIntensity: 0.45, wrapSize: 0.02, wrapTint: [0.8, 0.95, 1], wrapMode: 'screen', spinBlurAngle: 14, sharpenStrength: 0.2, clarity: 0.15 }, overrides);
    },
  },
  flashImpact: {
    id: 'flashImpact', title: 'Flash Impact',
    description: "Short exposure flash with halation for snare/clap hits.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1 + 0.04 * Math.sin(Math.PI * p), rotate: 0, shakeX: 0, shakeY: 0, chroma: 0.003, distort: 0, bloomThreshold: 0.62, bloomKnee: 0.2, bloomRadius: 1, bloomIntensity: 0.35, contrast: 0.3, saturation: 1.05, vignette: 0.2, grain: 0.008, wrapIntensity: 0.5, wrapSize: 0.02, wrapTint: [1, 0.9, 0.75], wrapMode: 'screen', exposure: 1 + 2.4 * Math.exp(-p * 9), halation: 0.7, bloomIntensity: 0.2 }, overrides);
    },
  },
  invertImpact: {
    id: 'invertImpact', title: 'Invert Impact',
    description: 'Negative impact frame: colour inversion decays over ~2 frames at the cut, then a clean grade.',
    duration: 2.0,
    evaluate(p, { intensity = 1 } = {}, overrides = {}) {
      const flash = Math.exp(-p * 12);
      return applyPresetOverrides({
        ...gradeBase, ...wrapBase, zoom: 1 + 0.025 * flash, rotate: 0, shakeX: 0, shakeY: 0,
        chroma: 0.003 + 0.008 * flash, distort: 0, bloomThreshold: 0.62, bloomKnee: 0.2, bloomRadius: 1,
        bloomIntensity: 0.22 + 0.18 * flash, contrast: 0.3, saturation: 1.06, vignette: 0.2, grain: 0.006,
        wrapIntensity: 0.5, wrapSize: 0.02, wrapTint: [1, 0.92, 0.8], wrapMode: 'screen',
        exposure: 1 + 0.2 * flash,
        invert: clamp01(0.95 * flash * (0.6 + 0.4 * clamp01(intensity))),
      }, overrides);
    },
  },
  monoImpact: {
    id: 'monoImpact', title: 'Mono Impact',
    description: 'Black-and-white thresholded impact frame (manga flash): luminance cut at mid-grey, decays in ~2 frames.',
    duration: 2.0,
    evaluate(p, { intensity = 1 } = {}, overrides = {}) {
      const flash = Math.exp(-p * 12);
      return applyPresetOverrides({
        ...gradeBase, ...wrapBase, zoom: 1 + 0.03 * flash, rotate: 0, shakeX: 0, shakeY: 0,
        chroma: 0.002 + 0.006 * flash, distort: 0, bloomThreshold: 0.62, bloomKnee: 0.2, bloomRadius: 1,
        bloomIntensity: 0.2 + 0.15 * flash, contrast: 0.32, saturation: 1.06, vignette: 0.2, grain: 0.005,
        wrapIntensity: 0.45, wrapSize: 0.02, wrapTint: [1, 0.95, 0.86], wrapMode: 'screen',
        exposure: 1 + 0.08 * flash,
        monoImpact: clamp01(flash * (0.72 + 0.28 * clamp01(intensity))),
        monoThreshold: 0.48,
      }, overrides);
    },
  },
  digitalGlitch: {
    id: 'digitalGlitch', title: 'Digital Glitch',
    description: "Subtle scanline & micro-slice glitch: sparse 3-px rows shift <=19 px with soft RGB split, never a brick mosaic.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      const pulse = Math.sin(Math.PI * clamp01(p));
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1, rotate: 0, shakeX: 0, shakeY: 0, chroma: 0.002, distort: 0,
        bloomThreshold: 0.85, bloomKnee: 0.14, bloomRadius: 1, bloomIntensity: 0.14, contrast: 0.3, saturation: 1.18,
        vignette: 0.18, grain: 0.004, wrapIntensity: 0.25, wrapSize: 0.02, wrapTint: [0.8, 0.95, 1], wrapMode: 'screen',
        glitchAmount: 0.55 + 0.35 * pulse, rgbSplitDir: 45, scanlineStrength: 0.08 + 0.10 * pulse, scanlineCount: 360,
        sharpenStrength: 0.12, clarity: 0.1 }, overrides);
    },
  },
  darkPhonk: {
    id: 'darkPhonk', title: 'Dark Phonk',
    description: "High contrast bleach bypass grade, hard clarity and red-accented darkness.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1 + 0.03 * Math.sin(Math.PI * p), rotate: 0, shakeX: 0, shakeY: 0, chroma: 0.004, distort: 0, bloomThreshold: 0.7, bloomKnee: 0.2, bloomRadius: 1, bloomIntensity: 0.22, contrast: 0.62, saturation: 0.82, vignette: 0.38, grain: 0.012, wrapIntensity: 0.35, wrapSize: 0.02, wrapTint: [1, 0.55, 0.45], wrapMode: 'screen', colorLutPreset: 'bleachBypass', clarity: 0.55, sharpenStrength: 0.35 }, overrides);
    },
  },
  crtDatamosh: {
    id: 'crtDatamosh', title: 'CRT Datamosh',
    description: "Scanline distortion, channel shift and pixel noise.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1.01, rotate: 0, shakeX: 0, shakeY: 0, chroma: 0.004, distort: 0, bloomThreshold: 0.68, bloomKnee: 0.2, bloomRadius: 1, bloomIntensity: 0.22, contrast: 0.45, saturation: 1.12, vignette: 0.3, grain: 0.03, wrapIntensity: 0.35, wrapSize: 0.02, wrapTint: [0.8, 0.95, 1], wrapMode: 'screen', glitchAmount: 0.55, rgbSplitDir: 60, chromaBleed: 0.004, scanlineStrength: 0.25 }, overrides);
    },
  },
  epicTrailer: {
    id: 'epicTrailer', title: 'Epic Trailer',
    description: "2.39:1 letterbox, teal & orange LUT, slow push with anamorphic streak and clarity.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1 + 0.14 * EASES.expoOut(p), rotate: 0, shakeX: 0, shakeY: 0, chroma: 0, distort: 0, bloomThreshold: 0.68, bloomKnee: 0.22, bloomRadius: 1.1, bloomIntensity: 0.3, contrast: 0.35, saturation: 1.05, vignette: 0.28, grain: 0.008, wrapIntensity: 0.45, wrapSize: 0.022, wrapTint: [1, 0.85, 0.62], wrapMode: 'screen', letterboxRatio: 2.39, colorLutPreset: 'tealOrange', anamorphicStreak: 0.35, clarity: 0.4, sharpenStrength: 0.25 }, overrides);
    },
  },
  godRaysGlow: {
    id: 'godRaysGlow', title: 'God Rays Glow',
    description: "Restrained top rim light and soft highlight-only golden glow (threshold .90, bloom .14).",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1.02, rotate: 0, shakeX: 0, shakeY: 0, chroma: 0, distort: 0, bloomThreshold: 0.90, bloomKnee: 0.06, bloomRadius: 1.0, bloomIntensity: 0.14, contrast: 0.3, saturation: 1.06, vignette: 0.22, grain: 0.008, wrapIntensity: 0.25, wrapSize: 0.03, wrapTint: [1, 0.86, 0.62], wrapMode: 'screen', halation: 0.08, rimIntensity: 0.3, rimTint: [1, 0.86, 0.62] }, overrides);
    },
  },
  dramaticSlowMo: {
    id: 'dramaticSlowMo', title: 'Dramatic Slow-Mo',
    description: "Atmospheric slow-mo look with sharp detail, deep shadows and cinematic grain.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1 + 0.1 * EASES.expoOut(p), rotate: 0, shakeX: 0, shakeY: 0, chroma: 0, distort: 0, bloomThreshold: 0.72, bloomKnee: 0.2, bloomRadius: 1, bloomIntensity: 0.22, contrast: 0.32, saturation: 0.95, vignette: 0.3, grain: 0.018, wrapIntensity: 0.4, wrapSize: 0.02, wrapTint: [1, 0.92, 0.8], wrapMode: 'screen', sharpenStrength: 0.35, clarity: 0.35 }, overrides);
    },
  },
  anamorphicFlare: {
    id: 'anamorphicFlare', title: 'Anamorphic Flare',
    description: "Anamorphic horizontal flares from bright magic lines; soft .90-threshold bloom .14 keeps faces clear.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1.01, rotate: 0, shakeX: 0, shakeY: 0, chroma: 0.004, distort: 0, bloomThreshold: 0.90, bloomKnee: 0.06, bloomRadius: 1.0, bloomIntensity: 0.14, contrast: 0.3, saturation: 1.06, vignette: 0.22, grain: 0.008, wrapIntensity: 0.25, wrapSize: 0.022, wrapTint: [0.8, 0.95, 1], wrapMode: 'screen', anamorphicStreak: 0.45, halation: 0.08 }, overrides);
    },
  },
  goldenSunset: {
    id: 'goldenSunset', title: 'Golden Sunset',
    description: "Warm golden-hour grade with halation, soft bokeh DOF and golden Light Wrap.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1 + 0.04 * EASES.expoOut(p), rotate: 0, shakeX: 0, shakeY: 0, chroma: 0, distort: 0, bloomThreshold: 0.66, bloomKnee: 0.3, bloomRadius: 1.6, bloomIntensity: 0.3, contrast: 0.24, saturation: 1.05, vignette: 0.22, grain: 0.008, wrapIntensity: 0.6, wrapSize: 0.03, wrapTint: [1, 0.85, 0.62], wrapMode: 'softlight', colorLutPreset: 'goldenHour', halation: 0.25, dofFocusDistance: 0.3, dofBlurRadius: 14, dofAperture: 10, dofBgDepth: 1 }, overrides);
    },
  },
  dreamyAnime: {
    id: 'dreamyAnime', title: 'Dreamy Anime',
    description: "Airy glow around contours, sharpened eyes/hair, soft pastel contrast.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1 + 0.03 * EASES.expoOut(p), rotate: 0, shakeX: 0, shakeY: 0, chroma: 0, distort: 0, bloomThreshold: 0.55, bloomKnee: 0.3, bloomRadius: 1.8, bloomIntensity: 0.42, contrast: 0.16, saturation: 1.08, vignette: 0.18, grain: 0.008, wrapIntensity: 0.7, wrapSize: 0.03, wrapTint: [1, 0.86, 0.95], wrapMode: 'softlight', sharpenStrength: 0.2, clarity: 0.15, rimIntensity: 0.25, rimTint: [1, 0.9, 1], dofBlurRadius: 10, dofAperture: 10, dofFocusDistance: 0.3, dofBgDepth: 1 }, overrides);
    },
  },
  animeRemaster: {
    id: 'animeRemaster', title: 'Anime Remaster',
    description: "Clean enhancement: adaptive sharpen for line art, clarity, deband-safe light grain and rich but natural colour.",
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({ ...gradeBase, ...wrapBase, zoom: 1, rotate: 0, shakeX: 0, shakeY: 0, chroma: 0, distort: 0, bloomThreshold: 0.82, bloomKnee: 0.12, bloomRadius: 1, bloomIntensity: 0.1, contrast: 0.18, saturation: 1.06, vignette: 0.05, grain: 0.004, wrapIntensity: 0.15, wrapSize: 0.015, wrapTint: [1, 1, 1], wrapMode: 'screen', sharpenStrength: 0.6, clarity: 0.4, debandStrength: 0.4 }, overrides);
    },
  },
  cleanAnimeEdit: {
    id: 'cleanAnimeEdit', title: 'Clean Anime Edit',
    description: 'Native anime palette, shadow-safe grade, fine rim/wrap and thresholded bloom; snap zoom and 4–6 px micro-shake only on strong beats.',
    duration: 2.0,
    evaluate(p, { width = 960, height = 540, time = 0, strongBeats = null } = {}, overrides = {}) {
      const beats = Array.isArray(strongBeats) ? strongBeats : [];
      const energy = beats.length ? cleanBeatEnergy(time, beats) : 0;
      const pxScale = width / 1920;
      let sx = 0, sy = 0;
      for (const beat of beats) {
        const at = Number(typeof beat === 'number' ? beat : beat?.t ?? beat?.peak), strength = Number(typeof beat === 'number' ? 1 : beat?.intensity ?? 0);
        const tau = time - at;
        if (!Number.isFinite(at) || strength < CLEAN_STRONG_BEAT_MIN || tau < 0 || tau > 0.34) continue;
        const unit = shakeSample(time, { at, amplitudePx: 1, rotationDeg: 0, frequency: 10, decay: 0, octaves: 2, seed: 18 });
        const unitLength = Math.hypot(unit.x, unit.y);
        // Normalise the noise direction and own the 4–6 px amplitude budget.
        const amplitude = (4.5 + 1.5 * clamp01((strength - CLEAN_STRONG_BEAT_MIN) / 0.2)) * pxScale * Math.exp(-6 * tau);
        if (unitLength > 1e-6) { sx += unit.x / unitLength * amplitude; sy += unit.y / unitLength * amplitude; }
      }
      const magnitude = Math.hypot(sx, sy), maxShake = 6 * pxScale;
      if (magnitude > maxShake && magnitude > 0) { sx *= maxShake / magnitude; sy *= maxShake / magnitude; }
      return applyPresetOverrides({
        ...gradeBase, ...wrapBase, zoom: 1 + 0.028 * energy, rotate: 0,
        shakeX: sx / Math.max(1, width), shakeY: sy / Math.max(1, height), chroma: 0, distort: 0,
        bloomThreshold: 0.85, bloomKnee: 0.12, bloomRadius: 1, bloomIntensity: 0.12,
        // Stage 25 clean master: deeper blacks with a moderate S-curve, no
        // crushed shadows, and restrained colour; highlights above .85 glow.
        contrast: 0.30, blackLift: 0.0, saturation: 1.15, exposure: 0.98, vignette: 0.15, grain: 0.0,
        wrapSize: 0.024, wrapIntensity: 0.45, wrapTint: [1, 1, 1], wrapMode: 'screen',
        rimIntensity: 0.28, rimTint: [1, 1, 1],
        // Native 1080p source / restored line art: keep sharpening gentle so
        // compression texture is not amplified (Stage 22 YouTube master).
        sharpenStrength: 0.16, clarity: 0.16, halation: 0, anamorphicStreak: 0,
        zoomBlurStrength: 0, spinBlurAngle: 0, letterboxRatio: 0, colorLutPreset: 'none',
      }, overrides);
    },
  },
  amvSfx: {
    id: 'amvSfx', title: 'AMV SFX Edit',
    description: 'Teal-cyan AMV SFX-edit grade: cold LUT, deep contrast, bloom + halation + chroma, punch-in zoom and micro-shake.',
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      const pulse = Math.sin(Math.PI * clamp01(p / 0.9));
      return applyPresetOverrides({
        ...gradeBase, ...wrapBase,
        zoom: 1.035 + 0.02 * pulse, rotate: 0.25 * pulse, shakeX: 0.0015 * pulse, shakeY: 0.001 * pulse,
        chroma: 0.006 + 0.012 * pulse, distort: -0.02 * pulse,
        bloomThreshold: 0.6, bloomKnee: 0.22, bloomRadius: 1.2, bloomIntensity: 0.34 + 0.22 * pulse,
        contrast: 0.36, saturation: 1.14, exposure: 0.97, vignette: 0.3, grain: 0.006, blackLift: 0.0,
        halation: 0.32, anamorphicStreak: 0.22, sharpenStrength: 0.26, clarity: 0.22, debandStrength: 0.25,
        colorLutPreset: 'coldSteel', wrapIntensity: 0.5, wrapSize: 0.024, wrapTint: [0.65, 0.95, 1.0], wrapMode: 'screen',
      }, overrides);
    },
  },
  neutral: {
    id: 'neutral', title: 'Neutral Grade Base',
    description: 'No baked look: identity camera, contrast, saturation and grain for building Lightroom-style grades with timeline overrides.',
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      return applyPresetOverrides({
        zoom: 1, rotate: 0, shakeX: 0, shakeY: 0, chroma: 0, distort: 0,
        bloomThreshold: 0.7, bloomKnee: 0.2, bloomRadius: 1, bloomIntensity: 0, contrast: 0, saturation: 1,
        vignette: 0, grain: 0, ...wrapBase, wrapIntensity: 0, wrapSize: 0.02, colorLutPreset: 'none',
      }, overrides);
    },
  },
  filmPrint: {
    id: 'filmPrint', title: 'Film Print',
    description: 'Warm print film emulation: filmWarm LUT, lift/gamma/gain, halation, grain, flicker and subtle gate weave.',
    duration: 2.0,
    evaluate(p, { time = 0 } = {}, overrides = {}) {
      const weaveX = 0.00035 * Math.sin(time * 2.1) + 0.00012 * Math.sin(time * 7.3 + 1.0);
      const weaveY = 0.00025 * Math.sin(time * 1.7 + 0.4) + 0.00010 * Math.sin(time * 5.9 + 2.0);
      const flicker = 1 + 0.006 * Math.sin(time * 8.7) + 0.004 * Math.sin(time * 13.3 + 0.7);
      return applyPresetOverrides({
        ...gradeBase, ...wrapBase, zoom: 1.0 + 0.004 * Math.sin(Math.PI * p), rotate: 0, shakeX: weaveX, shakeY: weaveY,
        chroma: 0.003, distort: 0, bloomThreshold: 0.68, bloomKnee: 0.2, bloomRadius: 1.1, bloomIntensity: 0.26,
        contrast: 0.34, saturation: 1.04, exposure: 0.98 * flicker, vignette: 0.26, grain: 0.012, blackLift: 0.0,
        halation: 0.38, anamorphicStreak: 0.12, sharpenStrength: 0.14, clarity: 0.10, debandStrength: 0.2,
        temperature: 0.2, tint: 0.02, lift: [0.006, 0.002, -0.004], gamma: [1.03, 1.0, 0.97], gain: [1.03, 1.0, 0.94],
        highlights: 0.06, shadows: 0.0, vibrance: 0.12, hue: 0, splitShadow: [-0.03, 0.015, 0.05], splitHighlight: [0.05, 0.02, -0.02],
        colorLutPreset: 'filmWarm',
      }, overrides);
    },
  },
  filmCool: {
    id: 'filmCool', title: 'Cool Film Print',
    description: 'Cool print film emulation: filmCool LUT, cyan-green shadows, soft grain, halation and gentle gate weave.',
    duration: 2.0,
    evaluate(p, { time = 0 } = {}, overrides = {}) {
      const weaveX = 0.00028 * Math.sin(time * 1.9 + 0.6) + 0.00010 * Math.sin(time * 6.1 + 1.4);
      const weaveY = 0.00022 * Math.sin(time * 1.5) + 0.00009 * Math.sin(time * 5.3 + 0.2);
      const flicker = 1 + 0.004 * Math.sin(time * 9.1 + 0.5);
      return applyPresetOverrides({
        ...gradeBase, ...wrapBase, zoom: 1.0, rotate: 0, shakeX: weaveX, shakeY: weaveY, chroma: 0.0025, distort: 0,
        bloomThreshold: 0.7, bloomKnee: 0.18, bloomRadius: 1, bloomIntensity: 0.22, contrast: 0.3, saturation: 1.02,
        exposure: 1.0 * flicker, vignette: 0.24, grain: 0.01, blackLift: 0.004,
        halation: 0.25, anamorphicStreak: 0.08, sharpenStrength: 0.16, clarity: 0.12, debandStrength: 0.2,
        temperature: -0.18, tint: 0.03, lift: [0.0, 0.008, 0.014], gamma: [0.99, 1.02, 1.04], gain: [0.96, 1.01, 1.05],
        highlights: 0.05, shadows: 0.08, vibrance: 0.15, hue: 0, splitShadow: [-0.02, 0.02, 0.045], splitHighlight: [0.0, 0.02, 0.012],
        colorLutPreset: 'filmCool',
      }, overrides);
    },
  },
  noirFilm: {
    id: 'noirFilm', title: 'Noir Film',
    description: 'High-contrast monochrome film look with warm silver tone, red halation, heavy grain and gate weave.',
    duration: 2.0,
    evaluate(p, { time = 0 } = {}, overrides = {}) {
      return applyPresetOverrides({
        ...gradeBase, ...wrapBase, zoom: 1.0 + 0.02 * Math.sin(Math.PI * p), rotate: 0,
        shakeX: 0.0002 * Math.sin(time * 2.3), shakeY: 0.00015 * Math.sin(time * 1.9 + 0.3),
        chroma: 0.002, distort: 0, bloomThreshold: 0.66, bloomKnee: 0.2, bloomRadius: 1.1, bloomIntensity: 0.16,
        contrast: 0.5, saturation: 0, exposure: 0.98, vignette: 0.38, grain: 0.02, blackLift: 0.0,
        halation: 0.32, anamorphicStreak: 0.08, sharpenStrength: 0.2, clarity: 0.16, debandStrength: 0.25,
        temperature: 0, tint: 0, lift: [0.004, 0.004, 0.006], gamma: [1.0, 1.0, 1.02], gain: [1.0, 1.0, 1.02],
        highlights: 0.06, shadows: -0.05, vibrance: 0, hue: 0, splitShadow: [0, 0, 0], splitHighlight: [0, 0, 0],
        colorLutPreset: 'filmWarm',
      }, overrides);
    },
  },
  pastelDream: {
    id: 'pastelDream', title: 'Pastel Dream',
    description: 'Lifted, low-contrast pastel look: soft bloom, reduced saturation, gentle split tone and fine grain.',
    duration: 2.0,
    evaluate(p, _ctx = {}, overrides = {}) {
      const pulse = Math.sin(Math.PI * clamp01(p));
      return applyPresetOverrides({
        ...gradeBase, ...wrapBase, zoom: 1.01 + 0.008 * pulse, rotate: 0, shakeX: 0.0005 * pulse, shakeY: 0.0004 * pulse,
        chroma: 0.004, distort: 0, bloomThreshold: 0.52, bloomKnee: 0.26, bloomRadius: 1.35, bloomIntensity: 0.42,
        contrast: 0.26, saturation: 0.94, exposure: 1.03, vignette: 0.12, grain: 0.008, blackLift: 0.022,
        halation: 0.28, anamorphicStreak: 0.1, sharpenStrength: 0.1, clarity: 0.08, debandStrength: 0.25,
        temperature: 0.08, tint: -0.02, lift: [0.03, 0.02, 0.03], gamma: [1.04, 1.03, 1.05], gain: [1.0, 1.0, 1.02],
        highlights: -0.04, shadows: 0.08, vibrance: 0.25, hue: 0, splitShadow: [-0.01, 0.012, 0.025], splitHighlight: [0.03, 0.02, 0.0],
        colorLutPreset: 'none',
      }, overrides);
    },
  },
};

export const PRO_STYLES = ['default', 'cyberpunk', 'vhs', 'romantic', 'epic', 'action', 'glitch', 'remaster', 'cleanAnimeEdit', 'amvSfx', 'filmPrint', 'filmCool', 'noir', 'pastelDream'];
const STYLE_PRESET = { cyberpunk: 'cyberpunkChromatic', vhs: 'vhsRetro', romantic: 'softRomantic', epic: 'epicTrailer', action: 'bassDropShake', glitch: 'digitalGlitch', remaster: 'animeRemaster', cleanAnimeEdit: 'cleanAnimeEdit', amvSfx: 'amvSfx', filmPrint: 'filmPrint', filmCool: 'filmCool', noir: 'noirFilm', pastelDream: 'pastelDream' };

/** Apply a style flag: maps every timeline entry to that theme preset (default = unchanged). */
export function applyStyleToTimeline(timeline, style = 'default') {
  const preset = STYLE_PRESET[style];
  if (!preset) return timeline.map(entry => ({ ...entry }));
  return timeline.map(entry => ({ ...entry, originalPreset: entry.preset, preset }));
}

// flashImpact is a short additive exposure accent: it may overlay any base look
// (for example a hardImpact snap or a whipZoomIn/Out pair) for its 2–3 frames.
export const PRESET_PRIORITY = { flashImpact: 8, invertImpact: 9, monoImpact: 9, digitalGlitch: 6, hardImpact: 4, neonAnime: 3, parallax25D: 2, amvSfx: 2, smoothFlow: 1, cyberpunkChromatic: 2, vhsRetro: 1.5, softRomantic: 1.5 };

/** Resolve the active timeline entry at time t (overlapping entries: highest priority wins). */
export function resolveTimelineAt(timeline, t, fallback = { preset: 'parallax25D', start: 0, end: 1e9, peak: 0, intensity: 0.5, triggerBand: 'none' }) {
  const active = (timeline ?? []).filter(e => t >= e.start && t < e.end)
    .sort((a, b) => (PRESET_PRIORITY[b.preset] ?? 0) - (PRESET_PRIORITY[a.preset] ?? 0));
  return active[0] ?? fallback;
}

export default PRO_PRESETS;
