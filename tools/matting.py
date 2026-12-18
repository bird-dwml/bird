#!/usr/bin/env python3
"""Background removal pipeline: BiRefNet-lite (MIT) ONNX, CPU, + post-processing.

Why not stock rembg birefnet-general-lite: its ONNX graph peaks >6 GB RAM on
this VM and gets OOM-killed. This uses a CPU graph conversion of the same
weights (strangelab/BiRefNet-lite-rembg-ONNX-CPU, MIT, sha256 verified
6f1c156e...bf506) which peaks ~1.8 GB / ~12 s per 1024x1024 on this VM.
RMBG-1.4/2.0 are NOT used: BRIA weights are non-commercial (CC BY-NC);
the workbench output goes into cultural-creative products.

Post-processing:
  - soft alpha cleanup (lift near-zero background haze to 0)
  - remove small specks, fill only small interior holes (leg gaps are real
    holes and must survive)
  - green despill restricted to the alpha edge band, so teal feathers
    inside the subject are untouched

Usage (venv has onnxruntime/numpy/pillow/scipy; model stays local, 175MB,
not in repo; override with --model or $MATTING_MODEL):
  ~/workspace/tools/matting-venv/bin/python tools/matting.py in.png out.webp

Maker rule (2026-12-18, user-approved): ALL workbench background removal
(portraits, views, annotation edits, extracted animation frames) goes through
this BiRefNet pipeline. Chroma-key / flood-fill removal is retired for stills
(it ate white plumage); green-screen generation may remain as a backdrop for
video, but the alpha must come from here. If the model/venv is missing, fail
loudly and write the board error - do NOT silently fall back to chroma key.
"""
import argparse
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

import os
DEFAULT_MODEL = Path(os.environ.get(
    "MATTING_MODEL",
    Path.home() / "workspace/tools/matting-models/birefnet-general-lite-cpu.onnx"))


def predict_mask(img: Image.Image, model: Path, threads: int) -> np.ndarray:
    import onnxruntime as ort

    so = ort.SessionOptions()
    so.enable_cpu_mem_arena = False
    so.enable_mem_pattern = False
    so.intra_op_num_threads = threads
    so.inter_op_num_threads = 1
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    sess = ort.InferenceSession(str(model), sess_options=so, providers=["CPUExecutionProvider"])

    x = img.resize((1024, 1024), Image.BILINEAR)
    arr = np.asarray(x).astype(np.float32) / 255.0
    arr = (arr - np.array([0.485, 0.456, 0.406], dtype=np.float32)) / np.array(
        [0.229, 0.224, 0.225], dtype=np.float32
    )
    arr = np.transpose(arr, (2, 0, 1))[None].astype(np.float32)
    logits = sess.run(None, {sess.get_inputs()[0].name: arr})[0][0, 0]
    prob = 1.0 / (1.0 + np.exp(-logits))
    mask = Image.fromarray((prob * 255).astype(np.uint8)).resize(img.size, Image.LANCZOS)
    return np.asarray(mask).astype(np.float32) / 255.0


def cleanup_alpha(alpha: np.ndarray) -> np.ndarray:
    from scipy import ndimage

    # lift background haze, keep soft edges
    a = np.clip((alpha - 0.03) / 0.94, 0, 1)
    solid = a > 0.5
    h, w = solid.shape
    # remove specks (<0.02% of frame)
    lab, n = ndimage.label(solid)
    if n > 1:
        sizes = ndimage.sum_labels(solid, lab, range(1, n + 1))
        small = np.isin(lab, np.where(sizes < 0.0002 * h * w)[0] + 1)
        a[small] = 0
        solid = a > 0.5
    # fill only small interior holes (<0.05%): white-plumage pinholes yes,
    # the enclosed gap between legs/tail no
    filled = ndimage.binary_fill_holes(solid)
    holes = filled & ~solid
    lab, n = ndimage.label(holes)
    if n:
        sizes = ndimage.sum_labels(holes, lab, range(1, n + 1))
        small_holes = np.isin(lab, np.where(sizes < 0.0005 * h * w)[0] + 1)
        a[small_holes] = 1.0
    return a


def despill_green(rgb: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    """Cap green excess only in the semi-transparent / edge band."""
    out = rgb.astype(np.float32).copy()
    a_img = Image.fromarray((alpha * 255).astype(np.uint8))
    eroded = np.asarray(a_img.filter(ImageFilter.MinFilter(5))).astype(np.float32) / 255.0
    edge_band = (alpha > 0) & (eroded < 0.99)
    r, g, b = out[:, :, 0], out[:, :, 1], out[:, :, 2]
    excess = g - np.maximum(r, b)
    fix = edge_band & (excess > 12)
    g[fix] = np.maximum(r, b)[fix] + 12
    return np.clip(out, 0, 255).astype(np.uint8)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--model", default=str(DEFAULT_MODEL))
    ap.add_argument("--threads", type=int, default=2)
    ap.add_argument("--no-despill", action="store_true")
    args = ap.parse_args()

    model = Path(args.model)
    if not model.exists():
        print(f"model missing: {model}", file=sys.stderr)
        return 2
    img = Image.open(args.input).convert("RGB")
    t0 = time.time()
    alpha = cleanup_alpha(predict_mask(img, model, args.threads))
    rgb = np.asarray(img)
    if not args.no_despill:
        rgb = despill_green(rgb, alpha)
    rgba = np.dstack([rgb, (alpha * 255).astype(np.uint8)])
    out = Image.fromarray(rgba, "RGBA")
    if args.output.lower().endswith(".webp"):
        out.save(args.output, lossless=False, quality=92, method=6)
    else:
        out.save(args.output)
    print(f"{args.input} -> {args.output} {img.size} in {time.time()-t0:.1f}s "
          f"alpha>0.5 {float((alpha>0.5).mean()):.4f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
