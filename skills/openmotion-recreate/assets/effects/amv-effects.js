/* OpenMotion amv-core effect runtime for HyperFrames compositions.
 * Browser-side helpers behind the presets in amv-core.json. Load after GSAP, before the
 * composition timeline: <script src=".../gsap.min.js"></script><script src=".../amv-effects.js"></script>
 * Every function adds a tween to the composition's paused GSAP timeline at `at` seconds and
 * returns the element it created or animated. Effects stay editable DOM/CSS layers and tweens;
 * nothing here is a renderer plug-in. */
(function (global) {
  const frame = 1 / 120;
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  function node(target) { return typeof target === 'string' ? document.querySelector(target) : target; }
  function overlay(root, className, css) {
    const element = document.createElement('div');
    element.className = 'amv-layer ' + className;
    element.style.cssText = 'position:absolute;inset:0;pointer-events:none;' + (css || '');
    root.appendChild(element);
    return element;
  }
  function seeded(seed) {
    let state = (Number(seed) || 1) >>> 0;
    return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
  }
  const AMV = {
    /** flash: a 1–3 frame full-frame flash that peaks at `at`. */
    flash(timeline, root, { at, color = '#ffffff', opacity = 0.9, hold = 0.04, decay = 0.16 }) {
      const layer = overlay(root, 'amv-flash', 'z-index:60;opacity:0;background:' + color);
      timeline.set(layer, { opacity: 0 }, 0);
      timeline.to(layer, { opacity: clamp(opacity, 0, 1), duration: Math.max(frame, hold), ease: 'none' }, at);
      timeline.to(layer, { opacity: 0, duration: Math.max(frame, decay), ease: 'power2.out' }, at + hold);
      return layer;
    },
    /** punchZoom: scale up quickly at `at`, then settle back to 1. Targets a clip or a wrapper. */
    punchZoom(timeline, target, { at, scale = 1.28, attack = 0.06, release = 0.18, origin = '50% 50%', ease = 'power4.out' }) {
      const element = node(target);
      timeline.fromTo(element, { scale: 1, transformOrigin: origin }, { scale, duration: Math.max(frame, attack), ease: 'power2.out', immediateRender: false }, at);
      timeline.to(element, { scale: 1, duration: Math.max(frame, release), ease }, at + attack);
      return element;
    },
    /** cameraShake: seeded decaying translation and rotation impulse at `at`. */
    cameraShake(timeline, target, { at, amplitudePx = 14, rotationDeg = 1.2, frequencyHz = 16, decay = 0.26, seed = 7 }) {
      const element = node(target);
      const random = seeded(seed);
      const steps = Math.max(2, Math.round(decay * frequencyHz * 2));
      const step = decay / steps;
      for (let index = 0; index < steps; index++) {
        const envelope = 1 - index / steps;
        timeline.to(element, {
          x: (random() * 2 - 1) * amplitudePx * envelope, y: (random() * 2 - 1) * amplitudePx * envelope,
          rotation: (random() * 2 - 1) * rotationDeg * envelope, duration: step, ease: 'none',
        }, at + index * step);
      }
      timeline.set(element, { x: 0, y: 0, rotation: 0 }, at + decay);
      return element;
    },
    /** zoomBlur: scale into a blur over the outgoing clip (a transition accent). */
    zoomBlur(timeline, target, { at, scale = 1.4, blur = 18, duration = 0.18 }) {
      const element = node(target);
      timeline.to(element, { scale, filter: 'blur(' + blur + 'px)', duration, ease: 'power2.in' }, at);
      timeline.set(element, { scale: 1, filter: 'blur(0px)' }, at + duration + frame);
      return element;
    },
    /** huePulse: short hue rotation and back. */
    huePulse(timeline, target, { at, angleDeg = 25, duration = 0.16 }) {
      const element = node(target);
      timeline.to(element, { filter: 'hue-rotate(' + angleDeg + 'deg)', duration: duration / 2, ease: 'power1.out' }, at);
      timeline.to(element, { filter: 'hue-rotate(0deg)', duration: duration / 2, ease: 'power1.in' }, at + duration / 2);
      return element;
    },
    /** lightLeak: a gradient sweep across the frame. */
    lightLeak(timeline, root, { at, color = '#ff7a3c', opacity = 0.45, sweep = 0.4, angleDeg = 25 }) {
      const layer = overlay(root, 'amv-leak', 'z-index:55;opacity:0;mix-blend-mode:screen;background:linear-gradient(' + angleDeg + 'deg, transparent 20%, ' + color + ' 52%, transparent 80%);background-size:220% 100%;background-position:120% 0;');
      timeline.to(layer, { opacity, backgroundPosition: '0% 0', duration: sweep, ease: 'power1.inOut' }, at);
      timeline.to(layer, { opacity: 0, duration: Math.max(frame, sweep * 0.4), ease: 'power1.out' }, at + sweep);
      return layer;
    },
    /** vignette: a permanent (or beat-pulsed) dark vignette layer. */
    vignette(root, { strength = 0.5, radius = 70 }) {
      return overlay(root, 'amv-vignette', 'z-index:40;background:radial-gradient(ellipse at center, rgba(0,0,0,0) ' + radius + '%, rgba(0,0,0,' + clamp(strength, 0, 1) + ') 100%);');
    },
    /** letterbox: two black bars (optionally animated). */
    letterbox(root, { barPct = 8 }) {
      const size = clamp(barPct, 0, 25) + '%';
      const top = overlay(root, 'amv-bar-top', 'bottom:auto;height:' + size + ';background:#000;z-index:45;');
      const bottom = overlay(root, 'amv-bar-bottom', 'top:auto;height:' + size + ';background:#000;z-index:45;');
      return [top, bottom];
    },
    /** freeze: hold a clip's time by inserting a still layer for `hold` seconds. */
    freeze(timeline, root, { at, hold = 0.12, background = '#000' }) {
      const cover = overlay(root, 'amv-hold', 'z-index:30;background:' + background);
      timeline.set(cover, { opacity: 0 }, 0);
      timeline.set(cover, { opacity: 1 }, at);
      timeline.set(cover, { opacity: 0 }, at + hold);
      return cover;
    },
  };
  global.AMV = AMV;
})(window);
