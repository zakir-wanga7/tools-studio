#!/usr/bin/env python3
"""مطابقة الصور بالمعنى.

بياخد من الـstdin:
  {"scenes":[{"text":"..."}], "candidates":[{"id":"...","title":"...","caption":"...","desc":"..."}], "min_score":0.3}

وبيرجّع على الـstdout:
  {"assign":[{"scene":0,"id":"...","score":0.42}], "best":[...], "model":"..."}

الموديل متعدد اللغات، فبيقارن جملة عربية بوصف إنجليزي عادي — مش مطابقة كلمات.
"""

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.environ.get("FASTEMBED_CACHE", os.path.join(HERE, "..", ".models", "fastembed"))
MODEL = os.environ.get("MATCH_MODEL", "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2")


def norm_rows(mat):
    import numpy as np

    out = []
    for v in mat:
        v = np.asarray(v, dtype="float32")
        n = float((v * v).sum()) ** 0.5
        out.append(v / n if n else v)
    return np.vstack(out)


def candidate_text(c):
    bits = [c.get("caption") or "", c.get("desc") or ""]
    title = (c.get("title") or "").replace("File:", "").replace("ملف:", "")
    title = title.rsplit(".", 1)[0].replace("_", " ")
    bits.append(title)
    return ". ".join(b.strip() for b in bits if b.strip())[:900]


def main():
    data = json.load(sys.stdin)
    scenes = data.get("scenes") or []
    cands = data.get("candidates") or []
    min_score = float(data.get("min_score", 0.30))
    if not scenes or not cands:
        json.dump({"assign": [], "best": [], "model": MODEL, "note": "no input"}, sys.stdout)
        return

    from fastembed import TextEmbedding

    model = TextEmbedding(MODEL, cache_dir=CACHE)
    sv = norm_rows(model.embed([s["text"] for s in scenes]))
    cv = norm_rows(model.embed([candidate_text(c) for c in cands]))
    sim = sv @ cv.T  # scenes x candidates

    pairs = []
    for i in range(len(scenes)):
        for j in range(len(cands)):
            pairs.append((float(sim[i][j]), i, j))
    pairs.sort(reverse=True)

    used_s, used_c = set(), set()
    assign = []
    for score, i, j in pairs:
        if score < min_score:
            break
        if i in used_s or j in used_c:
            continue
        used_s.add(i)
        used_c.add(j)
        assign.append({"scene": i, "id": cands[j].get("id", j), "score": round(score, 3)})

    # أحسن مرشح لكل مشهد حتى لو تحت الحد (بنستخدمه في الشات عشان نقول إيه أقرب حاجة)
    best = []
    for i in range(len(scenes)):
        j = int(sim[i].argmax())
        best.append({"scene": i, "id": cands[j].get("id", j), "score": round(float(sim[i][j]), 3)})

    json.dump({"assign": assign, "best": best, "model": MODEL, "min_score": min_score}, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
