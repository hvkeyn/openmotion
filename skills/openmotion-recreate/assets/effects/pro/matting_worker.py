#!/usr/bin/env python3
"""OpenMotion matting worker: foreground alpha + clean background plate per frame.

Backend cascade (best -> lightest), chosen by --model (auto):
  birefnet  RMBG-2.0 / BiRefNet via transformers  (needs torch + model weights)
  rembg     rembg with isnet-anime (ONNX, anime-specialised)
  grabcut   OpenCV GrabCut + guided-filter alpha refinement (no weights needed)
Outputs fg/frame-XXXX.png (RGBA), bg/frame-XXXX.jpg (inpainted clean plate) and worker-result.json.
"""
import argparse, json, os, sys, time
from pathlib import Path

try:
    import numpy as np
    import cv2
except Exception as error:  # pragma: no cover
    print(json.dumps({"ok": False, "error": "numpy + OpenCV required: " + str(error)})); sys.exit(2)

STATE = {}


def _add_nvidia_dll_dirs():
    """Make cuDNN/cuBLAS DLLs from pip wheels (nvidia-cudnn-cu12, nvidia-cublas-cu12) discoverable on Windows."""
    import importlib.util
    for module in ('nvidia.cudnn', 'nvidia.cublas', 'nvidia.cuda_nvrtc'):
        try:
            spec = importlib.util.find_spec(module)
            if not spec or not spec.submodule_search_locations: continue
            bin_dir = os.path.join(list(spec.submodule_search_locations)[0], 'bin')
            if os.path.isdir(bin_dir):
                try: os.add_dll_directory(bin_dir)
                except Exception: pass
                os.environ['PATH'] = bin_dir + os.pathsep + os.environ.get('PATH', '')
        except Exception:
            pass


def guided_filter_alpha(img_bgr, alpha, radius=6, eps=1e-3):
    """Edge-aware guided filter (He et al.) of alpha guided by the grey image."""
    I = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    p = alpha.astype(np.float32)
    k = 2 * radius + 1
    box = lambda x: cv2.boxFilter(x, -1, (k, k))
    meanI, meanp = box(I), box(p)
    corrI, corrIp = box(I * I), box(I * p)
    varI = corrI - meanI * meanI
    covIp = corrIp - meanI * meanp
    a = covIp / (varI + eps)
    b = meanp - a * meanI
    return np.clip(box(a) * I + box(b), 0.0, 1.0)


