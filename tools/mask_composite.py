#!/usr/bin/env python3
"""圈選批註遮罩合成：裁切修補 + 羽化合成，圈外零變化。

背景：批註修改若整張重生成，未圈處也會微變。本工具把修改限制在圈選遮罩內：
prepare 裁出「遮罩 + 上下文邊距」的裁切圖給生成端修補，composite 再把修補後
裁切圖羽化合成回原圖。羽化採「向內羽化」：權重只在遮罩內由邊緣 0 漸升至
核心 1，遮罩外權重恆為 0，因此遮罩外（含羽化帶外）每一像素與原圖逐像素
相同，composite 會自動驗證並輸出報告（圈外變更像素數與最大差異必須為 0）。

用法：
    # 1) 準備裁切（遮罩圖 / bbox / 多邊形 / 前端筆跡 JSON 擇一）
    python3 mask_composite.py prepare 原圖.png --mask 遮罩.png --out-dir jobs/xxx
    python3 mask_composite.py prepare 原圖.png --spec spec.json --out-dir jobs/xxx
        spec.json 例：{"polygon": [[x,y],...]}            # 像素座標
                      {"polygons": [[[x,y],...], ...]}
                      {"bbox": [x0,y0,x1,y1]}               # x1,y1 不含
                      {"bbox": {"x":..,"y":..,"width":..,"height":..}}
                      {"normalized": true, "polygon": [[0..1,0..1],...]}
                      {"strokes": [{"points": [[0..1,0..1],...]}]}  # 前端筆跡，正規化座標，閉合填滿
    # 2) 生成端修補裁切圖後合成回原圖（自動驗證圈外零變化）
    python3 mask_composite.py composite 原圖.png 修補裁切.png \
        --meta jobs/xxx/<prefix>_meta.json --out 結果.png
    # 3) 獨立驗證任意結果圖
    python3 mask_composite.py verify 原圖.png 結果.png --meta <prefix>_meta.json

prepare 輸出（prefix 預設 <原圖名>_patch）：
    <prefix>_crop.png         含上下文邊距的裁切圖（送生成端修補這張）
    <prefix>_crop_mask.png    裁切座標系遮罩（白=可改，黑=不可改）
    <prefix>_crop_overlay.png 裁切圖 + 遮罩紅色半透明覆蓋（給人/生成端看範圍）
    <prefix>_meta.json        座標、邊距、羽化半徑，內嵌裁切遮罩 base64（自包含）

RGBA：alpha 一併合成（premultiplied 交叉淡化，避免透明區 RGB 溢色成光暈）。
修補圖若無 alpha（生成端回傳不透明圖），預設沿用原圖裁切區 alpha
（--patch-alpha auto）；要改輪廓（增刪羽毛等）修補圖必須先去背成透明圖，
或明確指定 --patch-alpha opaque。修補圖尺寸與裁切不同時自動 Lanczos 縮放
並記入報告（生成端常回傳不同解析度）。

只依賴 Pillow + numpy。
"""
import argparse
import base64
import io
import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

TOOL = "mask_composite"
VERSION = 1


# ---------------------------------------------------------------- 基本工具
def load_image(path):
    """回傳 (PIL Image RGBA 或 RGB, has_alpha)。原圖有 alpha 通道才保留。"""
    im = Image.open(path)
    im.load()
    has_alpha = im.mode in ("RGBA", "LA", "PA") or (
        im.mode == "P" and "transparency" in im.info)
    return (im.convert("RGBA") if has_alpha else im.convert("RGB")), has_alpha


def mask_from_image(path, size):
    im = Image.open(path)
    im.load()
    if im.size != size:
        raise SystemExit(f"遮罩尺寸 {im.size} 與原圖 {size} 不符")
    arr = np.asarray(im.convert("RGBA")).astype(np.float32)
    lum = arr[..., :3].max(axis=2)
    alpha = arr[..., 3]
    # 白色畫在透明底上時以 alpha 加權；不透明遮罩 alpha 全 255 不受影響
    val = lum * alpha / 255.0 if alpha.min() < 255 else lum
    return val >= 128


def _scale_pts(pts, size, normalized):
    w, h = size
    out = []
    for p in pts:
        x, y = float(p[0]), float(p[1])
        if normalized:
            x, y = x * w, y * h
        out.append((x, y))
    return out


