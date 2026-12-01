"""Значки панели действий из рисунков пользователя docs/design/activity-icons/<id>.png.

Рисунки (19.10.2026): по одному значку на тёмном ровном фоне, неоновый стиль, кадр 780×780. Выход — 12 PNG 128×128
в packages/app/src/renderer/src/assets/activity: <id>-dark.png (тело + свечение, как на рисунке) и <id>-light.png
(тело + мягкая тень: светлых рисунков нет, голубое свечение на светлой панели выглядит грязной дымкой). Их подключал
activityArt.ts — до 20.10.2026: с тех пор на панели codicon (просьба пользователя); вернуть — по CLAUDE.md, коммит 0741874.

Как вырезается:
- фон — медиана по краю кадра; непрозрачность — color-to-alpha к фону (шум фона — в ноль);
- тело: всё, что заметно светлее фона (> STRONG), с заливкой замкнутых тёмных частей (середина шестерёнки, круг
  аватара); свечение снаружи — полупрозрачное и гаснет к FALL px от тела;
- у Git нарисованный кружок с числом убран (настоящее число рисует ActivityBadge), правый узел оставлен целым,
  свечение на месте кружка достроено по самой ветке;
- общий масштаб для всех значков (как на рисунках), центр — по рамке тела. Холст зафиксирован (CANVAS_L, 20.10.2026):
  новый рисунок не меняет масштаб готовых значков; не помещается в холст — скрипт останавливается.

Запуск (Python 3 + numpy + Pillow, в сборке не участвует):
  python scripts/activity-icons.py [--only id,id] [--rescale] [--src папка] [--out папка] [--preview папка-для-крупных-png]
  --only lab   — только этот значок (рисунок docs/design/activity-icons/lab.png), остальные PNG не трогаются;
  --rescale    — пересчитать холст по самому крупному рисунку (меняет масштаб ВСЕХ значков — только осознанно).
"""
import argparse
import os

import numpy as np
from PIL import Image

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
ap = argparse.ArgumentParser()
ap.add_argument('--src', default=os.path.join(ROOT, 'docs', 'design', 'activity-icons'))
ap.add_argument('--out', default=os.path.join(ROOT, 'packages', 'app', 'src', 'renderer', 'src', 'assets', 'activity'))
ap.add_argument('--preview')
ap.add_argument('--only', help='через запятую: только эти значки')
ap.add_argument('--rescale', action='store_true', help='пересчитать общий холст по рисункам')
args = ap.parse_args()
os.makedirs(args.out, exist_ok=True)
if args.preview:
    os.makedirs(args.preview, exist_ok=True)

NAMES = ['explorer', 'chats', 'git', 'skills', 'accounts', 'settings']
if args.only:
    NAMES = [n.strip() for n in args.only.split(',') if n.strip()]
# общий холст рисунков 19.10.2026 (тело до 583 px + поля): от него масштаб всех значков
CANVAS_L = 671
# тело ярче фона на 0.9+, свечение у края — не больше 0.2
STRONG = 0.5
# у шестерёнки низ металла тёмный (0.35–0.42), а свечение под ней не больше 0.04
STRONG_ICON = {'settings': 0.25}
# свечение гаснет между r0 и r1 px от тела
FALL = (28, 56)
RMAX = 60
CANVAS_MARGIN = 44
EDGE_RAMP = 20
OUT = 128
# правый узел ветки в кадре git.png (x, y): над ним нарисован кружок с числом
GIT_NODE = (478, 368)
# тень светлого варианта: размытие, сдвиг вниз, непрозрачность, цвет
SHADOW = {'sigma': 16.0, 'dy': 12, 'alpha': 0.30, 'rgb': (14, 22, 52)}


def cta(C, B):
    """color-to-alpha к тёмному фону: насколько пиксель светлее фона, и его «чистый» цвет."""
    a = ((C - B) / (1 - B)).max(axis=2)
    a = np.clip((a - 0.01) / 0.99, 0, 1)
    F = B + (C - B) / np.maximum(a[..., None], 1e-3)
    return a, np.clip(F, 0, 1)


