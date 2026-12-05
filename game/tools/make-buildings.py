# Generates public/gfx/buildings.svg: isometric buildings for the village view, three stages each
# (levels 1-4, 5-9, 10+), plus the palisade ring and the village ground.
# Run: python3 tools/make-buildings.py public/gfx
import os, sys, math, random

OUT = sys.argv[1] if len(sys.argv) > 1 else 'public/gfx'
U = 14            # pixels per world unit
INK = '#24180e'
SEASON = 'summer'   # 'summer', 'autumn' or 'winter'; set by the loop at the end
SNOW, SNOW_D = '#f3f7fb', '#cfdbe6'
SW = 'stroke="#24180e" stroke-width="1.2" stroke-linejoin="round"'

def P(i, j, k=0.0):
    return ((i - j) * U, (i + j) * U / 2 - k * U)

def poly(pts, fill, extra=''):
    d = ' '.join(f'{x:.1f},{y:.1f}' for x, y in (P(*p) for p in pts))
    return f'<polygon points="{d}" fill="{fill}" {SW} {extra}/>'

def line(a, b, color, w=1.0, extra=''):
    (x1, y1), (x2, y2) = P(*a), P(*b)
    return f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" stroke="{color}" stroke-width="{w}" stroke-linecap="round" {extra}/>'

def shade(hex_, f):
    h = hex_.lstrip('#'); r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
    c = lambda v: max(0, min(255, int(v * f)))
    return f'#{c(r):02x}{c(g):02x}{c(b):02x}'

def box(i0, j0, i1, j1, k0, k1, color, planks=0, top=True):
    """A block: right face (+i), left face (+j) and top. planks: vertical lines per unit."""
    s = ''
    s += poly([(i1, j0, k0), (i1, j1, k0), (i1, j1, k1), (i1, j0, k1)], shade(color, .78))
    s += poly([(i0, j1, k0), (i1, j1, k0), (i1, j1, k1), (i0, j1, k1)], color)
    if top: s += poly([(i0, j0, k1), (i1, j0, k1), (i1, j1, k1), (i0, j1, k1)], shade(color, 1.18))
    if planks:
        n = int((i1 - i0) * planks)
        for q in range(1, n): s += line((i0 + q / planks, j1, k0), (i0 + q / planks, j1, k1), shade(color, .7), .8)
        n = int((j1 - j0) * planks)
        for q in range(1, n): s += line((i1, j0 + q / planks, k0), (i1, j0 + q / planks, k1), shade(color, .55), .8)
    return s

def gable_i(i0, j0, i1, j1, k, rh, color, o=0.35):
    """Gabled roof with the ridge along i; o = overhang."""
    jm = (j0 + j1) / 2
    s = poly([(i1, j0, k), (i1, j1, k), (i1, jm, k + rh)], shade('#7a5230', .9))           # gable end
    s += poly([(i0 - o, j0 - o, k), (i1 + o, j0 - o, k), (i1 + o, jm, k + rh), (i0 - o, jm, k + rh)], shade(color, 1.15))
    s += poly([(i0 - o, jm, k + rh), (i1 + o, jm, k + rh), (i1 + o, j1 + o, k), (i0 - o, j1 + o, k)], color)
    for q in range(1, 6):   # thatch strokes on the front slope
        t = q / 6
        s += line((i0 - o, jm + (j1 + o - jm) * t, k + rh * (1 - t)), (i1 + o, jm + (j1 + o - jm) * t, k + rh * (1 - t)), shade(color, .8), .7)
    if SEASON == 'winter':
        f = .62
        s += poly([(i0 - o, j0 - o + (jm - j0 + o) * (1 - f), k + rh * (1 - f)), (i1 + o, j0 - o + (jm - j0 + o) * (1 - f), k + rh * (1 - f)), (i1 + o, jm, k + rh), (i0 - o, jm, k + rh)], SNOW_D)
        s += poly([(i0 - o, jm, k + rh), (i1 + o, jm, k + rh), (i1 + o, jm + (j1 + o - jm) * f, k + rh * (1 - f)), (i0 - o, jm + (j1 + o - jm) * f, k + rh * (1 - f))], SNOW)
    return s

def gable_j(i0, j0, i1, j1, k, rh, color, o=0.35):
    """Gabled roof with the ridge along j."""
    im = (i0 + i1) / 2
    s = poly([(i0, j1, k), (i1, j1, k), (im, j1, k + rh)], shade('#7a5230', 1.0))           # gable end (front)
    s += poly([(i0 - o, j0 - o, k), (im, j0 - o, k + rh), (im, j1 + o, k + rh), (i0 - o, j1 + o, k)], shade(color, 1.15))
    s += poly([(im, j0 - o, k + rh), (i1 + o, j0 - o, k), (i1 + o, j1 + o, k), (im, j1 + o, k + rh)], shade(color, .85))
    for q in range(1, 6):
        t = q / 6
        s += line((im + (i1 + o - im) * t, j0 - o, k + rh * (1 - t)), (im + (i1 + o - im) * t, j1 + o, k + rh * (1 - t)), shade(color, .65), .7)
    if SEASON == 'winter':
        f = .62
        s += poly([(im - (im - i0 + o) * f, j0 - o, k + rh * (1 - f)), (im, j0 - o, k + rh), (im, j1 + o, k + rh), (im - (im - i0 + o) * f, j1 + o, k + rh * (1 - f))], SNOW)
        s += poly([(im, j0 - o, k + rh), (im + (i1 + o - im) * f, j0 - o, k + rh * (1 - f)), (im + (i1 + o - im) * f, j1 + o, k + rh * (1 - f)), (im, j1 + o, k + rh)], SNOW_D)
    return s

def door_j(ia, ib, j, h, color='#2e1c0e'):
    return poly([(ia, j, 0), (ib, j, 0), (ib, j, h), (ia, j, h)], color)

def door_i(i, ja, jb, h, color='#2e1c0e'):
    return poly([(i, ja, 0), (i, jb, 0), (i, jb, h), (i, ja, h)], color)