def mask_from_spec(spec, size):
    """spec: dict，支援 polygon/polygons/bbox/strokes。回傳 (bool mask, 說明)。"""
    w, h = size
    canvas = Image.new("L", size, 0)
    dr = ImageDraw.Draw(canvas)
    normalized = bool(spec.get("normalized", False))
    kinds = []
    if "bbox" in spec:
        b = spec["bbox"]
        if isinstance(b, dict):
            x0, y0 = float(b["x"]), float(b["y"])
            x1, y1 = x0 + float(b["width"]), y0 + float(b["height"])
        else:
            x0, y0, x1, y1 = (float(v) for v in b[:4])
        if normalized:
            x0, x1, y0, y1 = x0 * w, x1 * w, y0 * h, y1 * h
        # bbox 為 [x0,y0,x1,y1) 半開區間；PIL rectangle 含尾端，故 -1
        dr.rectangle([x0, y0, x1 - 1, y1 - 1], fill=255)
        kinds.append("bbox")
    polys = []
    if "polygon" in spec:
        polys.append(spec["polygon"])
    polys += spec.get("polygons", [])
    for poly in polys:
        pts = _scale_pts(poly, size, normalized)
        if len(pts) >= 3:
            dr.polygon(pts, fill=255)
            kinds.append("polygon")
    for st in spec.get("strokes", []):
        # 前端筆跡 points 為正規化座標（pos() 回傳 0..1）；圈選是閉合迴路，填滿內部
        pts = _scale_pts(st["points"], size, spec.get("normalized", True))
        if len(pts) >= 3:
            dr.polygon(pts, fill=255)
            kinds.append("stroke-loop")
    if not kinds:
        raise SystemExit("spec JSON 需含 bbox / polygon / polygons / strokes 之一")
    return np.asarray(canvas) >= 128, "+".join(sorted(set(kinds)))


def fill_holes(mask):
    """填滿被遮罩完全包圍的洞（遮罩只有描邊、未填滿時用）。"""
    h, w = mask.shape
    outside = np.zeros_like(mask)
    stack = [(0, x) for x in range(w)] + [(h - 1, x) for x in range(w)] + \
            [(y, 0) for y in range(h)] + [(y, w - 1) for y in range(h)]
    stack = [(y, x) for y, x in stack if not mask[y, x]]
    for y, x in stack:
        outside[y, x] = True
    while stack:
        y, x = stack.pop()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and not mask[ny, nx] and not outside[ny, nx]:
                outside[ny, nx] = True
                stack.append((ny, nx))
    return ~outside


def dilate(mask, px):
    if px <= 0:
        return mask
    im = Image.fromarray((mask * 255).astype(np.uint8), "L")
    im = im.filter(ImageFilter.MaxFilter(2 * px + 1))
    return np.asarray(im) >= 128


def mask_bbox(mask):
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        raise SystemExit("遮罩為空（沒有任何可改像素）")
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def feather_weight(mask, feather):
    """向內羽化權重：遮罩外恆 0；邊緣內側漸升，距邊緣約 feather px 處達 1。

    以 Gaussian blur 估計距邊緣距離：直邊內側 blur 值 = Φ(d/σ)，取
    w = clip((blur-0.5)*2) 使邊緣處 w≈0、d≈feather 處 w≈1（σ=feather/2）。
    遮罩太薄、核心達不到 1 時等比放大，保證核心完全採用修補圖。
    """
    if feather <= 0:
        return mask.astype(np.float32), False
    im = Image.fromarray((mask * 255).astype(np.uint8), "L")
    blurred = np.asarray(
        im.filter(ImageFilter.GaussianBlur(feather / 2.0))).astype(np.float32) / 255.0
    w = np.clip((blurred - 0.5) * 2.0, 0.0, 1.0)
    w[~mask] = 0.0  # 保證：遮罩外權重精確為 0
    adjusted = False
    wmax = float(w.max()) if w.size else 0.0
    if 0.0 < wmax < 0.98:
        w = np.clip(w / wmax, 0.0, 1.0)
        w[~mask] = 0.0
        adjusted = True
    return w.astype(np.float32), adjusted


def png_base64(im):
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


