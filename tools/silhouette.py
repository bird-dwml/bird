#!/usr/bin/env python3
"""Transparent portrait -> SVG silhouette path.

Method (v2, 2026-12-18): Gaussian-blur the alpha channel and threshold at
128 so watercolour fringe / semi-transparent wash does not become jagged
spikes; label foreground AND background components so enclosed gaps
(e.g. between the legs, closed off by overlapping feet) are traced as
holes instead of being filled in; Douglas-Peucker simplification with a
size-relative tolerance; centripetal Catmull-Rom -> cubic Bezier smoothing
(no overshoot into narrow gaps). Render the path with fill-rule="evenodd".

Usage:
    python3 silhouette.py <transparent.png> [--eps 3.8] [--alpha 128] [--blur 1.5]
    python3 silhouette.py <transparent.png> --svg out.svg --fill "#22392f"

Default output: JSON {"viewBox","width","height","path","nodes","loops","holes"}.
"""
import argparse
import json
import sys

import numpy as np
from PIL import Image, ImageFilter


def label_components(mask, diagonal=False):
    """Run-length connected-component labelling. Returns (labels, areas)."""
    h, w = mask.shape
    labels = np.zeros((h, w), np.int32)
    parent = [0]

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[max(ra, rb)] = min(ra, rb)

    pad = 1 if diagonal else 0
    prev = []
    for y in range(h):
        xs = np.where(mask[y])[0]
        runs = []
        if len(xs):
            s = p = int(xs[0])
            for x in xs[1:]:
                x = int(x)
                if x > p + 1:
                    runs.append([s, p, 0])
                    s = x
                p = x
            runs.append([s, p, 0])
        for r in runs:
            lab = 0
            for pr in prev:
                if pr[1] + pad >= r[0] and pr[0] - pad <= r[1]:
                    if lab == 0:
                        lab = pr[2]
                    else:
                        union(lab, pr[2])
            if lab == 0:
                lab = len(parent)
                parent.append(lab)
            r[2] = lab
            labels[y, r[0]:r[1] + 1] = lab
        prev = runs
    uniq, counts = np.unique(labels[labels > 0], return_counts=True)
    rootmap, areas = {}, [0]
    for u, c in zip(uniq, counts):
        r = find(int(u))
        if r not in rootmap:
            rootmap[r] = len(areas)
            areas.append(0)
        areas[rootmap[r]] += int(c)
    lut = np.zeros(len(parent), np.int32)
    for u in uniq:
        lut[u] = rootmap[find(int(u))]
    return lut[labels], areas


