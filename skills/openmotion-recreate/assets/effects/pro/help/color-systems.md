# Color systems, film emulation and optical-flow motion blur

Plugin-class finishing features for OpenMotion Pro: a Colorista-style grading chain, a Lightroom/Adobe-style
Develop stack, film-print looks and an RSMB-style optical-flow motion blur built on the RIFE pool. Everything
is local and deterministic.

## 1. What was studied

- **RE:Vision Effects** — Twixtor (per-pixel motion-estimated retiming, already implemented), **ReelSmart Motion
  Blur (RSMB)** (adds natural motion blur by tracking per-pixel motion), plus DE:Noise / DE:Flicker / DE:Flare /
  FieldsKit in Effections. Twixtor/RSMB are the reference for the time-domain effects here.
- **Red Giant / Maxon Magic Bullet Suite** — **Colorista** (three-way color correction: lift/gamma/gain, temperature/
  tint, RGB curves), **Looks** (film looks / emulation), Mojo, Film, Renoiser.
- **Adobe Lightroom / Camera Raw Develop workflow** — Basic panel (Exposure, Contrast, Highlights, Shadows,
  Whites, Blacks, Temperature, Tint, Vibrance, Saturation, Texture, Clarity, Dehaze), Tone Curve (parametric
  regions plus RGB point curves), Color Mixer (HSL for eight colour ranges) and Color Grading (Shadows, Midtones,
  Highlights wheels with Blending and Balance). The controls below follow that mental model and naming.
- **Boris FX Sapphire / Continuum** — 270+/350+ effects incl. glow, film effect/damage, glitch, rays, lens flares.
- **Film emulation**: ARRI Film Lab (grain, colour, halation, gate weave), Weave (halation, bloom, dust, sparkle,
  flicker, gate weave, vignette), CineDream (ACES 2.0 pipeline: exposure, skin tone, contrast, film colour, grain),
  Deep Glow (HDR glow), Optical Flares, TV Distortion Bundle, Datamosh / Pixel Sorter.

