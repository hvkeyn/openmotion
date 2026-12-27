# Quadra Coub analysis — latest works and emerald material treatment

Source profile: <https://coub.com/__quadra__> (468 coubs). Metadata fetched through the public Coub API `https://coub.com/api/v2/coubs/<permalink>` on 2026-12-27; local copies are in `H:/PROJECTS/_research/coubs/quadra/`.

## Latest 20 works (profile order, `Most recent`)

| date | permalink | duration | title | tags |
|---|---|---:|---|---|
| 2026-12-21 | rthua23k0c | 10.00 | Promise | wuthering waves |
| 2026-12-19 | l11zssfb42 | 9.77 | Where have you been | endfield, arknights endfield |
| 2026-12-12 | y0sxeq3gpv | 8.73 | Strangers | arknights, strangers - haix |
| 2026-07-07 | 4b4den | 9.60 | Ten seconds | kamiina botan yoeru sugata wa yuri no hana |
| 2026-06-19 | 4b235r | 8.00 | One more | kamiina botan yoeru sugata wa yuri no hana |
| 2026-02-05 | 4akuuf | 8.56 | My Mothership | arknights: endfield |
| 2026-01-30 | 4ajsin | 10.00 | We...are... | arknights: endfield |
| 2025-12-04 | 4a9qul | 8.00 | Prosti | — |
| 2025-10-21 | 4a1rrl | 7.68 | DNCR | kekkon yubiwa monogatari ii |
| 2025-10-10 | 49znc1 | 8.36 | WTF is wrong... | arknights |
| 2025-07-26 | 49ivly | 9.60 | No one | arknights |
| 2025-04-24 | 48suvm | 10.00 | Fly away | zenless zone zero |
| 2025-03-25 | 48geh8 | 10.00 | Beautiful Things | andain - beautiful things (97kickstvr remix) |
| 2025-03-05 | 47wslv | 9.60 | Adagio | grisaia: phantom trigger |
| 2025-02-18 | 47d2uw | 7.72 | Momentary | momentary lily |
| 2025-01-21 | 42jmue | 9.84 | Voices | grisaia: phantom trigger |
| 2024-12-26 | 3xk05o | 10.00 | Stay | miside |
| 2024-12-03 | 3unjag | 10.00 | Through chaos | girls frontline 2 exilium |
| 2024-10-16 | 3juvni | 10.00 | Tears | mushoku tensei |
| 2024-09-19 | 3fiziy | 7.44 | H&K Barbie | girls frontline 2 |

The six newest 2026 works were downloaded in HD with their separate Coub audio tracks; contact sheets and spectrograms are beside them.

## Shot cadence (FFmpeg scene threshold 0.25)

| coub | cuts | average shot |
|---|---:|---:|
| Promise | 40 | 0.24 s |
| Where have you been | 13 | 0.70 s |
| Strangers | 26 | 0.32 s |
| Ten seconds | 5 | 1.60 s |
| One more | 18 | 0.42 s |
| My Mothership | 13 | 0.61 s |

`Promise` is the extreme case: 40 internal scene hits in 10 s, with repeated flash/whip cuts inside a red/crimson character sequence and cold teal counter-shots. `Where have you been` is slower (13 cuts) and alternates warm gold interior, fire/ash, blue nebula, cyan halo, violet energy, white flash and teal tech chapters. `Ten seconds` is a long-take clip with only 5 cuts.

## Visual grammar observed

- **Color-script chapters**: complementary orange/red ↔ cyan/blue blocks, with a flash frame or white-out between chapters. Strong highlight bloom, rim glow, chromatic split and anamorphic streak are applied mostly on impact peaks.
- **Typography**: `Where have you been` uses small handwritten italic white lyric fragments ("Where have you been", "All my life") with dark outline inside the frame, appearing at lyric cues and changing position; no big title cards. Other recent coubs do not use lyric text.
- **Motion**: speed ramps (long whip-in → slow-motion hold → snap), abrupt shot-timed zooms, rotation/shake, radial blur and frame-wide white flash on drops. `Promise` adds a circular porthole reveal, horizontal laser beams crossing the frame and flash cuts with motion blur.
- **Layers**: foreground hero close-up over blurred backgrounds, rim light on hair and armour, light rays/particles passing behind the hero, occasional full-screen white flash on top (but before HUD/text).
- **Watermark**: every Coub carries a persistent white COUB watermark bottom-right during the clip; our Pro pipeline deliberately renders no Coub watermark.

