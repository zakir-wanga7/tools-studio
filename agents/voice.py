#!/usr/bin/env python3
"""التعليق الصوتي.

بياخد من الـstdin:
  {"outDir":"...","voice":"ar-EG-ShakirNeural","rate":"-4%","pitch":"-2Hz",
   "scenes":[{"n":1,"text":"..."}]}

وبيرجّع على الـstdout:
  {"voice":"...","files":[{"n":1,"file":"scene-01.mp3","duration":8.4}],"total":42.1,"mode":"scene"}

بيستخدم edge-tts: مجاني، من غير حساب ومن غير مفتاح ومن غير كارت.
لو الشبكة أو الخدمة وقعت، بيطلع بكوود 1 وبيرجّع رسالة واضحة، والغرفة بتكمّل
بنسخة صامتة + السكربت جاهز للتسجيل بدل ما تقف.
"""

import asyncio
import json
import os
import subprocess
import sys

MAX_TRIES = 3


def duration(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
        capture_output=True, text=True,
    ).stdout.strip()
    try:
        return round(float(out), 2)
    except ValueError:
        return 0.0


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
        await asyncio.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"التوليد فشل: {last}")


def main():
    data = json.load(sys.stdin)
    out_dir = data["outDir"]
    voice = data.get("voice") or "ar-EG-ShakirNeural"
    rate = data.get("rate") or ""
    pitch = data.get("pitch") or ""
    scenes = data.get("scenes") or []
    os.makedirs(out_dir, exist_ok=True)

    files = []
    for s in scenes:
        n = int(s["n"])
        path = os.path.join(out_dir, f"scene-{n:02d}.mp3")
        asyncio.run(synth(s["text"], voice, path, rate, pitch))
        files.append({"n": n, "file": os.path.basename(path), "duration": duration(path)})

    total = round(sum(f["duration"] for f in files), 2)
    json.dump({"voice": voice, "mode": "scene", "files": files, "total": total}, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        json.dump({"error": str(exc)}, sys.stdout, ensure_ascii=False)
        sys.exit(1)