# ---------------------------------------------------------------- prepare
def cmd_prepare(args):
    src, has_alpha = load_image(args.original)
    size = src.size
    if args.mask:
        mask = mask_from_image(args.mask, size)
        mask_source = {"kind": "mask-image", "file": os.path.basename(args.mask)}
    else:
        with open(args.spec, encoding="utf-8") as f:
            spec = json.load(f)
        mask, kind = mask_from_spec(spec, size)
        mask_source = {"kind": kind, "file": os.path.basename(args.spec)}
    if args.fill_holes:
        mask = fill_holes(mask)
    if args.expand:
        mask = dilate(mask, args.expand)
    x0, y0, x1, y1 = mask_bbox(mask)
    mw, mh = x1 - x0, y1 - y0
    margin = args.margin if args.margin is not None else max(48, round(max(mw, mh) * 0.25))
    feather = args.feather if args.feather is not None else int(
        max(4, min(24, round(min(mw, mh) * 0.04))))
    cx0, cy0 = max(0, x0 - margin), max(0, y0 - margin)
    cx1, cy1 = min(size[0], x1 + margin), min(size[1], y1 + margin)
    crop = src.crop((cx0, cy0, cx1, cy1))
    crop_mask = mask[cy0:cy1, cx0:cx1]
    crop_mask_im = Image.fromarray((crop_mask * 255).astype(np.uint8), "L")

    os.makedirs(args.out_dir, exist_ok=True)
    prefix = args.prefix or (os.path.splitext(os.path.basename(args.original))[0] + "_patch")
    files = {
        "crop": f"{prefix}_crop.png",
        "crop_mask": f"{prefix}_crop_mask.png",
        "crop_overlay": f"{prefix}_crop_overlay.png",
        "meta": f"{prefix}_meta.json",
    }
    crop.save(os.path.join(args.out_dir, files["crop"]))
    crop_mask_im.save(os.path.join(args.out_dir, files["crop_mask"]))
    overlay = crop.convert("RGBA")
    tint = np.zeros((crop.height, crop.width, 4), np.uint8)
    tint[..., 0] = 229
    tint[..., 1] = 50
    tint[..., 2] = 45
    tint[..., 3] = (crop_mask * 110).astype(np.uint8)
    overlay.alpha_composite(Image.fromarray(tint, "RGBA"))
    # 遮罩邊界描線，方便看清羽化帶位置
    edge = crop_mask & dilate(~crop_mask, 1)  # 遮罩內側 1px 邊界
    ov = np.asarray(overlay).copy()
    ov[edge] = [229, 50, 45, 255]
    Image.fromarray(ov, "RGBA").save(os.path.join(args.out_dir, files["crop_overlay"]))

    meta = {
        "tool": TOOL,
        "version": VERSION,
        "source": {"file": os.path.basename(args.original),
                   "size": list(size), "mode": src.mode, "has_alpha": has_alpha},
        "mask_source": mask_source,
        "coordinate_system": "pixel, origin top-left, boxes are [x0,y0,x1,y1) half-open",
        "mask_bbox": [x0, y0, x1, y1],
        "crop_box": [cx0, cy0, cx1, cy1],
        "crop_size": [cx1 - cx0, cy1 - cy0],
        "margin_px": {"requested": margin, "left": x0 - cx0, "top": y0 - cy0,
                      "right": cx1 - x1, "bottom": cy1 - y1},
        "feather_radius_px": feather,
        "feather_mode": "inward (weight 0 outside mask, rises to 1 inside)",
        "expand_px": args.expand,
        "fill_holes": bool(args.fill_holes),
        "mask_pixels": int(mask.sum()),
        "files": files,
        "crop_mask_png_base64": png_base64(crop_mask_im),
        "guarantee": "composite 後遮罩外（含羽化帶外）像素與原圖逐像素相同",
    }
    meta_path = os.path.join(args.out_dir, files["meta"])
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    print(json.dumps({"out_dir": args.out_dir, "files": files,
                      "mask_bbox": meta["mask_bbox"], "crop_box": meta["crop_box"],
                      "crop_size": meta["crop_size"], "margin_px": meta["margin_px"],
                      "feather_radius_px": feather,
                      "mask_pixels": meta["mask_pixels"]}, ensure_ascii=False, indent=2))
    return 0


# ---------------------------------------------------------------- composite / verify
def load_meta_mask(meta, meta_path, mask_override):
    """取得裁切座標系遮罩：--mask 優先，其次 meta 內嵌 base64，再其次同目錄檔案。"""
    crop_size = tuple(meta["crop_size"])
    if mask_override:
        im = Image.open(mask_override).convert("L")
    elif meta.get("crop_mask_png_base64"):
        im = Image.open(io.BytesIO(base64.b64decode(meta["crop_mask_png_base64"]))).convert("L")
    else:
        p = os.path.join(os.path.dirname(os.path.abspath(meta_path)),
                         meta["files"]["crop_mask"])
        im = Image.open(p).convert("L")
    if im.size != crop_size:
        raise SystemExit(f"裁切遮罩尺寸 {im.size} 與 meta crop_size {crop_size} 不符")
    return np.asarray(im) >= 128