def bridge_components(mask, fg, fg_areas):
    """Bridge large components split by erased white plumage.

    White feathers/neck bands are sometimes removed with the background,
    splitting e.g. head from body. Fill a trapezoid between the facing
    spans of the two components so the silhouette stays one bird. Only
    fires when a second component is >=5% of the largest and sits above/
    below it with substantial x-overlap; leg gaps (same component) and
    feather separations are untouched.
    """
    if len(fg_areas) < 3:
        return mask
    order = sorted(range(1, len(fg_areas)), key=lambda i: -fg_areas[i])
    main = order[0]
    out = mask.copy()
    for other in order[1:]:
        if fg_areas[other] < 0.05 * fg_areas[main]:
            continue
        boxes = {}
        for i in (main, other):
            ys, xs = np.where(fg == i)
            boxes[i] = (ys.min(), ys.max(), xs.min(), xs.max())
        top, bot = (main, other) if boxes[main][0] < boxes[other][0] else (other, main)
        ty0, ty1, tx0, tx1 = boxes[top]
        by0, by1, bx0, bx1 = boxes[bot]
        if by0 <= ty1:  # overlapping vertically: not a horizontal band split
            continue
        overlap = min(tx1, bx1) - max(tx0, bx0)
        if overlap < 0.3 * min(tx1 - tx0, bx1 - bx0):
            continue
        def span(comp, y):
            xs = np.where(fg[y] == comp)[0]
            return (xs.min(), xs.max()) if len(xs) else None
        # widest span near the facing edge (last row may be a fringe tip)
        top_span = max((span(top, y) for y in range(max(ty0, ty1 - 30), ty1 + 1)
                        if span(top, y)), key=lambda sp: sp[1] - sp[0],
                       default=(tx0, tx1))
        # bottom span where the body is continuous across (below the
        # erased band's curved lower edge), not its first narrow row
        target_y = by0
        for y in range(by0, min(by1, by0 + max(60, (by1 - by0) // 4))):
            xs = np.where(fg[y] == bot)[0]
            if len(xs) and len(xs) > 0.92 * (xs.max() - xs.min() + 1) \
                    and xs.max() - xs.min() > 0.75 * (bx1 - bx0):
                target_y = y
                break
        bot_span = span(bot, target_y) or (bx0, bx1)
        y_start = max(ty0, ty1 - 20)  # overlap into the top component
        for y in range(y_start, target_y + 1):
            t = (y - y_start) / max(1, target_y - y_start)
            x0 = int(round(top_span[0] + (bot_span[0] - top_span[0]) * t))
            x1 = int(round(top_span[1] + (bot_span[1] - top_span[1]) * t))
            out[y, x0:x1 + 1] = True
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
    """Iterative Douglas-Peucker on a closed contour.

    Split the ring at the point farthest from pts[0] first, otherwise DP
    treats the ring as an open polyline whose endpoints coincide and can
    cut across narrow concave notches (leg gap, feather separations).
    """
    if len(pts) <= 4:
        return pts
    arr = np.array(pts, float)
    k = int(np.argmax(np.hypot(*(arr - arr[0]).T)))
    if k == 0:
        return pts
    return _dp(pts[:k + 1], eps)[:-1] + _dp(pts[k:] + [pts[0]], eps)[:-1]


def _dp(pts, eps):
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


def smooth_loop(pts):
    """Closed centripetal Catmull-Rom spline as cubic Bezier segments."""
    P = [np.array(p, float) for p in pts]
    n = len(P)
    if n < 3:
        return ""
    parts = [f"M {P[0][0]:.1f} {P[0][1]:.1f}"]
    for i in range(n):
        p0, p1, p2, p3 = P[i - 1], P[i], P[(i + 1) % n], P[(i + 2) % n]
        t0 = 0.0
        t1 = t0 + max(np.hypot(*(p1 - p0)), 1e-6) ** 0.5
        t2 = t1 + max(np.hypot(*(p2 - p1)), 1e-6) ** 0.5
        t3 = t2 + max(np.hypot(*(p3 - p2)), 1e-6) ** 0.5
        m1 = (p1 - p0) / (t1 - t0) - (p2 - p0) / (t2 - t0) + (p2 - p1) / (t2 - t1)
        m2 = (p2 - p1) / (t2 - t1) - (p3 - p1) / (t3 - t1) + (p3 - p2) / (t3 - t2)
        c1 = p1 + m1 * (t2 - t1) / 3
        c2 = p2 - m2 * (t2 - t1) / 3
        parts.append(
            f"C {c1[0]:.1f} {c1[1]:.1f} {c2[0]:.1f} {c2[1]:.1f} {p2[0]:.1f} {p2[1]:.1f}"
        )
    return " ".join(parts) + " Z"


def silhouette(image_path, eps=None, alpha=128, blur=None):
    im = Image.open(image_path).convert("RGBA")
    w, h = im.size
    longest = max(w, h)
    if eps is None:
        eps = max(2.0, min(4.0, longest * 0.0028))
    if blur is None:
        blur = max(0.9, min(1.8, longest / 900))
    a = im.split()[3]
    if blur > 0:
        a = a.filter(ImageFilter.GaussianBlur(blur))
    mask = np.array(a) > alpha
    if not mask.any():
        raise ValueError("no opaque pixels above alpha threshold")
    fg, fg_areas = label_components(mask, diagonal=True)
    mask = bridge_components(mask, fg, fg_areas)
    fg, fg_areas = label_components(mask, diagonal=True)
    bg, bg_areas = label_components(~mask, diagonal=False)
    border = set(np.unique(np.concatenate(
        [bg[0], bg[-1], bg[:, 0], bg[:,-1]])).tolist()) - {0}
    min_fg = max(150, mask.size * 0.001)
    min_hole = max(50, mask.size * 0.00008)
    largest = int(np.argmax(fg_areas[1:])) + 1
    loops = []  # (area, is_hole, simplified points)
    for i in range(1, len(fg_areas)):
        if fg_areas[i] >= min_fg or i == largest:
            loops.append((fg_areas[i], False,
                          simplify(trace_boundary(fg == i), eps)))
    for i in range(1, len(bg_areas)):
        if i not in border and bg_areas[i] >= min_hole:
            loops.append((bg_areas[i], True,
                          simplify(trace_boundary(bg == i), eps)))
    loops.sort(key=lambda t: -t[0])
    path = " ".join(smooth_loop(pts) for _, _, pts in loops if len(pts) >= 3)
    return {
        "viewBox": f"0 0 {w} {h}",
        "width": w,
        "height": h,
        "path": path,
        "nodes": sum(len(pts) for _, _, pts in loops),
        "loops": len(loops),
        "holes": sum(1 for _, hole, _ in loops if hole),
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("image")
    ap.add_argument("--eps", type=float, default=None,
                    help="simplification tolerance px (default: size-relative)")
    ap.add_argument("--alpha", type=int, default=128, help="alpha threshold 0-255")
    ap.add_argument("--blur", type=float, default=None,
                    help="alpha blur radius px (default: size-relative, 0=off)")
    ap.add_argument("--svg", help="also write a standalone SVG file here")
    ap.add_argument("--fill", default="#22392f")
    ap.add_argument("--stroke", default="none")
    ap.add_argument("--stroke-width", type=float, default=3)
    args = ap.parse_args()
    result = silhouette(args.image, args.eps, args.alpha, args.blur)
    if args.svg:
        svg = (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{result["viewBox"]}" '
            f'width="{result["width"]}" height="{result["height"]}">'
            f'<path d="{result["path"]}" fill="{args.fill}" fill-rule="evenodd" '
            f'stroke="{args.stroke}" stroke-width="{args.stroke_width}" '
            f'stroke-linejoin="round"/></svg>'
        )
        with open(args.svg, "w") as f:
            f.write(svg)
    json.dump(result, sys.stdout, ensure_ascii=False)
    print()


if __name__ == "__main__":
    main()
