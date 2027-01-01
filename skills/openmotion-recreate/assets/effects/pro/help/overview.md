# OpenMotion Pro MCP — overview

A single local MCP server for the whole OpenMotion Pro GPU pipeline (matting, mask, depth, RIFE interpolation, effects/compositor, QA/healing, montage, upscale, help).

## Start

```powershell
npm run mcp                 # from the repository root — newline-delimited JSON-RPC over stdio
node skills/openmotion-recreate/assets/effects/pro/openmotion-mcp.mjs --print-config
```

`--print-config` prints a ready-to-paste MCP client configuration (`mcpServers` JSON). The server uses stdin/stdout; logs must not be printed there except JSON-RPC messages. Pass environment variables in the client config:

```json
{
  "mcpServers": {
    "openmotion-pro": {
      "command": "node",
      "args": ["H:\\PROJECTS\\_worktrees\\om-v2-slice2\\skills\\openmotion-recreate\\assets\\effects\\pro\\openmotion-mcp.mjs"],
      "env": {
        "HYPERFRAMES_FFMPEG_PATH": "C:\\Users\\hex\\AppData\\Local\\openmotion\\cache\\native\\win-x64\\media-60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba\\ffmpeg-9.0.2-essentials_build\\bin\\ffmpeg.exe",
        "HYPERFRAMES_FFPROBE_PATH": "...\\ffprobe.exe",
        "OPENMOTION_PYTHON": "C:\\Users\\hex\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe"
      }
    }
  }
}
```

Claude Code: `claude mcp add openmotion-pro -- node <path-to-openmotion-mcp.mjs>`.
Codex / other clients: use the same `command`/`args` in their MCP server config.
The main OpenMotion HTTP MCP (`/mcp`, project/design tools) is separate; the local Pro MCP is the GPU editing companion.

## Models (installed)

- Matting: `rembg:isnet-anime` (auto) → automatic coverage fallback `birefnet-general-lite` → `isnet-general-use` → `u2net` → `u2net_human_seg` → GrabCut.
- Depth: `~/.openmotion/models/depth_anything_v2_vits_fp16.onnx` (Depth Anything V2 Small, CUDA), output 0=near (black), 1=far (white).
- Interpolation: `rife-v4.25` via TNTwise `rife-ncnn-vulkan.exe` in `H:\\PROJECTS\\_tools\\rife-ncnn-vulkan\\rife-ncnn-vulkan-20221029-windows\\` (`RIFE_HOME`, `RIFE_BIN`, `RIFE_MODEL` override).
- Upscale: `realesr-animevideov3` in `H:\\PROJECTS\\_tools\\realesrgan-ncnn-vulkan\\` (`REALESRGAN_HOME`, `REALESRGAN_BIN`, `REALESRGAN_MODEL_DIR`, `REALESRGAN_GPU` override).

## Defaults that matter

- Source video can be local path or URL (yt-dlp/fetch cache in `<workDir>/downloads`).
- Auto upscale: on for styles `remaster|epic|action`, sources with short side < 1024, or bitrate < 0.09 bit/(pixel·frame) (explicit `--upscale off` disables).
- Cutout rim default is capped at 0.12 unless explicit `--rim` is given; HARSH_CUTOUT healer wrap boost capped at 1.25×/0.012 to avoid halo.
- Preflight: ~12 low-res headless-Chrome (D3D11) frames pick overrides; a clean clip should pass preflight; `--no-preflight --max-heal 1` is the deterministic fallback for one high render.
- HUD is drawn last, in display space, after deband/grade/blur; 48 px safe margin; white #F4F6F8 + orange #FF4D00, dark shadow.
- Full alpha edge decontamination (`decontaminate_edge`) is applied to learned mattes (background colour does not remain on semi-transparent boundary pixels).
- AMV/SFX: keyframed speed ramps (`speedKeyframes` in the velocity timeline), `--motion-blur 0..0.8`, `invertImpact` negative flash frames, `monoImpact` black-and-white threshold impact frames, the `amvSfx` teal SFX-edit look (also `--style amvSfx`), echo/trail (`--trail`, `--trail-gain`, `--trail-shift`), automatic scene-cut detection and beat/cut SFX planning (`openmotion_pro_plan_amv_sfx` with `video`, palettes `bank|synth|mixed`, sync-point placement, `accentPresets`), a 16-recipe procedural SFX synthesizer (`openmotion_pro_synth_sfx`, `@synth:<recipe>`, sync metadata), ducking envelopes (`duckAttackMs`/`duckReleaseMs`), SFX stems (`--sfx-stems`), a 15-sound CC0 bank with metadata+`syncAt` (`sfx/manifest.json`) and a built-in temporal cadence audit (`PRO CADENCE`, `manifest.qa.cadence`) — see the `amv-sfx` and `amv-style` help topics.
- Color systems and film looks: Colorista-class grading (`temperature`, `tint`, `lift`/`gamma`/`gain`, `highlights`, `shadows`, `vibrance`, `hue`, `splitShadow`/`splitHighlight`) plus a Lightroom/Adobe-style Develop stack (`exposureEv`, `whites`/`blacks`, `dehaze`, `texture`, point + RGB tone curves, 8-band HSL Color Mixer, 3-way Color Grading with Blending/Balance) and `filmWarm`/`filmCool`/`filmVivid` print LUTs; four looks (`filmPrint`, `filmCool`, `noir`, `pastelDream`) with halation, grain, flicker and deterministic gate weave, plus the clean `neutral` base preset for building grades from overrides. Timeline `overrides` tunes every grading field per preset. Optical-flow shutter blur averages RIFE pool frames; tune it with `--flow-blur 0..1` and `--flow-taps 2..9` (details in the color-systems topic). See the `color-systems` help topic.
- Realistic AI SFX: optional local Stable Audio 3 Small-SFX (official TFLite CPU runtime) via `openmotion_pro_generate_sfx` / `pro-sfx-ai.mjs`. Produces trimmed, peak-normalised 48 kHz stereo WAVs with seed reproducibility and `syncAt` metadata; use the generated file paths in normal cue JSON. Backend and weights are user-installed under the Stability AI Community License and are not bundled. See the `sfx-ai` help topic.

## Extending this help

All `.md` files in this folder are help topics and MCP resources (`openmotion://pro/help/<slug>`). Add a topic by dropping a Markdown file here or call `openmotion_pro_help({action:"add_note", title:"...", body:"...", tags:["..."]})` — it writes `note-*.md` here (or under `OPENMOTION_PRO_HELP_DIR`). Presets are listed via `openmotion_pro_list_presets`, so the help stays in sync with the code.
