#!/usr/bin/env python3
"""Original, deterministic Long Tail motion film. Requires pycairo, numpy, ffmpeg.

python3 demo/render.py --preview
python3 demo/render.py                 # 1080 x 1080, 30 fps, exactly 60 seconds
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
import tempfile
import wave
from pathlib import Path

import cairo
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "demo"
MEDIA = ROOT / "app/public/demo"
W = H = 1080
FPS = 30
DURATION = 60
INK = "#111a30"
CREAM = "#f6f3e9"
MINT = "#65f6c3"
PURPLE = "#aa88ff"
CORAL = "#ff8b89"
MUTED = "#b0b8d5"
YELLOW = "#ffe495"
SKY = "#92d9f6"
SKY_BOTTOM = "#edf8ec"
GREEN = "#14765b"
LIGHT_MUTED = "#486779"


def clamp(x, lo=0.0, hi=1.0):
    return max(lo, min(hi, x))


def ease(x):
    x = clamp(x)
    return x * x * (3 - 2 * x)


def lerp(a, b, t):
    return a + (b - a) * t


def rgb(color):
    return tuple(int(color[i:i + 2], 16) / 255 for i in (1, 3, 5))


def mix(a, b, t):
    return tuple(lerp(x, y, t) for x, y in zip(rgb(a), rgb(b)))


class Film:
    def __init__(self):
        self.surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
        self.c = cairo.Context(self.surface)
        self.c.set_line_cap(cairo.LINE_CAP_ROUND)
        self.c.set_line_join(cairo.LINE_JOIN_ROUND)
        self.rng = np.random.default_rng(42)
        self.drops = self.rng.random((125, 4))
        self.specks = self.rng.random((75, 3))
        report = json.loads((ROOT / "app/public/data/mm.json").read_text())
        self.gain = report["by_k"]["1.0"]["vs"]["mc_ewma:fixed"]["mean_gain_bps"]
        self.pools = report["n_pools"]

    def color(self, col, alpha=1):
        self.c.set_source_rgba(*(rgb(col) if isinstance(col, str) else col), alpha)

    def rect(self, x, y, w, h, col, r=0, alpha=1, stroke=None, sw=1):
        c = self.c
        c.new_path()
        if r:
            r = min(r, w / 2, h / 2)
            for cx, cy, a in [(x + w - r, y + r, -math.pi / 2),
                              (x + w - r, y + h - r, 0),
                              (x + r, y + h - r, math.pi / 2),
                              (x + r, y + r, math.pi)]:
                c.arc(cx, cy, r, a, a + math.pi / 2)
            c.close_path()
        else:
            c.rectangle(x, y, w, h)
        self.color(col, alpha)
        c.fill_preserve() if stroke else c.fill()
        if stroke:
            self.color(stroke, alpha)
            c.set_line_width(sw)
            c.stroke()

    def line(self, pts, col, width=3, alpha=1, close=False, fill=False):
        c = self.c
        c.new_path()
        c.move_to(*pts[0])
        for p in pts[1:]:
            c.line_to(*p)
        if close:
            c.close_path()
        self.color(col, alpha)
        c.set_line_width(width)
        c.fill() if fill else c.stroke()

    def ellipse(self, x, y, rx, ry, col, alpha=1):
        self.c.save()
        self.c.translate(x, y)
        self.c.scale(rx, ry)
        self.c.arc(0, 0, 1, 0, math.tau)
        self.color(col, alpha)
        self.c.fill()
        self.c.restore()

    def text(self, s, x, y, size=32, col=CREAM, weight=True, align="left", alpha=1, maxw=None, font="Lato"):
        c = self.c
        c.select_font_face(font, cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD if weight else cairo.FONT_WEIGHT_NORMAL)
        c.set_font_size(size)
        ext = c.text_extents(s)
        if maxw and ext.width > maxw:
            size *= maxw / ext.width
            c.set_font_size(size)
            ext = c.text_extents(s)
        if align == "center":
            x -= ext.x_advance / 2
        elif align == "right":
            x -= ext.x_advance
        self.color(col, alpha)
        c.move_to(x, y)
        c.show_text(s)

    def tracked(self, s, x, y, size=20, col=MUTED, spacing=4, align="left", alpha=1):
        c = self.c
        c.select_font_face("Lato", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
        c.set_font_size(size)
        width = sum(c.text_extents(ch).x_advance + spacing for ch in s) - spacing
        if align == "center":
            x -= width / 2
        for ch in s:
            self.text(ch, x, y, size, col, alpha=alpha)
            x += c.text_extents(ch).x_advance + spacing

    def gradient(self, top, bottom):
        g = cairo.LinearGradient(0, 0, 0, H)
        g.add_color_stop_rgb(0, *(rgb(top) if isinstance(top, str) else top))
        g.add_color_stop_rgb(1, *(rgb(bottom) if isinstance(bottom, str) else bottom))
        self.c.set_source(g)
        self.c.paint()

    def glow(self, x, y, radius, col, alpha=.25):
        g = cairo.RadialGradient(x, y, 0, x, y, radius)
        g.add_color_stop_rgba(0, *rgb(col), alpha)
        g.add_color_stop_rgba(1, *rgb(col), 0)
        self.c.set_source(g)
        self.c.arc(x, y, radius, 0, math.tau)
        self.c.fill()

    def logo(self, x, y, scale=1, col=MINT):
        for i in range(3):
            pts = [(x + j * 2 * scale, y + i * 7 * scale + math.sin(j / 5) * 4 * scale) for j in range(20)]
            self.line(pts, col, 2.5 * scale)

    def brand(self, dark=False):
        col = INK if dark else CREAM
        self.logo(65, 63, .85, col)
        self.tracked("LONG TAIL", 113, 79, 20, col, 2.3)
        self.text("SOLANA / DEVNET", 1007, 77, 17, col, align="right")

    def heading(self, lines, t, start, col=CREAM, size=72, y=181):
        for i, s in enumerate(lines):
            a = ease((t - start - i * .12) / .55)
            self.text(s, 72, y + i * (size * 1.08) + 22 * (1 - a), size, col, alpha=a, maxw=936)

    def footer(self, s, dark=False, second=None):
        col = INK if dark else CREAM
        self.text(s, 540, 974 if second else 993, 27, col, align="center", maxw=940)
        if second:
            self.text(second, 540, 1014, 21, col, weight=False, align="center", maxw=940)

    def cloud(self, x, y, scale=1, alpha=1, light=False):
        c = self.c
        c.save()
        c.translate(x, y)
        c.scale(scale, scale)
        col = "#ffffff" if light else "#384363"
        self.rect(-105, -3, 240, 66, col, r=32, alpha=alpha)
        for xx, yy, rr in [(-59, -1, 48), (6, -29, 65), (72, 0, 49)]:
            self.ellipse(xx, yy, rr, rr, col, alpha)
        c.restore()

    def weather(self, t, intensity=1, clouds=True):
        if intensity < .005:
            return
        if clouds:
            for i, (x, y, s) in enumerate([(130, 365, 1.35), (490, 337, 1.5), (890, 390, 1.6)]):
                self.cloud(x + math.sin(t * .5 + i) * 30 + (1 - intensity) * (-650 if i == 0 else 950), y, s, .92 * intensity)
        for x, y, speed, length in self.drops:
            yy = 365 + ((y * 760 + t * (360 + 260 * speed)) % 760)
            xx = (x * 1450 - t * (190 + speed * 110)) % 1450 - 150
            self.line([(xx, yy), (xx - 12 - length * 13, yy + 28 + length * 20)], "#9baede", 1.4 + length, .22 * intensity)
        for i in range(5):
            x = ((t * 270 + i * 280) % 1600) - 330
            y = 480 + i * 84 + 12 * math.sin(t + i)
            self.line([(x + j * 5, y + math.sin(j / 16) * 9) for j in range(55)], CREAM, 2, .15 * intensity)

    def ground(self, t, calm=0):
        self.ellipse(540, 908, 610, 90, mix("#0c142b", "#eacc9c", calm))
        for i in range(7):
            x = 70 + i * 153
            self.ellipse(x, 902 + 18 * math.sin(i), 40 + 10 * math.sin(t * 2 + i), 4, "#647196", .25 * (1 - calm))

    def sky(self, t, amount=1, draw_sun=True):
        self.gradient(mix("#14182e", SKY, amount), mix("#263554", SKY_BOTTOM, amount))
        if draw_sun:
            self.sun(930, 323, 52, t, amount)
        self.cloud(174 + 12 * math.sin(t * .2), 350, .35, .50 * amount, True)
        self.cloud(656 + 9 * math.sin(t * .2), 345, .25, .42 * amount, True)

    def data_source(self, x, y, t):
        """Prominent source attribution, with an original generic data icon."""
        self.rect(x - 137, y - 110, 274, 220, "#fbfff4", 24, stroke="#83ad65", sw=2)
        self.ellipse(x, y - 49, 28, 28, "#e4f3ce")
        for i, height in enumerate([14, 25, 36]):
            self.rect(x - 17 + i * 13, y - 31 - height, 8, height, "#658c39", 3)
        self.text("CoinGecko", x, y + 23, 36, "#436f29", align="center")
        self.text("MARKET DATA", x, y + 61, 17, LIGHT_MUTED, align="center")
        self.text("OHLCV · pools · tokens", x, y + 90, 17, LIGHT_MUTED, weight=False, align="center")

    def robot(self, x, y, scale=1, t=0, happy=False, sunglasses=False, angle=0, cocktail=False):
        c = self.c
        c.save()
        c.translate(x, y + math.sin(t * 2.3) * 3)
        c.rotate(angle)
        c.scale(scale, scale)
        # Soft shadow and articulated feet.
        self.ellipse(0, 153, 123, 16, "#080e20", .28)
        self.line([(-49, 99), (-55, 144), (-86, 145)], "#a4a6d8", 19)
        self.line([(49, 99), (61, 143), (90, 143)], "#a4a6d8", 19)
        self.rect(-100, 134, 64, 21, INK, 10)
        self.rect(42, 133, 63, 21, INK, 10)
        # Body: lilac casing, inset screen, and AMM badge.
        self.rect(-106, -113, 212, 235, "#7977bd", 43, stroke=INK, sw=4)
        self.rect(-106, -121, 202, 231, "#cecbfa", 43, stroke=INK, sw=4)
        self.rect(-90, -108, 168, 11, "#e9e7ff", 6)
        self.rect(-89, -83, 169, 99, INK, 25)
        self.line([(-5, -122), (-5 + 6 * math.sin(t * 3), -151)], "#cecbfa", 7)
        self.ellipse(-5 + 6 * math.sin(t * 3), -159, 11, 11, MINT if happy else CORAL)
        blink = (t % 4.7) > 4.51
        if sunglasses:
            self.rect(-74, -64, 61, 40, "#030a17", 12, stroke=MINT, sw=2)
            self.rect(4, -64, 61, 40, "#030a17", 12, stroke=MINT, sw=2)
            self.line([(-13, -51), (4, -51)], MINT, 4)
            self.line([(-64, -57), (-42, -40)], CREAM, 3, .65)
            self.line([(14, -57), (36, -40)], CREAM, 3, .65)
        elif happy:
            for xx in [-43, 35]:
                self.line([(xx - 13, -37), (xx, -48), (xx + 13, -37)], MINT, 7)
        else:
            for xx in [-43, 35]:
                self.ellipse(xx + math.sin(t) * 4, -42, 9, 2 if blink else 13, CREAM)
            self.line([(-62, -69), (-30, -61)], CORAL, 4)
            self.line([(21, -61), (52, -69)], CORAL, 4)
        if happy or sunglasses:
            self.line([(-17, -15), (-4, -8), (9, -15)], MINT, 4)
        else:
            self.line([(-17, -10), (-5, -17), (8, -10)], CORAL, 4)
        self.rect(-62, 39, 114, 43, INK, 12)
        self.tracked("AMM", -40, 69, 25, CREAM, 5)
        for i in range(3):
            self.ellipse(-42 + i * 36, 94, 3, 3, INK, .45)
        self.line([(-109, 13), (-145, 52), (-155, 20 if happy else 79)], "#cecbfa", 18)
        self.ellipse(-155, 20 if happy else 79, 14, 14, "#eceaff")
        sip = ease((math.sin((t - 43) * 1.3) + .3) / 1.3) if cocktail else 0
        arm_y = lerp(-15, -48, sip) if cocktail else 67 + math.sin(t * 3) * 9
        arm_x = lerp(156, 80, sip)
        self.line([(102, 14), (132, 45), (arm_x, arm_y)], "#cecbfa", 18)
        self.ellipse(arm_x, arm_y, 14, 14, "#eceaff")
        if cocktail:
            self.cocktail(arm_x + 7, arm_y - 29, .9, t)
        c.restore()

    def cocktail(self, x, y, s, t):
        c = self.c
        c.save()
        c.translate(x, y)
        c.scale(s, s)
        self.line([(-34, -42), (34, -42), (0, 4)], "#fff5de", 3, close=True, fill=True)
        self.line([(-27, -32), (27, -32), (0, 0)], "#ff9b83", 2, close=True, fill=True)
        self.line([(0, 4), (0, 37)], CREAM, 5)
        self.line([(-22, 38), (22, 38)], CREAM, 5)
        self.line([(11, -9), (24, -61), (41, -64)], INK, 4)
        self.ellipse(-28, -40, 13, 13, MINT)
        self.ellipse(-28, -40, 9, 9, "#cfff96")
        self.line([(-15, -45), (-27, -79)], "#806c55", 2)
        self.line([(-50, -66), (-28, -89), (-4, -80)], PURPLE, 2, close=True, fill=True)
        c.restore()

    def contract(self, x, y, scale, t, alpha=1, light=False):
        c = self.c
        c.save()
        c.translate(x, y + math.sin(t * 2) * 7)
        c.scale(scale, scale)
        accent, ink = (GREEN, INK) if light else (MINT, CREAM)
        self.glow(0, 0, 240, MINT, .22 * alpha)
        self.rect(-126, -159, 252, 320, "#e2f5e8" if light else "#152e37", 28, alpha, accent, 2)
        self.rect(-115, -148, 230, 298, "#fafff7" if light else "#102630", 22, alpha)
        self.logo(-86, -111, 1, accent)
        self.text("LONG TAIL", -31, -95, 19, accent, alpha=alpha)
        self.tracked("VOL CONTRACT", 0, -48, 16, ink, 1.7, "center", alpha)
        self.text("σ", 0, 43, 98, accent, align="center", alpha=alpha)
        self.line([(-87, 67), (87, 67)], accent, 1, .3 * alpha)
        self.text("vol_range()", 0, 105, 23, ink, align="center", alpha=alpha, font="DejaVu Sans Mono")
        self.text("ON SOLANA", 0, 137, 12, accent, align="center", alpha=alpha)
        c.restore()

    def plot(self, x, y, w, h, t, width=65, bad=False, label=True, alpha=1, light=False):
        ink = INK if light else CREAM
        accent = CORAL if bad else GREEN if light else MINT
        self.rect(x, y, w, h, "#fafff7" if light else "#101b31", 25, alpha, "#98bfb8" if light else "#48536d", 1)
        for i in range(1, 5):
            yy = y + 34 + i * (h - 68) / 5
            self.line([(x + 25, yy), (x + w - 25, yy)], ink, 1, .07 * alpha)
        mid = y + h * .53
        self.rect(x + 25, mid - width, w - 50, width * 2, accent, 8, .13 * alpha)
        for yy in (mid - width, mid + width):
            self.line([(x + 25, yy), (x + w - 25, yy)], accent, 2, .8 * alpha)
        points = []
        for i in range(130):
            u = i / 129
            amp = (h * .25 if bad else min(width * .62, h * .25))
            py = mid + amp * (math.sin(u * 15 + t * .6) + .36 * math.sin(u * 53 + t))
            points.append((x + 28 + u * (w - 56), py))
        self.line(points, ink, 3.5, alpha)
        self.ellipse(*points[-1], 6, 6, accent, alpha)
        if label:
            self.text("PRICE / LIQUIDITY RANGE", x + 26, y + 35, 15, LIGHT_MUTED if light else MUTED, alpha=alpha)

    def sun(self, x, y, r, t, alpha=1):
        self.glow(x, y, r * 2, YELLOW, .5 * alpha)
        for i in range(12):
            a = i * math.tau / 12 + t * .06
            self.line([(x + math.cos(a) * r * 1.25, y + math.sin(a) * r * 1.25),
                       (x + math.cos(a) * r * 1.43, y + math.sin(a) * r * 1.43)], YELLOW, 4, alpha)
        self.ellipse(x, y, r, r, YELLOW, alpha)

    def beach(self, t, draw_sun=True):
        c = self.c
        self.gradient(SKY, SKY_BOTTOM)
        if draw_sun:
            self.sun(820, 340, 79, t)
        self.cloud(120 + math.sin(t * .1) * 20, 408, .66, .55, True)
        self.cloud(650, 492, .44, .45, True)
        self.rect(0, 592, 1080, 360, "#42b5b1")
        for i in range(9):
            yy = 612 + i * 25
            self.line([(j * 12, yy + math.sin(j * .17 + t * 1.1 + i) * (2 + i * .3)) for j in range(91)], "#d8f6dd", 2, .55)
        self.line([(0, 775), (190, 751), (405, 803), (640, 760), (820, 752), (1080, 790), (1080, 1080), (0, 1080)], "#f3d9aa", close=True, fill=True)
        self.line([(0, 777), (190, 753), (405, 805), (640, 762), (820, 754), (1080, 792)], CREAM, 7, .85)
        for sx, sy, ss in self.specks:
            self.ellipse(sx * 1080, 835 + sy * 245, 1 + ss, 1, "#b98d62", .3)
        # Beach umbrella, subtly swaying.
        c.save()
        c.translate(300, 815)
        c.rotate(math.sin(t * .7) * .015)
        self.line([(0, 0), (-22, -333)], "#8d7159", 9)
        self.line([(-236, -243), (-22, -366), (207, -243)], INK, close=True, fill=True)
        self.line([(-230, -245), (-22, -363), (-88, -245)], "#a18ae9", close=True, fill=True)
        self.line([(-88, -245), (-22, -363), (62, -245)], "#eee9d9", close=True, fill=True)
        self.line([(62, -245), (-22, -363), (201, -245)], "#b9a2ff", close=True, fill=True)
        c.restore()
        # Deck chair behind the AMM.
        self.ellipse(559, 876, 238, 20, "#b59161", .21)
        self.line([(377, 639), (454, 814), (707, 814)], "#907559", 13)
        self.line([(398, 651), (468, 790), (686, 790)], CREAM, 31)
        for i in range(7):
            self.line([(475 + i * 28, 784), (475 + i * 28, 804)], "#8cb9b1", 8)
        self.line([(456, 817), (414, 873)], "#907559", 10)
        self.line([(646, 815), (694, 873)], "#907559", 10)
        # Raise cocktail to face periodically: a continuous sipping motion.
        self.robot(526, 691, .87, t, happy=True, sunglasses=True, angle=-.23, cocktail=True)
        self.rect(745, 782, 119, 12, "#a27e57", 6)
        self.line([(804, 795), (804, 872)], "#a27e57", 9)
        self.ellipse(804, 874, 38, 6, "#a27e57")
        self.contract(805, 730, .22, t, light=True)
        # Palm silhouette at the right edge.
        self.line([(1054, 903), (1030, 725), (1010, 568)], "#9f8157", 18)
        for a in [-2.9, -2.35, -1.7, -.8, -.2]:
            xx, yy = 1010, 563
            pts = [(xx, yy), (xx + math.cos(a) * 100, yy + math.sin(a) * 90),
                   (xx + math.cos(a) * 180, yy + math.sin(a) * 70 + 50)]
            self.line(pts, "#31877b", 22)

    def solana(self, x, y, size, morph=1):
        # Three horizontal slices of a sun become Solana's three slanted bars.
        c = self.c
        c.save()
        c.translate(x, y)
        c.scale(size / 240, size / 240)
        gradient = cairo.LinearGradient(90, -95, -80, 95)
        gradient.add_color_stop_rgb(0, *rgb(MINT))
        gradient.add_color_stop_rgb(1, *rgb("#9945ff"))
        if morph < 1:
            self.ellipse(0, 0, 120 * (1 - morph), 120 * (1 - morph), YELLOW)
        for idx in range(3):
            yy = -98 + idx * 73
            direction = 1 if idx != 1 else -1
            skew = 40 * morph * direction
            pts = [(-104 + max(skew, 0), yy), (104 + min(skew, 0), yy),
                   (104 - max(skew, 0), yy + 49), (-104 - min(skew, 0), yy + 49)]
            c.new_path()
            c.move_to(*pts[0])
            for p in pts[1:]:
                c.line_to(*p)
            c.close_path()
            c.set_source(gradient)
            c.fill()
        c.restore()

    def poster(self):
        """Standalone cover composed from the film's editable beach scene."""
        self.c.save()
        self.beach(46)
        self.brand(True)
        self.heading(["Forecast the weather.", "Find your calm."], 46, 43, INK, size=70)
        self.tracked("HACKATHON DEMO · 60 SECONDS", 74, 324, 18, LIGHT_MUTED, 2)
        self.footer("Volatility-aware liquidity. Built on Solana.", dark=True,
                    second="Market data from CoinGecko")
        self.c.restore()
        self.surface.flush()
        return self.surface

    def frame(self, t):
        c = self.c
        c.save()
        self.gradient("#14182e", "#263554")
        self.glow(850, 200, 520, PURPLE, .09)
        if t < 7:
            self.weather(t, .7)
            self.ground(t)
            self.brand()
            self.heading(["Less sting.", "More edge."], t, 0, size=87)
            a = ease((t - .4) / .65)
            self.rect(70, 357, 592, 193, INK, 24, .93)
            self.text(f"+{self.gain:.1f}", 96, 463, 100, MINT, alpha=a)
            self.text("bp/hour", 337, 459, 41, MINT, alpha=a)
            self.text("Market-maker backtest vs fixed quotes", 98, 509, 23, CREAM, alpha=a)
            self.robot(750, 731, 1.08, t, angle=-.07 + math.sin(t * 5) * .025)
            self.tracked("VOLATILITY-AWARE LIQUIDITY", 73, 607, 16, MUTED, 2)
            self.footer("±1σ quotes · equal average spread · 112 pools", second="10 bp/fill. Both strategies lost money; this one lost less.")
        elif t < 15:
            self.weather(t)
            self.ground(t)
            self.brand()
            self.heading(["Markets get rough.", "AMMs feel it."], t, 7, size=76)
            self.robot(270, 709, 1.07, t, angle=-.1 + math.sin(t * 6) * .025)
            self.plot(492, 491, 518, 313, t, width=35, bad=True)
            self.rect(609, 827, 279, 43, CORAL, 22)
            self.tracked("OUT OF RANGE", 748, 855, 17, INK, 2, "center")
            self.footer("Static ranges. Shifting prices. Tougher fills.")
        elif t < 22:
            clear = ease((t - 18) / 1.2)
            self.sky(t, clear)
            self.weather(t, 1 - clear)
            self.ground(t, calm=clear)
            self.brand(clear > .35)
            self.heading(["Meet your", "volatility forecast."], t, 15, INK if clear > .35 else CREAM, size=76)
            arrival = ease((t - 15) / 1.4)
            self.contract(lerp(1220, 733, arrival), lerp(390, 646, arrival), 1.13, t, light=clear > .5)
            self.robot(283, 746, .96, t, happy=t > 18)
            self.rect(500, 399, 466, 57, "#fafff2", 28, alpha=arrival)
            self.text("Market data from CoinGecko", 733, 436, 26, "#436f29", align="center", alpha=arrival)
            for i in range(5):
                p = (t * .5 + i / 5) % 1
                self.ellipse(lerp(580, 420, p), 696 + math.sin(p * math.pi) * -35, 4, 4, GREEN, clear)
            self.footer("Long Tail brings calibrated volatility onchain.", dark=clear > .35, second="Forecasts + risk flags, powered by CoinGecko data.")
        elif t < 29:
            self.sky(t)
            self.brand(True)
            self.heading(["CoinGecko data.", "A range that adapts."], t, 22, INK, size=73)
            self.data_source(210, 537, t)
            self.contract(540, 535, .66, t, light=True)
            self.robot(850, 555, .64, t, happy=True)
            for left, right in [(357, 445), (637, 740)]:
                self.line([(left, 541), (right, 541)], GREEN, 3, .55)
                self.line([(right - 11, 531), (right, 541), (right - 11, 551)], GREEN, 3)
                for i in range(2):
                    xx = left + ((t * 60 + i * (right - left) / 2) % (right - left))
                    self.ellipse(xx, 541, 4, 4, GREEN)
            for label, x in [("MARKET DATA", 210), ("LONG TAIL FORECAST", 540), ("ADAPTIVE AMM", 850)]:
                self.text(label, x, 696, 17, LIGHT_MUTED, align="center")
            self.rect(89, 737, 902, 148, "#fafff7", 22, stroke="#98bfb8")
            self.text("One call: vol_range(pool)", 128, 793, 33, GREEN, font="DejaVu Sans Mono")
            self.text("forecast σ  →  range width  →  AMM ticks", 128, 844, 29, INK)
            self.footer("AMM integration via CPI · active subscription required", dark=True)
        elif t < 37:
            self.sky(t)
            self.brand(True)
            self.heading(["Wider in the storm.", "Tighter in the calm."], t, 29, INK, size=72)
            phase = ease((t - 30.5) / 1.6) * (1 - ease((t - 34.7) / 1.4))
            width = lerp(45, 122, phase)
            self.plot(73, 409, 934, 343, t, width, label=True, light=True)
            sigma = lerp(4, 12, phase)
            ticks = int(math.ceil((sigma / 100 * 2 * 10001) / 8) * 8)
            self.text("24H FORECAST", 105, 814, 19, LIGHT_MUTED)
            self.text(f"σ = {sigma:.0f}%", 105, 872, 46, INK)
            self.text("RANGE HALF-WIDTH", 561, 814, 19, LIGHT_MUTED)
            self.text(f"±{ticks:,} ticks", 561, 872, 46, GREEN)
            self.footer("Forecast changes. Your liquidity range follows.", dark=True, second="Illustrative range · k = 2 · tick spacing = 8")
        elif t < 43:
            self.sky(t)
            self.brand(True)
            self.heading(["The forecast earns", "its place."], t, 37, INK, size=79)
            self.rect(74, 385, 931, 321, "#fafff7", 28, stroke="#98bfb8")
            self.text(f"+{self.gain:.1f}", 111, 533, 126, GREEN)
            self.text("bp/hour", 425, 525, 51, GREEN)
            self.text("Market-maker P&L improvement", 111, 599, 34, INK)
            self.text("vs fixed quotes at the same average spread", 111, 648, 27, LIGHT_MUTED)
            self.text("AMM ranges", 90, 780, 25, INK)
            self.text("+0.6 pp more hourly closes in range", 90, 828, 32, GREEN)
            self.text("vs a static range with equal liquidity per dollar", 90, 866, 23, LIGHT_MUTED)
            self.footer("112-pool backtests. MM: ±1σ, 10 bp/fill; both lost money.", dark=True, second="AMM: ±2σ24h, daily recentering; excludes IL, gas and swaps.")
        elif t < 51:
            self.beach(t)
            self.brand(True)
            self.heading(["Forecast the weather.", "Find your calm."], t, 43, INK, size=70)
            self.footer("Volatility-aware liquidity. Built on Solana.", dark=True)
        elif t < 54:
            self.beach(t, draw_sun=False)
            p = ease((t - 51) / 2.1)
            c.push_group()
            self.sky(t, draw_sun=False)
            c.pop_group_to_source()
            c.paint_with_alpha(p)
            x, y = lerp(820, 540, p), lerp(340, 370, p)
            self.sun(x, y, lerp(79, 130, p), t, 1 - ease((t - 51.8) / 1.1))
            m = ease((t - 51.9) / 1.6)
            if m:
                c.push_group()
                self.solana(x, y, lerp(160, 240, p), m)
                c.pop_group_to_source()
                c.paint_with_alpha(m)
        else:
            self.sky(t, draw_sun=False)
            self.glow(540, 353, 360, PURPLE, .13)
            self.solana(540, 370, 240)
            a = ease((t - 54) / .8)
            self.text("LONG TAIL", 540, 611 + 20 * (1 - a), 100, INK, align="center", alpha=a)
            self.tracked("HACKATHON", 540, 674, 27, GREEN, 10, "center", a)
            self.text("Volatility-aware liquidity.", 540, 767, 34, INK, align="center", alpha=a)
            self.text("Built on Solana.", 540, 814, 30, LIGHT_MUTED, align="center", alpha=a)
            self.rect(165, 867, 750, 63, "#fafff7", 32, alpha=a)
            self.text("dunnock.github.io/long-tail-solana", 540, 908, 27, GREEN, align="center", alpha=a)
            self.text("Market data from CoinGecko", 540, 982, 30, "#436f29", align="center", alpha=a)
            self.text("DEVNET DEMO", 540, 1024, 16, LIGHT_MUTED, align="center", alpha=a)
        # Fine progress rule, useful in a muted social feed.
        self.rect(0, 1076, 1080, 4, "#25354a")
        self.rect(0, 1076, max(1, 1080 * t / 60), 4, MINT)
        c.restore()
        self.surface.flush()
        return self.surface