def dil(m, cross=False):
    o = m.copy()
    o[1:, :] |= m[:-1, :]
    o[:-1, :] |= m[1:, :]
    o[:, 1:] |= m[:, :-1]
    o[:, :-1] |= m[:, 1:]
    if not cross:
        o[1:, 1:] |= m[:-1, :-1]
        o[:-1, :-1] |= m[1:, 1:]
        o[1:, :-1] |= m[:-1, 1:]
        o[:-1, 1:] |= m[1:, :-1]
    return o


def erode(m, cross=False):
    return ~dil(~m, cross)


def fill_holes(m):
    out = np.zeros_like(m)
    out[0, :] = ~m[0, :]
    out[-1, :] = ~m[-1, :]
    out[:, 0] = ~m[:, 0]
    out[:, -1] = ~m[:, -1]
    while True:
        nxt = dil(out, cross=True) & ~m
        if np.array_equal(nxt, out):
            return ~out
        out = nxt


def distance(m, rmax=RMAX):
    """Восьмиугольная дистанция (шаги крест/квадрат по очереди) до маски, до rmax."""
    d = np.full(m.shape, np.inf, np.float32)
    d[m] = 0
    cur = m.copy()
    for r in range(1, rmax + 1):
        nxt = dil(cur, cross=(r % 2 == 1))
        d[nxt & ~cur] = r
        cur = nxt
    return d


def gblur(img, s):
    r = max(1, int(3 * s + 0.5))
    x = np.arange(-r, r + 1, dtype=np.float32)
    k = np.exp(-x * x / (2 * s * s))
    k /= k.sum()

    def conv(a, axis):
        pad = [(0, 0)] * a.ndim
        pad[axis] = (r, r)
        p = np.pad(a, pad)
        out = np.zeros_like(a)
        n = a.shape[axis]
        for i, w in enumerate(k):
            sl = [slice(None)] * a.ndim
            sl[axis] = slice(i, i + n)
            out += w * p[tuple(sl)]
        return out

    return conv(conv(img, 0), 1)


def soften(m):
    """Мягкий край бинарной маски наружу на ~1 px (внутри остаётся 1)."""
    f = m.astype(np.float32)
    k = np.array([0.25, 0.5, 0.25], np.float32)
    p = np.pad(f, 1)
    h = k[0] * p[:, :-2] + k[1] * p[:, 1:-1] + k[2] * p[:, 2:]
    v = k[0] * h[:-2, :] + k[1] * h[1:-1, :] + k[2] * h[2:, :]
    return np.maximum(v, f)


def remove_git_badge(C, body):
    """Кружок с числом над правым узлом ветки: маска кружка и вес удаления его свечения (1 у кружка → 0)."""
    h, w = body.shape
    # правый узел в кадре git.png — GIT_NODE; радиус — по краю кольца вправо и вниз (вверху кружок, слева входит ветка)
    cy, cx = GIT_NODE[1], GIT_NODE[0]

    def edge(vy, vx):
        r = 10.0
        while r < 140 and body[int(round(cy + vy * r)), int(round(cx + vx * r))]:
            r += 0.5
        return r

    rn = float(np.median([edge(0, 1), edge(1, 0), edge(0.7071, 0.7071)]))
    yy, xx = np.mgrid[0:h, 0:w]
    disk = (yy - cy) ** 2 + (xx - cx) ** 2 <= (rn + 0.5) ** 2
    badge = body & (xx >= cx - 15) & (yy <= cy) & ~disk
    w_rm = np.clip((44 - distance(badge, 50)) / (44 - 6), 0, 1)
    print(f'  git: узел ({cx:.0f}, {cy:.0f}) r={rn}, кружок {int(badge.sum())} px')
    return badge, w_rm


