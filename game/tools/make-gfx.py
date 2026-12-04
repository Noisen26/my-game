# Generates the game's scenery: map terrain tiles and the start page picture.
# (The village view is made by tools/make-buildings.py.)
# Run: python3 tools/make-gfx.py public/gfx
import os, sys, random

OUT = sys.argv[1] if len(sys.argv) > 1 else 'public/gfx'
os.makedirs(OUT, exist_ok=True)
INK = '#1e150c'

def write(name, w, h, body, defs=''):
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" preserveAspectRatio="xMidYMid slice">'
    if defs: svg += f'<defs>{defs}</defs>'
    svg += body + '</svg>\n'
    open(os.path.join(OUT, name), 'w').write(svg)

# --- Map terrain (40x40, two variants each) ------------------------------------------------
def tree(x, y, s, c='#1f4220', c2='#3d6e35'):
    return (f'<path d="M{x} {y-14*s} L{x+7*s} {y-2*s} H{x-7*s} Z" fill="{c2}"/>'
            f'<path d="M{x} {y-14*s} L{x+7*s} {y-2*s} H{x} Z" fill="{c}"/>'
            f'<path d="M{x} {y-9*s} L{x+8*s} {y+2*s} H{x-8*s} Z" fill="{c2}"/>'
            f'<path d="M{x} {y-9*s} L{x+8*s} {y+2*s} H{x} Z" fill="{c}"/>'
            f'<rect x="{x-1*s}" y="{y+2*s}" width="{2*s}" height="{3*s}" fill="#4a2f17"/>')

def tuft(x, y, c='#7f9c50'):
    return f'<path d="M{x-2} {y} L{x-1} {y-3} M{x} {y} V{y-4} M{x+2} {y} L{x+1} {y-3}" stroke="{c}" stroke-width="0.8" stroke-linecap="round" fill="none"/>'

def terrain():
    rnd = random.Random(7)
    for v in (1, 2):
        # Meadow
        b = '<rect width="40" height="40" fill="#5d7a3a"/>'
        b += f'<ellipse cx="{12 if v==1 else 28}" cy="{26 if v==1 else 12}" rx="14" ry="8" fill="#668444"/>'
        for _ in range(9): b += tuft(rnd.uniform(3, 37), rnd.uniform(5, 38))
        for _ in range(3 if v == 1 else 2):
            b += f'<circle cx="{rnd.uniform(4,36):.1f}" cy="{rnd.uniform(4,36):.1f}" r="0.9" fill="{rnd.choice(["#e8d77a","#efe8d6","#c98fb8"])}"/>'
        write(f't-meadow-{v}.svg', 40, 40, b)
        # Forest
        b = '<rect width="40" height="40" fill="#2f5a2c"/><ellipse cx="20" cy="34" rx="20" ry="7" fill="#29502a"/>'
        spots = [(10, 16, .9), (28, 13, 1), (19, 27, 1.1), (34, 30, .8), (5, 34, .8)] if v == 1 else [(13, 12, 1), (30, 20, 1.05), (9, 30, .95), (24, 34, .85), (36, 8, .7)]
        for x, y, s in sorted(spots, key=lambda p: p[1]): b += tree(x, y, s)
        write(f't-forest-{v}.svg', 40, 40, b)
        # Hills
        b = '<rect width="40" height="40" fill="#8a7a4e"/>'
        hills = [(12, 26, 13, 9), (30, 34, 12, 8)] if v == 1 else [(26, 22, 14, 10), (9, 36, 11, 7)]
        for cx, cy, rx, ry in hills:
            b += f'<path d="M{cx-rx} {cy} Q{cx} {cy-2*ry} {cx+rx} {cy} Z" fill="#9c8b5b"/>'
            b += f'<path d="M{cx} {cy-ry} Q{cx+rx*.6} {cy-ry*.8} {cx+rx} {cy} H{cx} Z" fill="#7d6e45"/>'
        for _ in range(5): b += tuft(rnd.uniform(3, 37), rnd.uniform(5, 38), '#a89a68')
        write(f't-hills-{v}.svg', 40, 40, b)
        # Mountain
        b = '<rect width="40" height="40" fill="#6f747b"/>'
        peaks = [(14, 6, 26, 12), (30, 14, 36, 10)] if v == 1 else [(24, 5, 30, 14), (9, 15, 38, 9)]
        for px, py, base, half in peaks:
            b += f'<path d="M{px-half*1.4} {base} L{px} {py} L{px+half*1.4} {base} Z" fill="#8a9098"/>'
            b += f'<path d="M{px} {py} L{px+half*1.4} {base} H{px+2} Z" fill="#5f646b"/>'
            b += f'<path d="M{px} {py} L{px-4} {py+6} L{px-1.5} {py+5} L{px+1} {py+7} L{px+4} {py+5.5} Z" fill="#eef1f4"/>'
        write(f't-mountain-{v}.svg', 40, 40, b)
        # Lake
        b = '<rect width="40" height="40" fill="#2f5d84"/>'
        b += f'<ellipse cx="{14 if v==1 else 26}" cy="{14 if v==1 else 24}" rx="12" ry="7" fill="#34668f"/>'
        rows = [(6, 10), (22, 18), (8, 28), (24, 34)] if v == 1 else [(20, 8), (5, 17), (22, 27), (8, 36)]
        for x, y in rows:
            b += f'<path d="M{x} {y} q2 -2 4 0 t4 0" stroke="#7fa8c9" stroke-width="1" fill="none" stroke-linecap="round"/>'
        write(f't-lake-{v}.svg', 40, 40, b)