def grabcut_alpha(img_bgr):
    """Weightless fallback: central-prior GrabCut at ~480 px, largest component, guided refine."""
    h, w = img_bgr.shape[:2]
    scale = min(1.0, 480.0 / w)
    small = cv2.resize(img_bgr, (max(1, round(w * scale)), max(1, round(h * scale)))) if scale < 1 else img_bgr
    hh, ww = small.shape[:2]
    mask = np.full((hh, ww), cv2.GC_BGD, np.uint8)
    mask[int(hh * .03):int(hh * .97), int(ww * .18):int(ww * .82)] = cv2.GC_PR_FGD
    cv2.ellipse(mask, (ww // 2, hh // 2), (max(2, int(ww * .16)), max(2, int(hh * .34))), 0, 0, 360, int(cv2.GC_FGD), -1)
    bgd = np.zeros((1, 65), np.float64); fgd = np.zeros((1, 65), np.float64)
    try:
        cv2.grabCut(small, mask, None, bgd, fgd, 4, cv2.GC_INIT_WITH_MASK)
        fg = np.where((mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD), 1, 0).astype(np.uint8)
    except cv2.error:
        fg = np.zeros((hh, ww), np.uint8)
        cv2.ellipse(fg, (ww // 2, hh // 2), (int(ww * .22), int(hh * .42)), 0, 0, 360, 1, -1)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(fg, 8)
    if n > 1:
        keep = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA])); fg = (labels == keep).astype(np.uint8)
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    alpha = cv2.resize(fg.astype(np.float32), (w, h), interpolation=cv2.INTER_LINEAR)
    return guided_filter_alpha(img_bgr, alpha)


def backend(requested):
    """Return (name, function(img_bgr) -> alpha float[h,w]). Falls back loudly in the reason list."""
    reasons = []
    if requested in ('auto', 'birefnet', 'rmbg-2.0'):
        try:
            import torch
            from transformers import AutoModelForImageSegmentation
            model = AutoModelForImageSegmentation.from_pretrained(os.environ.get('OPENMOTION_BIREFNET_DIR', 'ZhengPeng7/BiRefNet'), trust_remote_code=True)
            model.eval()
            def birefnet(img):
                rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
                h, w = rgb.shape[:2]; s = 1024.0
                t = torch.from_numpy(cv2.resize(rgb, (int(s), int(s)))).permute(2, 0, 1).unsqueeze(0)
                with torch.no_grad(): out = model(t)[-1].sigmoid()[0][0].cpu().numpy()
                return cv2.resize(out, (w, h), interpolation=cv2.INTER_LINEAR)
            return 'birefnet', birefnet, reasons
        except Exception as error:
            reasons.append('birefnet unavailable: ' + str(error).splitlines()[0][:160])
    if requested in ('auto', 'isnet-anime', 'rembg'):
        try:
            _add_nvidia_dll_dirs()
            from rembg import remove, new_session
            from PIL import Image
            # Explicit provider order: CUDA first, CPU fallback (rembg passes this into its ORT session).
            session = new_session('isnet-anime', providers=['CUDAExecutionProvider', 'CPUExecutionProvider'])
            active = list(session.inner_session.get_providers())
            STATE['provider'] = active[0] if active else 'unknown'
            STATE['providers'] = active

            def rembg_alpha(img):
                out = remove(Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB)), session=session, only_mask=True)
                return np.asarray(out.convert('L'), dtype=np.float32) / 255.0
            return 'rembg:isnet-anime', rembg_alpha, reasons
        except Exception as error:
            reasons.append('rembg isnet-anime unavailable: ' + str(error).splitlines()[0][:160])
    if requested in ('isnet-general-use', 'u2net', 'u2net_human_seg', 'birefnet-general-lite'):
        try:
            _add_nvidia_dll_dirs()
            from rembg import remove, new_session
            from PIL import Image
            session = new_session(requested, providers=['CUDAExecutionProvider', 'CPUExecutionProvider'])
            active = list(session.inner_session.get_providers())
            STATE['provider'] = active[0] if active else 'unknown'
            STATE['providers'] = active

            def rembg_general_alpha(img, _session=session):
                out = remove(Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB)), session=_session, only_mask=True)
                return np.asarray(out.convert('L'), dtype=np.float32) / 255.0
            return 'rembg:' + requested, rembg_general_alpha, reasons
        except Exception as error:
            reasons.append('rembg %s unavailable: %s' % (requested, str(error).splitlines()[0][:160]))
    return 'grabcut', grabcut_alpha, reasons


def temporal_smooth(alphas, lumas, weight=0.25):
    """Alpha(t) = (1-2w) A(t) + w*e^(-|Yt-Yt-1|*8) A(t-1) + w*e^(-|Yt-Yt+1|*8) A(t+1)."""
    n = len(alphas)
    if n < 2: return alphas
    out = []
    for t in range(n):
        a = alphas[t].copy()
        for dt in (-1, 1):
            j = t + dt
            if j < 0 or j >= n: continue
            diff = np.abs(lumas[t] - lumas[j]).astype(np.float32)
            gate = np.exp(-diff * 8.0).astype(np.float32)
            a = a * (1 - weight) + (weight * gate * alphas[j] + weight * (1 - gate) * a)
        out.append(np.clip(a, 0.0, 1.0))
    return out


def calibrate_alpha(alpha, low=0.08, high=0.85):
    """Turn a probabilistic isnet map into an opaque cut-out interior.

    rembg's isnet-anime usually gives 0.55–0.9 confidence inside a character,
    not 1.0. Compositing that raw map over a clean plate lets the old plate
    show through the face and looks like motion blur. A fixed smoothstep
    calibration keeps the antialiased boundary while making the interior solid
    A wider 0.08..0.85 confidence range avoids a stair-stepped hard edge; a
    1-px erosion trims the colour-fringe ring and a 0.8 px blur smooths it.
    """
    t = np.clip((alpha.astype(np.float32) - low) / (high - low), 0.0, 1.0)
    a = t * t * (3.0 - 2.0 * t)
    a = cv2.erode(a.astype(np.float32), np.ones((3, 3), np.uint8))
    a = cv2.GaussianBlur(a, (0, 0), 0.8)
    return np.clip(a, 0.0, 1.0)



