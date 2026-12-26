# Presets / styles

Run `openmotion_pro_list_presets` for the live list with descriptions. Current groups:

- Beat / AMV: `hardImpact`, `bassDropShake`, `whipZoomIn`, `whipZoomOut`, `spinTransition`, `flashImpact`.
- Glitch / Phonk: `cyberpunkChromatic`, `digitalGlitch`, `darkPhonk`, `crtDatamosh`.
- Epic / Trailer: `epicTrailer` (2.39:1 letterbox + Teal&Orange), `godRaysGlow`, `dramaticSlowMo`, `anamorphicFlare`.
- Flow / Aesthetic: `smoothFlow`, `softRomantic`, `parallax25D` (background .93 / fg 1.08 / zoom 1→1.12 / depth parallax), `goldenSunset`, `dreamyAnime`, `vhsRetro`, `neonAnime`.
- Enhancement: `animeRemaster` (sharpen/clarity/deband-safe grain; enables auto upscale), `cleanAnimeEdit` (restrained clean look with subtle deband and grain).

Styles (CLI `--style`; Studio selector): `default`, `cyberpunk`, `vhs`, `romantic`, `epic`, `action`, `glitch`, `remaster`.
`epic`, `action`, `remaster` auto-enable Real-ESRGAN anime upscale. `dreamyAnime` is dark-source prone to FLAT_CONTRAST — prefer a bright ending or trim before it.