def verify_arrays(orig, out, full_mask, crop_box):
    diff = np.abs(out.astype(np.int16) - orig.astype(np.int16))
    changed = diff.max(axis=2) > 0
    cx0, cy0, cx1, cy1 = crop_box
    in_crop = np.zeros(full_mask.shape, bool)
    in_crop[cy0:cy1, cx0:cx1] = True
    outside = ~full_mask
    return {
        "outside_mask_changed_pixels": int((changed & outside).sum()),
        "outside_mask_max_abs_diff": int(diff[outside].max()) if outside.any() else 0,
        "outside_crop_changed_pixels": int((changed & ~in_crop).sum()),
        "mask_pixels": int(full_mask.sum()),
        "inside_mask_changed_pixels": int((changed & full_mask).sum()),
        "inside_mask_max_abs_diff": int(diff[full_mask].max()) if full_mask.any() else 0,
        "inside_mask_mean_abs_diff": round(float(diff[full_mask].mean()), 3)
        if full_mask.any() else 0.0,
    }


def cmd_composite(args):
    with open(args.meta, encoding="utf-8") as f:
        meta = json.load(f)
    src, has_alpha = load_image(args.original)
    if list(src.size) != meta["source"]["size"]:
        raise SystemExit(f"原圖尺寸 {src.size} 與 meta source.size {meta['source']['size']} 不符"
                         "（meta 必須由同一張原圖 prepare 產生）")
    crop_box = meta["crop_box"]
    cx0, cy0, cx1, cy1 = crop_box
    crop_w, crop_h = cx1 - cx0, cy1 - cy0
    mask = load_meta_mask(meta, args.meta, args.mask)
    feather = args.feather if args.feather is not None else meta["feather_radius_px"]
    weight, feather_adjusted = feather_weight(mask, feather)

    patch_raw = Image.open(args.patch)
    patch_raw.load()
    patch_size = patch_raw.size
    patch_has_alpha = patch_raw.mode in ("RGBA", "LA", "PA") or (
        patch_raw.mode == "P" and "transparency" in patch_raw.info)
    patch = patch_raw.convert("RGBA")
    resized = patch.size != (crop_w, crop_h)
    if resized:
        print(f"警告：修補圖 {patch.size} 與裁切 {(crop_w, crop_h)} 不同，"
              "Lanczos 縮放至裁切尺寸", file=sys.stderr)
        patch = patch.resize((crop_w, crop_h), Image.LANCZOS)

    orig_arr = np.asarray(src).astype(np.float32)
    crop_arr = orig_arr[cy0:cy1, cx0:cx1].copy()
    patch_arr = np.asarray(patch).astype(np.float32)
    # alpha 策略
    patch_alpha_min = int(patch_arr[..., 3].min())
    if not has_alpha:
        alpha_mode = "original-opaque (patch alpha used only to fade patch colour)"
    elif args.patch_alpha == "opaque":
        patch_arr[..., 3] = 255.0
        alpha_mode = "opaque (forced)"
    elif args.patch_alpha == "keep-original" or patch_alpha_min >= 250:
        patch_arr[..., 3] = crop_arr[..., 3]
        alpha_mode = ("keep-original (forced)" if args.patch_alpha == "keep-original"
                      else "keep-original (patch has no usable alpha)")
    else:
        alpha_mode = "patch alpha (patch is transparent-matted)"
    if not has_alpha and not patch_has_alpha:
        patch_arr[..., 3] = 255.0

    # premultiplied 交叉淡化（RGBA 一併合成；RGB 原圖視 alpha=255）
    if has_alpha:
        o = crop_arr
    else:
        o = np.dstack([crop_arr, np.full((crop_h, crop_w), 255.0, np.float32)])
    w = weight[..., None]
    o_pre = o.copy()
    p_pre = patch_arr.copy()
    o_pre[..., :3] *= o[..., 3:4] / 255.0
    p_pre[..., :3] *= patch_arr[..., 3:4] / 255.0
    blended_pre = o_pre * (1.0 - w) + p_pre * w
    out_crop = np.zeros_like(blended_pre)
    a = blended_pre[..., 3]
    nz = a > 0.5
    out_crop[..., 3] = a
    out_crop[..., :3][nz] = blended_pre[..., :3][nz] * 255.0 / a[nz][:, None]
    out_crop = np.clip(np.rint(out_crop), 0, 255)
    # 保證：權重 0 處精確複製原像素（不經浮點往返）
    zero = weight == 0.0
    out_crop[zero] = o[zero]

    out_arr = orig_arr.copy()
    out_arr[cy0:cy1, cx0:cx1] = out_crop[..., :4] if has_alpha else out_crop[..., :3]
    out_im = Image.fromarray(out_arr.astype(np.uint8), src.mode)
    out_im.save(args.out)

    full_mask = np.zeros(src.size[::-1], bool)
    full_mask[cy0:cy1, cx0:cx1] = mask
    report = verify_arrays(np.asarray(src), np.asarray(out_im), full_mask, crop_box)
    report.update({
        "tool": TOOL, "version": VERSION,
        "original": os.path.basename(args.original),
        "patch": os.path.basename(args.patch),
        "patch_size": list(patch_size), "patch_resized_to_crop": resized,
        "output": os.path.basename(args.out),
        "crop_box": crop_box, "feather_radius_px": feather,
        "feather_adjusted_thin_mask": feather_adjusted,
        "feather_band_pixels": int(((weight > 0) & (weight < 1)).sum()),
        "core_pixels_weight_1": int((weight >= 1).sum()),
        "alpha_mode": alpha_mode,
        "pass": report["outside_mask_changed_pixels"] == 0
        and report["outside_mask_max_abs_diff"] == 0
        and report["outside_crop_changed_pixels"] == 0,
    })
    report_path = args.report or (os.path.splitext(args.out)[0] + "_report.json")
    with open(report_path, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"報告：{report_path}", file=sys.stderr)
    return 0 if report["pass"] else 3


