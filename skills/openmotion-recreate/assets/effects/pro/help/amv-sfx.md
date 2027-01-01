# AMV rhythms + SFX sound design

Everything below is local, deterministic and works offline. AMV = beat-cut rhythm, keyframed slow-motion, impact accents and layered SFX; no external service is required.

For realistic AI-generated one-shots (foley, glass, impacts, whooshes) see the separate `sfx-ai` topic: optional Stable Audio 3 Small-SFX via the official local TFLite runtime. Generated WAV paths plug into the same `--sfx` cue sheets.

## 1. Twixtor-style retiming (`rife-velocity.mjs`, `openmotion-pro`)

- `smoothCadence` is on by default: duplicate-frame gaps are interpolated continuously instead of holding. Use `--no-smooth-cadence` for intentional animation holds.
- Authored speed ramps: add `speedKeyframes:[{t,speed},...]` to the `--velocity-timeline` JSON. PCHIP interpolation (C1, monotone, no overshoot), speed `0` = freeze, max `8`.
  ```json
  {"duration":1.1,"speedKeyframes":[{"t":0,"speed":1.6},{"t":0.25,"speed":1.6},{"t":0.4,"speed":0.35},{"t":0.8,"speed":0.35},{"t":0.95,"speed":1.6},{"t":1.1,"speed":1.6}]}
  ```
  Speeds are normalised by default so the clip consumes exactly its own source range (`normalizeSpeed:false` keeps literal speeds). The plan records `curveMode:"keyframes"`, `speedScale`, keyframes and windows.
- `hardImpact` peaks still drive automatic 2.2x whip -> 0.3x slow-mo ramps when no keyframes are given.
- Slow-mo (speed < 0.9) relaxes the large-motion bypass 1.8x (.042 -> .0756) so fast action keeps interpolating; real cuts still bypass.
- `--motion-blur 0..0.8` blends each retimed frame toward the previous output frame (camera-shutter smear). It is recorded in the RIFE plan/manifest. Use 0.15-0.3 for dreamy AMV slow-mo; 0 keeps crisp frames.
- **RSMB-style optical-flow motion blur:** `--flow-blur 0..1` integrates the RIFE pool across an open shutter (0.5 = 180°), averaging `--flow-taps 2..9` pool samples per output frame. Faster sections smear more and true slow-motion holds nearly none; cuts bypass it. Cost scales with taps (3-tap verification: RIFE+flow ~175 s vs ~42 s without). See the `color-systems` topic for the implementation and measurements.
- Fractional RIFE pool frames are alpha-blended (`writePoolSample`), not copied. Scenes select frames with `Math.round(t*FPS)` — HyperFrames passes ms-rounded times and `floor` repeats every third frame at 30 fps.
- **RIFE pool mapping (fixed):** rife-ncnn-vulkan maps its M outputs over N input frames as `source = i * N / M` (main.cpp: `scale = count / numframe`). We now request `M = N * factor` instead of `(N-1)*factor+1`, so a unique frame j sits at pool index `j*factor` exactly and the retime never drifts into the tool's trailing duplicate frames. Verified on a 45-frame clip: all 34 unique frames match pool `j*4` with MAE 0.000; the old layout was late by up to ~0.3 unique frames and duplicated the last frame.
- **True Twixtor stretch (source-time keyframes):** add `"timebase": "source"` to the `--velocity-timeline` JSON. `speedKeyframes[].t` is then a SOURCE time and `speed` a playback rate at that point (1 = normal, 0.25 = quarter speed): output duration = ∫ dσ / speed(σ), so slow motion really lengthens the clip and consumes the whole source. Example: 1.5 s clip, 1× → 0.25× (0.4-1.0 s) → 1× = **3.73 s / 112 frames** at 30 fps. The default (`timebase` omitted / `"output"`) keeps the duration-preserving AMV speed ramp. Speeds clamp to 0.05..8; the final frame stays inside the source (no end duplicate).
- **Model / TTA controls:** `--rife-model rife-v4.25` (default; the anime-improved flow-block model), `rife-v4.6`, `rife-anime`; `--rife-tta` adds `-x -z` (spatial+temporal TTA — useful for pre-4.25 models; the TNTwise release notes mark TTA deprecated with v4.25). The model name, TTA and timebase are part of the RIFE cache signature and recorded in `manifest.velocity` (`model`, `tta`, `timebase`, `outputFrames`, `outputDuration`). MCP `render_clip` accepts `rifeModel` and `rifeTta`.
- **Anime on twos/threes:** dedupe before interpolation is the community best practice (Flowframes / SVFI / SVP duplicate removal); try to slow clips whose drawings actually differ and prefer 0.25-0.5× for a clearly visible effect. RIFE v4.25 is the current default; GMFSS Fortuna is the slower quality reference for extreme anime motion.
- Cache: changing keyframes, `motionBlur`, `flowBlur`, `flowTaps`, `maxFlowMae`, `smoothCadence`, `rifeModel`, `rifeTta` or `timebase` changes the RIFE signature and rebuilds `retime/`.

