/** Flow transition helper for the 19-shot reference montage.
 *  Outgoing shot accelerates along cubic-bezier(0.85, 0, 1, 1); the incoming
 *  shot decelerates along cubic-bezier(0, 0, 0.15, 1). The shot switches at
 *  the peak of that camera impulse (mix 0 → 1, never an alpha cross-dissolve:
 *  blending two shots caused ghost/double-exposed faces). Per-frame values
 *  are precomputed so the browser renderer only applies camera/swipe/blur. */

export const FLOW_OUT_BEZIER = Object.freeze([0.85, 0, 1, 1]);
export const FLOW_IN_BEZIER = Object.freeze([0, 0, 0.15, 1]);
export const FLOW_DEFAULTS = Object.freeze({ zoomPulse: 0.08, swipe: 0.018, vertical: 0.0015,
  radialBlur: Object.freeze([0.42, 0.60, 0.32]) });

const clamp01 = x => Math.max(0, Math.min(1, Number(x) || 0));

/** CSS-style cubic-bezier(x1,y1,x2,y2) easing, solved for a sampled x. */
export function cubicBezierEase(x, [x1, y1, x2, y2] = [0, 0, 1, 1]) {
  const u = clamp01(x);
  if (u === 0 || u === 1) return u;
  const bx = t => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const by = t => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
  let lo = 0, hi = 1, t = u;
  for (let i = 0; i < 22; i++) { t = (lo + hi) / 2; if (bx(t) < u) lo = t; else hi = t; }
  return clamp01(by((lo + hi) / 2));
}

/** Turn authored cut windows into per-frame A/B mix and camera values.
 *  windows: [{start, cut, end, direction?}], with frame indices inclusive.
 *  At cut, frame B starts; a: last A frame or actual A, b: first B frame or actual B. */
export function buildFlowFramePlan({ windows, fps = 24, zoomPulse = FLOW_DEFAULTS.zoomPulse,
  swipe = FLOW_DEFAULTS.swipe, vertical = FLOW_DEFAULTS.vertical, radialBlur = FLOW_DEFAULTS.radialBlur }) {
  const frames = [], seen = new Set();
  for (const w of windows) {
    const { start, cut, end } = w;
    if (![start, cut, end].every(Number.isInteger) || !(start < cut && cut <= end)) throw new Error('invalid flow window');
    const before = cut - start, after = end - cut + 1;
    const direction = Number(w.direction ?? 1) < 0 ? -1 : 1;
    for (let i = start; i <= end; i++) {
      if (seen.has(i)) throw new Error('flow windows overlap at frame ' + i);
      seen.add(i);
      let amount, curve;
      if (i < cut) {
        const phase = before > 1 ? (i - start) / (before - 1) : 1;
        amount = cubicBezierEase(phase, FLOW_OUT_BEZIER); curve = 'out';
      } else {
        const phase = after > 1 ? (i - cut) / (after - 1) : 0;
        amount = 1 - cubicBezierEase(phase, FLOW_IN_BEZIER); curve = 'in';
      }
      // Hard cut at the peak of the camera impulse: the outgoing shot accelerates
      // into the cut and the incoming shot decelerates from it. Never blend two
      // different shots: an alpha cross-dissolve leaves ghost/double-exposed faces
      // and defeats the restored AI detail. The flow is carried by zoom/swipe/blur.
      const mix = i < cut ? 0 : 1;
      const blurIndex = i - (cut - 1);
      // Always active on exactly the three junction frames (cut-1, cut, cut+1),
      // including the deceleration tail where camera amount has already reached zero.
      const rb = blurIndex >= 0 && blurIndex < radialBlur.length ? radialBlur[blurIndex] : 0;
      frames.push({ frame: i, start, cut, end, before, after, direction, curve, amount: Number(amount.toFixed(5)),
        mix: Number(mix.toFixed(5)), zoomScale: Number((1 + zoomPulse * amount).toFixed(5)),
        swipeX: Number((direction * swipe * amount).toFixed(6)), swipeY: Number((direction * vertical * amount).toFixed(6)),
        radialBlur: Number(rb.toFixed(4)), a: Math.min(i, cut - 1), b: Math.max(i, cut) });
    }
  }
  return { fps, frames: frames.sort((a, b) => a.frame - b.frame), bezier: { out: [...FLOW_OUT_BEZIER], in: [...FLOW_IN_BEZIER] } };
}

/** Reference 19-shot cut lengths at 24 fps (sums to 235 frames). */
export const V25_SHOT_FRAMES = Object.freeze([20, 19, 20, 15, 4, 21, 19, 19, 6, 3, 24, 6, 10, 9, 11, 4, 5, 16, 4]);

/** Build non-overlapping 3–5-frame windows at every internal cut. */
export function referenceFlowWindows({ shotFrames = V25_SHOT_FRAMES, wantBefore = 3, wantAfter = 2 } = {}) {
  const bounds = []; let s = 0;
  for (let i = 0; i < shotFrames.length - 1; i++) { s += shotFrames[i]; bounds.push(s); }
  const windows = []; let prevEnd = -1;
  for (let bi = 0; bi < bounds.length; bi++) {
    const cut = bounds[bi], after = Math.max(1, Math.min(wantAfter, shotFrames[bi + 1]));
    let before = Math.min(wantBefore, shotFrames[bi]);
    while (before > 1 && cut - before <= prevEnd) before--;
    const start = cut - before, end = cut + after - 1;
    windows.push({ start, cut, end, direction: bi % 2 === 0 ? 1 : -1 });
    prevEnd = end;
  }
  return windows;
}