def ellipse(i, j, rx, ry_ratio=.5, k=0, fill='#000', extra=''):
    x, y = P(i, j, k)
    return f'<ellipse cx="{x:.1f}" cy="{y:.1f}" rx="{rx * U:.1f}" ry="{rx * U * ry_ratio:.1f}" fill="{fill}" {extra}/>'

def mound(i, j, r, h, color):
    x, y = P(i, j)
    w, hh = r * U * 1.4, h * U
    return (f'<path d="M{x - w:.1f} {y:.1f} Q{x - w * .55:.1f} {y - hh * 1.25:.1f} {x:.1f} {y - hh:.1f} Q{x + w * .55:.1f} {y - hh * 1.25:.1f} {x + w:.1f} {y:.1f} '
            f'Q{x:.1f} {y + w * .32:.1f} {x - w:.1f} {y:.1f} Z" fill="{color}" {SW}/>'
            + (f'<path d="M{x - w * .72:.1f} {y - hh * .55:.1f} Q{x - w * .45:.1f} {y - hh * 1.2:.1f} {x:.1f} {y - hh:.1f} Q{x + w * .45:.1f} {y - hh * 1.2:.1f} {x + w * .72:.1f} {y - hh * .55:.1f} '
               f'Q{x + w * .3:.1f} {y - hh * .72:.1f} {x:.1f} {y - hh * .6:.1f} Q{x - w * .3:.1f} {y - hh * .72:.1f} {x - w * .72:.1f} {y - hh * .55:.1f} Z" fill="{SNOW}"/>' if SEASON == 'winter' else ''))

def stone(i, j, h, w=.35, color='#9aa0a6'):
    x, y = P(i, j)
    ww, hh = w * U, h * U
    return (f'<path d="M{x - ww:.1f} {y:.1f} V{y - hh * .8:.1f} Q{x - ww:.1f} {y - hh:.1f} {x:.1f} {y - hh:.1f} Q{x + ww:.1f} {y - hh:.1f} {x + ww:.1f} {y - hh * .8:.1f} V{y:.1f} Z" fill="{color}" {SW}/>'
            f'<path d="M{x:.1f} {y - hh:.1f} Q{x + ww:.1f} {y - hh:.1f} {x + ww:.1f} {y - hh * .8:.1f} V{y:.1f} H{x:.1f} Z" fill="{shade(color, .78)}"/>')

def post(i, j, h, color='#6e4219', w=1.6):
    return line((i, j, 0), (i, j, h), INK, w + 1.4) + line((i, j, 0), (i, j, h), color, w)

def tree(i, j, s=1.0):
    x, y = P(i, j)
    return (f'<rect x="{x - 1.5 * s:.1f}" y="{y - 6 * s:.1f}" width="{3 * s:.1f}" height="{6 * s:.1f}" fill="#4a2f17"/>'
            f'<path d="M{x:.1f} {y - 34 * s:.1f} L{x + 12 * s:.1f} {y - 6 * s:.1f} H{x - 12 * s:.1f} Z" fill="#2f5a2c" {SW}/>'
            f'<path d="M{x:.1f} {y - 34 * s:.1f} L{x + 12 * s:.1f} {y - 6 * s:.1f} H{x:.1f} Z" fill="#244a24"/>'
            + (f'<path d="M{x:.1f} {y - 34 * s:.1f} L{x + 5 * s:.1f} {y - 22 * s:.1f} L{x + 1 * s:.1f} {y - 23 * s:.1f} L{x - 2 * s:.1f} {y - 21 * s:.1f} L{x - 5 * s:.1f} {y - 22 * s:.1f} Z'
               f' M{x - 9 * s:.1f} {y - 12 * s:.1f} L{x - 4 * s:.1f} {y - 14 * s:.1f} L{x:.1f} {y - 12 * s:.1f} L{x + 5 * s:.1f} {y - 14 * s:.1f} L{x + 9 * s:.1f} {y - 12 * s:.1f} L{x + 10 * s:.1f} {y - 10 * s:.1f} H{x - 10 * s:.1f} Z" fill="{SNOW}"/>' if SEASON == 'winter' else ''))

def leafy(x, y, s, color):
    """A round deciduous tree (birch or rowan) for spring to autumn; bare twigs in winter."""
    if SEASON == 'winter':
        return f'<path d="M{x:.1f} {y:.1f} V{y - 26 * s:.1f} M{x:.1f} {y - 12 * s:.1f} l-7 -8 M{x:.1f} {y - 16 * s:.1f} l6 -9 M{x:.1f} {y - 22 * s:.1f} l-4 -6" stroke="#5a4a3a" stroke-width="{1.6 * s:.1f}" fill="none" stroke-linecap="round"/>'
    return (f'<rect x="{x - 1.5 * s:.1f}" y="{y - 10 * s:.1f}" width="{3 * s:.1f}" height="{10 * s:.1f}" fill="#e8e2d6" stroke="{INK}" stroke-width=".8"/>'
            f'<ellipse cx="{x:.1f}" cy="{y - 20 * s:.1f}" rx="{10 * s:.1f}" ry="{12 * s:.1f}" fill="{color}" {SW}/>'
            f'<ellipse cx="{x + 3 * s:.1f}" cy="{y - 17 * s:.1f}" rx="{6 * s:.1f}" ry="{8 * s:.1f}" fill="{shade(color, .82)}"/>')

def shield(i, j, k, color):
    x, y = P(i, j, k)
    return f'<ellipse cx="{x:.1f}" cy="{y:.1f}" rx="4.6" ry="5.4" fill="{color}" {SW}/><circle cx="{x:.1f}" cy="{y:.1f}" r="1.4" fill="#cfd6dd"/>'

def banner(i, j, h, color):
    x, y = P(i, j)
    top = y - h * U
    return (line((i, j, 0), (i, j, h), '#4a2f17', 2.2) +
            f'<path d="M{x:.1f} {top:.1f} h16 l-4 6 l4 6 h-16 Z" fill="{color}" {SW}/>')