# --- Village backdrop (1000x360) ------------------------------------------------------------
SKY = '''<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b4f6b"/><stop offset=".55" stop-color="#8fa3a8"/><stop offset="1" stop-color="#d9b98a"/></linearGradient>
<linearGradient id="sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3d6f93"/><stop offset="1" stop-color="#244a68"/></linearGradient>
<radialGradient id="ground" cx=".5" cy=".35" r=".7"><stop offset="0" stop-color="#7d9a4c"/><stop offset="1" stop-color="#4c6a2f"/></radialGradient>'''

def village(coast):
    rnd = random.Random(3)
    b = '<rect width="1000" height="360" fill="url(#sky)"/>'
    b += '<circle cx="820" cy="58" r="26" fill="#f3e2b4" opacity=".85"/>'
    # Clouds
    for cx, cy, s in [(180, 50, 1), (560, 34, .8), (700, 80, .6)]:
        b += f'<g fill="#e9e4da" opacity=".7"><ellipse cx="{cx}" cy="{cy}" rx="{46*s}" ry="{12*s}"/><ellipse cx="{cx+20*s}" cy="{cy-8*s}" rx="{26*s}" ry="{12*s}"/></g>'
    # Far mountains with snow
    b += '<path d="M0 150 L80 92 L140 128 L230 60 L320 122 L400 84 L470 130 L560 70 L650 128 L740 88 L820 120 L900 66 L1000 118 V200 H0 Z" fill="#6c7a8c"/>'
    for x, y in [(230, 60), (560, 70), (900, 66), (80, 92), (400, 84), (740, 88)]:
        b += f'<path d="M{x} {y} L{x-16} {y+14} L{x-6} {y+11} L{x} {y+16} L{x+8} {y+10} L{x+16} {y+13} Z" fill="#eef1f4"/>'
    # Near hills
    b += '<path d="M0 170 Q120 120 260 160 T540 150 T820 158 T1000 140 V220 H0 Z" fill="#4f6d40"/>'
    shore = 'M770 360 Q780 296 850 268 Q920 244 1000 246'
    ground = '<path d="M0 205 Q500 170 1000 200 V360 H0 Z" fill="url(#ground)"/>'
    if coast:
        ground += f'<path d="{shore} V360 Z" fill="url(#sea)"/>'
        ground += f'<path d="{shore}" stroke="#d6c08a" stroke-width="9" fill="none" stroke-linecap="round"/>'
        for x, y in [(880, 290), (950, 272), (930, 320), (830, 340), (960, 345)]:
            ground += f'<path d="M{x} {y} q8 -5 16 0 t16 0" stroke="#9cc0da" stroke-width="2" fill="none" stroke-linecap="round" opacity=".7"/>'
    b += ground
    # Forest edge on the left
    for i in range(14):
        x = 10 + i * 17 + rnd.uniform(-5, 5); y = 214 + rnd.uniform(-8, 14) + (i % 3) * 6
        if x > 230: break
        s = rnd.uniform(2.1, 2.9)
        b += tree(round(x, 1), round(y, 1), round(s, 2), '#1d3f20', '#2f5a2c')
    # Paths from the hall
    paths = 'M480 240 Q420 290 300 345 M480 240 Q560 290 600 350 M480 240 Q360 235 220 262 M480 240 Q650 225 800 232'
    b += f'<path d="{paths}" stroke="#b49a63" stroke-width="9" fill="none" stroke-linecap="round" opacity=".65"/>'
    # Grass tufts
    for _ in range(40):
        x, y = rnd.uniform(20, 980), rnd.uniform(240, 352)
        if coast and x > 760 and y > 246 + (1000 - x) * 0.1: continue
        b += f'<path d="M{x-4:.0f} {y:.0f} l2 -6 M{x:.0f} {y:.0f} v-8 M{x+4:.0f} {y:.0f} l-2 -6" stroke="#9ab869" stroke-width="1.5" fill="none" stroke-linecap="round"/>'
    write('village-coast.svg' if coast else 'village-inland.svg', 1000, 360, b, SKY)

