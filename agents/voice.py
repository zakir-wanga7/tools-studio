#!/usr/bin/env python3
"""التعليق الصوتي.

بياخد من الـstdin:
  {"outDir":"...","voice":"piper:ar_JO-kareem-medium","rate":"-4%","pitch":"-2Hz",
   "scenes":[{"n":1,"text":"..."}]}

وبيرجّع على الـstdout:
  {"voice":"...","files":[{"n":1,"file":"scene-01.mp3","duration":8.4}],"total":42.1,"mode":"scene"}

محرّكان:
  piper:<اسم الصوت> = TTS محلي (Piper) — أوفلاين، من غير حساب ولا مفتاح ولا كارت.
  أي اسم تاني     = edge-tts (مجاني برضه، بس محتاج شبكة).

لو Piper وقع بنجرّب edge، ولو الاتنين وقعوا بنرجّع خطأ واضح والغرفة بتكمّل بنسخة صامتة.
"""

import asyncio
import json
import os
import subprocess
import sys

MAX_TRIES = 3

PIPER_DIR = os.environ.get("PIPER_DIR", os.path.join(os.path.expanduser("~"), "piper"))  # مجلد الموديلات
PIPER_VOICES = os.environ.get("PIPER_VOICES", os.path.join(PIPER_DIR, "voices"))


def duration(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
        capture_output=True, text=True,
    ).stdout.strip()
    try:
        return round(float(out), 2)
    except ValueError:
        return 0.0


def piper_say(text, name, out_path):
    model = os.path.join(PIPER_VOICES, name + ".onnx")
    if not os.path.exists(model):
        raise RuntimeError(f"مفيش موديل Piper اسمه {name} في {PIPER_VOICES}")
    wav = out_path + ".wav"
    r = subprocess.run(
        [sys.executable, "-m", "piper", "-m", model, "-f", wav],
        input=text, text=True, capture_output=True,
    )
    if r.returncode != 0 or not os.path.exists(wav) or os.path.getsize(wav) < 2000:
        tail = (r.stderr or r.stdout or "")[-300:]
        raise RuntimeError(f"Piper فشل: {tail}")
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", wav, "-codec:a", "libmp3lame", "-q:a", "4", out_path],
        check=True,
    )
    try:
        os.remove(wav)
    except OSError:
        pass


async def synth(text, voice, out_path, rate, pitch):
    import edge_tts

    kw = {}
    if rate:
        kw["rate"] = rate
    if pitch:
        kw["pitch"] = pitch
    last = None
    for attempt in range(MAX_TRIES):
        try:
            com = edge_tts.Communicate(text, voice, **kw)
            with open(out_path, "wb") as f:
                async for chunk in com.stream():
                    if chunk["type"] == "audio":
                        f.write(chunk["data"])
            if os.path.getsize(out_path) > 2000:
                return
            last = RuntimeError("ملف صوت فاضي")
        except Exception as e:  # noqa: BLE001
            last = e
        await asyncio.sleep(20)
    raise RuntimeError(f"التوليد فشل: {last}")


def main():
    data = json.load(sys.stdin)
    out_dir = data["outDir"]
    voice = data.get("voice") or "ar-EG-ShakirNeural"
    rate = data.get("rate") or ""
    pitch = data.get("pitch") or ""
    scenes = data.get("scenes") or []
    os.makedirs(out_dir, exist_ok=True)

    engine = "edge"
    name = voice
    if voice.startswith("piper:"):
        engine = "piper"
        name = voice.split(":", 1)[1]

    piper_fallback = os.environ.get("PIPER_VOICE", "ar_JO-kareem-medium")

    files = []
    used = engine
    for s in scenes:
        n = int(s["n"])
        path = os.path.join(out_dir, f"scene-{n:02d}.mp3")
        if engine == "piper":
            try:
                piper_say(s["text"], name, path)
            except Exception as e:  # noqa: BLE001
                print(f"Piper مش شغال ({e}) — بجرّب edge-tts", file=sys.stderr)
                asyncio.run(synth(s["text"], "ar-EG-ShakirNeural", path, rate, pitch))
                used = "edge"
        else:
            # edge الأول (صوت مصري)، ولو وقع بعد ٣ محاولات بنرجع لـPiper
            try:
                asyncio.run(synth(s["text"], name, path, rate, pitch))
            except Exception as e:  # noqa: BLE001
                print(f"edge فشل ({e}) — برجع لـPiper", file=sys.stderr)
                piper_say(s["text"], piper_fallback, path)
                used = "piper"
        files.append({"n": n, "file": os.path.basename(path), "duration": duration(path)})

    total = round(sum(f["duration"] for f in files), 2)
    json.dump({"voice": voice, "engine": used, "mode": "scene", "files": files, "total": total}, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        json.dump({"error": str(exc)}, sys.stdout, ensure_ascii=False)
        sys.exit(1)