icons = {}
for name in NAMES:
    C = np.asarray(Image.open(os.path.join(args.src, f'{name}.png')).convert('RGB')).astype(np.float32) / 255.0
    B = np.median(np.concatenate([C[:20].reshape(-1, 3), C[-20:].reshape(-1, 3), C[:, :20].reshape(-1, 3), C[:, -20:].reshape(-1, 3)]), axis=0)
    a, F = cta(C, B)
    body = fill_holes(erode(dil(a > STRONG_ICON.get(name, STRONG))))
    w_rm = np.zeros(a.shape, np.float32)
    if name == 'git':
        badge, w_rm = remove_git_badge(C, body)
        body &= ~badge
    d = distance(body)
    fall = np.clip((FALL[1] - d) / (FALL[1] - FALL[0]), 0, 1)
    ag = a * fall * (1 - w_rm)
    ag[body] = 0
    bs = soften(body)
    # тёмный: тело поверх свечения
    alpha = bs + (1 - bs) * ag
    P = C * bs[..., None] + F * (ag * (1 - bs))[..., None]
    if name == 'git':
        # свечение на месте кружка — по ветке: две гауссианы, амплитуды — по свечению ветки вдали от кружка
        bf = body.astype(np.float32)
        A1, A2 = gblur(bf, 5.0), gblur(bf, 16.0)
        P1, P2 = gblur(C * bf[..., None], 5.0), gblur(C * bf[..., None], 16.0)
        sel = (~body) & (w_rm < 0.02) & (d >= 1) & (d <= 40)
        k, *_ = np.linalg.lstsq(np.stack([A1[sel], A2[sel]], axis=1), a[sel], rcond=None)
        k = np.clip(k, 0, None)
        ga = np.clip(k[0] * A1 + k[1] * A2, 0, 1) * w_rm
        gP = np.minimum((k[0] * P1 + k[1] * P2) * w_rm[..., None], ga[..., None])
        P = P + (1 - alpha)[..., None] * gP
        alpha = alpha + (1 - alpha) * ga
    # светлый: тело поверх мягкой тени
    sh = np.roll(gblur(bs, SHADOW['sigma']), SHADOW['dy'], axis=0) * SHADOW['alpha']
    sh_rgb = np.array(SHADOW['rgb'], np.float32) / 255.0
    alpha_l = bs + (1 - bs) * sh
    P_l = C * bs[..., None] + (sh * (1 - bs))[..., None] * sh_rgb
    icons[name] = {'dark': (P, alpha), 'light': (P_l, alpha_l), 'body': body}

# --- общий холст, центр — по рамке тела; края холста гаснут ---
ext = 0
for v in icons.values():
    ys, xs = np.nonzero(v['body'])
    ext = max(ext, ys.max() - ys.min() + 1, xs.max() - xs.min() + 1)
need = int(ext + 2 * CANVAS_MARGIN)
if args.rescale:
    L = need
elif need > CANVAS_L:
    raise SystemExit(f'рисунок крупнее холста: тело {ext} px, нужно {need} px > {CANVAS_L} px — уменьшите рисунок или --rescale')
else:
    L = CANVAS_L
ramp = np.clip(np.arange(L, dtype=np.float32) / EDGE_RAMP, 0, 1)
edge = np.minimum(ramp, ramp[::-1])[None, :] * np.minimum(ramp, ramp[::-1])[:, None]
print(f'тело до {ext} px, холст {L} px -> {OUT} px')

for name, v in icons.items():
    ys, xs = np.nonzero(v['body'])
    oy = int(round((ys.min() + ys.max()) / 2 - L / 2))
    ox = int(round((xs.min() + xs.max()) / 2 - L / 2))
    for kind in ('light', 'dark'):
        P, alpha = v[kind]
        cP = np.zeros((L, L, 3), np.float32)
        ca = np.zeros((L, L), np.float32)
        sy0, sx0 = max(0, oy), max(0, ox)
        sy1, sx1 = min(alpha.shape[0], oy + L), min(alpha.shape[1], ox + L)
        cP[sy0 - oy:sy1 - oy, sx0 - ox:sx1 - ox] = P[sy0:sy1, sx0:sx1]
        ca[sy0 - oy:sy1 - oy, sx0 - ox:sx1 - ox] = alpha[sy0:sy1, sx0:sx1]
        rgba = np.concatenate([cP * edge[..., None], (ca * edge)[..., None]], axis=2)
        # уменьшение в premultiplied (RGBa) — без светлых и тёмных ореолов по краю
        im = Image.fromarray((np.clip(rgba, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGBa')
        path = os.path.join(args.out, f'{name}-{kind}.png')
        im.resize((OUT, OUT), Image.LANCZOS).convert('RGBA').save(path, optimize=True)
        if args.preview:
            im.convert('RGBA').save(os.path.join(args.preview, f'{name}-{kind}-big.png'))
        print(f'{os.path.relpath(path, ROOT)}: {os.path.getsize(path)} байт')
