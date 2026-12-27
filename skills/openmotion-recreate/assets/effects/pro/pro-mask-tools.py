#!/usr/bin/env python3
"""pro-mask-tools.py — portable QA + refinement for grayscale mask sequences.

Commands:
  audit  --masks DIR [--frames DIR] [--fg DIR] [--out report.json]
  refine --masks DIR --out DIR [--temporal 3] [--feather 1.0] [--close 5]
         [--fill-holes 400] [--skin-guard 0]

Masks are PNG sequences frame-0001.png... (0..255, white = selected).
audit exits nonzero when any frame fails (unless --no-fail).
"""
import argparse
import json
import sys
from pathlib import Path

import cv2
import numpy as np


def files(d):
    return sorted(p for p in Path(d).iterdir() if p.suffix.lower() in ('.png', '.jpg', '.jpeg'))


def threshold(m):
    return (m > 127).astype(np.uint8)


def holes(mask):
    """Count background components fully enclosed by the mask (small holes separately)."""
    inv = (1 - mask).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(inv, 8)
    total = 0
    for i in range(1, n):
        x, y, w, h, area = stats[i]
        if x == 0 or y == 0 or x + w >= mask.shape[1] or y + h >= mask.shape[0]:
            continue
        total += int(area)
    return total


def skin_pixels(bgr):
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    h = hsv[..., 0].astype(np.float32) / 179.0
    s = hsv[..., 1].astype(np.float32) / 255.0
    v = hsv[..., 2].astype(np.float32) / 255.0
    return (h < 0.055) & (s > 0.04) & (s < 0.25) & (v > 0.5)


def metrics(m, frame=None, alpha=None, prev=None):
    b = threshold(m)
    out = {'maskFrac': round(float(b.mean()), 4), 'holesPx': holes(b)}
    if prev is not None:
        inter = int((b & prev).sum())
        union = int((b | prev).sum())
        out['iouPrev'] = round(inter / union, 4) if union else 1.0
    if frame is not None:
        skin = skin_pixels(frame)
        n = int(b.sum())
        out['skinLeakFrac'] = round(float((b.astype(bool) & skin).sum() / n), 4) if n else 0.0
        if alpha is not None:
            fg = alpha > 127
            out['fgCoverage'] = round(float((b.astype(bool) & fg).sum() / max(1, int(fg.sum()))), 4)
    return out


def read_alpha(p):
    im = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    return None if im is None or im.ndim < 3 or im.shape[2] < 4 else im[..., 3]


def cmd_audit(a):
    mf, ff, gf = files(a.masks), (files(a.frames) if a.frames else None), (files(a.fg) if a.fg else None)
    rows = []
    prev = None
    for i, p in enumerate(mf):
        m = cv2.imread(str(p), cv2.IMREAD_GRAYSCALE)
        fe = cv2.imread(str(ff[i]), cv2.IMREAD_COLOR) if ff and i < len(ff) else None
        al = read_alpha(gf[i]) if gf and i < len(gf) else None
        met = metrics(m, fe, al, prev)
        fails = []
        if met['maskFrac'] < a.min_coverage:
            fails.append('LOW_COVERAGE')
        if met.get('skinLeakFrac', 0) > a.max_skin_leak:
            fails.append('SKIN_LEAK')
        if 'iouPrev' in met and met['iouPrev'] < a.min_iou:
            fails.append('TEMPORAL_JUMP')
        if met['holesPx'] > a.max_hole_px:
            fails.append('HOLES')
        rows.append({'frame': p.name, **met, 'fails': fails})
        prev = threshold(m)
    summary = {'frames': len(rows), 'failed': sum(1 for r in rows if r['fails']),
               'maxSkinLeakFrac': max((r.get('skinLeakFrac', 0) for r in rows), default=0),
               'minIouPrev': min((r.get('iouPrev', 1) for r in rows), default=1),
               'maxHolesPx': max((r['holesPx'] for r in rows), default=0)}
    report = {'schema': 'openmotion.mask-audit.v1', 'directory': str(Path(a.masks)), 'summary': summary, 'frames': rows}
    text = json.dumps(report, indent=1)
    if a.out:
        Path(a.out).write_text(text, encoding='utf-8')
    print(json.dumps(summary))
    if a.verbose:
        for r in rows:
            print(r['frame'], r['maskFrac'], r.get('skinLeakFrac'), r.get('iouPrev'), r['holesPx'], ','.join(r['fails']))
    return 0 if (a.no_fail or summary['failed'] == 0) else 1


def cmd_refine(a):
    mf = files(a.masks)
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    arr = [cv2.imread(str(p), cv2.IMREAD_GRAYSCALE).astype(np.float32) / 255.0 for p in mf]
    n = len(arr)
    for i in range(n):
        m = arr[i].copy()
        if a.temporal > 1:
            lo = max(0, i - a.temporal // 2); hi = min(n, i + a.temporal // 2 + 1)
            m = np.median(np.stack(arr[lo:hi]), axis=0).astype(np.float32)
        if a.close > 1:
            k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (a.close, a.close))
            m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, k)
        if a.fill_holes > 0:
            b = (m > .5).astype(np.uint8); inv = 1 - b; nn, lab, stats, _ = cv2.connectedComponentsWithStats(inv, 8)
            for j in range(1, nn):
                x, y, w, h, area = stats[j]
                if area <= a.fill_holes and x > 0 and y > 0 and x + w < m.shape[1] and y + h < m.shape[0]:
                    b[lab == j] = 1
            m = b.astype(np.float32)
        if a.feather > 0:
            m = cv2.GaussianBlur(m, (0, 0), a.feather)
        if a.skin_guard > 0 and a.frames:
            ff = files(a.frames); im = cv2.imread(str(ff[i]), cv2.IMREAD_COLOR); sk = skin_pixels(im).astype(np.float32)
            m = np.clip(m * (1 - sk * a.skin_guard), 0, 1)
        cv2.imwrite(str(out / mf[i].name), np.clip(m * 255, 0, 255).astype(np.uint8))
    print(json.dumps({'out': str(out), 'frames': n, 'temporal': a.temporal, 'close': a.close, 'fillHoles': a.fill_holes, 'feather': a.feather, 'skinGuard': a.skin_guard}))
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    au = sub.add_parser('audit', help='QA mask sequence')
    au.add_argument('--masks', required=True); au.add_argument('--frames'); au.add_argument('--fg'); au.add_argument('--out')
    au.add_argument('--min-coverage', type=float, default=0.005); au.add_argument('--max-skin-leak', type=float, default=0.03)
    au.add_argument('--min-iou', type=float, default=0.7); au.add_argument('--max-hole-px', type=int, default=400)
    au.add_argument('--no-fail', action='store_true'); au.add_argument('--verbose', action='store_true')
    au.set_defaults(fn=cmd_audit)
    rf = sub.add_parser('refine', help='clean/refine mask sequence')
    rf.add_argument('--masks', required=True); rf.add_argument('--out', required=True); rf.add_argument('--frames')
    rf.add_argument('--temporal', type=int, default=1); rf.add_argument('--close', type=int, default=0); rf.add_argument('--fill-holes', type=int, default=0)
    rf.add_argument('--feather', type=float, default=0.0); rf.add_argument('--skin-guard', type=float, default=0.0)
    rf.set_defaults(fn=cmd_refine)
    a = ap.parse_args(); sys.exit(a.fn(a))


if __name__ == '__main__':
    main()
