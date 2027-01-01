# Realistic AI SFX — Stable Audio 3 Small-SFX (local)

OpenMotion Pro can generate realistic one-shot sound effects with Stability AI's open-weight
**Stable Audio 3 Small-SFX** model. The integration uses the official **TFLite/LiteRT CPU runtime**
from the `stable-audio-3` repository, so it runs natively on Windows x64, Linux and macOS without
PyTorch, CUDA or a cloud API. The existing CC0 bank and procedural synth remain the defaults; this
is an optional local backend for realistic foley, impacts, glass, metal, whooshes and ambience.

## 1. What Stable Audio 3 actually provides

Verified against the official [Stable Audio 3 repository](https://github.com/Stability-AI/stable-audio-3),
the [TFLite README](https://github.com/Stability-AI/stable-audio-3/blob/main/optimized/tflite/README.md)
and the [optimized model card](https://huggingface.co/stabilityai/stable-audio-3-optimized):

| Model | Params | Runtime | Max length | Availability |
|---|---:|---|---:|---|
| Small-Music (`small-music`, TFLite `sm-music`) | 433M | CPU | 120 s | Open weights |
| Small-SFX (`small-sfx`, TFLite `sm-sfx`) | 433M | CPU | 120 s | Open weights |
| Medium (`medium`) | 1.4B | CUDA + Flash Attention 2; TFLite CPU has a slower `medium` option | 380 s (6 min 20 s) | Open weights |
| Large | 2.7B | Stability API | 380 s | **API only — no open weights** |

The viral post's "459M" is slightly off: the current official README lists **433M** for the Small
models. The headline claims about up to 6:20 and three open-weight models are correct, but Large is
not downloadable and is not supported by the repository. Small-Music is the music-only model;
**Small-SFX is the one wired here**, because it is trained for effects and runs in real time on CPU.

The official dataset card lists 1,278,902 recordings: 806,284 licensed from AudioSparx and 472,618
from Freesound (CC-0, CC-BY, CC-Sampling+), after music/copyright filtering. That does not make the
model or its outputs CC0 — see the licence section below.

## 2. Licence and distribution

- The `stable-audio-3` **code** is MIT.
- The **model weights** are under the [Stability AI Community License](https://stability.ai/license).
  The Small-SFX Hugging Face repository is gated (`gated: auto`); the optimized TFLite weights are
  downloadable without a token but remain under the same Community License.
- The Community License permits research and commercial use for organisations under USD 1M annual
  revenue; commercial use requires registration with Stability AI, and larger organisations need an
  enterprise licence. If you distribute models/derivatives or a product that uses them, the licence
  requires a copy of the agreement, an attribution notice and "Powered by Stability AI" placement.
  You own outputs you generate, subject to the licence and applicable law. Read the full terms
  before shipping generated SFX.
- OpenMotion does **not** bundle model weights or generated audio. The generator launches a
  user-installed backend; generated files are written to the user's chosen folder, with a sidecar
  JSON containing the prompt, seed and licence notice. Do not add generated clips to the bundled
  CC0 `sfx/manifest.json` without a separate licence review.

## 3. Install (Windows / Linux / macOS)

Windows x64 is supported by the official TFLite path:

```powershell
git clone https://github.com/Stability-AI/stable-audio-3.git H:\PROJECTS\_tools\stable-audio-3
cd H:\PROJECTS\_tools\stable-audio-3\optimized\tflite
.\install.bat --download sm-sfx
$env:OPENMOTION_SA3_HOME = 'H:\PROJECTS\_tools\stable-audio-3'
```

Linux / macOS:

```bash
git clone https://github.com/Stability-AI/stable-audio-3.git ~/stable-audio-3
cd ~/stable-audio-3/optimized/tflite
./install.sh --download sm-sfx
export OPENMOTION_SA3_HOME="$HOME/stable-audio-3"
```

The installer creates `.venv` and installs `ai_edge_litert`, NumPy, SoundFile and Hugging Face Hub.
The `sm-sfx` bundle downloads the small-SFX DiT, the T5Gemma text encoder and the SAME-S decoder
(about 1.2 GB on first use; the official CLI caches them under `~/.cache/huggingface`). On Windows
without Developer Mode the downloader falls back from symlinks to hardlinks/copies automatically.

Environment variables:

| Variable | Purpose |
|---|---|
| `OPENMOTION_SA3_HOME` | Path to the `stable-audio-3` checkout (the expected TFLite venv is created by its installer). Recommended. |
| `OPENMOTION_SA3_CLI` | Optional direct path to `optimized/tflite/scripts/sa3_tflite.py` or an executable wrapper. |
| `OPENMOTION_SA3_PYTHON` | Optional Python interpreter override. |

Check without loading weights:

```powershell
node skills/openmotion-recreate/assets/effects/pro/pro-sfx-ai.mjs --status
node skills/openmotion-recreate/assets/effects/pro/pro-sfx-ai.mjs --examples
```

`status` reports `available`, `modelsReady`, the resolved backend and the licence summary. If weights
are missing, the first `generate` lets the official TFLite CLI download them.

## 4. Generate

CLI:

```powershell
# one 3-second sword swing, trimmed and normalised to 48 kHz stereo
node .../pro-sfx-ai.mjs --prompt "A heavy broadsword swing with a bright metallic whoosh and a short airy tail, close perspective, dry, single one-shot, cinematic sound effect, no music" `
  --out H:\sfx\sword-swing.wav --duration 3 --seed 11 --steps 8 --threads 8

# four seed variants into a folder (sa3-pack.json + per-file sidecars)
node .../pro-sfx-ai.mjs --prompt "A glass window shattering with sharp high-frequency shards, close microphone, single one-shot, no music" `
  --out-dir H:\sfx\glass --variants 4 --duration 3

# ready pack built from the six exercised prompt templates
node .../pro-sfx-ai.mjs --pack-examples H:\sfx\sa3-pack --variants 1 --duration 3

# stronger prompt adherence (slower: cond+uncond pass per step)
node .../pro-sfx-ai.mjs --prompt "A heavy boot stomping on wet concrete, close, dry, single hit" `
  --out H:\sfx\boot.wav --duration 3 --cfg 2.5 --negative-prompt "music, speech, vocals, looping rhythm"
```

MCP:

```json
{"action":"generate","prompt":"A fast hard whoosh passing left to right with a soft airy tail, designed for a beat transition, single one-shot, no music","duration":3,"seed":14,"out":"H:\\sfx\\fast-whoosh.wav"}
```

`openmotion_pro_generate_sfx` actions:

| action | result |
|---|---|
| `examples` | six exercised prompt templates with suggested seed/duration, setup steps and licence |
| `status` | backend paths, `modelsReady`, setup and licence (no model load) |
| `generate` | WAV + metadata; use `out` for one clip or `outDir` + `variants` 1..8 |
| `pack` | generate all six prompt templates (or `exampleNames` subset) into `outDir`; each example starts at its suggested seed and increments per variant |

Parameters: `prompt` (English is recommended), `negativePrompt` (used with `cfg != 1`), `duration`
(0.75..120 s, default 4), `seed`, `steps` (1..50, default 8), `cfg` (0.1..10, default 1), `threads`,
`timeoutMs`, `trim` (default true), `peak` (default 0.89), `force` (default false).

Output is always **48 kHz, stereo, 16-bit PCM WAV**, peak-normalised and (by default) trimmed of
leading/trailing silence with short fades. The sidecar `<file>.wav.json` records the prompt, seed,
duration, source duration, sample rate, channels, peak, RMS, `syncAt`, generator and licence notice.
Existing outputs are reused unless `force:true` (cache check happens before loading the model).
`syncAt` is the fraction of the final clip where the 50 ms RMS peak lands; to place that peak at
timeline time `T`, start the cue at `T - syncAt * duration`.

The model is stochastic: seed + prompt + steps + cfg reproduce a result on the same backend/version,
but not necessarily across backend or model updates. Generate 2–8 variants and pick by ear.

## 5. Using generated SFX in a render

Generated WAVs are ordinary local files. Point a cue sheet at them (relative to the cue JSON or
absolute) and pass `sfx` to `render_clip` / `--sfx` to `openmotion-pro.mjs`:

```json
{
  "schema": "openmotion.sfx-cues.v1",
  "cues": [
    { "t": 0.80, "file": "H:\\sfx\\sword-swing.wav", "gainDb": -3, "pan": 0.0, "duckDb": -4 },
    { "t": 1.60, "file": "H:\\sfx\\impact-boom.wav", "gainDb": -2 },
    { "t": 2.40, "file": "H:\\sfx\\glass-shatter.wav", "gainDb": -4, "pan": 0.15 }
  ]
}
```

For best results keep effects short (2–5 s), generate several variants, choose by listening, and
align by `syncAt`. For a realistic layer over the procedural palette, use the AI hit/impact on the
downbeat and keep a synth whoosh/riser for stylised transitions.

## 6. Prompt guide

- Say **single one-shot** and explicitly **no music / no speech / no vocals**.
- Name the material and action: "heavy broadsword swing", "glass window shattering", "heavy boot on
  wet concrete", "cinematic low-frequency impact boom".
- Add perspective and room: "close microphone, dry", "open hall, long reverb tail", "distant, outdoor".
- For one-shots, 2–5 s is enough. The model may start with silence and leave a quiet tail; `trim`
  removes it. Use `--no-trim` when you need exact duration or a long ambience.
- If the prompt is ignored, try `cfg` 2–3 with a negative prompt; this doubles sampling passes and
  takes longer. `steps` above 8 generally does not help the post-trained checkpoints.
- The TFLite README notes that very short clips can be incoherent. Our tested one-shots used
  `duration` 3 s and worked well after trimming (0.86–2.24 s of actual sound); 2–5 s is a practical
  range for foley/impacts, while ambience can use longer requests. Use `variants` rather than
  extreme settings.

## 7. Performance and limits

On the current Windows x64 / RTX 3060 machine the TFLite path is **CPU-only**: the first 2 s clip
took ~16.5 s including model loading; after weights were cached, each 3 s clip took ~5.3–5.7 s
(~0.54× realtime; 8 steps, 8 threads). A 0.84 s trimmed sword-swing result was produced with peak
0.89, 48 kHz stereo and `syncAt` 0.089. These are local measurements, not a general benchmark.

Limits: **Small-SFX only** is wired here; Medium is supported by the official repo but is much
heavier and uses CUDA/Flash Attention or the slower TFLite CPU path; **Large is API-only**. Audio
quality still needs human listening — technical metrics (peak, RMS, duration, syncAt, non-silence)
do not prove a realistic or appropriate sound. Background music/ambience may be better served by
the longer medium model or a dedicated asset library. Generated files are subject to the Stability
Community License; this integration is not a legal clearance for commercial distribution.

## 8. Sources

- Stable Audio 3 repository: https://github.com/Stability-AI/stable-audio-3
- TFLite CPU runtime: https://github.com/Stability-AI/stable-audio-3/tree/main/optimized/tflite
- Optimized weights: https://huggingface.co/stabilityai/stable-audio-3-optimized
- Small-SFX model card: https://huggingface.co/stabilityai/stable-audio-3-small-sfx
- Stability AI Community License: https://stability.ai/license
- Announcement: https://stability.ai/news-updates/meet-stable-audio-3-the-model-family-built-for-artistic-experimentation-with-open-weight-models
- Technical report: https://arxiv.org/abs/2605.17991