Color, film looks and grading overrides are documented separately in `color-systems.md`.

## 2. SFX cue layer (`pro-sfx.mjs`, `openmotion-pro --sfx`)

Cue JSON (paths relative to the cue file, or `@key` from the bundled CC0 bank):

```json
{
  "schema": "openmotion.sfx-cues.v1",
  "duration": 1.0,
  "loudnessTarget": -14,
  "cues": [
    { "t": 0.5, "file": "@whoosh-heavy", "gainDb": -8, "fadeOutMs": 120 },
    { "t": 0.733, "file": "@impact", "gainDb": -6, "duckDb": -4, "duration": 0.2, "duckAttackMs": 20, "duckReleaseMs": 90 },
    { "t": 0.78, "file": "@bell", "gainDb": -11, "pan": 0.2, "pitch": 2 }
  ]
}
```

| field | meaning |
|---|---|
| `t` | cue time in seconds on the output timeline (clamped by validator) |
| `file` | local audio file or `@key` from the bank (below) |
| `gainDb` | -60..+24 |
| `pan` | -1..1 |
| `trimStart`, `duration` | trim source (seconds); `duration` also sets the duck window |
| `fadeInMs`, `fadeOutMs` | 0..10000 ms fades (fade-out works without knowing the source length) |
| `pitch` | semitones -24..+24 (resampling-ratio pitch; duration changes with pitch) |
| `duckDb` | negative dB: attenuate the *base* track while `duration` (or 0.25 s) plays |
| `duckAttackMs`, `duckReleaseMs` | smooth ducking envelope (0.5..2000 / 0.5..5000 ms; defaults 20 / 90) |

**Bundled CC0 bank (15 sounds):** `@whoosh-heavy`, `@whoosh-fast`, `@whoosh-soft`, `@swish`, `@cymbal-rise`, `@glass`, `@bell`, `@glitch`, `@impact`, `@punch`, `@thud`, `@snap`, `@blade`, `@shutter`, `@drop`.
`sfx/manifest.json` stores category, duration (s), `syncAt` (fraction of the duration where the main transient/peak lands, measured from the waveform), `bpmRange` (best-fitting music tempo), energy (1-5), tags and description per key; `listSfxLibrary({includeSynth})` and `findSfxLibrary({category, bpm, maxDuration, tag, query, includeSynth})` in `pro-sfx.mjs` expose it. `sfx/CREDITS.md` keeps provenance.

**Procedural palette (16 recipes, no download):** `pro-sfx-synth.mjs` synthesizes original sounds from math:
`whoosh-air`, `whoosh-heavy`, `slash`, `sword-draw`, `metal-clash`, `impact-sub`, `punch`, `sub-drop`, `riser`,
`reverse-whoosh`, `braam`, `black-flash-boom`, `glitch`, `sparkle`, `bell`, `snap`. Each recipe carries category,
duration, `syncAt`, energy, tags and bpmRange. Use a generated sound directly in a cue sheet as
`file: "@synth:<recipe>"` (optionally `?duration=0.8&seed=3&key=44&peak=0.8`); it is generated and cached on demand.
`listSfxLibrary({includeSynth:true})` lists them as `@synth:...` keys.

```powershell
node .../pro-sfx-synth.mjs --list                       # metadata for all recipes
node .../pro-sfx-synth.mjs --recipe impact-sub --out hit.wav --duration 1.2 --key 50 --seed 2
node .../pro-sfx-synth.mjs --pack sfx-synth             # all WAVs + manifest.json with sync points
```
MCP: `openmotion_pro_synth_sfx({action:"list"|"generate"|"pack", recipe, out, outDir, duration, seed, key, peak})`.
The recipes follow measured motion-design targets: whoosh = band-swept noise with accelerating rise and faster fall,
impact = transient (>1 kHz noise) + body + pitch-dropping sub, riser = exponential tone/noise sweep that ends hard on
the cut, sub-drop = 38-46 Hz sine with 2nd/3rd harmonics for phone speakers, braam = detuned saw stack with a brass
filter blip. Tune `key` to the music's key for tonal/sub sounds.

