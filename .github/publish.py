import json, os, shutil, subprocess, pathlib

root = pathlib.Path(__file__).resolve().parent.parent
docs = root / 'docs'
runs = docs / 'runs'
runs.mkdir(parents=True, exist_ok=True)
jobs = sorted((root / 'jobs').glob('*-gh'))
if not jobs:
    raise SystemExit('مفيش تشغيل')
job_dir = jobs[-1]
job = json.loads((job_dir / 'job.json').read_text(encoding='utf-8'))
events = json.loads((job_dir / 'events.json').read_text(encoding='utf-8'))
video_src = job_dir / 'final.mp4'
rel = f'runs/{job["id"]}.mp4'
if video_src.exists():
    shutil.copy(video_src, docs / rel)
out = dict(job.get('output') or {})
out['video'] = rel
repo = os.environ.get('GITHUB_REPOSITORY', 'zakir-wanga7/tools-studio')
data = {'id': job['id'], 'topic': job['topic'], 'status': job['status'], 'startedAt': job['startedAt'],
        'output': out, 'events': events, 'runId': os.environ.get('GITHUB_RUN_ID', ''),
        'videoUrl': f'https://cdn.jsdelivr.net/gh/{repo}@main/docs/{rel}' if video_src.exists() else None}
(docs / 'latest.json').write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
# نسيبه آخر ٣ تشغيلات بس
old = sorted(runs.glob('*.mp4'))
for f in old[:-3]:
    f.unlink()
print('published', job['id'], job['status'], data['videoUrl'])
