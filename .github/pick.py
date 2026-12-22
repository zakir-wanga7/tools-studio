import hashlib, json, os, pathlib, urllib.request

REQ = os.environ.get('REQ_TOPIC', 'tools-room-req-zakir7')
CODE_HASH = (os.environ.get('CODE_HASH') or '').strip().lower()
root = pathlib.Path(__file__).resolve().parent.parent
seen_path = root / 'docs' / 'seen.json'


def code_ok(code):
    if not CODE_HASH:
        return False
    return hashlib.sha256((code or '').strip().encode('utf-8')).hexdigest() == CODE_HASH


seen = []
if seen_path.exists():
    try:
        seen = json.loads(seen_path.read_text(encoding='utf-8')).get('ids', [])
    except Exception:
        seen = []

try:
    with urllib.request.urlopen(f'https://ntfy.sh/{REQ}/json?poll=1&since=15m', timeout=20) as r:
        lines = r.read().decode('utf-8', 'replace').splitlines()
except Exception as e:
    print('poll failed:', e)
    lines = []

req = None
for line in lines:
    try:
        m = json.loads(line)
    except Exception:
        continue
    if m.get('event') != 'message' or m.get('id') in seen:
        continue
    try:
        payload = json.loads(m.get('message') or '{}')
    except Exception:
        continue
    topic = (payload.get('topic') or '').strip()
    if not topic:
        continue
    if not code_ok(payload.get('code')):
        print('رفضت طلب من غير كود صح:', m.get('id'))
        continue
    req = {'id': m['id'], 'topic': topic, 'channel': payload.get('channel') or 'tools-room-live'}
    break

if not req:
    print('no request')
    with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as f:
        f.write('go=false\n')
    raise SystemExit(0)

seen.append(req['id'])
seen_path.parent.mkdir(parents=True, exist_ok=True)
seen_path.write_text(json.dumps({'ids': seen[-50:]}, ensure_ascii=False), encoding='utf-8')
with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as f:
    f.write('go=true\n')
    f.write(f"topic={req['topic']}\n")
    f.write(f"channel={req['channel']}\n")
print('picked', req)