# --- Start page picture (1200x420): a longship on a fjord at dusk -------------------------
def login():
    d = '''<linearGradient id="dusk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c2236"/><stop offset=".55" stop-color="#6b4a4a"/><stop offset="1" stop-color="#e0a35c"/></linearGradient>
<linearGradient id="fjord" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c78a4f"/><stop offset=".25" stop-color="#4b4a5a"/><stop offset="1" stop-color="#151a26"/></linearGradient>'''
    b = '<rect width="1200" height="420" fill="url(#dusk)"/>'
    rnd = random.Random(11)
    for _ in range(40):
        b += f'<circle cx="{rnd.uniform(0,1200):.0f}" cy="{rnd.uniform(0,140):.0f}" r="{rnd.uniform(.6,1.6):.1f}" fill="#f4ecd8" opacity="{rnd.uniform(.3,.9):.2f}"/>'
    b += '<circle cx="960" cy="262" r="64" fill="#f1c27a" opacity=".9"/>'
    b += '<path d="M0 270 L90 170 L160 230 L260 110 L380 250 L470 190 L560 262 H0 Z" fill="#2b2a3a"/>'
    b += '<path d="M640 262 L720 200 L800 240 L930 120 L1040 220 L1120 160 L1200 210 V262 Z" fill="#2b2a3a"/>'
    for x, y in [(260, 110), (930, 120), (90, 170), (1120, 160)]:
        b += f'<path d="M{x} {y} L{x-22} {y+22} L{x-8} {y+17} L{x} {y+25} L{x+10} {y+16} L{x+22} {y+21} Z" fill="#cfc6c8" opacity=".85"/>'
    b += '<path d="M0 300 L120 240 L230 290 L330 262 L420 310 H0 Z M780 300 L900 250 L1010 280 L1200 230 V320 H780 Z" fill="#1a1a26"/>'
    b += '<rect y="262" width="1200" height="158" fill="url(#fjord)"/>'
    b += '<path d="M920 268 H1000 M905 285 H1015 M935 300 H985" stroke="#f1c27a" stroke-width="3" opacity=".6" stroke-linecap="round"/>'
    for _ in range(18):
        x, y = rnd.uniform(0, 1200), rnd.uniform(300, 410)
        b += f'<path d="M{x:.0f} {y:.0f} q10 -5 20 0 t20 0" stroke="#7d86a0" stroke-width="1.5" fill="none" opacity=".45"/>'
    # Longship silhouette
    s = f'''<g transform="translate(955 302) scale(.9)" fill="#120e10">
<path d="M-170 0 Q-160 34 -20 36 H40 Q170 34 182 0 Q150 14 0 14 Q-140 14 -170 0 Z"/>
<path d="M-170 0 Q-196 -22 -182 -52 Q-170 -62 -160 -50 Q-168 -40 -162 -34 Q-176 -20 -164 -4 Z"/>
<path d="M182 0 Q204 -24 194 -46 Q186 -52 180 -44 Q190 -30 172 -6 Z"/>
<rect x="2" y="-150" width="6" height="152"/>
<path d="M-62 -140 H72 Q80 -80 72 -24 H-62 Q-70 -80 -62 -140 Z" fill="#7d2b1d"/>
<path d="M-40 -140 Q-46 -80 -40 -24 M-10 -140 Q-14 -80 -10 -24 M22 -140 Q18 -80 22 -24 M50 -140 Q46 -80 50 -24" stroke="#d9c7a0" stroke-width="9" fill="none" opacity=".9"/>
<g fill="#b07a3a">{"".join(f'<circle cx="{x}" cy="6" r="7"/>' for x in range(-130, 150, 26))}</g>
</g>'''
    b += s
    b += '<rect width="1200" height="420" fill="#0d0a08" opacity=".25"/>'
    write('login.svg', 1200, 420, b, d)

terrain()
login()
print('written to', OUT)