def log(i0, j, i1, k, r=.32):
    """A log lying along i."""
    s = poly([(i0, j, k + r), (i1, j, k + r), (i1, j, k - r), (i0, j, k - r)], '#8a5726')
    x, y = P(i1, j, k)
    s += f'<ellipse cx="{x:.1f}" cy="{y:.1f}" rx="{r * U * .8:.1f}" ry="{r * U:.1f}" fill="#d9a66b" {SW}/>'
    return s

WOOD, WOOD_D, THATCH, TURF, SHINGLE = '#8a5a2e', '#6e4219', '#b8914a', '#6f8f3c', '#5a3b22'
STONE, RED, BLUE, GOLD, BONE = '#9aa0a6', '#a83d2a', '#3f6fa8', '#d9a441', '#e9dcc0'

B = {}

def hall(s):
    L, W = [2.6, 3.4, 4.2][s - 1], [1.6, 1.9, 2.2][s - 1]
    H, RH = [1.6, 1.8, 2.1][s - 1], [2.0, 2.4, 2.8][s - 1]
    o = ''
    if s == 3:  # a side wing
        o += box(-L + .4, -W - 2.2, -L + 2.6, -W, 0, 1.4, WOOD, 2) + gable_j(-L + .4, -W - 2.2, -L + 2.6, -W, 1.4, 1.5, THATCH)
    o += box(-L, -W, L, W, 0, H, WOOD, 2, top=False)
    o += door_j(-.45, .45, W, 1.3)
    o += poly([(-.6, W, 1.3), (.6, W, 1.3), (0, W, 1.75)], WOOD_D)
    if s >= 2:
        for q in (-2.2, -1.2, 1.2, 2.2) if s == 3 else (-1.6, 1.6):
            o += shield(q, W + .05, 1.0, [RED, BLUE, GOLD, RED][int(abs(q)) % 4])
    o += gable_i(-L, -W, L, W, H, RH, THATCH)
    # Crossed gable horns, dragon-headed from stage two
    for e in (-L - .2, L + .2):
        x, y = P(e, 0, H + RH)
        if s == 1:
            o += f'<path d="M{x:.1f} {y:.1f} l-6 -9 M{x:.1f} {y:.1f} l6 -9" stroke="{WOOD_D}" stroke-width="2.4" stroke-linecap="round"/>'
        else:
            d = -1 if e < 0 else 1   # a dragon neck curling outwards, with a small head
            o += f'<path d="M{x:.1f} {y:.1f} q{d * 2} -9 {d * 8} -12 q{d * 5} -1 {d * 7} 3" fill="none" stroke="{WOOD_D}" stroke-width="2.8" stroke-linecap="round"/>'
            o += f'<circle cx="{x + d * 15:.1f}" cy="{y - 9:.1f}" r="1.1" fill="{GOLD}"/>'
    x, y = P(0, 0, H + RH)  # smoke hole
    o += f'<rect x="{x - 3:.1f}" y="{y - 2:.1f}" width="6" height="4" fill="#3a2614"/>'
    if s == 3: o += banner(L + 1.2, W + .8, 4.2, RED)
    return o

def storehouse(s):
    def stabbur(ci, cj, size):
        a = size; o = ''
        for (pi, pj) in ((-a + .3, a - .3), (a - .3, a - .3), (a - .3, -a + .3)):
            o += post(ci + pi, cj + pj, 1.0, WOOD_D, 2.4)
        o += box(ci - a, cj - a, ci + a, cj + a, 1.0, 1.3, WOOD_D, top=False)
        o += box(ci - a + .15, cj - a + .15, ci + a - .15, cj + a - .15, 1.3, 2.6, '#9b6433', 3, top=False)
        o += door_j(ci - .3, ci + .3, cj + a - .15, 2.3) if False else poly([(ci - .3, cj + a - .15, 1.3), (ci + .3, cj + a - .15, 1.3), (ci + .3, cj + a - .15, 2.3), (ci - .3, cj + a - .15, 2.3)], '#2e1c0e')
        o += gable_i(ci - a, cj - a, ci + a, cj + a, 2.6, 1.3 + a * .3, SHINGLE, .45)
        return o
    if s == 1: return stabbur(0, 0, 1.1)
    if s == 2: return stabbur(0, 0, 1.5) + ''.join(log(1.2, 2.4 + q * .7, 2.8, .35 + q * .05) for q in range(2))
    return stabbur(-1.6, -.6, 1.3) + stabbur(1.4, .8, 1.5)

def smithy(s):
    a = [1.2, 1.5, 1.8][s - 1]
    o = box(-a, -a, a, a, 0, 1.4, STONE if s == 3 else WOOD, 2, top=False)
    o += door_j(-.4, .4, a, 1.1, '#3a1a0a')
    x, y = P(0, a, .5)
    o += f'<rect x="{x - 4:.1f}" y="{y - 8:.1f}" width="8" height="8" fill="#ff8a2a" opacity=".85"/>'
    o += gable_i(-a, -a, a, a, 1.4, 1.2 + a * .3, TURF if s == 1 else SHINGLE)
    o += box(a - .6, -a + .1, a - .1, -a + .6, 1.4, 3.0 + a * .3, STONE)   # chimney
    # Anvil outside
    o += box(a + .5, a - .2, a + 1.1, a + .2, 0, .35, '#4a3020') + box(a + .35, a - .25, a + 1.25, a + .25, .35, .6, '#44515f')
    if s >= 2: o += post(-a - .7, a + .6, 1.6) + post(-a - .7, a - .6, 1.6) + poly([(-a - .9, a - .8, 1.6), (-a, a - .8, 1.6), (-a, a + .8, 1.6), (-a - .9, a + .8, 1.6)], TURF)
    return o

