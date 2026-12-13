#!/usr/bin/env python3
"""يرسم كروت المشاهد (1080x1920).

لو المشهد له صورة حقيقية (image) بنستخدمها كخلفية مع نسبة المصوّر والرخصة،
ولو مفيش بنرسم خلفية متدرجة. العربي بيتشكّل بـ libraqm جوه PIL.
"""
import json
import os
import random
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT_BOLD = "/usr/share/fonts/truetype/noto/NotoKufiArabic-Black.ttf"
FONT_MED = "/usr/share/fonts/truetype/noto/NotoSansArabic-Medium.ttf"
FONT_REG = "/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf"
FONT_LAT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
RTL = dict(direction="rtl", language="ar")

PALETTES = [
    ((14, 22, 44), (6, 8, 16), (245, 199, 106)),
    ((10, 32, 34), (4, 10, 14), (52, 211, 153)),
    ((34, 16, 44), (10, 6, 16), (167, 139, 250)),
    ((40, 18, 18), (10, 6, 8), (244, 114, 182)),
    ((12, 26, 44), (5, 9, 16), (56, 189, 248)),
    ((30, 26, 12), (10, 9, 5), (250, 204, 21)),
]


def gradient(w, h, top, bottom):
    img = Image.new("RGB", (w, h), top)
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(h - 1, 1)
        t = t * t * (3 - 2 * t)
        d.line([(0, y), (w, y)], fill=tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    return img


def glow(img, cx, cy, r, color, strength=70):
    w, h = img.size
    sw, sh = max(w // 4, 1), max(h // 4, 1)
    layer = Image.new("L", (sw, sh), 0)
    d = ImageDraw.Draw(layer)
    d.ellipse([(cx - r) / 4, (cy - r) / 4, (cx + r) / 4, (cy + r) / 4], fill=strength)
    layer = layer.filter(ImageFilter.GaussianBlur(max(2, r / 4 / 2.2))).resize((w, h), Image.BILINEAR)
    img.paste(Image.new("RGB", (w, h), color), (0, 0), layer)
    return img


def grain(img, amount=10):
    w, h = img.size
    small = Image.effect_noise((w // 4, h // 4), 64).convert("L").resize((w, h), Image.BILINEAR)
    return Image.blend(img, Image.merge("RGB", (small, small, small)), amount / 255)


def scrim(img, h_frac=0.42, strength=215, from_bottom=True):
    w, h = img.size
    layer = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(layer)
    span = int(h * h_frac)
    for i in range(span):
        t = i / max(span - 1, 1)
        # التدرج لازم يبقى أقوى عند حرف الصورة ويخفّ لجوه، وإلا يبان خط قطع حاد
        k = t if from_bottom else (1.0 - t)
        y = (h - span + i) if from_bottom else i
        d.line([(0, y), (w, y)], fill=int(strength * (k ** 1.4)))
    img.paste(Image.new("RGB", (w, h), (4, 6, 12)), (0, 0), layer)
    return img


def cover(im, w, h, zoom=1.0, shift=0.0):
    r = max(w / im.width, h / im.height) * zoom
    im = im.convert("RGB").resize((max(int(im.width * r) + 1, w), max(int(im.height * r) + 1, h)), Image.LANCZOS)
    x = int((im.width - w) * min(max(0.5 + shift, 0), 1))
    y = int((im.height - h) * min(max(0.5 + shift * 0.5, 0), 1))
    return im.crop((x, y, x + w, y + h))


def tlen(d, text, font):
    return d.textlength(text, font=font, **RTL)


def fit_font(d, text, max_w, start, path, min_size=46):
    size = start
    while size > min_size:
        f = ImageFont.truetype(path, size)
        if tlen(d, text, f) <= max_w:
            return f, size
        size -= 4
    return ImageFont.truetype(path, min_size), min_size


def fit_block(d, title, max_w, start=92, min_size=44, max_lines=2):
    size = start
    while size >= min_size:
        f = ImageFont.truetype(FONT_BOLD, size)
        lines = wrap(d, title, f, max_w)
        if len(lines) <= max_lines:
            return f, lines
        size -= 4
    f = ImageFont.truetype(FONT_BOLD, min_size)
    return f, wrap(d, title, f, max_w)[:max_lines]


def wrap(d, text, font, max_w):
    lines, cur = [], ""
    for wd in text.split():
        cand = (cur + " " + wd).strip()
        if tlen(d, cand, font) <= max_w or not cur:
            cur = cand
        else:
            lines.append(cur)
            cur = wd
    if cur:
        lines.append(cur)
    return lines


def draw_card(spec, scene, out_path, rnd):
    W, H = spec["width"], spec["height"]
    off = int(scene.get("offset", 0))
    top, bottom, accent = PALETTES[(scene["index"] - 1 + off) % len(PALETTES)]

    img_path = scene.get("image")
    if img_path and os.path.exists(img_path):
        photo = Image.open(img_path)
        img = cover(photo, W, H, float(scene.get("zoom", 1.0)), float(scene.get("shift", 0.0)))
        # تغميق عام + تدرج من فوق وتحت عشان الكلام يتقرأ
        img = Image.blend(img, Image.new("RGB", (W, H), (5, 7, 13)), 0.34)
        img = scrim(img, 0.34, 235, from_bottom=True)
        img = scrim(img, 0.30, 200, from_bottom=False)
    else:
        img = gradient(W, H, top, bottom)
        img = glow(img, int(W * (0.2 + 0.6 * rnd.random())), int(H * 0.3), int(W * 0.55), accent, 46)
        img = glow(img, int(W * 0.5), int(H * 0.95), int(W * 0.7), (0, 0, 0), 90)

    d = ImageDraw.Draw(img, "RGBA")

    # شارة المصدر فوق
    chip_font = ImageFont.truetype(FONT_MED, 32)
    chip = scene.get("caption", "")
    cw = tlen(d, chip, chip_font)
    d.rounded_rectangle([(W - cw) / 2 - 32, 168, (W + cw) / 2 + 32, 238], radius=35,
                        fill=(6, 8, 14, 150), outline=accent + (150,), width=2)
    d.text((W / 2, 203), chip, font=chip_font, fill=(238, 243, 250, 240), anchor="mm", **RTL)

    # ستارة خفيفة ورا العنوان عشان يتقرأ على أي صورة
    band = Image.new("L", (W, H), 0)
    bd = ImageDraw.Draw(band)
    bd.rounded_rectangle([40, int(H * 0.40), W - 40, int(H * 0.72)], radius=28, fill=120)
    band = band.filter(ImageFilter.GaussianBlur(26))
    img.paste(Image.new("RGB", (W, H), (3, 5, 10)), (0, 0), band)

    # العنوان في التلت التحتاني
    title = scene.get("title", "")
    tfont, lines = fit_block(d, title, W - 180, 92, 44, 2)
    line_h = int(tfont.size * 1.42)
    base_y = int(H * 0.545)
    y = base_y - (line_h * len(lines)) // 2
    d.line([(W / 2 - 58, y - 30), (W / 2 + 58, y - 30)], fill=accent + (235,), width=6)
    for ln in lines:
        d.text((W / 2 + 3, y + 4), ln, font=tfont, fill=(0, 0, 0, 170), anchor="ma", **RTL)
        d.text((W / 2, y), ln, font=tfont, fill=(255, 255, 255, 250), anchor="ma", **RTL)
        y += line_h

    # نسبة الصورة
    credit = scene.get("credit")
    if credit:
        cf = ImageFont.truetype(FONT_REG, 22)
        d.text((W / 2, H - 152), credit, font=cf, fill=(226, 232, 240, 170), anchor="ma", **RTL)

    # ترقيم المشاهد
    idx_font = ImageFont.truetype(FONT_LAT, 32)
    d.text((W - 62, 108), f'{scene["index"]:02d} / {scene.get("total", 0):02d}', font=idx_font,
           fill=(225, 232, 245, 175), anchor="ra", direction="ltr")

    img = grain(img, 9)
    img.save(out_path, "PNG", compress_level=1)


def main():
    spec_path = sys.argv[1]
    with open(spec_path, encoding="utf-8") as f:
        spec = json.load(f)
    os.makedirs(spec["outDir"], exist_ok=True)
    rnd = random.Random(spec.get("topic", "seed"))
    for scene in spec["scenes"]:
        name = scene.get("out") or f'scene-{scene["index"]:02d}.png'
        out = os.path.join(spec["outDir"], name)
        draw_card(spec, scene, out, rnd)
        print(f'SCENE {scene["index"]}/{len(spec["scenes"])} {out}', flush=True)


if __name__ == "__main__":
    main()
