# Color systems, film emulation and optical-flow motion blur

Plugin-class finishing features for OpenMotion Pro: a Colorista-style grading chain, film-print looks and an
RSMB-style optical-flow motion blur built on the RIFE pool. Everything is local and deterministic.

## 1. What was studied

- **RE:Vision Effects** — Twixtor (per-pixel motion-estimated retiming, already implemented), **ReelSmart Motion
  Blur (RSMB)** (adds natural motion blur by tracking per-pixel motion), plus DE:Noise / DE:Flicker / DE:Flare /
  FieldsKit in Effections. Twixtor/RSMB are the reference for the time-domain effects here.
- **Red Giant / Maxon Magic Bullet Suite** — **Colorista** (three-way color correction: lift/gamma/gain, temperature/
  tint, RGB curves), **Looks** (film looks / emulation), Mojo, Film, Renoiser.
- **Boris FX Sapphire / Continuum** — 270+/350+ effects incl. glow, film effect/damage, glitch, rays, lens flares.
- **Film emulation**: ARRI Film Lab (grain, colour, halation, gate weave), Weave (halation, bloom, dust, sparkle,
  flicker, gate weave, vignette), CineDream (ACES 2.0 pipeline: exposure, skin tone, contrast, film colour, grain),
  Deep Glow (HDR glow), Optical Flares, TV Distortion Bundle, Datamosh / Pixel Sorter.
- **Grading concepts used here**: white balance, lift/gamma/gain, tonal zones (shadows/highlights), vibrance,
  hue rotation, split toning, parametric print LUTs, grain, halation, gate weave and exposure flicker.

## 2. Colorista-style grading in `ProCompositor`

Chain order inside the final composite: tone-map -> contrast -> saturation -> black lift -> **white balance ->
lift/gamma/gain -> highlights/shadows -> vibrance -> hue -> split tone** -> LUT -> vignette -> grain -> exposure ->
display gamma. The whole chain is gated by `uGradeActive`, so presets that set no colour grade render bit-identically
to the previous shader.

| field (preset evaluate return / timeline override) | range | effect |
|---|---|---|
| `temperature` | -1..1 | warm (+) / cool (-) white balance (R up, B down) |
| `tint` | -1..1 | magenta (+) / green (-) balance (G down, R/B up) |
| `lift` | [r,g,b], -..+ | coloured lift weighted to the shadows (0 default) |
| `gamma` | [r,g,b] > 0.1 | per-channel gamma (1 default; <1 lifts midtones, >1 deepens) |
| `gain` | [r,g,b] | per-channel gain (1 default) |
| `highlights` | -1..1 | brighten/darken pixels above ~55% luma |
| `shadows` | -1..1 | brighten/darken pixels below ~45% luma |
| `vibrance` | -1..1 | saturation boost that targets muted pixels, neutral greys stay neutral |
| `hue` | -180..180 deg | HSV hue rotation |
| `splitShadow` / `splitHighlight` | [r,g,b] offsets | colour tint in shadows / highlights |
| `colorLutPreset` | name | `none`, `tealOrange`, `bleachBypass`, `goldenHour`, `coldSteel`, `vibrantAnime`, **`filmWarm`**, **`filmCool`**, **`filmVivid`** |

Every field can be tuned per preset in a timeline file:
`"overrides": { "filmPrint": { "temperature": 0.3, "lift": [0.01, 0.002, -0.004], "colorLutPreset": "filmCool" } }`.
The same object is what the self-healer edits (`bloomIntensityMul`, `exposureMul`, ...).

`filmWarm` = warm mid/highlights with a subtle teal cast only in deep shadows; `filmCool` = cyan-green film print;
`filmVivid` = saturated print with warm mids. These are compact parametric print emulations (no 3D LUT files).

## 3. Film looks (presets + styles)

| preset / style | character |
|---|---|
| `filmPrint` (`--style filmPrint`) | warm print emulation: filmWarm LUT, lift/gamma/gain, halation, grain, ~0.6% exposure flicker and sub-pixel gate weave |
| `filmCool` (`--style filmCool`) | cooler cyan-green print: filmCool LUT, soft grain/halation, gentle weave |
| `noirFilm` (`--style noir`) | high-contrast monochrome with warm silver tone, red halation, heavy grain, vignette and weave |
| `pastelDream` (`--style pastelDream`) | lifted low-contrast pastel: soft bloom, reduced saturation, gentle split tone, fine grain |