def thing(s):
    n, r = [5, 7, 9][s - 1], [1.7, 2.2, 2.6][s - 1]
    o = ellipse(0, 0, r + .9, .5, 0, '#e6edf2' if SEASON == 'winter' else '#7f9c50', SW)
    pts = sorted(((r * math.cos(2 * math.pi * q / n), r * math.sin(2 * math.pi * q / n)) for q in range(n)), key=lambda p: p[0] + p[1])
    for pi, pj in pts:
        o += stone(pi, pj, 1.4 + .3 * ((pi * 7 + pj * 3) % 1), .32)
        if s >= 2 and pi + pj == pts[len(pts) // 2][0] + pts[len(pts) // 2][1]: pass
    o += stone(0, 0, [1.8, 2.3, 2.9][s - 1], .45, '#b8bec4')
    x, y = P(0, 0, 1.2)
    o += f'<path d="M{x:.1f} {y - 6:.1f} l-3 4 l3 4 l3 -4 Z M{x:.1f} {y + 2:.1f} v6" stroke="{RED}" stroke-width="1.4" fill="none"/>'
    if s == 3: o += banner(r + .8, -.4, 3.6, BLUE)
    return o

def fence(i0, j0, i1, j1, h=.7):
    o = ''
    for a, b in (((i0, j0), (i1, j0)), ((i1, j0), (i1, j1)), ((i0, j1), (i1, j1)), ((i0, j0), (i0, j1))):
        n = max(2, int(math.dist(a, b) * 1.2))
        for q in range(n + 1):
            t = q / n
            o += post(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, h, WOOD_D, 1.4)
        o += line((a[0], a[1], h * .75), (b[0], b[1], h * .75), WOOD, 1.6)
    return o

def yard(s):
    a = [1.8, 2.3, 2.8][s - 1]
    o = poly([(-a, -a, 0), (a, -a, 0), (a, a, 0), (-a, a, 0)], '#b59a66')
    back = fence(-a, -a, a, a)
    o += back
    dummies = [(-.6, -.4), (.7, .5)] + ([(-.8, .9)] if s >= 2 else []) + ([(1.0, -.9)] if s == 3 else [])
    for di, dj in dummies:
        o += post(di, dj, 1.6, WOOD_D, 2)
        x, y = P(di, dj, 1.25)
        o += f'<line x1="{x - 6:.1f}" y1="{y:.1f}" x2="{x + 6:.1f}" y2="{y:.1f}" stroke="{WOOD_D}" stroke-width="2.4" stroke-linecap="round"/>'
        o += f'<ellipse cx="{x:.1f}" cy="{y + 2:.1f}" rx="4" ry="5.5" fill="#c9b27a" {SW}/>'
        x, y = P(di, dj, 1.75)
        o += f'<circle cx="{x:.1f}" cy="{y:.1f}" r="3.2" fill="#c9b27a" {SW}/>'
    if s >= 2:  # archery target
        x, y = P(a - .5, -a + .6, .9)
        o += post(a - .5, -a + .6, .6, WOOD_D, 1.6) + f'<circle cx="{x:.1f}" cy="{y:.1f}" r="7" fill="{BONE}" {SW}/><circle cx="{x:.1f}" cy="{y:.1f}" r="4.4" fill="{RED}"/><circle cx="{x:.1f}" cy="{y:.1f}" r="1.8" fill="{BONE}"/>'
    return o

def horse(i, j, color='#7a4a24'):
    x, y = P(i, j)
    return (f'<path d="M{x - 9:.1f} {y:.1f} v-8 q0 -4 5 -4 h7 l4 -6 q3 -1 4 2 l-2 6 v10 M{x + 7:.1f} {y:.1f} v-10" fill="{color}" stroke="{INK}" stroke-width="1.6" stroke-linejoin="round"/>'
            f'<path d="M{x - 9:.1f} {y - 12:.1f} q-4 2 -4 7" fill="none" stroke="#3a2614" stroke-width="2"/>')

def stable(s):
    L = [2.0, 2.7, 3.4][s - 1]
    o = ''
    if s >= 2: o += fence(-L, 1.6, L, 3.6, .6) + horse(.2, 2.6) + (horse(-1.3, 2.9, '#5a3b22') if s == 3 else '')
    o += box(-L, -1.3, L, 1.3, 0, 1.2, WOOD, 2, top=False)
    for q in range(int(L)):
        o += door_j(-L + .5 + q * 1.4, -L + 1.2 + q * 1.4, 1.3, .9, '#3a2614')
    o += gable_i(-L, -1.3, L, 1.3, 1.2, 1.3, TURF if s < 3 else SHINGLE)
    return o

def stall(ci, cj, color):
    o = box(ci - .7, cj - .5, ci + .7, cj + .5, 0, .6, WOOD)
    for (pi, pj) in ((-.7, .5), (.7, .5)): o += post(ci + pi, cj + pj, 1.5, WOOD_D, 1.4)
    pts = [(ci - .85, cj - .6, 1.7), (ci + .85, cj - .6, 1.7), (ci + .85, cj + .75, 1.3), (ci - .85, cj + .75, 1.3)]
    o += poly(pts, color)
    for q in range(1, 4):
        t = -.85 + q * .425
        o += line((ci + t, cj - .6, 1.7), (ci + t, cj + .75, 1.3), BONE, 2.4)
    x, y = P(ci, cj + .5, .7)
    o += f'<circle cx="{x - 3:.1f}" cy="{y:.1f}" r="2" fill="{GOLD}"/><circle cx="{x + 3:.1f}" cy="{y + 1:.1f}" r="2" fill="#8a9a5b"/>'
    return o

def market(s):
    spots = [(-1.0, -.4), (1.0, .4)] + ([(-.2, 1.6)] if s >= 2 else []) + ([(1.9, -1.4), (-1.9, 1.0)] if s == 3 else [])
    cols = [RED, BLUE, '#5f8f3e', GOLD, '#7d2b1d']
    o = poly([(-2.6, -2.2, 0), (2.6, -2.2, 0), (2.6, 2.4, 0), (-2.6, 2.4, 0)], '#bfa774')
    for q, (ci, cj) in enumerate(sorted(spots, key=lambda p: p[0] + p[1])): o += stall(ci, cj, cols[q])
    if s >= 2: o += f'{box(1.6, 1.4, 2.2, 2.0, 0, .6, WOOD_D)}{box(1.9, 1.8, 2.4, 2.3, 0, .5, WOOD)}'
    return o

def cellar(s):
    r = [1.4, 1.8, 2.2][s - 1]
    o = mound(0, 0, r, r * .9, TURF)
    o += poly([(-.5, r * .55, 0), (.5, r * .55, 0), (.5, r * .55, .95), (-.5, r * .55, .95)], STONE)
    o += poly([(-.3, r * .55 + .02, 0), (.3, r * .55 + .02, 0), (.3, r * .55 + .02, .75), (-.3, r * .55 + .02, .75)], '#3a2614')
    if s == 3: o += mound(-2.2, -1.2, 1.1, 1.0, shade(TURF, .9))
    return o

def lumber(s):
    o = ''
    if s >= 2:
        L = 1.4 if s == 2 else 2.0
        o += box(-L - .5, -2.4, L - .5, -.9, 0, 1.2, WOOD, 2, top=False) + gable_i(-L - .5, -2.4, L - .5, -.9, 1.2, 1.0, SHINGLE)
    rows = [3, 4, 5][s - 1]
    for r in range(rows):
        for q in range(rows - r):
            o += log(-.4 + r * .0, .3 + q * .75 - r * .0 + r * .38, 2.0, .32 + r * .55)
    x, y = P(-1.4, 1.4)
    o += f'<ellipse cx="{x:.1f}" cy="{y:.1f}" rx="7" ry="4" fill="#d9a66b" {SW}/><path d="M{x:.1f} {y:.1f} v4 h-7 v-4 M{x + 7:.1f} {y:.1f} v4 h-7" fill="#8a5726" stroke="{INK}" stroke-width="1"/>'
    o += f'<path d="M{x - 1:.1f} {y - 2:.1f} l7 -12" stroke="{WOOD_D}" stroke-width="2.2" stroke-linecap="round"/><path d="M{x + 4:.1f} {y - 16:.1f} q6 -1 7 4 l-6 2 Z" fill="#cfd6dd" {SW}/>'
    for q in range(s): o += tree(-3.0 + q * .9, -.3 - q * 1.2, .9)
    return o

def quarry(s):
    rnd = random.Random(s)
    o = ''
    blocks = [(-1.4, -1.6, 1.4, -.2, 0, 1.6 + s * .4), (-2.0, -.4, -.2, 1.2, 0, 1.0 + s * .3), (.2, -.6, 1.8, .9, 0, .8)]
    for b in blocks: o += box(*b, STONE)
    o += line((-1.4, -.2, 1.2), (1.4, -.2, 1.2), '#6c7379', 1.2)
    for q in range(1 + s):
        ci, cj = .6 + q * .7, 1.6 + (q % 2) * .5
        o += box(ci - .3, cj - .3, ci + .3, cj + .3, 0, .5, '#b8bec4')
    if s >= 2:  # wooden crane
        o += post(2.0, -1.6, 3.4, WOOD_D, 2.2)
        o += line((2.0, -1.6, 3.4), (.2, -.4, 3.0), WOOD_D, 2.2) + line((.2, -.4, 3.0), (.2, -.4, 1.4), '#4a3a2a', 1)
    if s == 3: o += box(2.3, .3, 3.1, 1.1, 0, .5, '#b8bec4') + box(2.3, .3, 3.1, 1.1, .5, 1.0, '#b8bec4')
    return o

def mine(s):
    r = [2.0, 2.5, 3.0][s - 1]
    o = mound(0, -.6, r, r * .95, '#7c7466')
    x, y = P(0, -.6 + r * .55)
    o += f'<path d="M{x - 9:.1f} {y:.1f} v-14 q9 -8 18 0 v14 Z" fill="#1d140c"/>'
    o += f'<path d="M{x - 10:.1f} {y:.1f} v-16 M{x + 10:.1f} {y:.1f} v-16 M{x - 12:.1f} {y - 16:.1f} h24" stroke="{WOOD}" stroke-width="3" stroke-linecap="round"/>'
    o += line((0, -.6 + r * .55, 0), (0, 2.2, 0), '#6c7379', 1.2)   # rails
    o += line((.25, -.6 + r * .55, 0), (.25, 2.2, 0), '#6c7379', 1.2)
    o += box(-.3, 1.2, .55, 1.9, .1, .6, '#5a4632')
    o += ''.join(f'<circle cx="{P(.1 + q * .2, 1.5, .7)[0]:.1f}" cy="{P(.1 + q * .2, 1.5, .7)[1]:.1f}" r="2.2" fill="#6f8296"/>' for q in range(3))
    if s >= 2: o += mound(1.9, 1.2, .9, .6, '#5d6f82')
    if s == 3: o += banner(-1.8, 1.2, 3.0, GOLD)
    return o

def farm(s):
    o = ''
    fields = [(-2.6, -1.2, -.2, 1.2, '#d9b24a'), (.2, -1.2, 2.6, 1.2, '#8bb04f')][:1 + (s >= 2)] + ([(-2.6, 1.6, 2.6, 3.0, '#c9a03c')] if s == 3 else [])
    if s == 1: fields = [(-2.0, -1.0, 1.0, 1.4, '#d9b24a')]
    if SEASON == 'winter': fields = [(f[0], f[1], f[2], f[3], '#e4ebf0') for f in fields]
    for i0, j0, i1, j1, c in fields:
        o += poly([(i0, j0, 0), (i1, j0, 0), (i1, j1, 0), (i0, j1, 0)], c)
        n = int((j1 - j0) * 2.5)
        for q in range(1, n):
            o += line((i0 + .1, j0 + q / 2.5, .05), (i1 - .1, j0 + q / 2.5, .05), shade(c, .75), 1.2)
    o += box(-1.0, -3.2, .8, -1.8, 0, 1.0, RED, 2, top=False) + gable_i(-1.0, -3.2, .8, -1.8, 1.0, 1.0, SHINGLE)
    x, y = P(1.8, 1.8)
    o += f'<path d="M{x:.1f} {y:.1f} l-4 -10 h8 Z" fill="{GOLD}" {SW}/>' if s >= 2 else ''
    return o

def ship(i, j, scale=1.0):
    x, y = P(i, j)
    sc = scale
    return (f'<g transform="translate({x:.1f} {y:.1f}) scale({sc})">'
            f'<path d="M-30 -4 Q-26 6 0 6 Q26 6 30 -4 Q22 0 0 0 Q-22 0 -30 -4 Z" fill="#6e4219" {SW}/>'
            f'<path d="M-30 -4 q-4 -6 0 -12 q3 0 2 4 M30 -4 q4 -6 0 -12" fill="none" stroke="{INK}" stroke-width="2"/>'
            f'<path d="M0 0 V-32" stroke="{INK}" stroke-width="1.8"/><path d="M-11 -31 H11 V-12 H-11 Z" fill="{BONE}" {SW}/>'
            f'<path d="M-6 -31 V-12 M0 -31 V-12 M6 -31 V-12" stroke="{RED}" stroke-width="3"/>'
            + ''.join(f'<circle cx="{-20 + q * 8}" cy="-1" r="2.6" fill="{GOLD}" stroke="{INK}" stroke-width=".8"/>' for q in range(6)) + '</g>')

def harbor(s):
    o = ''
    L = [2.4, 3.2, 4.0][s - 1]
    if s == 3: o += box(-L - 1.6, -2.4, -L + .2, -.8, 0, 1.2, WOOD, 2, top=False) + gable_j(-L - 1.6, -2.4, -L + .2, -.8, 1.2, 1.2, SHINGLE)
    if s >= 2: o += ship(.6, -2.0, .8)
    o += poly([(-L, -.6, .3), (L, -.6, .3), (L, .6, .3), (-L, .6, .3)], '#a77a45')
    for q in range(1, int(L * 4)): o += line((-L + q * .5, -.6, .31), (-L + q * .5, .6, .31), '#7a5230', .8)
    for q in range(int(L) + 1): o += post(-L + q * 2 + .3, .65, .3, WOOD_D, 1.6)
    o += ship(1.2, 1.9, 1.0)
    return o

def build_all():
  B.clear()
  for name, fn in [('hall', hall), ('storehouse', storehouse), ('smithy', smithy), ('thing', thing), ('yard', yard), ('stable', stable),
                 ('market', market), ('cellar', cellar), ('lumber', lumber), ('quarry', quarry), ('mine', mine), ('farm', farm), ('harbor', harbor)]:
    for s in (1, 2, 3):
        B[f'bld-{name}-{s}'] = fn(s)
  for s in (1, 2, 3):
    B[f'wall-back-{s}'] = wall(s, False)
    B[f'wall-front-{s}'] = wall(s, True)

# --- Village ground and palisade (scene coordinates, 1000 x 640) ----------------------------
# The village sits on a raised square seen corner-on. Inner ring = palisade.
GROUND = dict(top=(500, 95), right=(985, 340), bottom=(500, 585), left=(15, 340))
RING = dict(top=(500, 165), right=(845, 335), bottom=(500, 510), left=(155, 335))

def palisade(a, b, s, front):
    o = ''
    n = int(math.dist(a, b) / [9, 9, 22][s - 1])
    h = [26, 32, 34][s - 1]
    if s == 2:  # earth bank under the stakes
        o += f'<path d="M{a[0]} {a[1] + 4} L{b[0]} {b[1] + 4} L{b[0]} {b[1] - 6} L{a[0]} {a[1] - 6} Z" fill="#6e5a3a" stroke="{INK}" stroke-width="1"/>'
    for q in range(n + 1):
        t = q / n
        x, y = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - (6 if s == 2 else 0)
        if s < 3:
            o += f'<path d="M{x - 3.6:.1f} {y:.1f} V{y - h:.1f} L{x:.1f} {y - h - 6:.1f} L{x + 3.6:.1f} {y - h:.1f} V{y:.1f} Z" fill="{WOOD if q % 2 else shade(WOOD, .85)}" stroke="{INK}" stroke-width="1"/>'
    if s < 3:
        dx, dy = b[0] - a[0], b[1] - a[1]
        off = (6 if s == 2 else 0)
        o += f'<path d="M{a[0]} {a[1] - h * .35 - off:.1f} L{b[0]} {b[1] - h * .35 - off:.1f}" stroke="{WOOD_D}" stroke-width="3"/>'
    else:  # stone wall: a long block with crenels
        o += f'<path d="M{a[0]} {a[1]} L{b[0]} {b[1]} L{b[0]} {b[1] - h} L{a[0]} {a[1] - h} Z" fill="{STONE}" stroke="{INK}" stroke-width="1.2"/>'
        for q in range(n):
            t0, t1 = (q + .2) / n, (q + .6) / n
            x0, y0 = a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0 - h
            x1, y1 = a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1 - h
            o += f'<path d="M{x0:.1f} {y0:.1f} L{x1:.1f} {y1:.1f} L{x1:.1f} {y1 - 7:.1f} L{x0:.1f} {y0 - 7:.1f} Z" fill="{shade(STONE, 1.1)}" stroke="{INK}" stroke-width="1"/>'
        for q in range(1, n * 2):
            t = q / (n * 2)
            x, y = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
            o += f'<path d="M{x:.1f} {y - h * .5:.1f} v{h * .5:.1f}" stroke="{shade(STONE, .75)}" stroke-width=".8"/>'
    return o

def gate(s):
    x, y = RING['bottom']
    h = [36, 42, 60][s - 1]
    o = ''
    for side in (-1, 1):
        tx = x + side * 26
        if s < 3:
            o += f'<rect x="{tx - 5}" y="{y - h}" width="10" height="{h}" fill="{WOOD_D}" stroke="{INK}" stroke-width="1"/>'
        else:
            o += f'<path d="M{tx - 14} {y} V{y - h} H{tx + 14} V{y} Z" fill="{STONE}" stroke="{INK}" stroke-width="1.2"/>'
            o += f'<path d="M{tx - 17} {y - h} L{tx} {y - h - 18} L{tx + 17} {y - h} Z" fill="{SHINGLE}" stroke="{INK}" stroke-width="1.2"/>'
            o += f'<rect x="{tx - 3}" y="{y - h + 12}" width="6" height="10" fill="#2e1c0e"/>'
    o += f'<path d="M{x - 30} {y - h + 6} H{x + 30}" stroke="{WOOD_D}" stroke-width="5"/>'
    if s >= 2: o += f'<path d="M{x - 6} {y - h + 2} l6 -10 l6 10" fill="none" stroke="{RED}" stroke-width="2.4"/>'
    return o

def wall(s, front):
    t, r, btm, l = RING['top'], RING['right'], RING['bottom'], RING['left']
    if not front:
        return palisade(l, t, s, False) + palisade(t, r, s, False)
    gx = btm[0]
    gap = 34
    def towards(a, b, d):
        L = math.dist(a, b); return (b[0] + (a[0] - b[0]) * d / L, b[1] + (a[1] - b[1]) * d / L)
    o = palisade(l, towards(l, btm, gap), s, True) + palisade(towards(r, btm, gap), r, s, True)
    o += gate(s)
    if s == 3:
        for (cx, cy) in (l, r):
            o += f'<path d="M{cx - 16} {cy} V{cy - 54} H{cx + 16} V{cy} Z" fill="{STONE}" stroke="{INK}" stroke-width="1.2"/><path d="M{cx - 19} {cy - 54} L{cx} {cy - 74} L{cx + 19} {cy - 54} Z" fill="{SHINGLE}" stroke="{INK}" stroke-width="1.2"/>'
    return o

# --- Backdrops: sky, mountains, forest and the raised village ground ----------------------
# Season palettes: placeholders in the gradients above are replaced by these.
PALETTES = {
    'summer': {'#86a352': '#86a352', '#6a8c3e': '#6a8c3e', '#a89a62': '#a89a62', '#8fa058': '#8fa058', 'BR': '.2', 'BG': '.32', 'BB': '.1'},
    'autumn': {'#86a352': '#a29a4c', '#6a8c3e': '#857a38', '#a89a62': '#a8905e', '#8fa058': '#9a8e4e', 'BR': '.45', 'BG': '.25', 'BB': '.05'},
    'winter': {'#86a352': '#eef3f7', '#6a8c3e': '#d3dee8', '#a89a62': '#d9d6cf', '#8fa058': '#e2e8ee', 'BR': '.55', 'BG': '.65', 'BB': '.8',
               '#4b6386': '#5d6f8a', '#d9c49a': '#d6dbe2', '#4a7ea3': '#3f6683', '#22486a': '#1c3a54'},
}

def backdrop(coast):
    rnd = random.Random(5)
    t, r, b, l = GROUND['top'], GROUND['right'], GROUND['bottom'], GROUND['left']
    d = '''<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4b6386"/><stop offset=".7" stop-color="#a9b9bb"/><stop offset="1" stop-color="#d9c49a"/></linearGradient>
<linearGradient id="grass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#86a352"/><stop offset="1" stop-color="#6a8c3e"/></linearGradient>
<linearGradient id="earth" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7a5a36"/><stop offset="1" stop-color="#4a3420"/></linearGradient>
<linearGradient id="sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4a7ea3"/><stop offset="1" stop-color="#22486a"/></linearGradient>
<radialGradient id="yardg" cx=".5" cy=".5" r=".6"><stop offset="0" stop-color="#a89a62"/><stop offset="1" stop-color="#8fa058"/></radialGradient>
<filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" seed="3"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 .9 -.32"/><feComposite in2="SourceAlpha" operator="in"/></filter>
<filter id="blotch" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".012" numOctaves="3" seed="8"/><feColorMatrix values="0 0 0 0 BR  0 0 0 0 BG  0 0 0 0 BB  0 0 0 1.4 -.55"/><feComposite in2="SourceAlpha" operator="in"/></filter>
<filter id="light" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".02" numOctaves="2" seed="21"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 .97  0 0 0 0 .85  0 0 0 1.2 -.6"/><feComposite in2="SourceAlpha" operator="in"/></filter>'''
    pal = PALETTES[SEASON]
    for key, val in pal.items(): d = d.replace(key, val)
    o = '<rect width="1000" height="640" fill="url(#sky)"/>'
    for cx, cy, sc in [(160, 40, 1), (620, 28, .8), (820, 70, .6)]:
        o += f'<g fill="#eef0f2" opacity=".8"><ellipse cx="{cx}" cy="{cy}" rx="{50 * sc}" ry="{12 * sc}"/><ellipse cx="{cx + 22 * sc}" cy="{cy - 9 * sc}" rx="{28 * sc}" ry="{13 * sc}"/></g>'
    o += '<path d="M0 170 L70 100 L130 140 L230 50 L330 132 L410 80 L490 120 L580 40 L680 120 L760 76 L850 128 L930 60 L1000 110 V260 H0 Z" fill="#6c7a8c"/>'
    for x, y in [(230, 50), (580, 40), (930, 60), (410, 80), (760, 76), (70, 100)]:
        o += f'<path d="M{x} {y} L{x - 18} {y + 16} L{x - 7} {y + 12} L{x} {y + 18} L{x + 9} {y + 11} L{x + 18} {y + 15} Z" fill="#f1f3f5"/>'
    hills = {'summer': '#55743f', 'autumn': '#7d7a3a', 'winter': '#c9d4de'}[SEASON]
    o += f'<path d="M0 200 Q150 150 300 190 T620 180 T1000 170 V300 H0 Z" fill="{hills}"/>'
    if coast:
        o += '<path d="M0 300 Q500 228 1000 215 V640 H0 Z" fill="url(#sea)"/>'
        for _ in range(40):
            x, y = rnd.choice([rnd.uniform(0, 240), rnd.uniform(760, 990)]), rnd.uniform(300, 630)
            if y > 600 - (x - 520) * 0.15 or (y < 380 and x < 700): pass
            o += f'<path d="M{x:.0f} {y:.0f} q7 -4 14 0 t14 0" stroke="#a9cbe0" stroke-width="1.6" fill="none" opacity=".6" stroke-linecap="round"/>'
    else:
        low = {'summer': '#4c6a33', 'autumn': '#6c6430', 'winter': '#b7c5d2'}[SEASON]
        o += f'<path d="M0 260 Q500 210 1000 250 V640 H0 Z" fill="{low}"/>'
    # Forest behind the ground
    for q in range(46):
        x = 10 + q * 22 + rnd.uniform(-6, 6)
        if coast and x > 600: break
        y = 150 + abs(x - 500) * .48 + rnd.uniform(-6, 18) - 8
        o += tree(0, 0).replace('', '') if False else ''
        s_ = rnd.uniform(.9, 1.4)
        o += f'<g transform="translate({x:.0f} {y:.0f})">{tree(0, 0, s_)}</g>'
    # Raised ground: cliff faces, then the top
    drop = 46
    o += f'<path d="M{l[0]} {l[1]} L{b[0]} {b[1]} L{b[0]} {b[1] + drop} L{l[0]} {l[1] + drop * .6} Z" fill="url(#earth)" stroke="{INK}" stroke-width="1.5"/>'
    o += f'<path d="M{b[0]} {b[1]} L{r[0]} {r[1]} L{r[0]} {r[1] + drop * .6} L{b[0]} {b[1] + drop} Z" fill="{"#c9b27a" if coast else "url(#earth)"}" stroke="{INK}" stroke-width="1.5"/>'
    for q in range(12):  # strata lines in the cliff
        tt = (q + .5) / 12
        x0 = l[0] + (b[0] - l[0]) * tt; y0 = l[1] + (b[1] - l[1]) * tt
        o += f'<path d="M{x0:.0f} {y0 + 12:.0f} l{rnd.uniform(14, 30):.0f} {rnd.uniform(4, 14):.0f}" stroke="#3a2818" stroke-width="1" opacity=".5"/>'
    o += f'<path d="M{l[0]} {l[1]} L{b[0]} {b[1]} L{b[0]} {b[1] + drop} L{l[0]} {l[1] + drop * .6} Z M{b[0]} {b[1]} L{r[0]} {r[1]} L{r[0]} {r[1] + drop * .6} L{b[0]} {b[1] + drop} Z" fill="#000" filter="url(#grain)"/>'
    top = f'M{t[0]} {t[1]} L{r[0]} {r[1]} L{b[0]} {b[1]} L{l[0]} {l[1]} Z'
    o += f'<path d="{top}" fill="url(#grass)" stroke="{INK}" stroke-width="1.5"/>'
    o += f'<path d="{top}" fill="#000" filter="url(#blotch)"/><path d="{top}" fill="#000" filter="url(#light)"/><path d="{top}" fill="#000" filter="url(#grain)" opacity=".35"/>'
    # Village yard inside the ring, roads to the gate and out to the corners
    R = RING
    o += f'<path d="M{R["top"][0]} {R["top"][1]} L{R["right"][0]} {R["right"][1]} L{R["bottom"][0]} {R["bottom"][1]} L{R["left"][0]} {R["left"][1]} Z" fill="url(#yardg)" opacity=".75"/>'
    road = '#b89c66' if SEASON != 'winter' else '#b9ad9a'
    o += f'<path d="M500 360 L500 585 M500 360 Q330 330 120 345 M500 360 Q680 330 900 345 M500 360 L500 210" stroke="{road}" stroke-width="16" fill="none" stroke-linecap="round" opacity=".9"/>'
    o += f'<path d="M500 360 L500 585 M500 360 Q330 330 120 345 M500 360 Q680 330 900 345 M500 360 L500 210" stroke="#a68a55" stroke-width="2" stroke-dasharray="3 9" fill="none" opacity=".8"/>'
    for _ in range(120):  # grass tufts on the ground
        x, y = rnd.uniform(40, 960), rnd.uniform(110, 570)
        if abs(x - 500) / 485 + abs(y - 340) / 245 > .95: continue
        tuft = {'summer': '#5d7d33', 'autumn': '#7d6a2e', 'winter': '#9fb0bf'}[SEASON]
        o += f'<path d="M{x - 3:.0f} {y:.0f} l1.5 -5 M{x:.0f} {y:.0f} v-6 M{x + 3:.0f} {y:.0f} l-1.5 -5" stroke="{tuft}" stroke-width="1.2" fill="none" stroke-linecap="round"/>'
    # Birches and rowans among the spruces: green in summer, gold and red in autumn, bare in winter
    lrnd = random.Random(17)
    for (x, y) in [(40, 300), (95, 290), (905, 300), (960, 330), (300, 170), (700, 175), (380, 150), (620, 140), (180, 250), (820, 255)]:
        if coast and x > 600 and y > 250: continue
        col = {'summer': lrnd.choice(['#6f9a3c', '#7fa847']), 'autumn': lrnd.choice(['#d9a13a', '#c4532c', '#e0b84a']), 'winter': ''}[SEASON]
        o += leafy(x, y, lrnd.uniform(.9, 1.2), col)
    for (x, y) in [(60, 320), (940, 320), (520, 120), (470, 118), (80, 368), (930, 372)]:
        o += f'<g transform="translate({x} {y})">{tree(0, 0, 1.0)}</g>'
    if SEASON == 'winter':
        o = o.replace('fill="#f1f3f5"', 'fill="#ffffff"')
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 640" preserveAspectRatio="xMidYMid slice"><defs>{d}</defs>{o}</svg>\n'
    open(os.path.join(OUT, f'village-iso-{"coast" if coast else "inland"}-{SEASON}.svg'), 'w').write(svg)

def write_buildings(name):
    out = ['<svg xmlns="http://www.w3.org/2000/svg">', '<!-- Runriket village buildings, isometric, three stages each. Made by tools/make-buildings.py. -->']
    for k, body in B.items():
        vb = '0 0 1000 640' if k.startswith('wall') else '-130 -200 260 270'
        out.append(f'<symbol id="{k}" viewBox="{vb}" overflow="visible">{body}</symbol>')
    out.append('</svg>')
    open(os.path.join(OUT, name), 'w').write('\n'.join(out) + '\n')
    print(name, len(B), 'symbols,', sum(len(b) for b in B.values()) // 1024, 'KB')

for SEASON in ('summer', 'autumn', 'winter'):
    backdrop(False)
    backdrop(True)
    if SEASON != 'autumn':
        build_all()
        write_buildings('buildings.svg' if SEASON == 'summer' else 'buildings-winter.svg')