def cmd_verify(args):
    with open(args.meta, encoding="utf-8") as f:
        meta = json.load(f)
    orig, _ = load_image(args.original)
    out, _ = load_image(args.result)
    if orig.size != out.size or orig.mode != out.mode:
        raise SystemExit(f"原圖 {orig.size}/{orig.mode} 與結果 {out.size}/{out.mode} 不一致")
    mask = load_meta_mask(meta, args.meta, args.mask)
    cx0, cy0, cx1, cy1 = meta["crop_box"]
    full_mask = np.zeros(orig.size[::-1], bool)
    full_mask[cy0:cy1, cx0:cx1] = mask
    report = verify_arrays(np.asarray(orig), np.asarray(out), full_mask, meta["crop_box"])
    report["pass"] = (report["outside_mask_changed_pixels"] == 0
                      and report["outside_mask_max_abs_diff"] == 0)
    if args.report:
        with open(args.report, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["pass"] else 3


def main():
    ap = argparse.ArgumentParser(description="圈選批註遮罩合成（裁切修補＋向內羽化，圈外零變化）")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("prepare", help="原圖+遮罩/spec → 裁切圖+裁切遮罩+meta")
    p.add_argument("original")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--mask", help="與原圖同尺寸的遮罩圖（白=可改）")
    g.add_argument("--spec", help="bbox/polygon/strokes JSON")
    p.add_argument("--out-dir", required=True)
    p.add_argument("--prefix", help="輸出檔名前綴（預設 <原圖名>_patch）")
    p.add_argument("--margin", type=int, help="上下文邊距 px（預設 max(48, 遮罩長邊25%%)）")
    p.add_argument("--feather", type=int, help="羽化半徑 px（預設依遮罩短邊 4%%，夾 4..24）")
    p.add_argument("--expand", type=int, default=0,
                   help="遮罩先外擴 px 再羽化（修補需蓋過缺陷邊緣時用；保證範圍以擴後遮罩為準）")
    p.add_argument("--fill-holes", action="store_true",
                   help="遮罩只有描邊未填滿時，填滿被包圍的洞")
    p.set_defaults(fn=cmd_prepare)

    c = sub.add_parser("composite", help="原圖+修補裁切+meta → 羽化合成+驗證報告")
    c.add_argument("original")
    c.add_argument("patch", help="修補後裁切圖（尺寸不同會自動縮放）")
    c.add_argument("--meta", required=True)
    c.add_argument("--out", required=True)
    c.add_argument("--mask", help="裁切遮罩圖（預設用 meta 內嵌）")
    c.add_argument("--report", help="驗證報告路徑（預設 <out>_report.json）")
    c.add_argument("--feather", type=int, help="覆寫 meta 羽化半徑")
    c.add_argument("--patch-alpha", choices=["auto", "keep-original", "opaque"],
                   default="auto",
                   help="auto：修補圖有透明度就用其 alpha，否則沿用原圖 alpha")
    c.set_defaults(fn=cmd_composite)

    v = sub.add_parser("verify", help="驗證結果圖圈外是否零變化")
    v.add_argument("original")
    v.add_argument("result")
    v.add_argument("--meta", required=True)
    v.add_argument("--mask")
    v.add_argument("--report")
    v.set_defaults(fn=cmd_verify)

    args = ap.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