def decontaminate_edge(img, alpha, sigma=2.0):
    """Replace background-contaminated RGB in the transparent boundary band with
    a foreground colour estimate (alpha-weighted neighbour blur). Interior pixels stay untouched."""
    a = alpha.astype(np.float32)
    if float(a.min()) >= 0.995 or float(a.max()) <= 0.005:
        return img
    src = img.astype(np.float32)
    af = a[..., None]
    weight = cv2.GaussianBlur(a, (0, 0), sigma)[..., None]
    est = cv2.GaussianBlur(src * af, (0, 0), sigma) / np.maximum(weight, 1e-4)
    band = np.clip((0.96 - a) / 0.30, 0.0, 1.0)[..., None]
    out = src * (1.0 - band) + est * band
    return np.clip(out, 0.0, 255.0).astype(np.uint8)

def clean_plate(img, alpha, dilate_px=10):
    """Inpaint the dilated foreground area -> a clean background plate (no character ghosting)."""
    h, w = img.shape[:2]
    binary = (alpha > 0.5).astype(np.uint8) * 255
    k = max(1, int(dilate_px))
    binary = cv2.dilate(binary, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * k + 1, 2 * k + 1)))
    # inpaint at half resolution for speed, then resize back
    scale = 0.5 if w * h > 300000 else 1.0
    if scale < 1:
        small = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
        sm = cv2.resize(binary, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_NEAREST)
        clean = cv2.inpaint(small, sm, 3, cv2.INPAINT_TELEA)
        clean = cv2.resize(clean, (w, h), interpolation=cv2.INTER_LINEAR)
    else:
        clean = cv2.inpaint(img, binary, 3, cv2.INPAINT_TELEA)
    return clean, binary


