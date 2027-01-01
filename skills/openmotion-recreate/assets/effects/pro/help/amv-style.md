# AMV SFX-edit style — reference study and OpenMotion recipe

This topic records what the reference "Raya" edit by **BlaFe** actually contains, what the wider SFX-editing
practice says, and which OpenMotion Pro features reproduce the style.

## 1. Reference analyzed

- Coub: `https://coub.com/view/gk71fhmihj` — "Raya" by **BlaFe** (`https://coub.com/blafesfx/coubs`), 58k+ views,
  Anime community. Tags: `kimetsu no yaiba` (Demon Slayer), `sfx`, `blafe`, `zericxxn - raya (slowed)`.
  Public metadata via `https://coub.com/api/v2/coubs/gk71fhmihj`: created 2026-11-12, 9.8 s, 1920x1080,
  `original_sound: true`, 118 coubs on the channel. The channel links YouTube (`youtube.com/c/Blafe`) and
  Telegram (`t.me/B1afe`).
- Downloaded reference copy for analysis (the Coub API exposes the HD video and the MP3): 1920x1080, 25 fps,
  245 frames, 9.8 s; audio 44.1 kHz stereo (the uploaded audio is the slowed track, 68.6 s; the 9.8 s edit is
  synced to its first 9.8 s — the frame 2.60 s impact matches the audio drop at 2.62 s).
- Measured with FFmpeg `select=gt(scene,0.2)` and OpenCV on 96x54 grey frames; audio analysed with `pro-audio.mjs`:

| measurement | value |
|---|---|
| cut candidates (scene filter 0.2, MAE-based list) | **26 in 9.8 s**, mean shot ~0.38 s |
| median adjacent-frame MAE | ~75 permille of full range (very fast motion, almost every frame changes) |
| hold/duplicate pairs (MAE < 1.5 permille) | 11 of 244 (~4.5%), concentrated at 4.32-4.92 s, 8.12 s, 9.32 s ("on twos" section) |
| very dark frames (mean luma < 0.2) | 3.56-4.08 s, 6.88 s, 9.16-9.76 s, 1.24 s (dark shots / cuts) |
| very bright frames (mean luma > 0.7) | 7.32-7.36 s (white flash) |
| B/W impact frame | **frame 65 = 2.60 s** — hard thresholded black-and-white frame right on the drop |
| audio grid | BPM 97.5, beats 0.17/0.79/1.41/2.02/2.64/3.25/...; strong onset clusters at 2.62, 3.85, 4.47, **5.10**, 6.30, 7.50, 8.60, 9.37 |
| cut-to-hit alignment | cuts land 0.05-0.15 s before the strongest onset peaks (3.76→3.85, 5.04/5.08→5.10, 6.24/6.28→6.30, 8.52→8.60, 9.36→9.37) |

**Visual read.** Cold cyan/teal grade over the blue FX and shadows, warm ember/orange skin and fire against it;
deep contrast + vignette; strong bloom/halation on water/fire FX; chromatic aberration and lens softness at the
peaks; fast punch-in cuts between shots; a bright white flash at 7.32-7.36 s; the black-white threshold frame at
2.60 s; a short on-twos hold section near 4.3-4.9 s. Full HD, no letterbox bars.

**Sound read.** The music is the existing slowed track (it is what the tag names). On top, the edit carries
sub-heavy booms/impacts on the biggest hits (2.62, 5.10, 8.60), rising air/suck into accents, shimmer and short
snaps for off-beats, and the music visibly ducks under the biggest SFX. This is the classic "AMV SFX edit"
structure. The exact sample pack the author used is not published on the page; the author's own tags are `sfx`
and `blafe`, and the channel is an SFX-edit channel. The reference is used here as a style target only — do not
copy its copyrighted footage or audio into deliverables.

## 2. What the practice says (research digest)

