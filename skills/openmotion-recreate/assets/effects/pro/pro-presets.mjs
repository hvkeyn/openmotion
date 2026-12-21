/** Four tuned AMV/edit presets for ProCompositor (WebGL2) + pro-math curves.
 * Each preset is { id, title, description, duration, evaluate(progress, {width,height}) } and returns
 * the render() options (camera, bloom, chromatic/distortion, grade, wrap, DOF). The caller supplies
 * `time` and `mix` and owns the scene. Use in a HyperFrames module composition:
 *   const o = PRO_PRESETS.hardImpact.evaluate(p, { width: W, height: H }); comp.render({ time: t, mix, ...o }); */
import { EASES, shakeSample, clamp01 } from './pro-math.mjs';

const wrapBase = { wrapSize: 0.02, wrapTint: [0.8, 0.95, 1], wrapMode: 'screen' };
const gradeBase = { contrast: 0.3, saturation: 1.06, vignette: 0.25, grain: 0.02 };

export const PRO_PRESETS = {
  hardImpact: {
    id: 'hardImpact', title: 'Hard Impact',
    description: 'Snap zoom, decaying Perlin shake, bloom spike, chroma and barrel distortion on the impact peak.',
    duration: 2.0,
    evaluate(p, { width = 960, height = 540 } = {}) {
      const t = p * 2.0;
      const pulse = EASES.snap(clamp01((p - 0.18) / 0.3));
      const entry = EASES.expoOut(clamp01(p / 0.25));
      const shake = shakeSample(t, { at: 0.36, amplitudePx: 26, rotationDeg: 1.6, frequency: 9, decay: 8, seed: 3 });
      return {
        zoom: 1 + 0.05 * entry + 0.42 * Math.sin(Math.PI * pulse),
        rotate: shake.rotation, shakeX: shake.x / width, shakeY: shake.y / height,
        chroma: 0.012 * pulse, distort: -0.12 * pulse,
        bloomThreshold: 0.55, bloomKnee: 0.18, bloomRadius: 1, bloomIntensity: 0.45 + 0.9 * pulse,
        ...gradeBase, contrast: 0.36, saturation: 1.08, vignette: 0.28,
        ...wrapBase, wrapIntensity: 0.45,
      };
    },
  },
  smoothFlow: {
    id: 'smoothFlow', title: 'Smooth Flow',
    description: 'Expo-out glide, gentle radial motion blur (camera-delta driven) and a soft filmic grade.',
    duration: 2.0,
    evaluate(p) {
      const glide = EASES.expoOut(clamp01(p / 0.8));
      const drift = Math.sin(Math.PI * clamp01(p)) * 0.02;
      return {
        zoom: 1 + 0.08 * glide, rotate: 0.15 * drift * 50, shakeX: 0, shakeY: 0,
        chroma: 0, distort: 0,
        bloomThreshold: 0.62, bloomKnee: 0.25, bloomRadius: 1, bloomIntensity: 0.35 + 0.15 * glide,
        contrast: 0.22, saturation: 1.04, vignette: 0.2, grain: 0.015,
        ...wrapBase, wrapIntensity: 0.4, wrapSize: 0.022,
      };
    },
  },
  neonAnime: {
    id: 'neonAnime', title: 'Neon Anime',
    description: 'High S-curve contrast, low bloom threshold with a soft knee for glowing contours, saturated Light Wrap.',
    duration: 2.0,
    evaluate(p) {
      const pulse = 0.5 + 0.5 * Math.sin(p * Math.PI * 2);
      return {
        zoom: 1.02 + 0.01 * pulse, rotate: 0, shakeX: 0, shakeY: 0, chroma: 0.003, distort: 0,
        bloomThreshold: 0.35, bloomKnee: 0.3, bloomRadius: 1.25, bloomIntensity: 0.75 + 0.2 * pulse,
        contrast: 0.55, saturation: 1.28, vignette: 0.34, grain: 0.025,
        wrapSize: 0.03, wrapIntensity: 0.9, wrapTint: [0.6, 0.9, 1.0], wrapMode: 'screen',
      };
    },
  },
  parallax25D: {
    id: 'parallax25D', title: '2.5D Parallax',
    description: 'Camera push with a shader DOF focus pull tied to layer Z-depth, soft wrap and light grain.',
    duration: 2.0,
    evaluate(p) {
      const push = EASES.expoOut(clamp01(p / 0.9));
      const focus = 0.15 + 0.65 * EASES.softInOut(clamp01(p));
      return {
        zoom: 1 + 0.12 * push, rotate: 0, shakeX: 0, shakeY: 0, chroma: 0, distort: 0,
        bloomThreshold: 0.58, bloomKnee: 0.22, bloomRadius: 1, bloomIntensity: 0.45,
        contrast: 0.32, saturation: 1.05, vignette: 0.3, grain: 0.04,
        ...wrapBase, wrapIntensity: 0.5, wrapSize: 0.026,
        dofFocusDistance: focus, dofBlurRadius: 14, dofAperture: 12, dofBgDepth: 1,
      };
    },
  },
};

export default PRO_PRESETS;