These observations line up with the Pro presets we already have: `hardImpact`, `epicTrailer`, `parallax25D`, `cyberpunkChromatic`, `whipZoomIn`, `godRaysGlow`, `dreamyAnime`, plus HUD/lyrics overlays. New capability added with this change: `materialGrade` with selective hue key + optional mask + animated emerald flow (see below).

## Audio: measured treatment (FFmpeg ebur128, 2026-12-27)

The HD video files are silent; Coub serves audio as a separate mp3. Measurements on the actual audio tracks:

| coub | integrated loudness | loudness range (LRA) | true peak |
|---|---:|---:|---:|
| Promise | −5.4 LUFS | 1.8 LU | +2.1 dBFS |
| Where have you been | −8.0 LUFS | 2.7 LU | +0.9 dBFS |
| Strangers | −14.4 LUFS | 3.2 LU | −6.7 dBFS |
| Ten seconds | −5.5 LUFS | 1.6 LU | +2.3 dBFS |
| One more | −4.3 LUFS | 4.9 LU | +2.7 dBFS |
| My Mothership | −8.5 LUFS | 3.5 LU | +1.9 dBFS |

The spectrograms are dense and full-band with a brick-wall top around ~17 kHz (Codec/lowpass of the mp3) and almost no silent gaps. Five of the six tracks are pushed extremely loud (LRA 1.6–4.9 LU); inter-sample true peaks exceed 0 dBFS, i.e. the master is clipped or over-limited. That is the energy signature, not something to copy literally into delivery (clipping harms downstream encoders).

Recommended music chain for our own renders (replicate the impression, not the clipping):

1. High-pass 20–25 Hz, gentle low shelf +2–3 dB at 60–90 Hz, presence +1–2 dB at 2.5–5 kHz; cut 300–500 Hz slightly when the mix is muddy.
2. Glue compressor 2:1–4:1, fast attack, moderate release, then limiter at −1 dBTP; optional soft clipper before limiter only on drum peaks. Target about −10…−8 LUFS integrated, not −4.
3. Sidechain duck the music 2–4 dB under the visual hit (hardImpact peak) and return over 150–250 ms — gives the "pump" without lowering the whole song.
4. On transitions/impacts: short reverse riser into the cut, transient noise burst, tiny room/plate reverb tail (60–160 ms), 1–2 tap echo; keep dialogue/lyric frequency band clear.
5. Cut the picture on a low/mid onset; add a 1-frame freeze or 1.1–1.2× digital zoom at the same timestamp to double the perceived impact.

## Material grade / emerald hair flow

New `--material-grade <json>` for `openmotion-pro` (or `materialGrade` in `buildSceneHtml` / clip config):

- `hueCenter`, `hueWidth`, `satMin`, `valMin`, `valMax` — source material key in display HSV.
- `targetHue` (0.42 = emerald), `targetSat`, `valueMul`, `amount` — recolour target.
- `flowHue`, `flowFreq`, `flowSkew`, `flowSpeed`, `glow` — animated hue/brightness wave flowing through the material.
- `mask` — optional grayscale/RGB image or video; white = recolour. `maskInvert: true` flips it. The mask is composited at output resolution and follows frame index.
- apply happens in display space before the HUD so HUD stays untouched; uses alpha to stay inside cutout foreground.

Demo files: `H:/PROJECTS/_research/pro-demo/quadra-hq/material-grade-hair.json`, `hairmask-720.mp4` (per-frame HSV hair mask), `quadra-emerald-v2.mp4`.
Demo settings: amount .94, hueCenter .075, hueWidth .06, targetHue .42, targetSat .78, flowHue .055, flowFreq 2.4, flowSkew .8, flowSpeed .30, glow .35; timeline-v3 at 1.16 s (ends on hardImpact, no dark dreamyAnime tail); final QA 8/8 PASS, accepted true, 36 frames, 1280×720, 30 fps, 1.2 s.

