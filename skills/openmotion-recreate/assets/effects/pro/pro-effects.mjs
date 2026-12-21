/** GSAP-side professional helpers: Perlin shake, velocity motion blur, parallax layers, DOF,
 * mirrored motion tile. Import from a <script type="module"> composition after GSAP is loaded:
 *   import { proShake, velocityBlur } from './assets/pro-effects.mjs'; */
import { EASES, motionBlurPx, shakeSample, lerp, depthOfFieldPx } from './pro-math.mjs';

const resolve = target => (typeof target === 'string' ? document.querySelector(target) : target);

/** Multi-octave Perlin camera shake with an exponential (damped oscillator) amplitude envelope. */
export function proShake(timeline, target, { at = 0, duration = 0.7, amplitudePx = 14, rotationDeg = 1.2,
  frequency = 7, decay = 6, octaves = 3, seed = 1, fps = 60 } = {}) {
  const element = resolve(target);
  const frames = Math.max(2, Math.round(duration * fps));
  for (let i = 0; i < frames; i++) {
    const time = i / fps;
    const sample = shakeSample(time, { amplitudePx, rotationDeg, frequency, decay, octaves, seed });
    timeline.to(element, { x: sample.x, y: sample.y, rotation: sample.rotation, duration: 1 / fps, ease: 'none' }, at + time);
  }
  timeline.set(element, { x: 0, y: 0, rotation: 0 }, at + duration);
  return element;
}

/** Transform tween whose blur follows its own velocity (AE-style motion blur approximation). */
export function velocityBlur(timeline, target, { at = 0, duration = 0.4, from = {}, to = {}, ease = EASES.expoOut,
  shutter = 0.5, fps = 30, blurScale = 1 } = {}) {
  const element = resolve(target);
  const frames = Math.max(2, Math.ceil(duration * fps));
  const value = p => { const e = ease(p);
    return { x: lerp(from.x ?? 0, to.x ?? 0, e), y: lerp(from.y ?? 0, to.y ?? 0, e),
      scale: lerp(from.scale ?? 1, to.scale ?? 1, e), rotation: lerp(from.rotation ?? 0, to.rotation ?? 0, e) }; };
  let previous = value(0);
  for (let i = 1; i <= frames; i++) {
    const current = value(i / frames), dt = duration / frames;
    const speed = Math.abs((current.x - previous.x) / dt) + Math.abs((current.y - previous.y) / dt)
      + Math.abs((current.scale - previous.scale) / dt) * 300 + Math.abs((current.rotation - previous.rotation) / dt) * 3;
    const px = motionBlurPx(speed, shutter, fps) * blurScale;
    timeline.to(element, { ...current, filter: `blur(${px.toFixed(2)}px)`, duration: dt, ease: 'none' }, at + (i - 1) * dt);
    previous = current;
  }
  timeline.set(element, { filter: 'blur(0px)' }, at + duration);
  return element;
}

/** 2.5D parallax: each layer {el, z} moves/scales by -camera * z while the camera moves. */
export function parallaxLayers(timeline, layers, { at = 0, duration = 1, camera = { x: 0, y: 0, zoom: 0 },
  ease = EASES.swiftOut } = {}) {
  const state = { p: 0 };
  const apply = () => { const p = ease(state.p);
    for (const layer of layers) { const z = layer.z ?? 0, el = resolve(layer.el);
      if (!el) continue;
      el.style.transformOrigin = '50% 50%';
      window.gsap.set(el, { x: -camera.x * p * z, y: -camera.y * p * z, scale: 1 + (camera.zoom ?? 0) * p * z }); } };
  timeline.to(state, { p: 1, duration, ease: 'none', onUpdate: apply, onStart: apply }, at);
  return apply;
}

/** Static depth-of-field blur per layer from its distance to the focus plane. */
export function depthOfField(layers, { focus = 0, aperture = 4, maxPx = 24 } = {}) {
  for (const layer of layers) { const el = resolve(layer.el); if (!el) continue;
    const px = Math.min(maxPx, depthOfFieldPx(layer.z ?? 0, focus, aperture));
    el.style.filter = `blur(${px.toFixed(2)}px)`; }
}

/** Mirrored copies around an element hide the empty frame during a hard camera move (Motion Tile mirror). */
export function mirrorTile(target, { edges = ['left', 'right', 'top', 'bottom'] } = {}) {
  const element = resolve(target);
  if (!element || element.dataset.amvMirrored === '1') return element;
  element.dataset.amvMirrored = '1';
  const parent = element.parentElement;
  const rect = element.getBoundingClientRect();
  const clones = [];
  const add = (name, transform, dx, dy) => { const clone = element.cloneNode(true); clone.id = '';
    clone.dataset.amvMirrored = '1'; clone.style.position = 'absolute';
    clone.style.left = element.style.left || rect.left + 'px'; clone.style.top = element.style.top || rect.top + 'px';
    clone.style.pointerEvents = 'none'; clone.style.transformOrigin = 'center';
    clone.style.transform = transform; clone.style.translate = `${dx}px ${dy}px`;
    parent.appendChild(clone); clones.push(clone); };
  if (edges.includes('left')) add('left', 'scaleX(-1)', -rect.width, 0);
  if (edges.includes('right')) add('right', 'scaleX(-1)', rect.width, 0);
  if (edges.includes('top')) add('top', 'scaleY(-1)', 0, -rect.height);
  if (edges.includes('bottom')) add('bottom', 'scaleY(-1)', 0, rect.height);
  return element;
}