- `openmotion-pro --sfx cues.json` keeps the original audio for analysis/RIFE, mixes SFX over it (or over silence), muxes the result and records `manifest.sfx`. The cue file's `loudnessTarget` is applied; the auto planner writes `-14` by default.
- Standalone: `node pro-sfx.mjs --cues cues.json [--base base.wav] --out mix.wav [--duration s] [--loudness -14] [--stem-dir dir]`.
- A loudness target runs `loudnorm=I=<target>:TP=-1.5:LRA=11` after the limiter; keep it optional (-31..-8 LUFS). No target = no loudnorm.
- **Ducking envelope:** each cue with `duckDb` chains a `volume='...':eval=frame` filter on the base: attack ramp -> hold until the cue window ends -> release ramp. Only the base is ducked; SFX keep their gain.
- **Stems:** `--sfx-stems` (Pro) or `--stem-dir dir` (CLI) writes `sfx-stems/sfx-only.wav` (cues only, no loudnorm) and `sfx-stems/base-ducked.wav` (base with the ducking envelope, no loudnorm) beside the loudness-normalised mix. `manifest.sfx.stems` records both paths.

## 3. Automatic AMV cue sheet + cut detection (`pro-amv.mjs` / `openmotion_pro_plan_amv_sfx`)

`buildAmvSfxCues({duration, cuts, audioTimeline, intensity, loudnessTarget})` is a deterministic heuristic:
- cut on a strong low onset or beat -> `@impact` + `@whoosh-heavy` 50 ms early;
- plain cut -> `@whoosh-fast` 60 ms early;
- strong low onsets off cuts -> `@impact` (spaced by intensity);
- `buildup`/`drop` section start -> `@cymbal-rise` 0.55 s before;
- strong high onsets -> `@bell` (at most one per ~1.2 s);
- every 4th beat (clips >= 1.2 s) -> subtle `@swish`.

Cuts can come from analysis or be auto-detected with FFmpeg scene detection:

```powershell
# auto-detect cuts from the clip (threshold 0.28 default), merge with explicit --cuts if given
node .../pro-amv.mjs cues --video clip.mp4 --audio-timeline audio-timeline.json `
  --intensity 0.7 --out sfx-cues.json
