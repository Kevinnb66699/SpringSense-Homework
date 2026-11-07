"""菜单栏图标（macOS 模板图）生成器：3 个方向，输出 SVG（单一 path、黑色填充、viewBox 0 0 16 16）+ 16px / 32px PNG。

几何全部按 16×16 pt 写：横竖边落在 0.5 的格子上（@2x 时整像素对齐），线宽 1.5pt。
所有填充子路径都是顺时针、挖空的子路径逆时针，用默认的 nonzero 规则就能正确叠加。

用法（在仓库根目录）：python3 design/tools/menubar_icons.py [输出目录，默认 design/handoff/menubar]
"""
import math
import os
import sys

from PIL import Image

K = 0.5522847498  # 四段三次贝塞尔近似圆


# ---------- 路径构造（段：('M', p) ('L', p) ('C', c1, c2, p) ('Z',)） ----------

def _area(poly):
    a = 0.0
    for i in range(len(poly)):
        x0, y0 = poly[i]
        x1, y1 = poly[(i + 1) % len(poly)]
        a += x0 * y1 - x1 * y0
    return a / 2  # 屏幕坐标（y 向下）里 > 0 表示顺时针


def _flatten(sub, steps=24):
    pts, cur = [], None
    for seg in sub:
        if seg[0] == 'M':
            cur = seg[1]
            pts.append(cur)
        elif seg[0] == 'L':
            cur = seg[1]
            pts.append(cur)
        elif seg[0] == 'C':
            (x0, y0), (x1, y1), (x2, y2), (x3, y3) = cur, seg[1], seg[2], seg[3]
            for k in range(1, steps + 1):
                t = k / steps
                mt = 1 - t
                x = mt ** 3 * x0 + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t ** 3 * x3
                y = mt ** 3 * y0 + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t ** 3 * y3
                pts.append((x, y))
            cur = seg[3]
    return pts


def _reverse(sub):
    """反转一个闭合子路径的方向。"""
    start = sub[0][1]
    pieces = []  # (起点, 段)
    cur = start
    for seg in sub[1:]:
        if seg[0] == 'Z':
            continue
        pieces.append((cur, seg))
        cur = seg[-1]
    out = [('M', cur)]
    for begin, seg in reversed(pieces):
        if seg[0] == 'L':
            out.append(('L', begin))
        else:
            out.append(('C', seg[2], seg[1], begin))
    out.append(('Z',))
    return out


def oriented(sub, filled=True):
    a = _area(_flatten(sub))
    if (a > 0) != filled:
        return _reverse(sub)
    return sub


def rect(x0, y0, x1, y1):
    return [('M', (x0, y0)), ('L', (x1, y0)), ('L', (x1, y1)), ('L', (x0, y1)), ('Z',)]


def round_rect(x0, y0, x1, y1, r):
    k = K * r
    return _drop_empty_lines([
        ('M', (x0 + r, y0)),
        ('L', (x1 - r, y0)),
        ('C', (x1 - r + k, y0), (x1, y0 + r - k), (x1, y0 + r)),
        ('L', (x1, y1 - r)),
        ('C', (x1, y1 - r + k), (x1 - r + k, y1), (x1 - r, y1)),
        ('L', (x0 + r, y1)),
        ('C', (x0 + r - k, y1), (x0, y1 - r + k), (x0, y1 - r)),
        ('L', (x0, y0 + r)),
        ('C', (x0, y0 + r - k), (x0 + r - k, y0), (x0 + r, y0)),
        ('Z',),
    ])


def _drop_empty_lines(sub):
    out, cur = [], None
    for seg in sub:
        if seg[0] == 'L' and seg[1] == cur:
            continue
        out.append(seg)
        if seg[0] != 'Z':
            cur = seg[-1]
    return out