| Source | What it contributed |
|---|---|
| [Adobe: work with image tone and color](https://helpx.adobe.com/lightroom-classic/desktop/process-and-develop-photos/image-tone-color.html) | Basic-panel order (Exposure, Contrast, Highlights, Shadows, Whites, Blacks, Texture, Clarity, Dehaze), Tone Curve, HSL/Color, Color Grading, Blending/Balance descriptions |
| [Adobe: Color Mixer](https://helpx.adobe.com/lightroom-classic/desktop/process-and-develop-photos/color-mixer.html) | Eight hue bands (Red, Orange, Yellow, Green, Aqua, Blue, Purple, Magenta) with Hue/Saturation/Luminance |
| [Adobe: tone control adjustment](https://helpx.adobe.com/lightroom-classic/desktop/help/tone-control-adjustment.html) | Recommended top-down Basic-panel workflow; point vs parametric curve idea |
| [Adobe: Lightroom Classic October 2020 feature summary](https://helpx.adobe.com/lightroom-classic/desktop/help/whats-new/2021.html) | Three-way Color Grading wheels; positive Balance emphasizes highlights, negative emphasizes shadows |

The implementation is original and local: no third-party LUT, preset or media files are imported. The Adobe and
Lightroom names above are references for the control model, not claims of pixel-identical algorithms.

## 2. Colorista-class grading in `ProCompositor`

Chain order inside the final composite: tone-map -> contrast -> saturation -> black lift -> **white balance ->
lift/gamma/gain -> highlights/shadows -> whites/blacks -> vibrance -> hue -> split tone** -> LUT -> vignette ->
grain -> exposure -> display gamma. The chain is gated by `uGradeActive`, so presets that set no colour grade
render bit-identically to the pre-Colorista shader.

| Field (preset evaluate return / timeline override) | Range | Effect |
|---|---|---|
| `temperature` | -1..1 | warm (+) / cool (-) white balance (R up, B down) |
| `tint` | -1..1 | magenta (+) / green (-) balance (G down, R/B up) |
| `lift` | [r,g,b], -..+ | coloured lift weighted to the shadows (0 default) |
| `gamma` | [r,g,b] > 0.1 | per-channel gamma (1 default; <1 lifts midtones, >1 deepens) |
| `gain` | [r,g,b] | per-channel gain (1 default) |
| `highlights` | -1..1 | brighten/darken pixels above ~55% luma (linear-domain mask, legacy Colorista semantics) |
| `shadows` | -1..1 | brighten/darken pixels below ~45% luma |
| `vibrance` | -1..1 | saturation boost that targets muted pixels; neutral greys stay neutral |
| `hue` | -180..180 deg | global HSV hue rotation |
| `splitShadow` / `splitHighlight` | [r,g,b] offsets | legacy colour tint in shadows / highlights |
| `colorLutPreset` | name | `none`, `tealOrange`, `bleachBypass`, `goldenHour`, `coldSteel`, `vibrantAnime`, `filmWarm`, `filmCool`, `filmVivid` |

`filmWarm` = warm mid/highlights with a subtle teal cast only in deep shadows; `filmCool` = cyan-green film print;
`filmVivid` = saturated print with warm mids. These are compact parametric print emulations (no 3D LUT files).

## 3. Lightroom/Adobe-style Develop stack (Stage 40)

New controls are applied in a separate display-referred pass after the Colorista chain and before the LUT:
`dehaze -> parametric Tone Curve -> point/RGB Tone Curve -> HSL Color Mixer -> 3-way Color Grading`. This block
is gated by `uDisplayGradeActive`; it only runs when at least one Stage 40 display control is non-default. A
256x4 tone-curve LUT is uploaded only while a point curve is active. Existing presets render bit-identically.

### 3.1 Basic tonal and presence controls

| Field | Range | Lightroom equivalent | Notes |
|---|---|---|---|
| `exposureEv` | -5..5 stops | Exposure | Applied before the S-curve as `2^EV`; one stop doubles linear light |
| `whites` | -1..1 | Whites | Zone-weighted high-end change; does not move middle grey |
| `blacks` | -1..1 | Blacks | Lifts/deepens deep tones only; negative is useful for true blacks |
| `dehaze` | -1..1 | Dehaze | Positive subtracts a small display-space veil and restores saturation; negative adds atmospheric haze. Approximate, not scene-depth estimation |
| `texture` | -1..1 | Texture | Fine, luminance-only local contrast at a ~3x smaller radius than `clarity` (which remains available) |
| `clarity` (existing) | -1..1 | Clarity | Wider-radius local contrast; unchanged from Stage 17 |
| `contrast`, `saturation` (existing) | 0..1, 0.. | Contrast, Saturation | Existing compositor controls; `contrast` is a mid-pivot S-curve, not Adobe's exact contrast operator |

Whites/blacks and texture are finite clamps in JS. `exposureEv` is a separate early multiply, so it is available
even when no other Colorista control is set.

### 3.2 Tone Curve

- **Parametric regions:** `toneCurveRegions: [shadows, darks, lights, highlights]`, each -1..1. Gaussian weights
  centred at display luma 0.12 / 0.36 / 0.68 / 0.90 lift or lower the corresponding region; the effect is applied
  equally to RGB. This mirrors Lightroom's four parametric curve regions (a smooth approximation, not Adobe's
  internal spline).
- **Point curves:** `toneCurve` (master RGB), `toneCurveR`, `toneCurveG`, `toneCurveB`. Each is an array of
  `[input, output]` (or `{x,y}`) pairs in 0..1, 2..64 points, x strictly increasing. Missing endpoints are added
  as `(0,0)` and `(1,1)`. PCHIP (shape-preserving cubic Hermite) interpolation builds a 256-sample LUT. Master
  is applied first, then the per-channel curves. Like Lightroom's RGB point curve, this can make split-toning and
  film S-curves without a 3D LUT file.

```json
"toneCurve": [[0,0],[0.25,0.16],[0.5,0.5],[0.75,0.86],[1,1]],
"toneCurveR": [[0,0],[1,0.94]],
"toneCurveRegions": [0.05, -0.02, 0.02, 0.06]
```

### 3.3 HSL Color Mixer (8 bands)

`hslHue`, `hslSaturation`, `hslLuminance` are arrays of eight numbers in **-1..1** (divide Lightroom's
-100..100 slider values by 100). Band order:

| index | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|---|
| band | Red | Orange | Yellow | Green | Aqua | Blue | Purple | Magenta |
| hue centre | 0° | 30° | 60° | 120° | 180° | 240° | 270° | 300° |

Each pixel's hue gets normalized triangular weights over the eight centres (45° half-band). The adjustments are
weighted by colourfulness so pure black, white and neutral grey are not tinted. Hue ±1 rotates by up to 30°,
Saturation ±1 scales 0..2x, Luminance ±1 scales 0.45..1.55x. This is the direct counterpart of Lightroom's
Color Mixer and uses the same eight colour names.

```json
"hslHue":        [0, 0.04, 0, 0, 0, 0, 0, 0],
"hslSaturation": [0.10, 0.05, -0.08, -0.05, 0.06, 0.04, 0, 0],
"hslLuminance":  [0, 0.08, 0, 0, 0, -0.04, 0, 0]
```

### 3.4 Three-way Color Grading

Each wheel is `[hue 0..360, saturation 0..1, luminance -1..1]`:

| Field | Lightroom equivalent | Effect |
|---|---|---|
| `colorGradeShadow` | Shadows wheel | Tints/lifts dark tones (hue + saturation) and brightens/darkens their value |
| `colorGradeMidtone` | Midtones wheel | Tints/lifts middle tones; highest weight around the pivot |
| `colorGradeHighlight` | Highlights wheel | Tints/lifts bright tones |
| `colorGradeBlending` | Blending | 0..1 (default 0.5): wider overlap between the zones when higher |
| `colorGradeBalance` | Balance | -1..1 (default 0): negative favours shadows, positive favours highlights |

The wheel tint is luminance-neutralized before being added, so it changes colour without simply washing out the
image; the separate luminance component scales the tonal value. `colorGradeBlending` and `colorGradeBalance`
only matter when a wheel has saturation or luminance set. Defaults reproduce the neutral state.

```json
"colorGradeShadow":    [220, 0.22, 0.0],
"colorGradeMidtone":   [35, 0.05, 0.0],
"colorGradeHighlight": [38, 0.18, 0.02],
"colorGradeBlending": 0.55,
"colorGradeBalance": 0.15
```

The older `splitShadow`/`splitHighlight` RGB offsets remain fully supported for backward compatibility. The new
three-way wheels are the recommended tool for colour grading; do not set both unless you intend to stack them.

### 3.5 Full timeline example

`overrides` is keyed by preset name; values are absolute for that field (not deltas). The same object is what
the self-healer edits (`bloomIntensityMul`, `exposureMul`, ...).

```json
{
  "schema": "openmotion.audio-timeline.v1",
  "duration": 15,
  "timeline": [{ "preset": "neutral", "start": 0, "end": 30, "peak": 0.5, "intensity": 0.55, "triggerBand": "low" }],
  "overrides": {
    "neutral": {
      "exposureEv": 0.1, "temperature": 0.08, "tint": 0.02,
      "highlights": -0.15, "shadows": 0.10, "whites": 0.08, "blacks": -0.02,
      "dehaze": 0.12, "texture": 0.12, "clarity": 0.10, "vibrance": 0.18,
      "hslSaturation": [0.12, 0.05, -0.05, -0.03, 0.04, 0.05, 0, 0],
      "hslLuminance":  [0, 0.06, 0, 0, 0, 0, 0, 0],
      "colorGradeShadow":    [215, 0.18, 0.0],
      "colorGradeHighlight": [38, 0.16, 0.02],
      "colorGradeBlending": 0.55, "colorGradeBalance": 0.15,
      "toneCurve": [[0,0],[0.25,0.22],[0.5,0.52],[0.75,0.80],[1,1]],
      "toneCurveRegions": [0.06, 0, 0, 0.08]
    }
  }
}
```

The unchanged Colorista fields (`lift/gamma/gain`, `splitShadow/splitHighlight`, `hue`, `colorLutPreset`) can be
mixed into the same object. Valid absolute fields are copied by `applyPresetOverrides` without mutating preset
defaults; malformed arrays, curves and non-numeric values are ignored for that field.

Use the `neutral` preset (31 presets total) as a clean starting point when building a look entirely from
`overrides`; `filmPrint`, `filmCool`, `noirFilm` and `pastelDream` show complete baked looks.

## 4. Film looks (presets + styles)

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

## 5. RSMB-style optical-flow motion blur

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

## 6. Commands

```powershell
# a film look + RSMB-style motion blur on top of a true Twixtor stretch
node .../openmotion-pro.mjs --video clip.mp4 --timeline look-timeline.json `
  --velocity-timeline stretch-velocity.json --velocity auto `
  --flow-blur 0.5 --flow-taps 3 --matting none --width 1280 --fps 30 --out film-look.mp4 --work-dir work-film

# any style as a uniform look
node .../openmotion-pro.mjs --video clip.mp4 --style filmPrint --out look.mp4
```

MCP: `openmotion_pro_render_clip({video, out, style:"filmPrint", timeline, velocityTimeline, velocity:"auto", flowBlur:0.5, flowTaps:3})`.

## 7. Limits

- The LUTs are parametric formulas, not imported .cube 3D LUTs; custom cube LUT loading is not implemented yet.
- Film dust/sparkle/light-leak textures are not generated; halation, grain, flicker, gate weave and bloom are.
- Flow blur is built from RIFE pool samples (not a dedicated per-pixel vector field like RSMB); it is driver-free,
  works with stretch ramps, and bypasses cuts, but on extreme occlusion it inherits RIFE's limits.
- Flow blur does not add blur at a frozen speed (physically consistent); for fake blur on holds use `--motion-blur`.
- The Lightroom-style controls are a local GPU approximation of the Develop control set, not Adobe's engine:
  - Basic tonal controls use compact zone masks rather than Lightroom's full raw/tone-mapping pipeline.
  - Dehaze is a display-space de-veil, not a depth-aware atmospheric estimate.
  - Tone-curve regions use Gaussian weights; point curves use PCHIP and a 256-sample LUT.
  - HSL bands use fixed 45° triangular hue masks; Lightroom's range refinement and Point Color (eyedropper,
    per-colour variance/uniformity) are not implemented yet.
  - There are no local masks or per-mask colour grading inside the Pro compositor; the material-grade feature
    covers hair/cloth/metal separately.
- Exposure/whites/blacks are linear/zone operations tuned for the compositor's existing working space; always
  inspect the result on the actual footage and QA report rather than assuming Lightroom parity.

## 8. Sources

- RE:Vision Effects Twixtor: https://revisionfx.com/products/twixtor/ · RSMB: https://revisionfx.com/products/rsmb/
- Magic Bullet Suite: https://www.redgiant.com/products/magic-bullet-suite/
- Boris FX Sapphire: https://borisfx.com/products/sapphire/ · Continuum: https://borisfx.com/products/continuum/
- Deep Glow: https://aescripts.com/deep-glow/ · Optical Flares: https://www.videocopilot.net/products/opticalflares/
- ARRI Film Lab: https://www.arri.com/en/company/press/press-releases/2025/new-arri-film-lab-plugin-gives-digital-images-the-life-and-soul-of-analog-film
- Weave film emulation: https://aescripts.com/weave-film-emulation-for-after-effects/ · CineDream: https://cinedream.io/
- Adobe Lightroom Classic tone and color: https://helpx.adobe.com/lightroom-classic/desktop/process-and-develop-photos/image-tone-color.html
- Adobe Lightroom Classic Color Mixer: https://helpx.adobe.com/lightroom-classic/desktop/process-and-develop-photos/color-mixer.html
- Adobe Lightroom Classic tone control procedure: https://helpx.adobe.com/lightroom-classic/desktop/help/tone-control-adjustment.html
- Adobe Lightroom Classic Color Grading feature summary: https://helpx.adobe.com/lightroom-classic/desktop/help/whats-new/2021.html
- Awesome After Effects plugin index: https://github.com/ukimsanov/awesome-ae
