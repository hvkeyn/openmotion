# Effect presets (AMV / Coub core)

The [amv-core catalogue](../assets/effects/amv-core.json) holds parameterised native presets for the
short music-led edit vocabulary. A preset is a starting recipe, not a plug-in: the author builds it
in the project's HTML / GSAP / CSS / WebGL source, exposes its parameters (a variables object or
`data-*` attributes) so the values stay editable, then verifies the rendered frames against the
reference.

Read [reference-profile.md](reference-profile.md) first to get the cut times, beats, flashes and
look of the reference.

## Preset shape

| Field | Meaning |
| --- | --- |
| `id` | Stable kebab-case identifier, e.g. `rgb-split` |
| `category` | `transform`, `timing`, `color`, `distortion`, `light`, `transition`, `graphics`, `texture` |
| `tier` | `B` — procedural look; approximate, parameterised, deterministic |
| `targets` | What it is applied to: `clip`, `layer`, `composition` |
| `engine` | Primary implementation: `gsap`, `css`, `webgl` |
| `params` | `{name: {type, default, min/max or values, unit?}}`; defaults are a sensible start, not the reference's value |
| `timing` | Where it starts and ends relative to a cut or beat |
| `recipe` | How to build it natively; implement in the project source, do not paste blindly |
| `verify` | What to compare against the reference frames |

## Runtime helpers

[amv-effects.js](../assets/effects/amv-effects.js) (load after GSAP, before the composition
timeline) exposes `window.AMV` with implementations for the first core helpers: `flash`,
`punchZoom`, `cameraShake`, `zoomBlur`, `huePulse`, `lightLeak`, `vignette`, `letterbox` and
`freeze`. They add CSS/DOM layers or GSAP tweens to the paused composition timeline at an `at`
time in seconds; the option names are the catalogue parameters in camelCase (`amplitudePx`,
`decayMs` → `decay` in seconds, and so on). The rest of the catalogue is recipe-only until it is
implemented there.

## Selecting presets

`suggest_presets.mjs` turns a reference profile into candidate presets: strongest-change cuts →
`punch-zoom-in`; mapped flash windows → `flash` (with a frame-derived hold); fast cutting →
`camera-shake`; high contrast → `vignette`; cold look → an optional `light-leak`. Each candidate
carries `at`, starting `params`, a `why` and a `confidence`. Treat them as a shortlist to verify on
frames, not decisions. Reusable licensed sources to grow the catalogue (gl-transitions, Paper
Shaders, flair, Rive/Lottie caveats) are listed in `docs/reports/preset-sources-2026-12-20.md`.

## Fitting a reference

1. Take the reference profile: `source.fps` sets the frame grid (e.g. 25 fps → 1 frame = 40 ms);
   use `cuts[].t` and `sound.beats` as the event times.
2. For each accent pick the smallest effect that explains the frames: a flash is not a `glow-bloom`,
   a fast move is not `glitch-slices`. Confirm on the evidence strips.
3. Set parameters from the reference measurements (peak luma, channel offset, shake amplitude) — do
   not leave the defaults if they clearly differ.
4. Build on wrappers (a layer above the clip) so the clip content, timing and text remain editable.
5. Re-render at the same times and compare: `measure energy` for motion, `measure curve` for one
   element, `measure look` for grade, frame strips for the look. Report what still differs.

## Catalogue (28 presets)

| Group | Presets |
| --- | --- |
| Transform | `punch-zoom-in`, `punch-zoom-out`, `camera-shake`, `beat-shake`, `dutch-roll` |
| Transition | `whip-pan`, `zoom-blur-transition`, `mask-wipe` |
| Timing | `speed-ramp`, `freeze-accent`, `strobe-stutter`, `echo-trail` |
| Light / colour | `flash`, `invert-pulse`, `rgb-split`, `glow-bloom`, `light-leak`, `hue-shift-pulse`, `vignette` |
| Distortion / texture | `glitch-slices`, `datamosh-blocks`, `vhs-look`, `film-grain`, `pixel-sort`, `ripple-wave` |
| Graphics | `speed-lines`, `kinetic-text-slam`, `letterbox` |

`lottie` is reserved in the engine enum for imports of After Effects (Bodymovin) exports; the
present catalogue has no Lottie preset yet. `gl-transitions` GLSL shaders are a source for the
`transition` category when a wipe/zoom/blur preset is not enough.

## Limits

- Tier B is an approximation of the look. It is not a claim that every frame matches the reference,
  and not a substitute for checking the semantic content.
- Photosensitivity: flashes and strobes need restraint; match the reference's frequency and do not
  add more than it has.
- A preset's `recipe` names a technique (a shader, a GSAP tween). The implementation must respect
  the native composition contract in `native.md` and stay seekable.
