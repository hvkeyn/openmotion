# Professional AMV compositing: math, shaders and integration

Date: 2026-12-22. Goal: studio-grade "juice" for OpenMotion — extreme easing, velocity blur,
2.5D parallax/DOF, layered Perlin shake, light wrap, multi-pass glow, chromatic aberration,
lens distortion, S-curve grade, vignette and grain — as reusable modules under
`skills/openmotion-recreate/assets/effects/pro/`.

## Sources and formulas

- **Cubic-bezier easing** — CSS cubic-bezier(x1,y1,x2,y2) solved for x by Newton–Raphson with
  bisection fallback, as in [gre/bezier-easing (MIT)](https://github.com/gre/bezier-easing).
  Presets: snap `cubic-bezier(0.85, 0, 0.15, 1)`, expo-out `(0.16, 1, 0.3, 1)`,
  swift-out `(0.22, 1, 0.36, 1)`, soft in-out `(0.45, 0, 0.55, 1)`.
- **Velocity motion blur** — shutter fraction `0.5` by default: blur radius
  `|v| * shutter / fps` (px), v from a central finite difference of the transform curve.
  Twixtor-style slow-motion needs [RIFE](https://github.com/hzwer/Practical-RIFE) or
  [FILM](https://github.com/google-research/frame-interpolation) outside the browser; frame
  duplication is not optical flow.
- **Perlin shake** — improved gradient noise (`fade` quintic, gradient hashing), fBm over 3
  octaves, separate seeds for x/y/rotation; amplitude envelope is a damped harmonic oscillator
  `A0 · exp(-decay·t) · cos(2π·frequency·t)`.
- **2.5D** — parallax displacement `-camera × z`, defocus `aperture · |z − focus|`, mirrored UV
  `1 − |1 − mod(u,2)|` (Motion Tile mirror); the same formula in GLSL and JS.
- **Glow in linear light** — threshold the bright pass, blur at two radii (8 directions each),
  sum, convert with gamma 2.2 (`linearize`/`encode`); the [dual-Kawase](https://github.com/mrdoob/three.js/pull/33920)
  filter and the [ETASR bloom study](https://mail.etasr.com/index.php/ETASR/article/download/19101/6940/98649)
  describe the multi-level blur alternative. Threshold + linear add avoids clipping highlights to white.
- **Light wrap** — blur the foreground alpha (or background) and add it over the edge in
  `screen`/`add`: [Artbeats light-wrap tutorial](http://www.artbeats.com/assets/written_tutorials/pdfs/light_wrap.pdf),
  [Digital Anarchy Light Wrap Fantastic manual](https://digitalanarchy.com/manuals/LightWrapFantastic_Manual.pdf).
- **Chromatic aberration / barrel distortion** — radial channel offset
  `uv ± (uv−0.5)·k·r` and radial remap `q *= 1 + k·r²`.
- **Grade** — smoothstep-style S-curve in linear space (`mix(c, c·c·(3−2c), amount)`), saturation
  around luma (Rec.709 weights), vignette `1 − v·smoothstep(0.35, 0.85, r)`, hash film grain.

## Implemented modules

| File | Contents |
| --- | --- |
| `assets/effects/pro/pro-math.mjs` | `bezierEasing`, `EASES`, `perlin2`, `fbm2`, `dampedEnvelope`, `shakeSample`, `velocityOf`, `motionBlurPx`, `parallaxOffset`, `depthOfFieldPx`, `mirrorUV`, `sCurve` — pure functions, no DOM |
| `assets/effects/pro/pro-effects.mjs` | GSAP-side: `proShake` (per-frame Perlin samples), `velocityBlur` (blur follows velocity), `parallaxLayers` (camera × z), `depthOfField`, `mirrorTile` |
| `assets/effects/pro/pro-compositor.mjs` | `ProCompositor` WebGL2 single pass: two-texture transition, zoom/rotate/shake, barrel distortion, radial chromatic aberration, two-radius linear glow, S-curve, saturation, vignette, grain; `setTexture(slot, image)`, `render({...uniforms})` |
| `assets/effects/pro/pro-math.d.mts` | TS declarations |

## Integration architecture

- DOM/GSAP compositions keep using `amv-effects.js` (flash, punchZoom, …). For heavier looks, a
  composition uses one `<canvas>` and imports `pro-compositor.mjs` from a `<script type="module">`.
  A GSAP timeline drives a single `state = { t }` tween whose `onUpdate` calls
  `renderAt(t)` → `ProCompositor.render(...)` (deterministic, seekable).
- Values are computed in JS (`pro-math.mjs`: easing, shake, velocity, parallax) and passed as
  uniforms; the shader does sampling, glow, grade, grain.
- This is a *final-pass* compositor for image layers or a rendered canvas scene (the demo uses
  two stills). To compose DOM layers, render them first (html2canvas or a native render), or
  keep DOM effects and use the WebGL pass only for grade/glow.

## Test preset pipeline

`H:\PROJECTS\_research\pro-demo\build.mjs` builds a 1280×720, 30 fps, 4 s HyperFrames project
(`index.html`) with two source stills, then `hyperframes render` renders it (8–10 s):

- 0–1.2 s: A, expo-out zoom 1.00→1.05, base grade.
- 1.2–1.75 s: snapped A→B transition (`EASES.snap`), zoom bulge, chroma 0.008, barrel −0.08,
  glow up to ~0.85, Perlin shake 22 px / 1.4°.
- 1.75–4 s: B, expo-out zoom, decaying Perlin shake 12 px / 0.6°, grade.

Verified contact sheets: `sheet2.jpg` (A → B stays B after the transition) and `sheet.jpg`
(8 fps version). Files: `pro-demo.mp4`, `index.html`, `assets/`.

Tests: `tests/cloud/pro-math.test.ts` — cubic-bezier shape + monotonicity, Perlin/fBm bounds
and continuity, damped decay, blur/parallax/DOF/mirror/S-curve — 3 pass.

## Not yet implemented (honest boundaries)

- True optical-flow slow motion (RIFE/FILM) and frame interpolation — external tools, not in the shader.
- Light wrap as an actual shader pass (needs a foreground alpha matte/background texture; the
  module only documents the formula and sources).
- Depth of field in the WebGL pass (currently a CSS `filter` helper in `pro-effects.mjs`).
- Real motion blur in the WebGL pass (the JS helper uses an isotropic CSS blur; directional
  velocity blur needs a multi-sample shader).
- Multi-pass Kawase (implemented as a 2-radius 16-sample glow in one pass).