- **One gesture per sound, a few layers that peak together.** Hits = transient (noise burst > 1-2 kHz, 2-10 ms) +
  body (sine/triangle falling 100-180 → 45-70 Hz) + sub (30-60 Hz, 200-400 ms pitch drop) + tail (dark reverb on
  the body, never the sub). Whoosh = band-swept noise (pink is smoother than white) plus optional low weight,
  tonal layer and a landing; 0.25-0.5 s for fast cuts, ~0.8 s general, 1.2 s heavy. Riser = noise filter opening
  + tonal rise + accelerating modulation; exponential curves, ends on the cut. Sub drop = sine 64→38 Hz with 2nd/3rd
  harmonics for phone speakers. Braam = detuned saw stack, opening low-pass, sub under it.
- **Placement by sync point.** The perceived transient/peak lands on the cut (whoosh peak within ±150 ms); a white
  flash or black-white impact frame is a single-frame event on the hit; the riser ends 0-20 ms before it. Sound
  that leads the frame reads better than sound that lags by 2+ frames.
- **Mix discipline.** Music leads; accents are rare on the biggest moments; one element owns the sub; default
  master −14 LUFS, true peak ≤ −1 dBTP; `loudnorm` is optional. Duck the bed under big SFX (we use a smooth
  attack/hold/release envelope on the base only).
- **Variation and family.** Repeats draw from several variants/seeds, timbre stays in one family, pitch/level jitter.
- **Ready reference libraries.** Wyzowl SFX Kit (320 synthesized CC0 sounds, 48 kHz/24-bit, with per-sound
  `sync.at`, `use_for`, `fits_seconds`), pixel2motion CC0 bank and Kenney Impact Sounds (already bundled in our
  sampled bank), `sat0oshi/free-sound-effects` (500 CC0), `editin-labs/free-sound-effects-for-video` (57 CC0).
  The `amv-mashup` open skill shows the same AMV grammar we expose: beat/drop analysis, SFX synthesis
  (`sub_boom`, `sword_draw`, `metal_clash`, `black_flash_boom`…), `fx` vocabulary (`flash_white`,
  `bw_impact`, `punch_zoom`, `shake`) and automatic BGM ducking on SFX triggers.

## 3. How OpenMotion Pro maps the style

| reference element | OpenMotion feature |
|---|---|
| cyan/teal cold grade + warm skin, contrast, glow, chroma, vignette | preset **`amvSfx`**; selectable as `--style amvSfx` (coldSteel LUT, bloom+halation+streak, chroma, punch-in zoom, micro-shake) |
| black-and-white threshold impact frame at 2.60 s | preset **`monoImpact`** — compositor blit thresholds luminance at 0.48 (`uMonoImpact`, `uMonoThreshold`), decays in ~2 frames; QA skips these effect frames and lists them in `effectExempt` |
| negative flash | preset **`invertImpact`** (exists since Stage 36) |
| white flash 7.32-7.36 s | preset **`flashImpact`** (exposure+halation spike) |
| fast cuts on musical hits | `pro-montage` / `pro-amv` cut lists; `suggestAmvAccents({cuts, accentPresets:["flashImpact","monoImpact"]})`; `detectAmvCuts` via FFmpeg scene detection; per-cut SFX from `buildAmvSfxCues` |
| sub booms, impacts, sword/air FX | synth recipes **`impact-sub`, `punch`, `sub-drop`, `braam`, `black-flash-boom`, `slash`, `sword-draw`, `metal-clash`**; sampled bank `@impact`, `@punch`, `@thud`, `@blade`… |
| rising whooshes / suck | synth **`whoosh-air`/`whoosh-heavy`/`reverse-whoosh`/`riser`** + sampled `@whoosh-*`, `@cymbal-rise` |
| synced by peak, not file start | metadata **`syncAt`** in the bank manifest and synth recipes; `cueStartForSync()` places every cue by its sync point |
| BGM ducks under SFX | per-cue `duckDb` with `duckAttackMs`/`duckReleaseMs` smooth envelope; only the base is ducked |
| remix / re-balance | `--sfx-stems` writes `sfx-stems/sfx-only.wav` + `sfx-stems/base-ducked.wav` (un-normalised) |
| short hold / on-twos section | intentional source cadence; the cadence QA reports repeats as advisory WARN only (do not treat it as a defect). For smooth slow-mo use `speedKeyframes` + RIFE + `--motion-blur` |
| fast hand-held feel | `zoom` punch presets (`whipZoomIn`/`whipZoomOut`), `hardImpact` shake, `amvSfx` micro-shake; optional `trail`/`trailShift`/`trailGain` echo |

