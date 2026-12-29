# AMV rhythms + SFX sound design

Everything below is local, deterministic and works offline. AMV = beat-cut rhythm, keyframed slow-motion and layered SFX; no external service is required.

## 1. Twixtor-style retiming (`rife-velocity.mjs`, `openmotion-pro`)

- `smoothCadence` is on by default: duplicate-frame gaps are interpolated continuously instead of holding. Use `--no-smooth-cadence` for intentional animation holds.
- Authored speed ramps: add `speedKeyframes:[{t,speed},...]` to the `--velocity-timeline` JSON. PCHIP interpolation (C1, monotone, no overshoot), speed `0` = freeze, max `8`.
  ```json
  {"duration":1.1,"speedKeyframes":[{"t":0,"speed":1.6},{"t":0.25,"speed":1.6},{"t":0.4,"speed":0.35},{"t":0.8,"speed":0.35},{"t":0.95,"speed":1.6},{"t":1.1,"speed":1.6}]}
  ```
  Speeds are normalised by default so the clip consumes exactly its own source range (`normalizeSpeed:false` keeps literal speeds). The plan records `curveMode:"keyframes"`, `speedScale`, keyframes and windows.
- `hardImpact` peaks still drive automatic 2.2x whip -> 0.3x slow-mo ramps when no keyframes are given.
- Slow-mo (speed < 0.9) relaxes the large-motion bypass 1.8x (.042 -> .0756) so fast action keeps interpolating; real cuts still bypass.
- New: `--motion-blur 0..0.8` blends each retimed frame toward the previous output frame (camera-shutter smear). It is recorded in the RIFE plan/manifest. Use 0.15-0.3 for dreamy AMV slow-mo; 0 keeps crisp frames.
- Fractional RIFE pool frames are alpha-blended (`writePoolSample`), not copied. Scenes must select frames with `Math.round(t*FPS)` — HyperFrames passes ms-rounded times and `floor` repeats every third frame at 30 fps.
- Cache: changing keyframes, `motionBlur`, `maxFlowMae` or `smoothCadence` changes the RIFE signature and rebuilds `retime/`.

## 2. SFX cue layer (`pro-sfx.mjs`, `openmotion-pro --sfx`)

Cue JSON (paths relative to the cue file, or `@key` from the bundled bank):

```json
{
  "schema": "openmotion.sfx-cues.v1",
  "duration": 1.0,
  "loudnessTarget": -14,
  "cues": [
    { "t": 0.5, "file": "@whoosh-heavy", "gainDb": -8, "fadeOutMs": 120 },
    { "t": 0.733, "file": "@impact", "gainDb": -6, "duckDb": -4, "duration": 0.2 },
    { "t": 0.78, "file": "@bell", "gainDb": -11, "pan": 0.2, "pitch": 2 }
  ]
}
```

| field | meaning |
|---|---|
| `t` | cue time in seconds on the output timeline (clamped by validator) |
| `file` | local audio file or `@whoosh-heavy`, `@whoosh-fast`, `@swish`, `@cymbal-rise`, `@glass`, `@bell`, `@glitch`, `@impact` (bundled CC0 bank, see `sfx/CREDITS.md`) |
| `gainDb` | -60..+24 |
| `pan` | -1..1 |
| `trimStart`, `duration` | trim source (seconds); `duration` also sets the duck window |
| `fadeInMs`, `fadeOutMs` | 0..10000 ms fades (fade-out works without knowing the source length) |
| `pitch` | semitones -24..+24 (resampling-ratio pitch; duration changes with pitch) |
| `duckDb` | negative dB: attenuate the *base* track while `duration` (or 0.25 s) plays |

- `openmotion-pro --sfx cues.json` keeps the original audio for analysis/RIFE, mixes SFX over it (or over silence), muxes the result and records `manifest.sfx`.
- Standalone: `node pro-sfx.mjs --cues cues.json [--base base.wav] --out mix.wav [--duration s] [--loudness -14]`.
- A loudness target runs `loudnorm=I=<target>:TP=-1.5:LRA=11` after the limiter; keep it optional (-31..-8 LUFS).
- The cue file's `loudnessTarget` is used automatically when `--loudness` is omitted.

## 3. Automatic AMV cue sheet (`pro-amv.mjs` / `openmotion_pro_plan_amv_sfx`)

`buildAmvSfxCues({duration, cuts, audioTimeline, intensity})` is a deterministic heuristic:
- cut on a strong low onset or beat -> `@impact` + `@whoosh-heavy` 50 ms early;
- plain cut -> `@whoosh-fast` 60 ms early;
- strong low onsets off cuts -> `@impact` (spaced by intensity);
- `buildup`/`drop` section start -> `@cymbal-rise` 0.55 s before;
- strong high onsets -> `@bell` (at most one per ~1.2 s);
- every 4th beat (clips >= 1.2 s) -> subtle `@swish`.

```powershell
node skills/openmotion-recreate/assets/effects/pro/pro-amv.mjs cues `
  --audio-timeline audio-timeline.json --cuts "0.533,0.733" --duration 1 --intensity 0.7 `
  --out sfx-cues.json
```

`plan` writes both `timeline.json` (base preset + `flashImpact` accents after cuts, non-overlapping) and `sfx-cues.json`:

```powershell
node .../pro-amv.mjs plan --audio-timeline audio-timeline.json --cuts "0.6,1.5" --out-dir amv-plan
```

MCP: `openmotion_pro_plan_amv_sfx({duration, cuts:[...], audioTimeline, intensity, includeTimeline, out})`.
Intensity 0..1 scales gains and spacing; the planner is a starting point — review and tweak the returned JSON.

## 4. Recommended workflow

1. `openmotion_pro_analyze_media` (or `pro-audio.mjs`) -> audio timeline; take cuts from scene analysis or the edit.
2. `openmotion_pro_plan_amv_sfx` -> `sfx-cues.json` (+ optional accent timeline).
3. For slow-motion shots supply `speedKeyframes` in the velocity timeline and pick `--motion-blur` (try 0.2).
4. `openmotion_pro_render_clip({video, audio, timeline, velocityTimeline, sfx:<object|path>, velocity:"auto", motionBlur:0.2, ...})`.
5. Inspect `manifest.sfx`, `manifest.velocity.motionBlur`, and check cadence by comparing consecutive-frame MAE before/after (the built-in QA checks look, contrast and bloom, not temporal judder).