Gate weave and flicker are deterministic functions of `time` applied as tiny `shakeX/shakeY` and an exposure
multiplier, so they survive preflight/heal and need no shader state. `pastelDream` is intentionally low-contrast and
is listed in `flatContrastExemptPresets` (like the blur presets in `sharpnessExemptPresets`) so QA grades the look
itself rather than flagging the style.

## 4. RSMB-style optical-flow motion blur

`rife-velocity.mjs` can integrate the interpolated pool across an open shutter:

```
--flow-blur 0..1     open-shutter fraction of the output frame (0.5 = 180° shutter)
--flow-taps 2..9     number of RIFE pool samples averaged (default 3)
```

- `flowShutterSamples({sourceFrame, speed, flowBlur, taps})` returns evenly spaced source-frame positions across
  the window `±0.5 * flowBlur * speed`; `speed` is source frames per output frame, so fast/real-time sections get a
  wider smear and true slow-motion holds almost none — the same physical behaviour as a real shutter.
- `writePoolAverage()` samples each fractional position with `writePoolSample()` (sub-frame alpha blending) and
  averages them with sequential alpha compositing (adding tap k with alpha 1/k keeps the running mean).
- Cuts (`large-motion-bypass`) stay crisp; the effect requires `--velocity auto` (RIFE retime) and is optional.
- Recorded in `rife-plan.json`/`manifest.json` as `flowBlur`, `flowTaps`, `flowBlurredFrames`; part of the RIFE cache
  signature. MCP `render_clip` accepts `flowBlur` and `flowTaps`.
- Cost: each tap decodes/blends another pool frame, so 5 taps × N frames takes noticeably longer than 3; the
  default 3 is a good balance. In the verification render (111 frames, stretch + 3 taps) RIFE+flow took ~175 s vs
  ~42 s without flow blur; cadence jerk fell from 1.45‰ to 1.11‰ and median MAE from 8.10 to 6.55‰.

## 5. Commands

```powershell
# a film look + RSMB-style motion blur on top of a true Twixtor stretch
node .../openmotion-pro.mjs --video clip.mp4 --timeline look-timeline.json `
  --velocity-timeline stretch-velocity.json --velocity auto `
  --flow-blur 0.5 --flow-taps 3 --matting none --width 1280 --fps 30 --out film-look.mp4 --work-dir work-film

# any style as a uniform look
node .../openmotion-pro.mjs --video clip.mp4 --style filmPrint --out look.mp4
```

`look-timeline.json` is an `openmotion.audio-timeline.v1` whose `timeline` entries use one of the presets above and
may include `"overrides": { "filmPrint": { "temperature": 0.3 } }`.

MCP: `openmotion_pro_render_clip({video, out, style:"filmPrint", velocityTimeline, velocity:"auto", flowBlur:0.5, flowTaps:3})`.

## 6. Limits

- The LUTs are parametric formulas, not imported .cube 3D LUTs; custom cube LUT loading is not implemented yet.
- Film dust/sparkle/light-leak textures are not generated; halation, grain, flicker, gate weave and bloom are.
- Flow blur is built from RIFE pool samples (not a dedicated per-pixel vector field like RSMB); it is driver-free,
  works with stretch ramps, and bypasses cuts, but on extreme occlusion it inherits RIFE's limits.
- Flow blur does not add blur at a frozen speed (physically consistent); for fake blur on holds use `--motion-blur`.

## 7. Sources

- RE:Vision Effects Twixtor: https://revisionfx.com/products/twixtor/ · RSMB: https://revisionfx.com/products/rsmb/
- Magic Bullet Suite: https://www.redgiant.com/products/magic-bullet-suite/
- Boris FX Sapphire: https://borisfx.com/products/sapphire/ · Continuum: https://borisfx.com/products/continuum/
- Deep Glow: https://aescripts.com/deep-glow/ · Optical Flares: https://www.videocopilot.net/products/opticalflares/
- ARRI Film Lab: https://www.arri.com/en/company/press/press-releases/2025/new-arri-film-lab-plugin-gives-digital-images-the-life-and-soul-of-analog-film
- Weave film emulation: https://aescripts.com/weave-film-emulation-for-after-effects/ · CineDream: https://cinedream.io/
- Awesome After Effects plugin index: https://github.com/ukimsanov/awesome-ae