### Commands used for the verification render

```powershell
# 1) timeline: amvSfx base + monoImpact on the 0.4 s cut + flashImpact on 0.8 s
node .../pro-amv.mjs plan --audio-timeline audio-timeline.json --cuts "0.4,0.8" --intensity 1 `
  --palette mixed --base-preset amvSfx --accent-presets "monoImpact,flashImpact" --out-dir plan
# 2) render: RIFE keyframes + synth/sample SFX + stems + subtle trail
node .../openmotion-pro.mjs --video clip.mp4 --audio track.wav `
  --timeline plan/timeline.json --velocity-timeline keyframes.json --sfx plan/sfx-cues.json `
  --trail 0.12 --trail-gain 0.6 --sfx-stems --velocity auto --matting none --duration 1.1 `
  --fps 30 --width 1280 --out amv-sfxstyle.mp4 --work-dir work-amv-sfxstyle
```

MCP equivalents: `openmotion_pro_plan_amv_sfx({video?, audioTimeline, cuts, palette, accentPresets, basePreset, intensity, includeTimeline})`,
`openmotion_pro_synth_sfx({action, recipe, out, outDir, duration, seed, key})`,
`openmotion_pro_render_clip({video, audio, timeline, velocityTimeline, sfx, trail, trailGain, sfxStems, ...})`.

Verification render (`twistor-amv-sfxstyle.mp4`, 33 frames / 1.1 s, keyframes 1.6x→0.35x→1.6x, trail 0.12, mixed palette):
QA **7/7 PASS** (amvSfx + flashImpact buckets; one monoImpact frame exempted at 0.481), cadence **PASS** 0/32
repeated pairs, median MAE 9.954, trimmedJerk 5.343 permille (raw jerk 22.379 is the impact-frame spike), 4 cues
(`@synth:whoosh-heavy`, `@impact`, `@bell`, `@whoosh-fast`), loudnessTarget -14, stems written.

## 4. Sources

- Reference: https://coub.com/view/gk71fhmihj · https://coub.com/api/v2/coubs/gk71fhmihj · https://coub.com/blafesfx/coubs · https://t.me/B1afe · https://www.youtube.com/c/Blafe
- Wyzowl SFX Kit (CC0, synthesized, sync metadata): https://github.com/wyzowl/sfx-kit
- pixel2motion CC0 sounds: [sound files](https://github.com/nolangz/pixel2motion/tree/main/assets/sounds/sfx) · [credits](https://github.com/nolangz/pixel2motion/blob/main/assets/sounds/CREDITS.md)
- Kenney Impact Sounds (CC0): https://kenney.nl/assets/impact-sounds
- sat0oshi/free-sound-effects (CC0): https://github.com/sat0oshi/free-sound-effects
- editin-labs/free-sound-effects-for-video (CC0): https://github.com/editin-labs/free-sound-effects-for-video
- AMV mashup workflow skill (beat plan, SFX synth list, bw_impact/flash_white/punch_zoom, ducking): https://github.com/LitgameMT/amv-mashup/blob/main/SKILL.md
- Motion-design SFX synthesis recipes (layers, whoosh/riser/impact/sub-drop/braam numbers, mix targets, references): https://github.com/Leonxlnx/earshot/blob/main/docs/motion-sfx-techniques.md
- Designed SFX anatomy (sync points, band ownership, category targets): https://github.com/AgentsORG/design-engineering/blob/main/skills/design-engineering/references/sound/designed-sfx-anatomy.md
- Minimal motion-graphics SFX synth script (whoosh/impact/riser/sparkle/tick): https://github.com/ericmjl/skills/blob/main/skills/motion-graphics-video/scripts/sfx_synth.py
