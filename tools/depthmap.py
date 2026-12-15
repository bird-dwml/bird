#!/usr/bin/env python3
"""由去背立繪產生黑白深度灰階圖（UV 印刷立體浮雕用）。

原理：背景純黑（高度 0）；主體高度以 alpha 形狀的距離變換
（離邊緣越遠越高）做浮雕基底，疊加立繪明暗細節，
邊緣以 alpha 羽化平滑，避免浮雕邊緣陡直斷裂。

用法：python3 depthmap.py <透明立繪.png/webp> <輸出.png> [--detail 0.25]
"""
import argparse
import numpy as np
from PIL import Image, ImageFilter


def distance_transform(mask):
    """Chamfer 距離變換：每像素到最近背景像素的近似距離。"""
    h, w = mask.shape
    inf = float(h + w)
    d = np.where(mask, inf, 0.0).astype(np.float32)
    # forward pass
    for y in range(h):
        row = d[y]
        up = d[y - 1] if y else None
        for x in range(w):
            if row[x] == 0:
                continue
            best = row[x]
            if x:
                best = min(best, row[x - 1] + 1)
            if up is not None:
                best = min(best, up[x] + 1)
                if x:
                    best = min(best, up[x - 1] + 1.4142)
                if x + 1 < w:
                    best = min(best, up[x + 1] + 1.4142)
            row[x] = best
    # backward pass
    for y in range(h - 1, -1, -1):
        row = d[y]
        down = d[y + 1] if y + 1 < h else None
        for x in range(w - 1, -1, -1):
            if row[x] == 0:
                continue
            best = row[x]
            if x + 1 < w:
                best = min(best, row[x + 1] + 1)
            if down is not None:
                best = min(best, down[x] + 1)
                if x:
                    best = min(best, down[x - 1] + 1.4142)
                if x + 1 < w:
                    best = min(best, down[x + 1] + 1.4142)
            row[x] = best
    return d


def make_depthmap(src_path, detail=0.25):
    im = Image.open(src_path).convert("RGBA")
    arr = np.asarray(im).astype(np.float32)
    alpha = arr[:, :, 3] / 255.0
    mask = alpha > 0.04

    dist = distance_transform(mask)
    # 以 98 百分位正規化，避免尾羽等細長部位把主體壓扁；冪次讓隆起更飽滿
    scale = np.percentile(dist[mask], 98) if mask.any() else 1.0
    base = np.clip(dist / max(scale, 1.0), 0, 1) ** 0.65

    # 明暗細節：亮度平滑後正規化，暗部略低、亮部略高，保留羽毛層次
    lum = (0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]) / 255.0
    lum_img = Image.fromarray((lum * 255).astype(np.uint8)).filter(
        ImageFilter.GaussianBlur(2.2))
    lum_s = np.asarray(lum_img).astype(np.float32) / 255.0
    if mask.any():
        lo, hi = np.percentile(lum_s[mask], [5, 95])
        lum_n = np.clip((lum_s - lo) / max(hi - lo, 1e-6), 0, 1)
    else:
        lum_n = lum_s

    height = base * (1.0 - detail) + lum_n * detail * np.clip(base * 3, 0, 1)
    height = height * np.clip(alpha * 1.6, 0, 1)  # 邊緣羽化
    height[~mask] = 0.0

    out = Image.fromarray((np.clip(height, 0, 1) * 255).astype(np.uint8), mode="L")
    out = out.filter(ImageFilter.GaussianBlur(0.8))
    # 平滑後背景歸零，避免浮雕底面不平
    o = np.asarray(out).astype(np.float32)
    o[alpha < 0.02] = 0
    return Image.fromarray(o.astype(np.uint8), mode="L")


def main():
    ap = argparse.ArgumentParser(description="立繪 → 黑白深度灰階圖")
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--detail", type=float, default=0.25,
                    help="明暗細節權重 0~1（預設 0.25）")
    args = ap.parse_args()
    depth = make_depthmap(args.src, detail=args.detail)
    depth.save(args.dst)
    print(f"{args.dst} {depth.width}x{depth.height}")


if __name__ == "__main__":
    main()