def circle(cx, cy, r, filled=True):
    k = K * r
    sub = [
        ('M', (cx + r, cy)),
        ('C', (cx + r, cy + k), (cx + k, cy + r), (cx, cy + r)),
        ('C', (cx - k, cy + r), (cx - r, cy + k), (cx - r, cy)),
        ('C', (cx - r, cy - k), (cx - k, cy - r), (cx, cy - r)),
        ('C', (cx + k, cy - r), (cx + r, cy - k), (cx + r, cy)),
        ('Z',),
    ]
    return oriented(sub, filled)


def stroke_polyline(points, w):
    """折线描边（圆头圆角），返回若干子路径：每段一个四边形 + 每个顶点一个圆。"""
    subs = []
    for (ax, ay), (bx, by) in zip(points, points[1:]):
        L = math.hypot(bx - ax, by - ay)
        nx, ny = -(by - ay) / L * w / 2, (bx - ax) / L * w / 2
        quad = [('M', (ax + nx, ay + ny)), ('L', (bx + nx, by + ny)), ('L', (bx - nx, by - ny)), ('L', (ax - nx, ay - ny)), ('Z',)]
        subs.append(oriented(quad))
    subs += [circle(x, y, w / 2) for x, y in points]
    return subs


def leaf(base, tip, half_width, fullness=0.42, bias=0.0):
    """叶子：从叶柄 base 到叶尖 tip 的杏仁形。bias > 0 时一侧更鼓（更像叶子）。"""
    (bx, by), (tx, ty) = base, tip
    L = math.hypot(tx - bx, ty - by)
    ux, uy = (tx - bx) / L, (ty - by) / L
    nx, ny = -uy, ux
    h = half_width / 0.75
    h1, h2 = h * (1 + bias), h * (1 - bias)
    a, b = L * fullness, L * (1 - fullness) * 0.55

    def P(along, side):
        return (bx + ux * along + nx * side, by + uy * along + ny * side)

    sub = [
        ('M', (bx, by)),
        ('C', P(a, h1), P(L - b, h1 * 0.85), (tx, ty)),
        ('C', P(L - b, -h2 * 0.85), P(a, -h2), (bx, by)),
        ('Z',),
    ]
    return oriented(sub)


# ---------- 三个方向 ----------

def icon_sprout():
    """A · 嫩芽：logo 的单色版。直茎 + 两片实心叶子 + 地面线。"""
    subs = []
    subs.append(oriented(round_rect(4, 13.5, 12, 15, 0.75)))  # 地面
    subs.append(oriented(rect(7.5, 9, 9, 14)))  # 茎
    subs.append(leaf((8.25, 9.75), (14.25, 1.75), 1.85, bias=0.15))  # 右边大叶
    subs.append(leaf((8.25, 11.75), (2.25, 6.75), 1.55, bias=-0.15))  # 左边小叶
    return subs


def icon_clock():
    """B · 表盘里的嫩芽：两片叶子就是指针（10 点 10 分），茎立在表盘底上。"""
    subs = []
    subs.append(circle(7.5, 8.5, 6.5))  # 表盘外圈：左右上下缘都落在整像素上
    subs.append(circle(7.5, 8.5, 5.0, filled=False))  # 挖空
    subs.append(oriented(rect(7, 8.5, 8.5, 14)))  # 茎（也是 6 点方向的秒针），下端接进表盘
    subs.append(leaf((7.4, 9.0), (3.7, 6.85), 1.45, bias=-0.15))  # 左叶 = 时针（10 点），离表圈留出空隙
    subs.append(leaf((8.1, 9.0), (11.35, 6.5), 1.55, bias=0.15))  # 右叶 = 分针（2 点）
    return subs


def icon_check():
    """C · 嫩芽 + 勾：勾的长边顶端长成一片叶子。"""
    subs = []
    p0, p1, p2 = (2.25, 7.75), (6.0, 11.5), (9.75, 7.5)
    subs += stroke_polyline([p0, p1, p2], 1.5)
    subs.append(leaf((8.9, 8.4), (14.5, 1.5), 2.1, fullness=0.55, bias=0.2))
    return subs


