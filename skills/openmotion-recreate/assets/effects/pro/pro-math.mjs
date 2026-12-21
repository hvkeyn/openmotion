/** Mathematical building blocks for the professional-effects layer.
 * Pure functions, no DOM: usable from a browser module composition and from Node tests.
 * References: gre/bezier-easing (MIT) for the cubic-bezier solver, Perlin's improved noise,
 * a damped harmonic oscillator envelope A0 * exp(-decay*t) * cos(omega*t). */

export const clamp01 = value => Math.min(1, Math.max(0, value));
export const lerp = (a, b, t) => a + (b - a) * t;

/** CSS-style cubic-bezier(x1, y1, x2, y2): position x is solved by Newton-Raphson (bisection fallback). */
export function bezierEasing(x1, y1, x2, y2) {
  const ax = 1 - 3 * x2 + 3 * x1, bx = 3 * x2 - 6 * x1, cx = 3 * x1;
  const ay = 1 - 3 * y2 + 3 * y1, by = 3 * y2 - 6 * y1, cy = 3 * y1;
  const sampleX = t => ((ax * t + bx) * t + cx) * t;
  const sampleY = t => ((ay * t + by) * t + cy) * t;
  const slopeX = t => (3 * ax * t + 2 * bx) * t + cx;
  return function easing(x) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const delta = sampleX(t) - x;
      if (Math.abs(delta) < 1e-7) break;
      const slope = slopeX(t);
      if (Math.abs(slope) < 1e-6) break;
      t -= delta / slope;
    }
    let low = 0, high = 1;
    for (let i = 0; i < 24 && (t < 0 || t > 1 || Math.abs(sampleX(t) - x) > 1e-6); i++) {
      const value = sampleX(t);
      if (value < x) low = t; else high = t;
      t = (low + high) / 2;
    }
    return sampleY(clamp01(t));
  };
}

/** Common After Effects / Speed Graph curves. */
export const EASES = {
  snap: bezierEasing(0.85, 0, 0.15, 1),       // extreme acceleration and deceleration
  expoOut: bezierEasing(0.16, 1, 0.3, 1),     // fast start, long soft landing
  swiftOut: bezierEasing(0.22, 1, 0.36, 1),
  softInOut: bezierEasing(0.45, 0, 0.55, 1),
};

const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
function gradient(ix, iy, seed) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  const angle = ((h >>> 0) / 4294967295) * Math.PI * 2;
  return [Math.cos(angle), Math.sin(angle)];
}
/** 2D gradient (Perlin) noise, roughly [-1, 1]. */
export function perlin2(x, y, seed = 0) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const dot = (gx, gy) => gradient(ix + gx, iy + gy, seed)[0] * (fx - gx) + gradient(ix + gx, iy + gy, seed)[1] * (fy - gy);
  const u = fade(fx), v = fade(fy);
  return lerp(lerp(dot(0, 0), dot(1, 0), u), lerp(dot(0, 1), dot(1, 1), u), v) * 1.41421356;
}

/** Fractal (multi-octave) noise: `octaves` layers, each half the amplitude and doubled frequency. */
export function fbm2(x, y, { octaves = 3, seed = 0 } = {}) {
  let value = 0, amplitude = 1, frequency = 1, total = 0;
  for (let octave = 0; octave < octaves; octave++) {
    value += perlin2(x * frequency, y * frequency, seed + octave * 101) * amplitude;
    total += amplitude; amplitude *= 0.5; frequency *= 2;
  }
  return value / total;
}

/** Damped harmonic oscillator envelope A0 * exp(-decay*t) * cos(omega*t + phase). */
export function dampedEnvelope(t, { amplitude = 1, frequency = 6, decay = 6, phase = 0 } = {}) {
  if (t < 0) return 0;
  return amplitude * Math.exp(-decay * t) * Math.cos(2 * Math.PI * frequency * t + phase);
}

/** Camera shake at time t: seeded multi-octave Perlin noise for x, y and rotation, decaying. */
export function shakeSample(t, { at = 0, amplitudePx = 14, rotationDeg = 1.2, frequency = 7, decay = 6, octaves = 3, seed = 1 } = {}) {
  const tau = t - at;
  if (tau < 0) return { x: 0, y: 0, rotation: 0 };
  const envelope = Math.exp(-decay * tau);
  return {
    x: amplitudePx * envelope * fbm2(tau * frequency, 13.7 + seed, { octaves, seed }),
    y: amplitudePx * envelope * fbm2(tau * frequency, 71.3 + seed * 3, { octaves, seed: seed + 7 }),
    rotation: rotationDeg * envelope * fbm2(tau * frequency * 0.8, 5.1 + seed * 5, { octaves, seed: seed + 19 }),
  };
}

/** Numerical velocity of a transform function f(t) -> {x, y, scale, rotation}: central difference. */
export function velocityOf(fn, t, h = 1 / 240) {
  const a = fn(t - h), b = fn(t + h);
  return { x: (b.x - a.x) / (2 * h), y: (b.y - a.y) / (2 * h), scale: (b.scale - a.scale) / (2 * h), rotation: (b.rotation - a.rotation) / (2 * h) };
}

/** Motion-blur radius in px from a velocity (px/s) and a shutter fraction (0..1, AE default 0.5). */
export function motionBlurPx(velocityPxPerS, shutter = 0.5, fps = 30) {
  return Math.abs(velocityPxPerS) * shutter / fps;
}

/** Parallax displacement for a layer at depth z (scene units) under a virtual camera move. */
export function parallaxOffset(z, cameraX, cameraY) {
  return { x: -cameraX * z, y: -cameraY * z };
}

/** Defocus blur radius: aperture * |z - focus|. */
export function depthOfFieldPx(z, focus, aperture) {
  return aperture * Math.abs(z - focus);
}

/** Mirrored UV: repeats the source across edges (GLSL companion of `motionTile` mirror). */
export function mirrorUV(value) {
  const t = ((value % 2) + 2) % 2;
  return 1 - Math.abs(1 - t);
}

/** Classic S-shaped tone curve: `amount` 0 = linear, 1 = smoothstep. */
export function sCurve(x, amount = 0.5) {
  const v = clamp01(x);
  return lerp(v, v * v * (3 - 2 * v), clamp01(amount));
}
