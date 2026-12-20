# Tsaritsa Seven Shards: reference-profile and skeleton-rebuild test

Date: 2026-12-20. Reference: <https://coub.com/view/oalk3za4v4> (Genshin Impact edit, 10 s).
This tests the reference-profile helper, the first native effect runtime and the
`hyperframes diff` comparison loop on a real Coub. It is a pipeline test, not a fidelity claim:
stills extracted from the reference stand in for the source footage.

## What the reference does

`reference_profile.mjs` (profile at `H:\PROJECTS\_research\coub-samples\tsaritsa-seven-shards.mp4.profile.json`):

- 1920×1080, 30 fps, 10.0 s, 300 frames; `audio=false` (the Coub `coub-hd.mp4` is muted).
- 17 shots, 16 cut candidates: 0.033, 0.767, 0.833, 1.867, 2.867, 2.933, 3.633, 3.9, 4.6,
  5.133, 5.667, 6.3, 6.7, 7.267, 8.733, 8.8 s. Two of them (0.767/0.833) are one-frame shots.
- Event counts (mapped outline): cut 11, flash 1, appear 1, disappear 1, change 14.
- Look: luma 119.9, contrast 65.7, saturation 0.629, warmth −95.2 — a dark, high-contrast cold-blue grade.
- The contact sheet shows blue crystal lances, light pillars, white flashes, speed lines and
  sparkles — the Tier-B vocabulary in `amv-core.json`, not a single generative model output.

## Skeleton rebuild

Built from the profile with the new `skills/openmotion-recreate/assets/effects/amv-effects.js`
helpers (GSAP/CSS layers) and the `amv-core` presets:

- 17 stills (one mid-shot frame each) on the composition timeline at the exact shot bounds.
- `punchZoom` on shots longer than 0.2 s; `flash` on the four highest-change cuts
  (4.6, 5.133, 5.667, 6.7 s); `cameraShake` on the next four (2.933, 3.9, 7.267, 8.733 s);
  `lightLeak` at 5.2 s; `huePulse` at 8.9 s; `vignette` throughout.
- Render: `hyperframes render . --fps 30 --quality draft` → `remake.mp4`, 10.0 s, 18.1 s render time
  (300 frames, screenshot capture).
- Working folder: `H:\PROJECTS\_research\tsaritsa-remake\` (`build.mjs`, `index.html`, `remake.mp4`,
  `diff.json.txt`).

## Diff (`hyperframes diff reference remake.mp4 --json`)

| Metric | Result | Pass threshold |
| --- | --- | --- |
| SSIM mean | 0.8242 | 0.92 |
| SSIM p05 | 0.7234 | 0.85 |
| SSIM min | 0.5721 | — |
| worst-cell p05 | 0.5204 | 0.75 |
| missing-content share | 0 | must be 0 |

Verdict: `pass=false` (fails the SSIM thresholds, as expected for stills standing in for moving
footage). Cut alignment: reference 16 cuts, remake 14; greedy one-frame (0.034 s) matching
reproduces **14 of 16**. The two reference cuts at 0.767 and 0.833 s are one-frame shots that render
as one cut at 0.8 s. Worst moments: 1.5 s (0.8035), 5.067 s (0.7628), 6.7 s (0.5721 — a flash
moment), 7.367 s (0.7399).

## What this establishes / what it does not

Establishes: the profile helper runs on a real 1920×1080 reference and gives usable cut/event/look
numbers; the effect runtime draws and renders natively in HyperFrames; the diff loop produces a
scored comparison including cut alignment.

Does not establish: visual fidelity of the effects. The content is a single still per shot, so SSIM
mostly reflects framing and grade (0.82 mean); motion, speed ramps and the actual look of the
reference's effects need the real source footage and a per-shot rebuild. The next test should use
the user's own footage (or generated plates) for each shot and compare the effect frames at the
listed worst moments.

## Second pass: flash timing from per-frame luma

The mapped outline named the flash only as a window (5.6–6.9 s, "flash … 2f"), and the plain event
pass did not flag it, so the first build placed flashes on the four largest cut changes. A quick
per-frame mean-luma scan of the reference (ffmpeg, 32×18 gray frames) found brightness peaks at
2.867, 5.133, 6.767, 7.3, 8.767, 9.833, 9.867 and 9.9 s. Rebuilding with flashes at 2.867, 5.133,
6.767 and 7.3 s gave: SSIM mean 0.8241 (unchanged), p05 0.7302 (from 0.7234), worst-cell p05 0.5183
(was 0.5204), cut count 15 (was 14); worst moments moved to 1.5, 5.067, 5.767, 6.7 s.
Conclusion: luma-derived flash times are the better input, but SSIM against stills cannot measure
an effect: the numbers barely move. A real per-shot source and frame-level effect checks are
needed before tuning parameters.