def boundary_confidence(alpha):
    """P90 Sobel gradient on the alpha boundary band (0 = no usable cutout, ~0.25+ = crisp).

    A matte can have a plausible alphaMean but still be a wide translucent smear.
    The DOF gate uses this together with alphaMean so only crisp silhouettes opt in.
    """
    a = np.clip(alpha.astype(np.float32), 0.0, 1.0)
    band = (a > 0.05) & (a < 0.95)
    if not bool(band.any()):
        return 0.0
    gx = cv2.Sobel(a, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(a, cv2.CV_32F, 0, 1, ksize=3)
    grad = np.sqrt(gx * gx + gy * gy) / 8.0
    return float(np.clip(np.percentile(grad[band], 90.0), 0.0, 1.0))



DEPTH_FILE = 'depth_anything_v2_vits_fp16.onnx'


def find_depth_model():
    """Search for the optional Depth Anything V2 ONNX weights; None = scalar DOF fallback."""
    candidates = [os.environ.get('OPENMOTION_DEPTH_ONNX'),
                  str(Path(__file__).resolve().parent / 'models' / DEPTH_FILE),
                  str(Path.home() / '.openmotion' / 'models' / DEPTH_FILE)]
    for candidate in candidates:
        if candidate and os.path.isfile(candidate):
            return candidate
    return None


def depth_session(model_path):
    """Create an ORT session for Depth Anything V2 Small (FP16 weights); returns (session, input, output, provider, error)."""
    try:
        _add_nvidia_dll_dirs()
        import onnxruntime as ort
        session = ort.InferenceSession(model_path, providers=['CUDAExecutionProvider', 'CPUExecutionProvider'])
        active = session.get_providers()
        return session, session.get_inputs()[0], session.get_outputs()[0], (active[0] if active else 'unknown'), None
    except Exception as error:
        return None, None, None, None, str(error).splitlines()[0][:200]


def depth_map(session, inp, output_name, img):
    """ImageNet-normalised 518x518 Depth Anything V2 -> uint8 inverse-depth (white = far)."""
    rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    h, w = rgb.shape[:2]
    x = cv2.resize(rgb, (518, 518), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0
    x = (x - np.array([0.485, 0.456, 0.406], dtype=np.float32)) / np.array([0.229, 0.224, 0.225], dtype=np.float32)
    x = np.transpose(x, (2, 0, 1))[None].astype(np.float16 if 'float16' in str(inp.type) else np.float32)
    out = session.run([output_name], {inp.name: x})[0]
    y = np.squeeze(out).astype(np.float32)
    lo, hi = float(y.min()), float(y.max())
    y = (y - lo) / max(1e-6, hi - lo)
    y = 1.0 - y  # Depth Anything is relative inverse depth (high = near) -> 0 near, 1 far
    y = cv2.resize(y, (w, h), interpolation=cv2.INTER_LINEAR)
    return np.clip(y * 255.0, 0, 255).astype(np.uint8)


def self_test():
    """Synthetic checks for the CV pipeline (no weights): alpha is non-empty, clean plate has no hole, smoothing reduces jitter."""
    h, w = 96, 96
    frames, alphas, lumas = [], [], []
    for f in range(3):
        img = np.full((h, w, 3), (40, 180, 40), np.uint8)
        cx = 48 + (1 if f == 1 else 0)
        cv2.circle(img, (cx, 48), 22, (30, 30, 230), -1)
        frames.append(img)
        alphas.append(grabcut_alpha(img))
        lumas.append(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0)
    alpha = alphas[1]
    nonempty = float(alpha.mean())
    clean, mask = clean_plate(frames[1], alpha, 10)
    # a hole means a cleaned pixel still close to the red character colour inside the dilated mask
    inside = mask > 0
    red = (clean[:, :, 2].astype(np.int32) - clean[:, :, 1].astype(np.int32)) > 80
    hole_share = float((red & inside).sum()) / max(1, int(inside.sum()))
    smoothed = temporal_smooth(alphas, lumas)
    jitter_raw = float(np.abs(alphas[2] - alphas[0]).mean()); jitter_smooth = float(np.abs(smoothed[2] - smoothed[0]).mean())
    ok = nonempty > 0.02 and hole_share < 0.2 and jitter_smooth <= jitter_raw + 1e-6
    return {'ok': bool(ok), 'alphaMean': round(nonempty, 4), 'cleanPlateHoleShare': round(hole_share, 4), 'jitterRaw': round(jitter_raw, 5), 'jitterSmoothed': round(jitter_smooth, 5)}


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--frames'); p.add_argument('--out'); p.add_argument('--model', default='auto')
    p.add_argument('--dilate', type=int, default=10); p.add_argument('--temporal', type=int, default=1)
    p.add_argument('--depth', type=int, default=1); p.add_argument('--depth-model', default=None)
    p.add_argument('--self-test', action='store_true')
    a = p.parse_args()
    if a.self_test:
        print(json.dumps(self_test())); return
    if not a.frames or not a.out:
        print(json.dumps({'ok': False, 'error': '--frames and --out required'})); sys.exit(2)
    out = Path(a.out); (out / 'fg').mkdir(parents=True, exist_ok=True); (out / 'bg').mkdir(parents=True, exist_ok=True)
    files = sorted(p for p in Path(a.frames).iterdir() if p.suffix.lower() in ('.png', '.jpg', '.jpeg', '.webp'))
    name, fn, reasons = backend(a.model)
    started = time.time(); alphas = []; lumas = []; infer_ms = []
    for file in files:
        img = cv2.imread(str(file), cv2.IMREAD_COLOR)
        t_infer = time.perf_counter()
        alpha = fn(img); alpha = np.clip(alpha.astype(np.float32), 0.0, 1.0)
        infer_ms.append((time.perf_counter() - t_infer) * 1000.0)
        alphas.append(alpha); lumas.append(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0)
    # Auto backend robustness: isnet-anime can collapse to a ghost mask on
    # stylised overlays / profile shots. Detect unstable coverage and fall back
    # to the better-covered general model for the WHOLE clip (no per-frame model flicker).
    if a.model == 'auto' and name == 'rembg:isnet-anime' and len(alphas) > 2:
        cov = [float(x.mean()) for x in alphas]
        low_share = sum(1 for m in cov if m < 0.03) / max(1, len(cov))
        if low_share > 0.15 or float(np.median(cov)) < 0.02:
            for alt in ('birefnet-general-lite', 'isnet-general-use', 'u2net', 'u2net_human_seg'):
                try:
                    name2, fn2, _reasons2 = backend(alt)
                    if not name2.startswith('rembg:'):
                        continue
                    alphas2 = []; infer2 = []
                    for file in files:
                        img = cv2.imread(str(file), cv2.IMREAD_COLOR)
                        tt = time.perf_counter()
                        a2 = np.clip(fn2(img).astype(np.float32), 0.0, 1.0)
                        infer2.append((time.perf_counter() - tt) * 1000.0)
                        alphas2.append(a2)
                    cov2 = [float(x.mean()) for x in alphas2]
                    low2 = sum(1 for m in cov2 if m < 0.03) / max(1, len(cov2))
                    if low2 < low_share and low2 <= 0.15 and float(np.mean(cov2)) > float(np.mean(cov)):
                        reasons.append('auto fallback: isnet-anime coverage median %.3f low-share %.2f -> %s' % (float(np.median(cov)), low_share, name2))
                        name = name2; fn = fn2; alphas = alphas2; infer_ms = infer2
                        break
                except Exception as error:
                    reasons.append('fallback %s failed: %s' % (alt, str(error).splitlines()[0][:120]))
    if a.temporal and len(alphas) > 1: alphas = temporal_smooth(alphas, lumas)
    depths = []; depth_meta = None; depth_provider = None; depth_reason = None
    depth_path = None
    if a.depth:
        depth_path = a.depth_model or find_depth_model()
        if not depth_path:
            depth_reason = 'depth model not found; scalar dofBgDepth fallback'
        else:
            ds, dinp, dout, depth_provider_ex, depth_reason = depth_session(depth_path)
            if ds is not None:
                (out / 'depth').mkdir(parents=True, exist_ok=True)
                depth_model_started = time.time(); depth_ms = []
                for file in files:
                    dimg = cv2.imread(str(file), cv2.IMREAD_COLOR)
                    t_depth = time.perf_counter()
                    dmap = depth_map(ds, dinp, dout.name, dimg)
                    depth_ms.append((time.perf_counter() - t_depth) * 1000.0)
                    depths.append(dmap)
                depth_meta = {'depthModel': os.path.basename(depth_path), 'depthProvider': depth_provider_ex, 'depthMsPerFrame': round(float(np.mean(depth_ms)) if depth_ms else 0.0, 1)}
                depth_provider = depth_provider_ex
    frames = []; hole_scores = []; boundary_scores = []
    for index, file in enumerate(files):
        img = cv2.imread(str(file), cv2.IMREAD_COLOR)
        alpha = guided_filter_alpha(img, alphas[index]) if name == 'grabcut' else alphas[index]
        alpha = calibrate_alpha(alpha)
        boundary_scores.append(boundary_confidence(alpha))
        rgba_rgb = img if name == 'grabcut' else decontaminate_edge(img, alpha)
        rgba = np.dstack([rgba_rgb, (np.clip(alpha, 0, 1) * 255).astype(np.uint8)])
        stem = 'frame-%04d' % (index + 1)
        cv2.imwrite(str(out / 'fg' / (stem + '.png')), rgba)
        clean, mask = clean_plate(img, alpha, a.dilate)
        cv2.imwrite(str(out / 'bg' / (stem + '.jpg')), clean, [cv2.IMWRITE_JPEG_QUALITY, 92])
        inside = mask > 0
        if inside.any():
            hole_scores.append(float(((np.abs(clean.astype(np.float32) - img.astype(np.float32)).max(axis=2) < 12) & inside).sum()) / int(inside.sum()))
        depth_rel = None
        if index < len(depths):
            cv2.imwrite(str(out / 'depth' / (stem + '.png')), depths[index])
            depth_rel = 'depth/' + stem + '.png'
        frames.append({'index': index + 1, 'source': file.name, 'fg': 'fg/' + stem + '.png', 'bg': 'bg/' + stem + '.jpg', 'depth': depth_rel})
    result = {'ok': True, 'backend': name, 'provider': STATE.get('provider') or ('opencv' if name == 'grabcut' else None),
              'msPerFrame': round(float(np.mean(infer_ms)) if infer_ms else 0.0, 1), 'fallbackReasons': reasons, 'frames': frames,
              'alphaMean': round(float(np.mean([a.mean() for a in alphas])), 4),
              'boundaryConfidence': round(float(np.mean(boundary_scores)) if boundary_scores else 0.0, 4),
              'cleanPlateUnchangedShare': round(float(np.mean(hole_scores)) if hole_scores else 0, 4), 'seconds': round(time.time() - started, 2),
              'depthModel': (depth_meta or {}).get('depthModel'), 'depthProvider': depth_provider, 'depthMsPerFrame': (depth_meta or {}).get('depthMsPerFrame'), 'depthReason': depth_reason, 'depthFrames': [f.get('depth') for f in frames]}
    (out / 'worker-result.json').write_text(json.dumps(result, indent=1))
    print(json.dumps(result))


if __name__ == '__main__':
    main()