def soundtrack(path):
    """Original 100 BPM synth score with procedural rain, wind, surf and chimes."""
    sr = 48000
    n = sr * DURATION
    time = np.arange(n, dtype=np.float64) / sr
    rng = np.random.default_rng(73)
    out = np.zeros((n, 2), dtype=np.float64)
    rain_env = np.interp(time, [0, 7, 15, 18, 19.2, 60], [.45, .8, .9, .7, 0, 0])
    surf_env = np.clip((time - 42) / 3, 0, 1) * (1 - np.clip((time - 52) / 2, 0, 1))
    for channel in range(2):
        noise = rng.normal(0, 1, n)
        wind = np.convolve(noise, np.ones(450) / 450, mode="same") * 6
        rain = noise * .035 + wind * .12
        out[:, channel] += rain * rain_env * (.8 + .2 * np.sin(time * 1.3 + channel))
        surf = np.convolve(noise, np.ones(35) / 35, mode="same")
        out[:, channel] += surf * surf_env * (.14 + .09 * np.sin(time * 1.5))

    def note(start, duration, midi, amp=.1, pan=0, bell=False):
        i = int(start * sr)
        j = min(n, i + int(duration * sr))
        if j <= i:
            return
        tt = np.arange(j - i) / sr
        freq = 440 * 2 ** ((midi - 69) / 12)
        attack = np.minimum(tt / .028, 1)
        release = np.minimum((duration - tt) / .15, 1)
        env = attack * release * np.exp(-tt * (3 if bell else .85))
        v = (np.sin(math.tau * freq * tt) + .22 * np.sin(math.tau * freq * 2 * tt) + .07 * np.sin(math.tau * freq * 3 * tt)) * amp * env
        out[i:j, 0] += v * math.sqrt((1 - pan) / 2)
        out[i:j, 1] += v * math.sqrt((1 + pan) / 2)

    # D minor opens; F major / C / G / Am lift the clearing sky.
    chords = [[50, 57, 60, 65], [46, 53, 58, 62], [48, 55, 60, 64], [45, 52, 57, 60]]
    beat = .6
    for beat_i in range(100):
        tm = beat_i * beat
        chord = chords[(beat_i // 8) % 4]
        if tm >= 18:
            chord = [[53, 60, 65, 69], [48, 55, 60, 64], [55, 62, 67, 71], [57, 60, 64, 69]][(beat_i // 8) % 4]
        note(tm, .9, chord[beat_i % 4] + 12, .056 if tm < 15 else .08, .35 * math.sin(beat_i), True)
        if beat_i % 4 == 0:
            note(tm, 2.3, chord[0] - 12, .11)
            for pitch in chord[1:]:
                note(tm, 2.4, pitch, .023, -.2)
        if 18 <= tm < 51:
            length = int(.15 * sr)
            i = int(tm * sr)
            tt = np.arange(length) / sr
            kick = np.sin(math.tau * (52 * tt + 1.8 * (1 - np.exp(-tt * 25)))) * np.exp(-tt * 30) * .10
            out[i:i + length] += kick[:, None]
    for tm, pitch in [(15.5, 77), (16.1, 81), (16.7, 84), (18, 77), (18.15, 81), (18.3, 84), (43, 77), (43.15, 81), (43.3, 84), (54, 77), (54.25, 81), (54.5, 84)]:
        note(tm, 2.8, pitch, .10, 0, True)
    fade = np.minimum(time / .7, 1) * np.minimum((60 - time) / 1.8, 1)
    out *= fade[:, None]
    out = np.tanh(out * 1.7)
    out *= .82 / max(.82, np.max(np.abs(out)))
    pcm = (out * 32767).astype("<i2")
    with wave.open(str(path), "wb") as f:
        f.setnchannels(2)
        f.setsampwidth(2)
        f.setframerate(sr)
        f.writeframes(pcm.tobytes())


def preview(film):
    from PIL import Image, ImageDraw, ImageFont
    times = [2, 10, 20, 25, 33, 39.5, 46, 52.3, 57]
    sheet = Image.new("RGB", (1080, 1170), "#111a30")
    for i, t in enumerate(times):
        film.frame(t).write_to_png(str(OUT / f"frame-{i + 1:02}.png"))
        im = Image.open(OUT / f"frame-{i + 1:02}.png").convert("RGB").resize((360, 360), getattr(Image, "Resampling", Image).LANCZOS)
        xx, yy = i % 3 * 360, i // 3 * 390
        sheet.paste(im, (xx, yy))
        ImageDraw.Draw(sheet).text((xx + 10, yy + 365), f"{t:04.1f}s", fill="white")
    sheet.save(OUT / "storyboard.jpg", quality=94)
    film.poster().write_to_png(str(MEDIA / "poster.png"))
    print(OUT / "storyboard.jpg", flush=True)


def render(film):
    # Stage beside the final asset so replacement also works across sandbox mounts.
    with tempfile.TemporaryDirectory(prefix=".render-", dir=MEDIA) as temp:
        audio = Path(temp) / "score.wav"
        soundtrack(audio)
        target = Path(temp) / "long-tail-60s.mp4"
        cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "warning", "-f", "rawvideo", "-pixel_format", "bgra",
               "-video_size", "1080x1080", "-framerate", str(FPS), "-i", "pipe:0", "-i", str(audio),
               "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
               "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-t", "60", "-movflags", "+faststart",
               "-metadata", "title=Long Tail — Forecast the weather. Find your calm.", str(target)]
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
        try:
            for i in range(FPS * DURATION):
                frame = film.frame(i / FPS)
                proc.stdin.write(frame.get_data())
                if i % (FPS * 5) == 0:
                    print(f"Rendered {i // FPS:02}s / 60s", flush=True)
        finally:
            proc.stdin.close()
        if proc.wait():
            raise RuntimeError("ffmpeg encoding failed")
        target = target.replace(MEDIA / "long-tail-60s.mp4")
        print(target, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview", action="store_true")
    args = parser.parse_args()
    OUT.mkdir(exist_ok=True)
    MEDIA.mkdir(exist_ok=True)
    film = Film()
    preview(film)
    if not args.preview:
        render(film)
