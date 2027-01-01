/** Pure colour maths for OpenMotion Pro's Lightroom/Adobe-inspired grading stack.
 *
 * These helpers are dependency-free so the compositor, presets, tests and
 * documentation share one definition of the slider ranges and curve semantics.
 */

/** Adobe Lightroom Color Mixer band order. */
export const HSL_BAND_NAMES = Object.freeze(['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta']);
/** Hue centres in degrees; red wraps around 0/360. */
export const HSL_BAND_CENTERS_DEG = Object.freeze([0, 30, 60, 120, 180, 240, 270, 300]);

export const clampColor = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Number(v) : 0));
const clamp01 = v => clampColor(v, 0, 1);
const round4 = v => Number(v.toFixed(4));

/** Normalise a point curve to [[x,y], ...] with strictly increasing x in 0..1.
 * Missing endpoints are added as (0,0) and (1,1). Returns null for invalid input.
 * Accepts both [x,y] pairs and {x,y} objects. */
export function normalizeToneCurve(points) {
  if (!Array.isArray(points)) return null;
  const raw = [];
  for (const p of points) {
    const x = Array.isArray(p) ? Number(p[0]) : Number(p?.x);
    const y = Array.isArray(p) ? Number(p[1]) : Number(p?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    raw.push([clamp01(x), clamp01(y)]);
  }
  if (raw.length < 2) return null;
  raw.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < raw.length; i++) if (raw[i][0] <= raw[i - 1][0] + 1e-9) return null;
  if (raw[0][0] > 1e-9) raw.unshift([0, 0]);
  if (raw[raw.length - 1][0] < 1 - 1e-9) raw.push([1, 1]);
  if (raw.length > 64) return null;
  return raw;
}

/** Normalise the master + per-channel point curves. A null curve means identity. */
export function normalizeToneCurves({ toneCurve = null, toneCurveR = null, toneCurveG = null, toneCurveB = null } = {}) {
  const master = normalizeToneCurve(toneCurve);
  const r = normalizeToneCurve(toneCurveR);
  const g = normalizeToneCurve(toneCurveG);
  const b = normalizeToneCurve(toneCurveB);
  const active = Boolean(master || r || g || b);
  return { active, master, r, g, b, signature: active ? JSON.stringify([master, r, g, b]) : '' };
}

/** Build a shape-preserving cubic Hermite sampler (Fritsch-Carlson/PCHIP). */
function makeCurveSampler(points) {
  const n = points.length;
  if (n === 1) return () => points[0][1];
  const h = [], d = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(points[i + 1][0] - points[i][0]);
    d.push((points[i + 1][1] - points[i][1]) / h[i]);
  }
  const m = new Array(n).fill(0);
  if (n === 2) { m[0] = d[0]; m[1] = d[0]; }
  else {
    // Shape-preserving one-sided endpoint slopes.
    const endSlope = (h0, h1, d0, d1) => {
      let s = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
      if (s * d0 <= 0) s = 0;
      else if (d0 * d1 <= 0 && Math.abs(s) > 3 * Math.abs(d0)) s = 3 * d0;
      return s;
    };
    m[0] = endSlope(h[0], h[1], d[0], d[1]);
    m[n - 1] = endSlope(h[n - 2], h[n - 3], d[n - 2], d[n - 3]);
    for (let i = 1; i < n - 1; i++) {
      if (d[i - 1] * d[i] <= 0) m[i] = 0;
      else {
        const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1];
        m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
      }
    }
  }
  return x => {
    const v = clamp01(x);
    if (v <= points[0][0]) return points[0][1];
    if (v >= points[n - 1][0]) return points[n - 1][1];
    let i = 0;
    while (i < n - 2 && v > points[i + 1][0]) i++;
    const t = (v - points[i][0]) / h[i], t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    return clamp01(h00 * points[i][1] + h10 * h[i] * m[i] + h01 * points[i + 1][1] + h11 * h[i] * m[i + 1]);
  };
}

/** Evaluate a point curve at x (0..1), clamped to [0,1]. */
export function evaluateToneCurve(points, x) {
  const curve = normalizeToneCurve(points);
  if (!curve) return clamp01(Number(x) || 0);
  return makeCurveSampler(curve)(Number(x) || 0);
}

/** Build a 256x4 RGBA8 lookup texture for WebGL.
 * Row 0 = master RGB, rows 1/2/3 = red, green and blue channel curves.
 * Each row stores its output value in all four channels so a single .r fetch is enough. */
export function buildToneCurveLut(curves = {}) {
  const rows = [
    normalizeToneCurve(curves.master ?? curves.toneCurve),
    normalizeToneCurve(curves.r ?? curves.toneCurveR),
    normalizeToneCurve(curves.g ?? curves.toneCurveG),
    normalizeToneCurve(curves.b ?? curves.toneCurveB),
  ];
  const data = new Uint8Array(256 * 4 * 4);
  for (let row = 0; row < 4; row++) {
    const sample = rows[row] ? makeCurveSampler(rows[row]) : x => x;
    for (let i = 0; i < 256; i++) {
      const value = Math.round(clamp01(sample(i / 255)) * 255);
      const o = (row * 256 + i) * 4;
      data[o] = value; data[o + 1] = value; data[o + 2] = value; data[o + 3] = value;
    }
  }
  return data;
}

/** Normalise the 8 Color Mixer sliders (each -1..1, Adobe's -100..100 divided by 100). */
export function normalizeHslBand(values) {
  const out = new Array(8).fill(0);
  if (!Array.isArray(values)) return out;
  for (let i = 0; i < 8; i++) {
    if (i < values.length && Number.isFinite(Number(values[i]))) out[i] = clampColor(values[i], -1, 1);
  }
  return out;
}

/** Normalise a Lightroom-style colour wheel: [hue 0..360, saturation 0..1, luminance -1..1]. */
export function normalizeColorWheel(value) {
  const a = Array.isArray(value) ? value : [];
  const hue = Number.isFinite(Number(a[0])) ? ((Number(a[0]) % 360) + 360) % 360 : 0;
  return [round4(hue), round4(clampColor(a[1], 0, 1)), round4(clampColor(a[2], -1, 1))];
}

export function isColorWheelActive(wheel) {
  return Boolean(wheel && (wheel[1] > 1e-6 || Math.abs(wheel[2]) > 1e-6));
}

/** Normalise the four parametric tone-curve region sliders [shadows, darks, lights, highlights]. */
export function normalizeCurveRegions(value) {
  const out = [0, 0, 0, 0];
  if (!Array.isArray(value)) return out;
  for (let i = 0; i < 4; i++) {
    if (i < value.length && Number.isFinite(Number(value[i]))) out[i] = clampColor(value[i], -1, 1);
  }
  return out;
}