```

`--video` runs `detectAmvCuts({video, threshold})` (FFmpeg `select=gt(scene,threshold)`), merges the detected times with `--cuts`, and uses the video duration when no audio timeline exists. `plan` additionally writes `timeline.json` (base preset + accents after cuts), `sfx-cues.json` and, when detecting, `cuts.json`; `--scene-threshold`, `--base-preset`, `--accent-preset` and `--accent-window` tune it.

MCP: `openmotion_pro_plan_amv_sfx({duration, cuts:[...], video, sceneThreshold, audioTimeline, intensity, includeTimeline, basePreset, accentPreset, accentWindow, loudnessTarget, out})`. Passing `video` enables the same auto-detection (FFmpeg/ffprobe from `HYPERFRAMES_FFMPEG_PATH` / `HYPERFRAMES_FFPROBE_PATH`); the result includes `detectedCuts` and merged `cuts`. Intensity 0..1 scales gains and spacing; the planner is a starting point — review and tweak the returned JSON.

## 4. Visual AMV accents: flash and negative impact frames

- `suggestAmvAccents()` returns a continuous non-overlapping `--timeline`: base preset (`smoothFlow`) in <=0.9 s chunks plus an accent after each cut. `accentPreset` is `flashImpact` by default; `invertImpact` gives a single-frame negative flash that decays over ~2 frames (segment starts exactly on the cut, `invert ≈ 0.95` on the cut frame).
- `invertImpact` lives in `pro-presets.mjs` and is driven by the compositor's final blit (`invert` uniform, 0..1). Overrides `invertMul` / `invertAdd` tune it per preset. The RIFE keyframes, accent and SFX are independent: the negative frame is a look choice, not a speed change.
- QA intentionally skips frames whose active preset is `invertImpact` (the surrounding look is still graded); `qa-report.effectExempt` lists the skipped times.
- **Echo/trail pass:** `--trail 0..0.95` screen-blends the previous composed frame into the current one (ping-pong GPU targets in `ProCompositor`, `uTrail`/`uTrailAmount`). `--trail-shift "x,y"` offsets the echo in uv units (-0.2..0.2) for a directional smear; `--trail-gain 0..1` (default 0.65) scales the echo brightness to avoid washing out highlights. History resets on any time jump / re-render of the same frame, so preflight and seeking are deterministic. The history stores the normal-colour frame: an `invertImpact` frame displays inverted but does not leave a negative-coloured echo behind it.
- MCP render_clip accepts `trail`, `trailShift`, `trailGain`, `invert` comes automatically from the chosen preset in `timeline`.

## 5. Temporal cadence QA (`pro-qa.mjs`, `analyzeVideoCadence`)

Every Pro render (unless `--no-cadence` / `cadence:false`) decodes the final video at the target fps into 64x36 grey frames and audits adjacent-frame MAE in permille of full range:

- report: `qa-report-final.json -> cadence` (`schema:"openmotion.cadence-report.v1"`), summary in `manifest.qa.cadence`: `status` PASS/WARN, `frames`, `pairs`, `repeatedPairs`, `repeatShare`, `stutterPairs`, `medianMaePermille`, `meanMaePermille`, `p95MaePermille`, `maxMaePermille`, `jerkPermille`, `trimmedJerkPermille` (cut spikes excluded), `warnings` and `thresholds`.
- warnings: `CADENCE_REPEATED_FRAMES` (>=18% of adjacent pairs near-identical while the clip moves; e.g. every-third-frame duplicates) and `CADENCE_STUTTER` (alternating hold/jump pairs — duplicated+skipped frames). A static clip and intentional holds are not flagged; temporal warnings are advisory and do not change look-QA acceptance.
- console: `PRO CADENCE PASS|WARN: x/y repeated pairs (n%), jerk n‰ [codes]`.
- standalone: `node pro-qa.mjs --video result.mp4 [--fps 30] [--out qa-cadence.json]`.
- MCP: `openmotion_pro_inspect_run` returns `qaCadence` (and `sfx`) in addition to the look QA summary.

## 6. Recommended workflow

1. `openmotion_pro_analyze_media` (or `pro-audio.mjs`) -> audio timeline; or let the planner detect cuts from `video`.
2. `openmotion_pro_plan_amv_sfx` (optional `video`/`audioTimeline`) -> `sfx-cues.json` (+ optional accent timeline; try `accentPreset:"invertImpact"`).
   `palette:"synth"` switches to procedural sounds, `palette:"mixed"` keeps the sampled metal impact and synthesizes
   whooshes/punch/snap. Cue start times are computed from each sound's `syncAt`, so the transient/peak lands on the cut.
3. For slow-motion shots supply `speedKeyframes` in the velocity timeline and pick `--motion-blur` (try 0.2).
4. Add an echo pass only where it helps: `--trail 0.2 --trail-gain 0.65`, optional directional `--trail-shift`. Try stems (`--sfx-stems`) when you plan a remix.
5. `openmotion_pro_render_clip({video, audio, timeline, velocityTimeline, sfx, velocity:"auto", motionBlur:0.2, trail:0.2, sfxStems:true, ...})`.
6. Inspect `manifest.sfx` (cues, loudnessTarget, stems), `manifest.velocity.motionBlur`, `manifest.qa.cadence`, and the `PRO CADENCE` line. The cadence audit catches duplicated/hold frames without a manual MAE script.

## 7. Reference-inspired AMV SFX style (`amvSfx` look + `monoImpact` frames)

- `--style amvSfx` / preset `amvSfx`: teal-cyan cold LUT (`coldSteel`), deeper contrast, bloom + halation +
  anamorphic streak, stronger chroma, punch-in zoom and micro-shake. Reference analysis and mapping: `amv-style` help topic.
- `monoImpact` preset: black-and-white thresholded impact frame (luminance cut at 0.48, decays in ~2 frames);
  `invertImpact` is the negative flash. Both are "effect frames": QA skips them and records `effectExempt`.
- `suggestAmvAccents({accentPresets:["flashImpact","monoImpact"]})` cycles accents across cuts; `monoImpact`
  and `invertImpact` start exactly on the cut, `flashImpact` leads by 20 ms.
- Combined with A/B impact frames, speed keyframes, the 15-sound bank + 16 synth recipes, ducking and stems this
  reproduces the "anime SFX edit" recipe: fast cuts on hits, cold grade, white flash, B/W impact frame, sub hit.