ICONS = {
    'A-sprout': ('嫩芽', icon_sprout),
    'B-clock': ('表盘里的嫩芽', icon_clock),
    'C-check': ('嫩芽 + 勾', icon_check),
}


# ---------- 输出 ----------

def fmt(v):
    s = f'{v:.3f}'.rstrip('0').rstrip('.')
    return '0' if s == '-0' else s


def to_svg_d(subs):
    out = []
    for sub in subs:
        for seg in sub:
            if seg[0] == 'Z':
                out.append('Z')
            elif seg[0] in ('M', 'L'):
                out.append(f'{seg[0]}{fmt(seg[1][0])} {fmt(seg[1][1])}')
            else:
                out.append('C' + ' '.join(f'{fmt(p[0])} {fmt(p[1])}' for p in seg[1:]))
    return ''.join(out)


def to_svg(subs):
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">'
        f'<path fill="#000" d="{to_svg_d(subs)}"/></svg>\n'
    )


def rasterize(subs, size, ss=16):
    """nonzero 规则的超采样光栅化，返回 size×size 的覆盖率（0–1）。"""
    scale = size / 16
    edges = []
    for sub in subs:
        poly = _flatten(sub, steps=48)
        for i in range(len(poly)):
            x0, y0 = poly[i]
            x1, y1 = poly[(i + 1) % len(poly)]
            if y0 != y1:
                edges.append((x0 * scale, y0 * scale, x1 * scale, y1 * scale))
    cov = [[0.0] * size for _ in range(size)]
    n = size * ss
    for row in range(n):
        y = (row + 0.5) / ss
        xs = []
        for x0, y0, x1, y1 in edges:
            if (y0 <= y < y1) or (y1 <= y < y0):
                t = (y - y0) / (y1 - y0)
                xs.append((x0 + t * (x1 - x0), 1 if y1 > y0 else -1))
        if not xs:
            continue
        xs.sort()
        py = row // ss
        wind, k = 0, 0
        for col in range(n):
            x = (col + 0.5) / ss
            while k < len(xs) and xs[k][0] <= x:
                wind += xs[k][1]
                k += 1
            if wind != 0:
                cov[py][col // ss] += 1
    total = ss * ss
    return [[c / total for c in r] for r in cov]


def to_png(cov, path):
    size = len(cov)
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    img.putdata([(0, 0, 0, round(c * 255)) for r in cov for c in r])
    img.save(path, optimize=True)


def preview(covs, path, bg=(255, 255, 255)):
    """放大检查用：16px 放大 16 倍、32px 放大 8 倍，画上像素格。"""
    cell = 256
    img = Image.new('RGB', (cell * len(covs) + 16 * (len(covs) - 1), cell), (200, 200, 200))
    for i, cov in enumerate(covs):
        size = len(cov)
        z = cell // size
        ox = i * (cell + 16)
        for y in range(size):
            for x in range(size):
                a = cov[y][x]
                c = tuple(round(bg[j] * (1 - a)) for j in range(3))
                for yy in range(z):
                    for xx in range(z):
                        grid = (xx == 0 or yy == 0) and z >= 8
                        img.putpixel((ox + x * z + xx, y * z + yy), (215, 215, 215) if grid and a < 0.5 else c)
    img.save(path)


def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else 'design/handoff/menubar'
    prev_dir = sys.argv[2] if len(sys.argv) > 2 else None
    for key, (_name, fn) in ICONS.items():
        subs = fn()
        d = os.path.join(out_dir, key)
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, 'trayTemplate.svg'), 'w') as f:
            f.write(to_svg(subs))
        c1, c2 = rasterize(subs, 16), rasterize(subs, 32)
        to_png(c1, os.path.join(d, 'trayTemplate.png'))
        to_png(c2, os.path.join(d, 'trayTemplate@2x.png'))
        if prev_dir:
            os.makedirs(prev_dir, exist_ok=True)
            preview([c1, c2], os.path.join(prev_dir, f'{key}.png'))
        print('wrote', key)


if __name__ == '__main__':
    main()