Caveat: the supplied demo hair mask is an automatic HSV+alpha heuristic (`hue .03–.115`, sat > .17, foreground alpha > .6), so it selects the bright front hair/side locks and leaves some blonde hair unselected (and a small portion near the brow). It is a scaffold for the grade, not a replacement for a proper hair segmentation mask. Supply a better grayscale/alpha hair mask (SAM2/video segmentation or hand-painted matte) for production; the shader requires no code changes.

## Twixtor reference: Coub 3e40kq “Synesthesia” (2024-03-29)

- Metadata: 10.0 s, original big 1280×560; reachable share copy `coub.com/media/share/3e40kq.mp4` is 640×280, 25 fps, 250 frames; audio 1.28 MB. Old `attachments-cdn.s.coub.com` URLs return NXDOMAIN, the share URL is the working path.
- 16 scene hits (FFmpeg scene > .25); shots ≈0.64 s; 16 tight close-ups with pastel green/gold/teal lighting. 6 slowest clean shots were measured: 4.44–5.64 s is the slowest continuous shot (30 frames): mean grey frame MAE 7.05‰, jerk 2.91‰, 0 duplicates by dedupeGrayFrames(.003). This is the Twixtor test window.
- Reference tells: long close-ups of hair/face in slow motion; hair strands move over a still/slow background; no visible shimmer, no hard stroboscopic background; color is graded soft pastel; each shot lasts a fixed 16-frame beat (~.64 s).

### Our RIFE test on this shot

Cut `H:/PROJECTS/_research/pro-demo/twix-test/shot-25fps.mp4` (1.2 s, 30 frames @25 fps). Tested RIFE v4.25 at 60 fps: (A) no slowmo timeline and (B) timeline hardImpact peak .64 intensity .9, slowmoFactor .3, factor 8.

Bug found before fix: with 25 fps source and 60 fps output, 72 output frames had 43 frames that dedupeGrayFrames(.003) called duplicates; plan was all `pool-exact` (no blending across the multi-frame duplicate gap) → visible cadence stutter. `poolIndexForSourceFrame` held the previous unique frame for gap >1 by design.

New option `smoothCadence` (default ON in openmotion-pro, off only with `--no-smooth-cadence`; added to rife plan and cache signature; MCP render_clip flag `smoothCadence`):
- steady 25→60: 72 frames = 72 (14 pool-exact, 58 pool-blend), mean MAE 2.99‰, jerk 2.63‰ (was 4.35‰ with hold; −40%).
- slow-mo 0.3×, factor 8: 72 frames = 72 (9 pool-exact, 63 pool-blend), jerk 1.90‰ (was 4.20‰; −55%). Near-duplicates by .003 heuristic 34 (down from 43; this heuristic also counts genuinely very slow frames, so pool-blend is the better cadence evidence).
- Visual sheet around the slowmo peak: `H:/PROJECTS/_research/pro-demo/twix-test/rife-slowmo-sheet.jpg` — clean silhouettes, no visible morph at 0.02 s steps.
- E2E smoke: `openmotion-pro --video shot-25fps.mp4 --fps 60 --width 640 --matting none --velocity auto --smooth-cadence --no-preflight --max-heal 1` ran (exit 0), plan smoothCadence true, 63 pool-blend; source 640×280 re-encode did not pass QA (expected for a smoke-only low-res source) — this is not a deliverable, only wiring proof.
- Practical recipe: for Twixtor-style source use `--velocity auto [--smooth-cadence default] --fps 60 --width 1280+`; for 25→30/60 use factor 8 in a low-res test (openmotion-pro keeps factor 4; pool blending still made 58/72 blended frames at 25→60). `maxFlowMae` bypass remains the guard for big jump hits; keep it at .042 for clean smooth shots and lower it for flickering fast poses.
