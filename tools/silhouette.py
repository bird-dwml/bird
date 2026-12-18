#!/usr/bin/env python3
"""Transparent portrait -> SVG silhouette path.

Method (v3, 2026-12-18, user-specified Inkscape workflow, automated):
Inkscape「描繪點陣圖 (Trace Bitmap) + 路徑聯集 (Path Union)」.

Trace Bitmap's single-scan engine is potrace (Inkscape bundles libpotrace;
its dialog has no CLI action), so tracing runs potrace 1.16 directly and
the union step runs the real Inkscape binary headless
(--actions="select-all;path-union"). Each foreground component is traced
as its own path object (holes kept as reversed subpaths so the union does
not fill leg gaps), then Inkscape unions them into one silhouette path.

Pre-processing keeps v2's fixes: Gaussian-blur alpha, threshold 128,
bridge components split by erased white plumage, drop specks, fill
pinholes. An extra size-relative mask blur (~3px at 1400px) smooths the
watercolour fringe before tracing; alphamax 1.33 / opttolerance 1.0.
Measured on 20 production assets: 173 nodes avg, IoU 0.9907 vs mask
(v2: 121 nodes, IoU 0.9794; potrace defaults: 300 nodes, IoU 0.9921).

Binaries: $POTRACE / ~/workspace/tools/potrace-1.16/bin/potrace / PATH;
$INKSCAPE / ~/workspace/tools/inkscape/squashfs-root/AppRun / PATH
(xvfb-run wrapped when no DISPLAY). If either is missing, falls back to
the v2 contour tracer and warns on stderr.

Usage:
    python3 silhouette.py <transparent.png> [--svg out.svg --fill "#22392f"]

Default output: JSON {"viewBox","width","height","path","nodes","loops","holes"}.
Render the path with fill-rule="evenodd".
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image, ImageFilter

ALPHAMAX = 1.33
OPTTOLERANCE = 1.0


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
    """Bridge large components split by erased white plumage (see v2)."""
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
        if by0 <= ty1:
            continue
        overlap = min(tx1, bx1) - max(tx0, bx0)
        if overlap < 0.3 * min(tx1 - tx0, bx1 - bx0):
            continue

        def span(comp, y):
            xs = np.where(fg[y] == comp)[0]
            return (xs.min(), xs.max()) if len(xs) else None

        top_span = max((span(top, y) for y in range(max(ty0, ty1 - 30), ty1 + 1)
                        if span(top, y)), key=lambda sp: sp[1] - sp[0],
                       default=(tx0, tx1))
        target_y = by0
        for y in range(by0, min(by1, by0 + max(60, (by1 - by0) // 4))):
            xs = np.where(fg[y] == bot)[0]
            if len(xs) and len(xs) > 0.92 * (xs.max() - xs.min() + 1) \
                    and xs.max() - xs.min() > 0.75 * (bx1 - bx0):
                target_y = y
                break
        bot_span = span(bot, target_y) or (bx0, bx1)
        y_start = max(ty0, ty1 - 20)
        for y in range(y_start, target_y + 1):
            t = (y - y_start) / max(1, target_y - y_start)
            x0 = int(round(top_span[0] + (bot_span[0] - top_span[0]) * t))
            x1 = int(round(top_span[1] + (bot_span[1] - top_span[1]) * t))
            out[y, x0:x1 + 1] = True
    return out


def prepare_mask(image_path, alpha=128):
    im = Image.open(image_path).convert("RGBA")
    w, h = im.size
    longest = max(w, h)
    blur = max(0.9, min(1.8, longest / 900))
    a = im.split()[3].filter(ImageFilter.GaussianBlur(blur))
    mask = np.array(a) > alpha
    if not mask.any():
        raise ValueError("no opaque pixels above alpha threshold")
    fg, fg_areas = label_components(mask, diagonal=True)
    mask = bridge_components(mask, fg, fg_areas)
    # extra smoothing blur so potrace does not chase watercolour fringe
    extra = max(1.5, min(3.5, longest * 0.0022))
    smooth = Image.fromarray((mask * 255).astype(np.uint8)).filter(
        ImageFilter.GaussianBlur(extra))
    mask = np.array(smooth) > 128
    fg, fg_areas = label_components(mask, diagonal=True)
    mask = bridge_components(mask, fg, fg_areas)
    fg, fg_areas = label_components(mask, diagonal=True)
    min_fg = max(150, mask.size * 0.001)
    largest = int(np.argmax(fg_areas[1:])) + 1
    keep = np.zeros_like(mask)
    components = []
    for i in range(1, len(fg_areas)):
        if fg_areas[i] >= min_fg or i == largest:
            keep |= fg == i
            components.append(i)
    mask = keep
    bg, bg_areas = label_components(~mask, diagonal=False)
    border = set(np.unique(np.concatenate(
        [bg[0], bg[-1], bg[:, 0], bg[:, -1]])).tolist()) - {0}
    min_hole = max(50, mask.size * 0.00008)
    for i in range(1, len(bg_areas)):
        if i not in border and bg_areas[i] < min_hole:
            mask |= bg == i
    fg, fg_areas = label_components(mask, diagonal=True)
    components = [i for i in range(1, len(fg_areas))
                  if fg_areas[i] >= min_fg or i == largest]
    return mask, fg, components, w, h


def find_binary(env, candidates, name):
    if os.environ.get(env):
        return os.environ[env]
    for c in candidates:
        p = os.path.expanduser(c)
        if os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return shutil.which(name)


def potrace_path(potrace, mask, tmpdir, tag):
    """Trace one component mask; return absolute M/L/C/Z path in image px."""
    h, w = mask.shape
    pbm = os.path.join(tmpdir, f"{tag}.pbm")
    svg = os.path.join(tmpdir, f"{tag}.svg")
    with open(pbm, "wb") as f:
        f.write(f"P4\n{w} {h}\n".encode())
        f.write(np.packbits(mask, axis=1).tobytes())
    subprocess.run(
        [potrace, "-s", "--flat", "-W", f"{w}pt", "-H", f"{h}pt",
         "--alphamax", str(ALPHAMAX), "--opttolerance", str(OPTTOLERANCE),
         "--turdsize", "2", "-o", svg, pbm],
        check=True, capture_output=True, timeout=120)
    text = open(svg).read()
    d = " ".join(re.search(r'<path d="([^"]+)"', text, re.S).group(1).split())
    return normalize_path(d, w, h, potrace_coords=True)


def normalize_path(d, w, h, potrace_coords=False):
    """Parse an SVG path (M/m/L/l/H/h/V/v/C/c/Z/z) to absolute M/L/C/Z.

    potrace_coords: input is potrace's x10, y-flipped relative path.
    """
    toks = re.findall(r"[MLCcZzHhVvm]|-?\d*\.?\d+(?:e-?\d+)?", d)
    i = 0
    cmd = None
    x = y = sx = sy = 0.0
    out = []

    def T(px, py):
        if potrace_coords:
            return (px / 10, h - py / 10)
        return (px, py)

    def fmt(p):
        return f"{p[0]:.1f} {p[1]:.1f}"

    while i < len(toks):
        if re.match(r"[MLCcZzHhVvm]", toks[i]):
            cmd = toks[i]
            i += 1
            continue
        if cmd in ("M", "m"):
            dx, dy = float(toks[i]), float(toks[i + 1])
            i += 2
            if cmd == "m":
                x, y = x + dx, y + dy
            else:
                x, y = dx, dy
            sx, sy = x, y
            out.append(f"M {fmt(T(x, y))}")
            cmd = "l" if cmd == "m" else "L"
        elif cmd in ("L", "l"):
            dx, dy = float(toks[i]), float(toks[i + 1])
            i += 2
            if cmd == "l":
                x, y = x + dx, y + dy
            else:
                x, y = dx, dy
            out.append(f"L {fmt(T(x, y))}")
        elif cmd in ("H", "h"):
            v = float(toks[i])
            i += 1
            x = x + v if cmd == "h" else v
            out.append(f"L {fmt(T(x, y))}")
        elif cmd in ("V", "v"):
            v = float(toks[i])
            i += 1
            y = y + v if cmd == "v" else v
            out.append(f"L {fmt(T(x, y))}")
        elif cmd in ("C", "c"):
            v = [float(t) for t in toks[i:i + 6]]
            i += 6
            if cmd == "c":
                c1 = (x + v[0], y + v[1])
                c2 = (x + v[2], y + v[3])
                x, y = x + v[4], y + v[5]
            else:
                c1, c2 = (v[0], v[1]), (v[2], v[3])
                x, y = v[4], v[5]
            out.append(f"C {fmt(T(*c1))} {fmt(T(*c2))} {fmt(T(x, y))}")
        elif cmd in ("Z", "z"):
            out.append("Z")
            x, y = sx, sy
            cmd = None
        else:
            i += 1
    if out and out[-1] != "Z":
        out.append("Z")
    return " ".join(out)


def inkscape_union(inkscape, paths, w, h, tmpdir):
    """Path Union in real Inkscape (headless). Returns normalized path."""
    src = os.path.join(tmpdir, "union-in.svg")
    dst = os.path.join(tmpdir, "union-out.svg")
    body = "\n".join(
        f'<path id="p{k}" fill-rule="evenodd" d="{p}"/>'
        for k, p in enumerate(paths))
    with open(src, "w") as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" '
                f'height="{h}" viewBox="0 0 {w} {h}">{body}</svg>')
    cmd = [inkscape, "--with-gui", "--batch-process", src,
           f"--actions=select-all;path-union;export-filename:{dst};"
           "export-plain-svg;export-do"]
    if not os.environ.get("DISPLAY") and shutil.which("xvfb-run"):
        cmd = ["xvfb-run", "-a"] + cmd
    env = dict(os.environ, LC_ALL="C", LANG="C")
    subprocess.run(cmd, check=True, capture_output=True, timeout=180, env=env)
    text = open(dst).read()
    ds = re.findall(r'<path[^>]*\bd="([^"]+)"', text, re.S)
    if not ds:
        raise RuntimeError("Inkscape union produced no path")
    return " ".join(normalize_path(" ".join(d.split()), w, h) for d in ds)


def path_stats(path):
    subpaths = [s for s in path.split("M ") if s.strip()]
    nodes = path.count("C ") + path.count("L ")
    # holes = subpaths wound opposite to the largest subpath
    areas = []
    for s in subpaths:
        pts = [(float(a), float(b)) for a, b in
               re.findall(r"[ML] (-?\d+\.?\d*) (-?\d+\.?\d*)", "M " + s)]
        # include curve endpoints
        pts += [(float(a), float(b)) for a, b in
                re.findall(r"C -?\d+\.?\d* -?\d+\.?\d* -?\d+\.?\d* -?\d+\.?\d* "
                           r"(-?\d+\.?\d*) (-?\d+\.?\d*)", s)]
        area = 0.0
        for (x1, y1), (x2, y2) in zip(pts, pts[1:] + pts[:1]):
            area += x1 * y2 - x2 * y1
        areas.append(area / 2)
    holes = 0
    if areas:
        main_sign = 1 if max(areas, key=abs) >= 0 else -1
        holes = sum(1 for a in areas if a * main_sign < 0)
    return nodes, len(subpaths), holes


def silhouette(image_path, alpha=128):
    mask, fg, components, w, h = prepare_mask(image_path, alpha)
    potrace = find_binary(
        "POTRACE", ["~/workspace/tools/potrace-1.16/bin/potrace"], "potrace")
    inkscape = find_binary(
        "INKSCAPE", ["~/workspace/tools/inkscape/squashfs-root/AppRun"],
        "inkscape")
    if not potrace or not inkscape:
        print(f"warning: potrace={potrace} inkscape={inkscape}; "
              "falling back to v2 contour tracer", file=sys.stderr)
        return silhouette_v2(mask, fg, components, w, h)
    with tempfile.TemporaryDirectory() as tmpdir:
        paths = []
        for k, comp in enumerate(components):
            paths.append(potrace_path(potrace, fg == comp, tmpdir, f"c{k}"))
        path = inkscape_union(inkscape, paths, w, h, tmpdir)
    nodes, loops, holes = path_stats(path)
    return {
        "viewBox": f"0 0 {w} {h}",
        "width": w,
        "height": h,
        "path": path,
        "nodes": nodes,
        "loops": loops,
        "holes": holes,
    }


# --- v2 fallback (contour trace + Douglas-Peucker + Catmull-Rom) ---

def _trace_boundary(m):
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


def _simplify(pts, eps):
    if len(pts) <= 4:
        return pts
    arr = np.array(pts, float)
    k = int(np.argmax(np.hypot(*(arr - arr[0]).T)))
    if k == 0:
        return pts
    return _dp(pts[:k + 1], eps)[:-1] + _dp(pts[k:] + [pts[0]], eps)[:-1]


def _smooth_loop(pts):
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
            f"C {c1[0]:.1f} {c1[1]:.1f} {c2[0]:.1f} {c2[1]:.1f} "
            f"{p2[0]:.1f} {p2[1]:.1f}")
    return " ".join(parts) + " Z"


def silhouette_v2(mask, fg, components, w, h):
    longest = max(w, h)
    eps = max(2.0, min(4.0, longest * 0.0028))
    bg, bg_areas = label_components(~mask, diagonal=False)
    border = set(np.unique(np.concatenate(
        [bg[0], bg[-1], bg[:, 0], bg[:, -1]])).tolist()) - {0}
    min_hole = max(50, mask.size * 0.00008)
    loops = []
    for i in components:
        loops.append((False, _simplify(_trace_boundary(fg == i), eps)))
    for i in range(1, len(bg_areas)):
        if i not in border and bg_areas[i] >= min_hole:
            loops.append((True, _simplify(_trace_boundary(bg == i), eps)))
    path = " ".join(_smooth_loop(pts) for _, pts in loops if len(pts) >= 3)
    return {
        "viewBox": f"0 0 {w} {h}",
        "width": w,
        "height": h,
        "path": path,
        "nodes": sum(len(pts) for _, pts in loops),
        "loops": len(loops),
        "holes": sum(1 for hole, _ in loops if hole),
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("image")
    ap.add_argument("--alpha", type=int, default=128,
                    help="alpha threshold 0-255")
    ap.add_argument("--svg", help="also write a standalone SVG file here")
    ap.add_argument("--fill", default="#22392f")
    ap.add_argument("--stroke", default="none")
    ap.add_argument("--stroke-width", type=float, default=3)
    args = ap.parse_args()
    result = silhouette(args.image, args.alpha)
    if args.svg:
        svg = (
            f'<svg xmlns="http://www.w3.org/2000/svg" '
            f'viewBox="{result["viewBox"]}" width="{result["width"]}" '
            f'height="{result["height"]}">'
            f'<path d="{result["path"]}" fill="{args.fill}" '
            f'fill-rule="evenodd" stroke="{args.stroke}" '
            f'stroke-width="{args.stroke_width}" '
            f'stroke-linejoin="round"/></svg>')
        with open(args.svg, "w") as f:
            f.write(svg)
    json.dump(result, sys.stdout, ensure_ascii=False)
    print()


if __name__ == "__main__":
    main()
