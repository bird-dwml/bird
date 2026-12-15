#!/usr/bin/env python3
"""Transparent portrait -> SVG silhouette path.

Method: alpha threshold, keep largest connected component, Moore boundary
tracing, Douglas-Peucker simplification, Catmull-Rom -> cubic Bezier smoothing.

Usage:
    python3 silhouette.py <transparent.png> [--eps 1.6] [--alpha 40]
    python3 silhouette.py <transparent.png> --svg out.svg --fill "#22392f"

Default output: JSON {"viewBox","width","height","path","nodes"} on stdout.
"""
import argparse
import json
import sys
from collections import deque

import numpy as np
from PIL import Image


def largest_component(mask):
    h, w = mask.shape
    seen = np.zeros_like(mask, bool)
    best = []
    for y in range(h):
        for x0 in np.where(mask[y] & ~seen[y])[0]:
            if seen[y, x0]:
                continue
            q = deque([(y, int(x0))])
            seen[y, x0] = True
            comp = []
            while q:
                cy, cx = q.popleft()
                comp.append((cy, cx))
                for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    ny, nx = cy + dy, cx + dx
                    if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        q.append((ny, nx))
            if len(comp) > len(best):
                best = comp
    out = np.zeros_like(mask)
    for y, x in best:
        out[y, x] = True
    return out


def trace_boundary(m):
    """Moore boundary tracing on a padded mask; returns [(x, y), ...]."""
    m = np.pad(m, 1)
    h, w = m.shape
    ys, xs = np.where(m)
    sy, sx = int(ys.min()), int(xs[ys.argmin()])
    dirs = [(-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1)]
    contour = []
    cy, cx, back = sy, sx, 6
    for _ in range(4 * int(m.sum()) + 100):
        contour.append((cx - 1, cy - 1))
        found = False
        for i in range(8):
            d = (back + 1 + i) % 8
            dy, dx = dirs[d]
            ny, nx = cy + dy, cx + dx
            if 0 <= ny < h and 0 <= nx < w and m[ny, nx]:
                back = (d + 4) % 8
                cy, cx = ny, nx
                found = True
                break
        if not found or (cy, cx) == (sy, sx):
            break
    return contour


def simplify(pts, eps):
    """Iterative Douglas-Peucker."""
    if len(pts) <= 2:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    arr = np.array(pts, float)
    while stack:
        i0, i1 = stack.pop()
        if i1 - i0 < 2:
            continue
        p1, p2 = arr[i0], arr[i1]
        d = p2 - p1
        length = np.hypot(*d)
        seg = arr[i0 + 1:i1]
        if length == 0:
            dists = np.hypot(*(seg - p1).T)
        else:
            dists = np.abs(np.cross(d, seg - p1)) / length
        j = int(np.argmax(dists))
        if dists[j] > eps:
            k = i0 + 1 + j
            keep[k] = True
            stack.append((i0, k))
            stack.append((k, i1))
    return [p for p, k in zip(pts, keep) if k]


def smooth_path(pts):
    """Closed Catmull-Rom spline as cubic Bezier SVG path."""
    n = len(pts)
    parts = [f"M {pts[0][0]:.1f} {pts[0][1]:.1f}"]
    for i in range(n):
        p0 = np.array(pts[i - 1], float)
        p1 = np.array(pts[i], float)
        p2 = np.array(pts[(i + 1) % n], float)
        p3 = np.array(pts[(i + 2) % n], float)
        c1 = p1 + (p2 - p0) / 6
        c2 = p2 - (p3 - p1) / 6
        parts.append(
            f"C {c1[0]:.1f} {c1[1]:.1f} {c2[0]:.1f} {c2[1]:.1f} {p2[0]:.1f} {p2[1]:.1f}"
        )
    return " ".join(parts) + " Z"


def silhouette(image_path, eps=1.6, alpha=40):
    im = Image.open(image_path).convert("RGBA")
    w, h = im.size
    mask = np.array(im)[:, :, 3] > alpha
    if not mask.any():
        raise ValueError("no opaque pixels above alpha threshold")
    contour = trace_boundary(largest_component(mask))
    pts = simplify(contour, eps)
    return {
        "viewBox": f"0 0 {w} {h}",
        "width": w,
        "height": h,
        "path": smooth_path(pts),
        "nodes": len(pts),
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("image")
    ap.add_argument("--eps", type=float, default=1.6, help="simplification tolerance px")
    ap.add_argument("--alpha", type=int, default=40, help="alpha threshold 0-255")
    ap.add_argument("--svg", help="also write a standalone SVG file here")
    ap.add_argument("--fill", default="#22392f")
    ap.add_argument("--stroke", default="none")
    ap.add_argument("--stroke-width", type=float, default=3)
    args = ap.parse_args()
    result = silhouette(args.image, args.eps, args.alpha)
    if args.svg:
        svg = (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{result["viewBox"]}" '
            f'width="{result["width"]}" height="{result["height"]}">'
            f'<path d="{result["path"]}" fill="{args.fill}" stroke="{args.stroke}" '
            f'stroke-width="{args.stroke_width}" stroke-linejoin="round"/></svg>'
        )
        with open(args.svg, "w") as f:
            f.write(svg)
    json.dump(result, sys.stdout, ensure_ascii=False)
    print()


if __name__ == "__main__":
    main()
