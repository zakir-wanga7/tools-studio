'use strict';
// غرفة الأدوات — pipeline حقيقي: موضوع → بحث → مسودة → نقد وتعديل → كروت → صوت → مونتاج → mp4
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const W = 1080, H = 1920, FPS = 25;
const WORDS_PER_SEC = 2.4;
const LONG_SCENE_SEC = 8.5; // أكتر من كده على كارت واحد بيحس إن الفيديو واقف

const AGENTS = {
  researcher: { name: 'باحث', role: 'مصادر وتحقق', emoji: '🔎', color: '#22d3ee' },
  writer: { name: 'كاتب السكربت', role: 'نص التعليق', emoji: '✍️', color: '#a78bfa' },
  critic: { name: 'ناقد', role: 'يراجع ويشدّ', emoji: '🧐', color: '#fbbf24' },
  stills: { name: 'مصمم الصور', role: 'كروت المشاهد', emoji: '🎨', color: '#f5c76a' },
  voice: { name: 'الصوت', role: 'تعليق صوتي', emoji: '🎙️', color: '#34d399' },
  editor: { name: 'المونتير', role: 'تجميع وملف نهائي', emoji: '🎬', color: '#f472b6' },
};

const VOICE_EXTS = ['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'];

// ---------- helpers ----------
function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: opts.cwd, stdio: [opts.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    if (opts.stdin) { p.stdin.write(opts.stdin); p.stdin.end(); }
    let out = '', err = '';
    p.stdout.on('data', (d) => {
      out += d;
      if (opts.onLine) String(d).split('\n').forEach((l) => l.trim() && opts.onLine(l.trim()));
    });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) resolve({ out, err });
      else reject(new Error(`${path.basename(cmd)} خرج بكود ${code}: ${(out || '').slice(-400)} ${err.slice(-500)}`.trim()));
    });
  });
}

// وكيل بايثون: بياخد JSON على الـstdin وبيرجّع JSON على الـstdout
async function runPy(script, payload) {
  const res = await run('python3', [path.join(__dirname, 'agents', script)], { stdin: JSON.stringify(payload) });
  const txt = (res.out || '').trim();
  if (!txt) throw new Error(`${script}: مفيش ناتج`);
  return JSON.parse(txt);
}

const UA = 'ToolsStudio/1.0 (https://huggingface.co/spaces; video prototype) node';
const IMG_UA = 'ToolsStudio/1.0 (https://huggingface.co/spaces; video prototype) node';

// ويكيبيديا بترفض الطلبات الكتير (429). بنستنى ونعيد، بدل ما الفيديو يقف.
async function wikiFetch(url, tries = 4) {
  let last = '';
  for (let i = 0; i < tries; i++) {
    let res;
    try {
      res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    } catch (e) {
      last = e.message;
      await sleep(1000 * (i + 1));
      continue;
    }
    if (res.ok) return res;
    last = 'HTTP ' + res.status;
    if (res.status !== 429 && res.status < 500) break;
    await sleep(1500 * (i + 1));
  }
  throw new Error(last);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad2 = (n) => String(n).padStart(2, '0');
const words = (t) => t.trim().split(/\s+/).filter(Boolean).length;
const mmss = (s) => `${Math.floor(Math.round(s) / 60)}:${pad2(Math.round(s) % 60)}`;
const estSec = (w) => w / WORDS_PER_SEC + 0.5;

function cleanSentence(s) {
  return s
    .replace(/\[\d+\]/g, '')
    .replace(/\([^)]{0,60}\)/g, '')
    .replace(/[\u200e\u200f\u202a-\u202e]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitSentences(text) {
  return text
    .split(/\n+/)
    .flatMap((par) => par.split(/(?<=[.؟!])\s+/u))
    .map(cleanSentence)
    .filter((s) => s.length >= 55 && s.length <= 240);
}

// تطبيع للمقارنة: نشيل حرف العطف من الأول والتشكيل الطرفي عشان نقدر نتحقق بعد التعديل
function normForCheck(s) {
  return s
    .replace(/[«»"'’]/g, '')
    .replace(/^[وف]\s+/, '')
    .replace(/[.،؛:!؟]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function shortTitle(text, n = 3) {
  const clean = text.replace(/^[وف]\s+/, '').replace(/[.،؛:!؟«»]+$/g, '').trim();
  return clean.split(/\s+/).slice(0, n).join(' ');
}

async function mediaDuration(file) {
  const { out } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
  return parseFloat(out.trim()) || 0;
}

// تشابه نصّي بسيط: بيمسك فروق الحروف زي «مانسا» و«منسا»
function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}
function simRatio(a, b) {
  const x = normForCheck(a), y = normForCheck(b);
  if (!x || !y) return 0;
  return 1 - lev(x, y) / Math.max(x.length, y.length);
}

// ---------- 1) بحث ----------
async function stepResearch(job, E) {
  const A = 'researcher';
  E.status(A, 'working', 0.05);
  E.chat(A, `بفتش على «${job.topic}» في ويكيبيديا العربي.`);

  const url = new URL('https://ar.wikipedia.org/w/api.php');
  const params = {
    action: 'query', format: 'json', generator: 'search', gsrsearch: job.topic, gsrlimit: '4',
    prop: 'extracts|info', inprop: 'url', exintro: '1', explaintext: '1', redirects: '1',
  };
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));

  let data;
  try {
    const res = await wikiFetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    data = await res.json();
  } catch (e) {
    E.chat(A, `مش عارف أوصل للمصدر دلوقتي (${e.message}). مش هكتب كلام من غير مصدر.`);
    throw new Error('تعذر الوصول لمصدر');
  }

  const pages = Object.values((data.query && data.query.pages) || {});
  if (!pages.length) {
    E.chat(A, `مفيش صفحة ويكيبيديا عن «${job.topic}». مش هستخدم كلام من دماغي، فوقف هنا.`);
    throw new Error('مفيش مصدر للموضوع ده');
  }
  E.status(A, 'working', 0.3);

  const norm = (s) => s.replace(/[«»"']/g, '').replace(/\s+/g, ' ').trim();
  const scored = pages.map((p) => {
    const ext = (p.extract || '').trim();
    let score = Math.min(ext.length / 60, 60);
    if (norm(p.title) === norm(job.topic)) score += 100;
    else if (norm(job.topic).includes(norm(p.title))) score += 40;
    return { title: p.title, url: p.fullurl || `https://ar.wikipedia.org/wiki/${encodeURIComponent(p.title)}`, extract: ext, score };
  }).sort((a, b) => b.score - a.score);

  const isMain = (p) => norm(p.title) === norm(job.topic) || norm(job.topic).includes(norm(p.title)) || simRatio(job.topic, p.title) >= 0.72;
  const thin = scored.filter((p) => p.extract.length < 220 && !isMain(p));
  for (const p of thin) E.chat(A, `صفحة «${p.title}» رجعت من غير ملخص كفاية، سيبتها.`);

  // المقالة الأساسية بتاخد الأولوية حتى لو ملخصها أقصر، عشان الفيديو يبقى عن الموضوع فعلًا
  const chosen = scored
    .filter((p) => p.extract.length >= 220 || isMain(p))
    .sort((a, b) => (isMain(b) ? 1 : 0) - (isMain(a) ? 1 : 0) || b.score - a.score)
    .slice(0, 2);
  if (!chosen.some(isMain)) {
    const best = scored[0];
    const r = best ? simRatio(job.topic, best.title) : 0;
    E.chat(A, `أقرب مقالة اسمها «${best ? best.title : '—'}» وتشابهها مع «${job.topic}» ${Math.round(r * 100)}٪.`);
    if (r < 0.6) {
      E.chat(A, 'المقالة مش مطابقة للموضوع المطلوب. مش هعمل فيديو عن موضوع تاني، فوقفت هنا.');
      throw new Error('عنوان المقالة مش مطابق للموضوع');
    }
    E.chat(A, 'مفيش مقالة بنفس اسم الموضوع، فهستند على أقرب مقالة ليه (التشابه كفاية).');
  }
  if (!chosen.length) {
    E.chat(A, 'الصفحات اللي لقيتها مفيهاش ملخص أقدر أستند عليه. مش هكتب حاجة من غير مصدر.');
    throw new Error('مفيش ملخص صالح في المصدر');
  }
  E.status(A, 'working', 0.6);

  const seen = new Set();
  const sentences = [];
  for (const p of chosen) {
    for (const s of splitSentences(p.extract)) {
      const key = s.slice(0, 45);
      if (seen.has(key)) continue;
      seen.add(key);
      sentences.push({ text: s, sourceTitle: p.title, sourceUrl: p.url });
    }
  }

  const joined = normForCheck(chosen.map((p) => cleanSentence(p.extract)).join(' '));
  let verified = 0;
  for (const s of sentences) {
    s.verified = joined.includes(normForCheck(s.text));
    if (s.verified) verified++;
  }

  E.chat(A, `لقيت ${chosen.map((p) => `«${p.title}»`).join(' و ')}.`);
  E.chat(A, `طلعت ${sentences.length} جملة من الملخص، ${verified} منهم متأكد إنهم حرفيًا من المصدر.`);

  if (sentences.filter((s) => s.verified).length < 3) {
    E.chat(A, 'الجمل اللي اتأكدت منها قليلة. مش هكمّل بسكربت ضعيف المصدر.');
    throw new Error('جمل موثقة قليلة');
  }

  const out = {
    topic: job.topic,
    fetchedAt: new Date().toISOString(),
    sources: chosen.map((p) => ({ title: p.title, url: p.url, chars: p.extract.length })),
    dropped: thin.map((p) => ({ title: p.title, url: p.url, reason: 'ملخص قصير' })),
    extractJoined: chosen.map((p) => cleanSentence(p.extract)).join(' '),
    sentences: sentences.map((s) => ({ text: s.text, sourceTitle: s.sourceTitle, sourceUrl: s.sourceUrl, verified: s.verified })),
  };
  fs.writeFileSync(path.join(job.dir, 'research', 'sources.json'), JSON.stringify(out, null, 2), 'utf8');
  E.status(A, 'done', 1);
  return out;
}

// ---------- 2) مسودة ----------
// عنوان الكارت لازم ينتهي بكلمة معنى، مش بحرف ربط
const TITLE_TAIL = new Set(['أو','و','من','في','على','عن','إلى','مع','التي','الذي','اللي','كان','كانت','كما','بين','بعد','قبل','حيث','وهو','وهي','ثم','لكن','أن','إن','قد','هو','هي','ما','لا','بل']);
function tidyTitle(t) {
  const parts = String(t || '').trim().split(/\s+/);
  while (parts.length > 1 && TITLE_TAIL.has(parts[parts.length - 1])) parts.pop();
  return parts.join(' ');
}

async function stepDraft(job, E, research) {
  const A = 'writer';
  E.status(A, 'working', 0.1);
  E.chat(A, 'هكتب مسودة أولى من الجمل الموثقة بس، من غير أي إضافة من عندي.');

  const good = research.sentences.filter((s) => s.verified && words(s.text) <= 45);
  if (good.length < 3) throw new Error('جمل موثقة قليلة للسكربت');

  const want = Math.min(4, good.length);
  const picked = [];
  for (let k = 0; k < want; k++) {
    const idx = Math.round((k * (good.length - 1)) / Math.max(want - 1, 1));
    if (!picked.includes(good[idx])) picked.push(good[idx]);
  }

  const scenes = [];
  // قناة دم وذهب وثائقية: الفاتحة تفتح بتاريخ أو مكان من المصدر نفسه، مش بنداء للمشاهد
  let hookText = `«${job.topic}» — تعالى نشوف الحكاية من الأول.`;
  if (job.register === 'documentary') {
    const dm = String(good[0].text).match(/(\d{1,4}\s*(?:ق\.?\s*م|قبل الميلاد|ميلادي|م\b))/);
    hookText = dm
      ? `«${job.topic}» — الحكاية من سنة ${dm[1].replace(/\s+/g, ' ').trim()}.`
      : `«${job.topic}» — الحكاية زي ما المصادر سجلتها، من غير زيادة.`;
  }
  scenes.push({
    text: hookText,
    kind: 'hook', cardTitle: job.topic, sourceTitle: null, sourceUrl: null, origin: null,
  });
  picked.forEach((s) => {
    scenes.push({
      text: s.text, kind: 'fact', cardTitle: tidyTitle(s.text.replace(/^[وف]\s+/, '').split(/\s+/).slice(0, 6).join(' ')),
      sourceTitle: s.sourceTitle, sourceUrl: s.sourceUrl, origin: s.text,
    });
  });
  scenes.push({
    text: 'وده اللي عندنا من المصادر. إيه أغرب حاجة عرفتها عن الموضوع؟',
    kind: 'outro', cardTitle: 'من المصادر', sourceTitle: null, sourceUrl: null, origin: null,
  });
  scenes.forEach((s, i) => { s.index = i + 1; s.words = words(s.text); });

    // عنوان الكارت لازم يتغير من مشهد لمشهد — التكرار بيكسر الفيديو
  const titles = scenes.map((s) => (s.cardTitle || '').trim());
  for (let i = 1; i < titles.length; i++) {
    if (titles[i] && titles[i] === titles[i - 1]) {
      const wordsArr = (scenes[i].text || '').split(/\s+/).filter((w) => w.length > 4);
      scenes[i].cardTitle = (wordsArr.slice(0, 2).join(' ') || titles[i] + ' ' + (i + 1)).slice(0, 26);
      E.chat(A, `عنوان الكارت مكرر في مشهد ${i + 1}، غيّرته لـ«${scenes[i].cardTitle}».`);
    }
  }

  const totalWords = scenes.reduce((a, s) => a + s.words, 0);
  E.chat(A, `مسودة أولى: ${scenes.length} مشاهد، ${totalWords} كلمة، حوالي ${Math.round(totalWords / WORDS_PER_SEC)} ثانية.`);
  E.chat(A, `هوك + ${picked.length} جمل من المصدر + ختام. مستني رأي الناقد قبل أي صور.`);

  fs.writeFileSync(path.join(job.dir, 'script', 'draft.json'), JSON.stringify({ scenes }, null, 2), 'utf8');
  E.status(A, 'done', 1);
  return { scenes, totalWords };
}

// ---------- 3) نقد وتعديل ----------
function verifyAgainst(scene, research) {
  if (!scene.origin) return true;
  return normForCheck(research.extractJoined).includes(normForCheck(scene.text));
}

async function stepCritique(job, E, draft, research) {
  const C = 'critic', A = 'writer';
  const scenes = draft.scenes.map((s) => ({ ...s }));
  const revisions = [];

  E.status(C, 'working', 0.15);
  E.chat(C, 'هقرا السكربت قبل ما نصرف وقت على الصور.');

  const hook = scenes[0];
  const issues = [];
  if (hook.words > 9) issues.push({ type: 'hook_long' });
  scenes.forEach((s, i) => {
    if (s.kind === 'fact' && s.words > 26) issues.push({ type: 'scene_long', i });
  });
  scenes.forEach((s, i) => {
    if (words(s.cardTitle) > 4) issues.push({ type: 'title_long', i });
  });
  // الفاتحة بتبدأ باسم الموضوع بعد الشرطة، فبنفحص الجزء اللي بعدها
  const hookBody = String(hook.text || '').split('—').slice(1).join('—').trim() || String(hook.text || '');
  if (job.register === 'documentary' && /^(تعالى|هل تعرف|إيه|ايه|يلا|خد|شوف)/.test(hookBody)) {
    issues.push({ type: 'conversational_hook' });
  }
  const waw = scenes.filter((s) => s.kind === 'fact' && /^و/.test(s.text)).length;
  if (waw >= 2) issues.push({ type: 'repeated_opening', count: waw });
  const outro = scenes[scenes.length - 1];
  if (!/[؟?]/.test(outro.text)) issues.push({ type: 'no_question' });

  // نقد محدد بالأرقام
  for (const it of issues) {
    if (it.type === 'hook_long') {
      E.chat(C, `الهوك ${hook.words} كلمة. ده طويل لأول 3 ثواني، الناس هتسكرول قبل ما تسمع حاجة.`);
    } else if (it.type === 'scene_long') {
      const s = scenes[it.i];
      E.chat(C, `مشهد ${it.i + 1} فيه ${s.words} كلمة، يعني حوالي ${Math.round(estSec(s.words))} ثانية على كارت واحد. الصورة هتبقى واقفة.`);
    } else if (it.type === 'title_long') {
      const s = scenes[it.i];
      E.chat(C, `عنوان كارت ${it.i + 1}: «${s.cardTitle}» — ${words(s.cardTitle)} كلمات. على الموبايل مش هيتقرأ.`);
    } else if (it.type === 'repeated_opening') {
      E.chat(C, `${it.count} مشاهد بتبدأ بـ«و». الإيقاع هيبقى ممل، والمونتير هيعيّط.`);
    } else if (it.type === 'conversational_hook') {
      E.chat(C, 'الافتتاحية كلامية، مش وثائقي. قناة دم وذهب بتفتح بمشهد أو مكان أو تاريخ، مش بـ«تعالى نشوف».');
    } else if (it.type === 'no_question') {
      E.chat(C, 'الختام مفيهوش سؤال. محدش هيكتب تعليق.');
    }
  }
  if (!issues.length) E.chat(C, 'السكربت نضيف: هوك قصير، مشاهد مش طويلة، وفي سؤال في الآخر. مفيش ملاحظات.');

  E.status(C, 'done', 1);
  E.status(A, 'working', 0.2);
  E.chat(A, 'ماشي، هعدّل. اللي هياخد تعديل أعمله قدامك.');

  for (const it of issues) {
    if (it.type === 'hook_long') {
      const before = scenes[0].text;
      scenes[0].text = `«${job.topic}» — الحكاية من الأول.`;
      scenes[0].words = words(scenes[0].text);
      revisions.push({ what: 'الهوك', before, after: scenes[0].text });
      E.chat(A, `الهوك كان ${words(before)} كلمة: «${before}». بقى ${scenes[0].words} كلمة: «${scenes[0].text}».`);
    } else if (it.type === 'scene_long') {
      const s = scenes[it.i];
      const mid = Math.floor(s.text.length / 2);
      let cut = -1;
      for (const ch of ['؛', '،', '.']) {
        let best = -1, bestD = 1e9;
        for (let i = 0; i < s.text.length; i++) {
          if (s.text[i] === ch) {
            const d = Math.abs(i - mid);
            if (d < bestD) { bestD = d; best = i; }
          }
        }
        if (best > 15 && best < s.text.length - 15) { cut = best; break; }
      }
      if (cut > 0) {
        const a = s.text.slice(0, cut).trim();
        const b = s.text.slice(cut + 1).trim();
        if (words(a) >= 5 && words(b) >= 5) {
          const before = s.words;
          const first = { ...s, text: a, words: words(a), cardTitle: shortTitle(a, 4) };
          const second = { ...s, text: b, words: words(b), cardTitle: shortTitle(b, 4) };
          scenes.splice(it.i, 1, first, second);
          revisions.push({ what: `تقسيم مشهد ${it.i + 1}`, before: s.text, after: `${a} / ${b}` });
          E.chat(A, `مشهد ${it.i + 1} كان ${before} كلمة على كارت واحد. قسمته لمشهدين: ${first.words} و${second.words}، وبقى فيه كت في النص.`);
        }
      } else {
        E.chat(A, `مشهد ${it.i + 1} مفيش فيه وقفة طبيعية أقسم عندها من غير ما المعنى يتلخبط، فسيبته زي ما هو.`);
      }
    } else if (it.type === 'title_long') {
      const idx = it.i;
      if (!scenes[idx]) continue;
      const before = scenes[idx].cardTitle;
      scenes[idx].cardTitle = shortTitle(scenes[idx].text, 3);
      revisions.push({ what: `عنوان كارت ${idx + 1}`, before, after: scenes[idx].cardTitle });
      E.chat(A, `عنوان كارت ${idx + 1} كان ${words(before)} كلمات: «${before}». بقى «${scenes[idx].cardTitle}».`);
    } else if (it.type === 'repeated_opening') {
      let n = 0;
      scenes.forEach((s) => {
        if (s.kind === 'fact' && /^و\s+/.test(s.text)) { s.text = s.text.replace(/^و\s+/, ''); s.words = words(s.text); n++; }
      });
      revisions.push({ what: 'حرف العطف', before: `${n} مشاهد بتبدأ بـ«و»`, after: 'البدايات بقت مختلفة' });
      E.chat(A, `شلت «و» من بداية ${n} مشاهد. الكلام زي ما هو من المصدر، بس الإيقاع بقى أسرع.`);
    } else if (it.type === 'conversational_hook') {
      E.chat(C, 'الافتتاحية كلامية، مش وثائقي. قناة دم وذهب بتفتح بمشهد أو مكان أو تاريخ، مش بـ«تعالى نشوف».');
    } else if (it.type === 'conversational_hook') {
      const before = scenes[0].text;
      scenes[0].text = `«${job.topic}» — حكاية من التاريخ، من أولها لآخرها.`;
      scenes[0].words = words(scenes[0].text);
      revisions.push({ what: 'الافتتاحية', before, after: scenes[0].text });
      E.chat(A, `غيّرت الافتتاحية لوثائقية: «${scenes[0].text}».`);
    } else if (it.type === 'no_question') {
      const last = scenes[scenes.length - 1];
      const before = last.text;
      last.text = `${before} إيه أغرب حاجة عرفتها عن الموضوع ده؟`;
      last.words = words(last.text);
      revisions.push({ what: 'الختام', before, after: last.text });
      E.chat(A, 'ضفت سؤال في الآخر عشان الناس ترد.');
    }
  }

  scenes.forEach((s, i) => { s.index = i + 1; s.words = words(s.text); if (!s.cardTitle || words(s.cardTitle) > 4) s.cardTitle = shortTitle(s.text, 3); });

  // تحقق نهائي: كل جملة المصدر لسه من المصدر بعد التعديل
  const facts = scenes.filter((s) => s.kind === 'fact');
  const ok = facts.filter((s) => verifyAgainst(s, research)).length;
  E.chat(C, `بعد التعديل: ${scenes.length} مشاهد، ${scenes.reduce((a, s) => a + s.words, 0)} كلمة.`);
  E.chat(C, `اتأكدت إن ${ok}/${facts.length} جملة لسه من المصدر بعد التعديل.`);
  if (ok < facts.length) E.chat(C, `في ${facts.length - ok} جملة مش لاقيها في المصدر، لازم تتشال قبل النشر.`);

  const totalWords = scenes.reduce((a, s) => a + s.words, 0);
  const narrationTxt = scenes.map((s) => s.text).join('\n\n') + '\n';
  const scriptMd = [
    `# ${job.topic}`, '',
    `اتعمل: ${new Date().toLocaleString('ar-EG')}`, '',
    '## النسخة النهائية', '',
    ...scenes.map((s) => [`### مشهد ${s.index} — ${s.cardTitle} (${s.words} كلمة)`, '', s.text, '', s.sourceUrl ? `المصدر: ${s.sourceTitle} — ${s.sourceUrl}` : 'مفيش ادعاء هنا (سؤال/ختام).', ''].join('\n')),
    '## التعديلات بعد نقد الناقد', '',
    ...(revisions.length ? revisions.map((r) => `- ${r.what}: قبل «${r.before}» ← بعد «${r.after}»`) : ['- مفيش، المسودة عدّت من أول مرة.']),
    '',
    '## المصادر', ...research.sources.map((s) => `- ${s.title}: ${s.url}`),
  ].join('\n');

  fs.writeFileSync(path.join(job.dir, 'script', 'revisions.json'), JSON.stringify(revisions, null, 2), 'utf8');
  fs.writeFileSync(path.join(job.dir, 'script', 'scenes.json'), JSON.stringify({ topic: job.topic, scenes }, null, 2), 'utf8');
  fs.writeFileSync(path.join(job.dir, 'script', 'narration.txt'), narrationTxt, 'utf8');
  fs.writeFileSync(path.join(job.dir, 'script', 'script.md'), scriptMd, 'utf8');

  E.status(A, 'done', 1);
return { scenes, totalWords, revisions, verifiedFacts: `${ok}/${facts.length}` };
}

// ---------- 4) صور حقيقية ----------
const STOP = new Set(['و','في','من','على','إلى','الى','أن','إن','التي','الذي','مع','عن','هذا','هذه','قد','لا','ما','هو','هي','كان','كانت','ذلك','بعد','قبل','بين','حتى','كل','بعض','أيضا','أيضاً','حيث','كما','لكن','ثم','أو','او','هناك','عندما','وقد','ولا','ومن','وهو','وهي','إلا','الا','فيه','فيها','منه','منها','إليه','اليه','الوقت','ذلك']);

function imageQuery(topic, scene) {
  const toks = scene.text.replace(/[«»؟!.,،؛:()\-]/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !STOP.has(w));
  toks.sort((a, b) => b.length - a.length);
  return `${topic} ${toks.slice(0, 2).join(' ')}`.trim();
}

async function commonsSearch(query) {
  const url = new URL('https://commons.wikimedia.org/w/api.php');
  const p = {
    action: 'query', format: 'json', generator: 'search', gsrsearch: `${query} filetype:bitmap`,
    gsrnamespace: '6', gsrlimit: '8', prop: 'imageinfo', iiprop: 'url|extmetadata|size', iiurlwidth: '1080',
  };
  Object.entries(p).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await wikiFetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  return Object.values((data.query && data.query.pages) || {});
}

const FREE = /(cc0|public domain|\bpd\b|cc by|cc-by)/i;

// صور المقالة مع تعليقها (الوصف اللي تحت الصورة) — ده اللي بنطابق عليه بالمعنى
async function articleCaptionedImages(title, lang = 'ar') {
  const url = new URL(`https://${lang}.wikipedia.org/w/api.php`);
  url.searchParams.set('action', 'parse');
  url.searchParams.set('format', 'json');
  url.searchParams.set('page', title);
  url.searchParams.set('prop', 'text');
  url.searchParams.set('redirects', '1');
  const res = await wikiFetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  const html = (data.parse && data.parse.text && data.parse.text['*']) || '';
  const out = [];
  const seen = new Set();
  const figRe = /<figure[^>]*>([\s\S]*?)<\/figure>/g;
  let m;
  while ((m = figRe.exec(html))) {
    const block = m[1];
    const img = block.match(/<img[^>]+src="([^"]+)"/);
    if (!img) continue;
    let file = decodeURIComponent(img[1].split('/').pop().split('?')[0]);
    file = file.replace(/^\d+px-/, '');
    const cap = block.match(/<figcaption[^>]*>([\s\S]*?)<\/figcaption>/);
    const caption = cap ? cap[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
    if (seen.has(file)) continue;
    seen.add(file);
    out.push({ file, caption });
  }
  if (!out.length) return [];
  // معلومات الرخصة والرابط لكل الملفات في نداء واحد
  const infoUrl = new URL(`https://${lang}.wikipedia.org/w/api.php`);
  infoUrl.searchParams.set('action', 'query');
  infoUrl.searchParams.set('format', 'json');
  infoUrl.searchParams.set('titles', out.slice(0, 20).map((o) => `File:${o.file}`).join('|'));
  infoUrl.searchParams.set('prop', 'imageinfo');
  infoUrl.searchParams.set('iiprop', 'url|extmetadata|size');
  infoUrl.searchParams.set('iiurlwidth', '1080');
  const ir = await wikiFetch(infoUrl);
  const idata = await ir.json();
  const byName = {};
  for (const pg of Object.values((idata.query && idata.query.pages) || {})) {
    const info = (pg.imageinfo || [])[0];
    if (!info) continue;
    const md = info.extmetadata || {};
    byName[pg.title.replace(/^(File|ملف):\s*/, '')] = {
      license: (md.LicenseShortName && md.LicenseShortName.value) || '',
      page: info.descriptionurl,
      width: info.width || 0,
      artist: ((md.Artist && md.Artist.value) || '').replace(/<[^>]+>/g, '').trim().slice(0, 60),
    };
  }
  return out.map((o) => {
    const meta = byName[o.file.replace(/_/g, ' ')] || byName[o.file] || {};
    return { title: `File:${o.file}`, caption: o.caption, ...meta };
  }).filter((o) => o.license && FREE.test(o.license) && /\.(jpe?g|png)$/i.test(o.title) && (o.width || 0) >= 700);
}

// نفس المقالة بالإنجليزي: صور بوصف إنجليزي أغنى، والموديل بيفهم اللغتين
async function enTitleFor(arTitle) {
  const url = new URL('https://ar.wikipedia.org/w/api.php');
  url.searchParams.set('action', 'query');
  url.searchParams.set('format', 'json');
  url.searchParams.set('prop', 'langlinks');
  url.searchParams.set('lllang', 'en');
  url.searchParams.set('redirects', '1');
  url.searchParams.set('titles', arTitle);
  const res = await wikiFetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  for (const pg of Object.values((data.query && data.query.pages) || {})) {
    const ll = (pg.langlinks || [])[0];
    if (ll && ll['*']) return ll['*'];
  }
  return null;
}

async function enCaptionedImages(arTitle) {
  const en = await enTitleFor(arTitle);
  if (!en) return [];
  return articleCaptionedImages(en, 'en');
}

async function articleImageList(title) {
  const url = new URL('https://ar.wikipedia.org/w/api.php');
  const p = {
    action: 'query', format: 'json', generator: 'images', titles: title, gimlimit: '30',
    prop: 'imageinfo', iiprop: 'url|extmetadata|size', iiurlwidth: '1080',
  };
  Object.entries(p).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await wikiFetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  return Object.values((data.query && data.query.pages) || {});
}

function pickFrom(pages, used) {
  for (const pg of pages) {
    const info = (pg.imageinfo || [])[0];
    if (!info || !info.thumburl) continue;
    const md = info.extmetadata || {};
    const lic = (md.LicenseShortName && md.LicenseShortName.value) || '';
    if (!FREE.test(lic)) continue;
    if (!/\.(jpe?g|png)$/i.test(pg.title)) continue;
    if ((info.width || 0) < 800) continue;
    if (/(map|خريطة|logo|icon|diagram|plan)/i.test(pg.title)) continue;
    if (used.has(pg.title)) continue;
    return {
      title: pg.title, thumb: info.thumburl, page: info.descriptionurl, license: lic,
      artist: ((md.Artist && md.Artist.value) || '').replace(/<[^>]+>/g, '').trim().slice(0, 60),
      desc: ((md.ImageDescription && md.ImageDescription.value) || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400),
    };
  }
  return null;
}

function normAr(x) {
  return (x || '')
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/[أإآا]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[«»"'’().،؛:!؟\-\/]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function tokSet(x) {
  return new Set(normAr(x).split(' ').filter((w) => w.length > 3 && !STOP.has(w)));
}

function overlap(a, b) {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n;
}

// بنختار الصورة اللي وصفها/عنوانها بيشترك في كلمات أكتر مع الجملة
function bestMatch(sentenceTokens, candidates, used) {
  let best = null, bestScore = 0;
  for (const c of candidates) {
    if (used.has(c.title)) continue;
    const sc = overlap(sentenceTokens, tokSet(`${c.caption || ''} ${c.desc || ''} ${c.title}`));
    if (sc > bestScore) { bestScore = sc; best = c; }
  }
  return { best, score: bestScore };
}

async function stepImages(job, E, script) {
  const A = 'stills';
  E.status(A, 'working', 0.05);
  E.chat(A, 'بدور على صور حقيقية من مقالات المصادر نفسها في ويكيبيديا/كومنز — كلها مجانية وبتتكتب نسبتها.');
  const dir = path.join(job.dir, 'stills');
  fs.mkdirSync(dir, { recursive: true });

  // كل صور المصادر مرة واحدة: العربي + الإنجليزي (وصفه أغنى) + بحث كومنز
  const pool = [];
  const seenTitles = new Set();
  const addAll = (list, from) => {
    let n = 0;
    for (const p of list) {
      if (seenTitles.has(p.title)) continue;
      seenTitles.add(p.title);
      pool.push(Object.assign({}, p, { from }));
      n++;
    }
    return n;
  };

  for (const src of (job.researchSources || [])) {
    try {
      const ar = await articleCaptionedImages(src.title, 'ar');
      if (ar.length) E.chat(A, `من مقالة «${src.title}» فيه ${ar.length} صورة مجانية أقدر أستخدمها.`);
      addAll(ar, 'ar');
    } catch (e) {
      E.chat(A, `مش عارف أجيب صور من «${src.title}» (${e.message}).`);
    }
    try {
      const en = await enCaptionedImages(src.title);
      const n = addAll(en, 'en');
      if (n) E.chat(A, `ونفس المقالة بالإنجليزي فيها ${n} صورة إضافية، وصفها بالإنجليزي وهستخدمه في مطابقة المعنى.`);
    } catch (e) { /* مفيش نسخة إنجليزية، نكمل */ }
  }
  try {
    for (const q of [job.topic, `${job.topic} Wikimedia Commons`]) {
      const pages = await commonsSearch(q);
      const used = new Set();
      for (const pg of pages) {
        const one = pickFrom([pg], used);
        if (one) { used.add(one.title); addAll([one], 'commons'); }
      }
    }
  } catch (e) { /* الشبكة وقعت، نكمل بصور المقالات */ }

  // لو الصور أقل من عدد المشاهد، نوسّع المصدر: كومنز بالعنوان الإنجليزي والموضوع
  if (pool.length < (script.scenes.length + 2)) {
    const extraQueries = [];
    for (const src of (job.researchSources || []).slice(0, 2)) {
      try {
        const en = await enTitleFor(src.title);
        if (en) extraQueries.push(en);
      } catch (e) { /* مفيش نسخة إنجليزية */ }
    }
    extraQueries.push(job.topic);
    for (const q of extraQueries) {
      try {
        const pages = await commonsSearch(q);
        const used = new Set();
        let added = 0;
        for (const pg of pages) {
          const one = pickFrom([pg], used);
          if (one && !isBadStill(one)) { used.add(one.title); added += addAll([one], 'commons'); }
        }
        if (added) E.chat(A, `وسّعت المصدر: كومنز على «${q}» جاب ${added} صورة إضافية.`);
      } catch (e) { /* نكمل */ }
    }
  }

  if (!pool.length) E.chat(A, 'مفيش صور خالص من المقالات ولا من كومنز، هكمّل بخلفيات بسيطة.');
  else E.chat(A, `عندي ${pool.length} صورة مجانية مرشحة. هطابق كل جملة بوصف كل صورة بالمعنى، مش بالكلمات المشتركة.`);

  const scenes = script.scenes;
  for (let i = pool.length - 1; i >= 0; i--) if (isBadStill(pool[i])) pool.splice(i, 1);
  const byId = new Map(pool.map((p) => [p.title, p]));

  // المشاهد الوسطانية بس هي اللي بنطابقها؛ الفاتحة والخاتمة ليهم قاعدة تحريرية
  const middle = scenes.map((s, i) => i).filter((i) => scenes[i].kind !== 'hook' && scenes[i].kind !== 'outro');
  const assignBy = new Map();
  const bestBy = new Map();
  if (middle.length && pool.length) {
    try {
      const res = await runPy('match.py', {
        scenes: middle.map((i) => ({ text: scenes[i].text })),
        candidates: pool.filter((c) => !isBadStill(c)).map((c) => ({ id: c.title, title: c.title, caption: c.caption || '', desc: c.desc || '' })),
        min_score: 0.3,
      });
      for (const a of (res.assign || [])) assignBy.set(middle[a.scene], { id: a.id, score: a.score });
      for (const a of (res.best || [])) bestBy.set(middle[a.scene], { id: a.id, score: a.score });
      E.chat(A, `مطابقة المعنى شغالة (${assignBy.size} مشهد لقى صورة معناها قريب من جمله).`);
    } catch (e) {
      E.chat(A, `مطابقة المعنى مش راضية تشتغل (${e.message})، هرجع أمطابق بالكلمات المشتركة.`);
    }
  }

  // الخرايط والرسومات التوضيحية مش بتصلح خلفية لكارت فيه عنوان — بتبقى زحمة وغير مقروءة
function isBadStill(c) {
  // أغلفة الكتب والاسكانات والصفحات: عنوانها فيه كلمات بتدل على إنها ممسوحة/غلاف،
  // وساعتها نص كبير بيبان فوق الكارت. (فلتر الكلمات اللاتيني كان بيرفض أغلب الصور، فاتشال.)
  const title = String(c.title || '').replace(/^(File|ملف):\s*/i, '');
  if (/(cover|couverture|book|livre|page|scan|planche|tome|edition|édition|atlas|carte|affiche|poster|stamp|banknote|manuscript|مخطوط|غلاف)/i.test(title)) return true;
  // نقوش وألواح وبرديات وعملات: نص محفور كبير بيبوّظ الكارت
  if (/(inscription|inscriptions|epigraph|st[èe]le|stela|papyrus|papyri|ostracon|tablet|plaque|epitaph|denarius|coin|coins|نقش|نقوش|لوح|ألواح|بردية|برديات|عملة|عملات|نقود)/i.test(title)) return true;
  const t = `${c.title || ''} ${c.caption || ''} ${c.desc || ''}`;
  return /(map|maps|خريطة|خرائط|diagram|chart|plan of|atlas|locator|topograph|family tree|tree of|genealog|شجرة|سلسلة نسب|timeline|table|tableau chronologique|pedigree|coat of arms|شعار)/i.test(t);
}

const cleanName = (t) => t.replace(/^(File|ملف):\s*/i, '').replace(/\.[a-z]{3,4}$/i, '').replace(/_/g, ' ');

  const credits = [];
  const pickedSoFar = [];
  const usedTitles = new Set();
  let reuseIdx = 0;
  const topicTokens = tokSet(job.topic);

  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    let picked = null;

    if (s.kind === 'hook') {
      picked = pool.find((p) => !usedTitles.has(p.title)) || null;
      if (picked) E.chat(A, `مشهد 1 (الفاتحة): «${cleanName(picked.title)}» — صورة المقالة الرئيسية.`);
    } else if (s.kind === 'outro') {
      const good = pickedSoFar.filter((p) => !isBadStill(p));
      const lastTitle = pickedSoFar.length ? pickedSoFar[pickedSoFar.length - 1].title : null;
      // نختار صورة من الفيديو بس مش آخر واحدة، عشان الخاتمة ما تبقاش تكرار للمشهد اللي قبلها
      const prev = good.find((p) => p.title !== lastTitle) || good[good.length - 1] || pickedSoFar[0] || pool.find((p) => !isBadStill(p)) || null;
      if (prev) {
        picked = Object.assign({}, prev, { zoom: 1.3, shift: 0.1, reused: true });
        E.chat(A, 'مشهد الخاتمة: صورة قوية من الفيديو بكروب مختلف.');
      }
    } else {
      const m = assignBy.get(i);
      const cand = m ? byId.get(m.id) : null;
      if (cand && !usedTitles.has(cand.title)) {
        picked = cand;
        const near = bestBy.get(i);
        E.chat(A, `مشهد ${i + 1}: «${cleanName(cand.title)}» — تشابه ${Math.round((m.score || 0) * 100)}٪ مع الجملة${near && near.id !== cand.title ? ` (أقرب حاجة كانت ${Math.round(near.score * 100)}٪)` : ''}.`);
      } else {
        // مفيش صورة معناها قريب: ناخد أقرب صورة على الموضوع لسه ما اتاخدتش
        const free = pool.filter((p) => !usedTitles.has(p.title));
        const topical = free
          .map((c) => ({ c, sc: overlap(topicTokens, tokSet(`${c.caption || ''} ${c.desc || ''} ${c.title}`)) }))
          .filter((x) => x.sc > 0)
          .sort((a, b) => b.sc - a.sc)[0];
        const near = bestBy.get(i);
        if (topical) {
          picked = topical.c;
          E.chat(A, `مشهد ${i + 1}: مفيش صورة معناها قريب من الجملة${near ? ` (أقرب حاجة ${Math.round(near.score * 100)}٪)` : ''}، فخدت «${cleanName(topical.c.title)}» لأنها على الموضوع.`);
        } else if (free.length) {
          picked = free[0];
          E.chat(A, `مشهد ${i + 1}: مفيش صورة مناسبة للجملة، هستخدم «${cleanName(free[0].title)}» لأنها من موضوع الفيديو.`);
        } else if (pickedSoFar.length) {
          const prev = pickedSoFar[reuseIdx % pickedSoFar.length];
          const zs = [1.28, 1.18, 1.34, 1.22];
          const sh = [-0.18, 0.2, 0.05, -0.05];
          picked = Object.assign({}, prev, { zoom: zs[reuseIdx % zs.length], shift: sh[reuseIdx % sh.length], reused: true });
          reuseIdx++;
          E.chat(A, `مشهد ${i + 1}: خلصت الصور المناسبة، هستخدم صورة من الموضوع بكروب تاني.`);
        }
      }
    }

    if (picked) {
      const file = `src-${pad2(i + 1)}.jpg`;
      try {
        // Special:FilePath أضمن من thumburl (بيمر على redirect صح وبيرجّع الصورة نفسها)
        const fname = picked.title.replace(/^(File|ملف):\s*/i, '');
        const dl = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(fname)}?width=1080`;
        const r = await fetch(dl, { headers: { 'User-Agent': IMG_UA, Accept: 'image/*' } });
        const ct = r.headers.get('content-type') || '';
        if (!r.ok || !ct.startsWith('image')) throw new Error('مش صورة');
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length < 8000) throw new Error('ملف صغير');
        fs.writeFileSync(path.join(dir, file), buf);
        usedTitles.add(picked.title);
        if (picked.zoom) s.zoom = picked.zoom;
        if (picked.shift) s.shift = picked.shift;
        if (!picked.reused) pickedSoFar.push(picked);
        else picked.reused = false;
        s.image = path.join(dir, file);
        s.credit = 'المصدر: ويكيميديا كومنز، رخصة حرة';
        const m = assignBy.get(i);
        credits.push(Object.assign({ scene: i + 1, file }, picked, { score: m ? m.score : null }));
      } catch (e) {
        E.chat(A, `مشهد ${i + 1}: الصورة مش راضية تنزّل (${e.message})، هستخدم خلفية بسيطة.`);
      }
    } else {
      E.chat(A, `مشهد ${i + 1}: مفيش صورة مناسبة، هستخدم خلفية بسيطة.`);
    }
    E.status(A, 'working', 0.05 + 0.9 * ((i + 1) / scenes.length));
  }
  fs.writeFileSync(path.join(job.dir, 'research', 'images.json'), JSON.stringify(credits, null, 2), 'utf8');
  // نحفظ الصور والنسب جوه scenes.json كمان عشان أي إعادة تركيب تفضل بنفس الصور
  fs.writeFileSync(path.join(job.dir, 'script', 'scenes.json'), JSON.stringify({ topic: job.topic, scenes: script.scenes }, null, 2), 'utf8');
  E.chat(A, `${credits.length} صورة حقيقية من ${scenes.length} مشهد. النسب والروابط في research/images.json.`);
  E.status(A, 'done', 1);
  return credits;
}

// ---------- 5) كروت ----------
function stillsSpec(job, scenes, extra = {}) {
  return {
    width: W, height: H, outDir: path.join(job.dir, 'stills'), topic: job.topic,
    scenes: scenes.map((s, i) => ({
      index: i + 1,
      title: s.cardTitle,
      caption: s.kind === 'fact' ? 'المصدر: ويكيبيديا' : (s.kind === 'hook' ? 'غرفة الأدوات' : 'من المصادر'),
      total: scenes.length,
      ...(s.image ? { image: s.image } : {}),
      ...(s.credit ? { credit: s.credit } : {}),
      ...(s.zoom ? { zoom: s.zoom } : {}),
      ...(s.shift ? { shift: s.shift } : {}),
      ...(extra[i] || {}),
    })),
  };
}

async function renderStills(job, spec, onLine) {
  const specPath = path.join(job.dir, 'stills', `spec-${Date.now()}.json`);
  fs.writeFileSync(specPath, JSON.stringify(spec, null, 2), 'utf8');
  return run('python3', [path.join(__dirname, 'agents', 'render_stills.py'), specPath], { onLine });
}

async function stepStills(job, E, script) {
  const A = 'stills';
  E.status(A, 'working', 0.05);
  fs.mkdirSync(path.join(job.dir, 'stills'), { recursive: true });
  E.chat(A, `بعمل ${script.scenes.length} كروت ${W}×${H} على السكربت النهائي.`);
  const t0 = Date.now();
  let made = 0;
  await renderStills(job, stillsSpec(job, script.scenes), (line) => {
    const m = line.match(/^SCENE (\d+)\/(\d+)/);
    if (m) {
      made = Number(m[1]);
      E.status(A, 'working', made / Number(m[2]));
    }
  });
  E.chat(A, `خلصت ${made} كروت في ${((Date.now() - t0) / 1000).toFixed(1)} ثانية.`);
  E.status(A, 'done', 1);
}

// ---------- 5) صوت ----------
function findVoice(voiceDir, base) {
  for (const ext of VOICE_EXTS) {
    const p = path.join(voiceDir, `${base}.${ext}`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// إعدادات الصوت: voice.json في جذر المشروع، وأي إعداد جاي من القناة/الواجهة بيغلب عليه
function voiceConfig(job) {
  let cfg = { engine: 'edge', voice: 'ar-EG-ShakirNeural', rate: '-4%', pitch: '-2Hz' };
  try {
    const p = path.join(__dirname, 'voice.json');
    if (fs.existsSync(p)) cfg = Object.assign(cfg, JSON.parse(fs.readFileSync(p, 'utf8')));
  } catch (e) { /* إعداد مكسور، نكمل بالافتراضي */ }
  if (job.voiceConfig) cfg = Object.assign(cfg, job.voiceConfig);
  return cfg;
}

// التعليق الصوتي بيتولّد جوّه الغرفة: خدمة مجانية، من غير حساب ولا مفتاح ولا كارت
async function synthesizeVoice(job, E, scenes, voiceDir) {
  const A = 'voice';
  const cfg = voiceConfig(job);
  if (!cfg.engine || cfg.engine === 'off') return null;
  E.chat(A, `هولّد التعليق الصوتي جوّه الغرفة — صوت «${cfg.voice}» من خدمة مجانية، من غير حساب ولا مفتاح ولا كارت.`);
  E.status(A, 'working', 0.15);
  const t0 = Date.now();
  const res = await runPy('voice.py', {
    outDir: voiceDir,
    voice: cfg.voice,
    rate: cfg.rate || '',
    pitch: cfg.pitch || '',
    scenes: scenes.map((s, i) => ({ n: i + 1, text: s.text })),
  });
  if (!res || !res.files || !res.files.length) throw new Error('رجع من غير ملفات صوت');
  const total = res.total || res.files.reduce((a, f) => a + f.duration, 0);
  E.chat(A, `${res.files.length} مقطع صوتي في ${Math.round((Date.now() - t0) / 1000)} ثانية، إجمالي ${mmss(total)}. الصورة هتمشي على طول الصوت.`);
  fs.writeFileSync(path.join(voiceDir, 'tts.json'), JSON.stringify(res, null, 2), 'utf8');
  return res;
}

async function stepVoice(job, E, script) {
  const A = 'voice';
  E.status(A, 'working', 0.1);
  const voiceDir = path.join(job.dir, 'voice');
  fs.mkdirSync(voiceDir, { recursive: true });
  const scenes = script.scenes;

  const anyVoice = () => scenes.every((s, i) => findVoice(voiceDir, `scene-${pad2(i + 1)}`)) || !!findVoice(voiceDir, 'narration');

  // وضع التسليم: القناة بتطلب صوت معيّن (زي Charon) الغرفة مش قادرة تطلّعه،
  // فبنسلّم السطور للرئيس ونستنى الملفات بدل ما نطلّع صوت مختلف.
  const cfg0 = voiceConfig(job);
  if (cfg0.engine === 'handoff' && !anyVoice()) {
    const wanted = cfg0.requiredVoice || 'صوت القناة';
    const lines = scenes.map((s, i) => ({ n: i + 1, words: s.words, cardTitle: s.cardTitle, text: s.text }));
    fs.writeFileSync(path.join(job.dir, 'script', 'narration-for-voice.txt'),
      `الصوت المطلوب: ${wanted}\n\n` + lines.map((l) => `[${l.n}] ${l.text}`).join('\n\n') + '\n', 'utf8');
    fs.writeFileSync(path.join(voiceDir, 'REQUEST.json'), JSON.stringify({ voice: wanted, scenes: lines, note: 'رجّع scene-01.mp3 … scene-0N.mp3 أو narration.mp3 في نفس المجلد' }, null, 2), 'utf8');
    E.chat(A, `الصوت المطلوب للقناة «${wanted}» مش متاح جوه الغرفة، ومش هطلّع صوت مختلف عنه.`);
    E.chat(A, `جهزت ${lines.length} سطر في script/narration-for-voice.txt وبعت الطلب للرئيس.`);
    E.chat(A, 'لما الملفات ترجع في مجلد voice، اضغط «ركّب تاني» والفيديو يطلع بالصوت المطلوب.');
    E.status(A, 'done', 1);
    return { mode: 'waiting', durations: scenes.map((s) => Math.min(9, Math.max(2.6, estSec(s.words)))), audioPath: null, total: 0, wanted };
  }

  let tts = null;
  if (!anyVoice()) {
    try {
      tts = await synthesizeVoice(job, E, scenes, voiceDir);
    } catch (e) {
      E.chat(A, `توليد الصوت وقف (${e.message}). مش هوقف الفيديو: هطلّعه بالصور، وأسيب السكربت جاهز للتسجيل.`);
    }
  }

  const perScene = scenes.map((s, i) => findVoice(voiceDir, `scene-${pad2(i + 1)}`));
  const whole = findVoice(voiceDir, 'narration');
  const audioPath = path.join(job.dir, 'audio.m4a');

  if (perScene.every(Boolean)) {
    E.chat(A, `لقيت ${perScene.length} ملفات صوت، واحد لكل مشهد. هركّبهم بالترتيب.`);
    const durs = [];
    for (const f of perScene) durs.push(await mediaDuration(f));
    const inputs = perScene.flatMap((f) => ['-i', f]);
    const pads = perScene.map((_, i) => `[${i}:a]`).join('');
    await run('ffmpeg', ['-y', ...inputs, '-filter_complex', `${pads}concat=n=${perScene.length}:v=0:a=1[a]`, '-map', '[a]', '-c:a', 'aac', '-b:a', '160k', audioPath]);
    const total = durs.reduce((a, b) => a + b, 0);
    E.chat(A, `طول الصوت ${mmss(total)}، وكل مشهد ماشي على طول ملفه بالظبط.`);
    E.status(A, 'done', 1);
    return { mode: 'scene', durations: durs, audioPath, total, tts };
  }

  if (whole) {
    const total = await mediaDuration(whole);
    E.chat(A, `لقيت narration. طوله ${mmss(total)}.`);
    await run('ffmpeg', ['-y', '-i', whole, '-c:a', 'aac', '-b:a', '160k', audioPath]);
    const wordTotal = scenes.reduce((a, s) => a + s.words, 0);
    let durs = scenes.map((s) => Math.max(1.2, (s.words / wordTotal) * total));
    const scale = total / durs.reduce((a, b) => a + b, 0);
    durs = durs.map((d) => d * scale);
    E.chat(A, 'وزّعت المشاهد على الصوت حسب كلمات كل مشهد.');
    E.status(A, 'done', 1);
    return { mode: 'whole', durations: durs, audioPath, total, tts };
  }

  const durs = scenes.map((s) => Math.min(9, Math.max(2.6, estSec(s.words))));
  const total = durs.reduce((a, b) => a + b, 0);
  await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', String(total), '-c:a', 'aac', audioPath]);
  E.chat(A, 'الصوت مش راضي يتولّد، فحطيت مسار صامت مؤقت عشان الفيديو يطلع كامل.');
  fs.writeFileSync(path.join(voiceDir, 'NEEDED.txt'), [
    'حط هنا ملف التعليق الصوتي بأي اسم من دول:',
    '  narration.mp3  (أو .wav / .m4a / .ogg / .aac / .flac)',
    '',
    'أو ملف لكل مشهد (أدق في التزامن):',
    ...scenes.map((s, i) => `  scene-${pad2(i + 1)}.mp3  ← مشهد ${i + 1} (${s.words} كلمة) — ${s.cardTitle}`),
    '',
    'نص التعليق كامل في: script/narration.txt',
    'أطوال المشاهد المتوقعة: ' + durs.map((d) => d.toFixed(1) + 's').join(', '),
  ].join('\n'), 'utf8');
  E.status(A, 'done', 1);
  return { mode: 'silent', durations: durs, audioPath, total, tts };
}

// ---------- 6) مونتاج ----------
function assTime(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = (sec % 60).toFixed(2).padStart(5, '0');
  return `${h}:${pad2(m)}:${s}`;
}

function writeAss(job, scenes, durations) {
  const header = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1080', 'PlayResY: 1920', 'WrapStyle: 0',
    'ScaledBorderAndShadow: yes', 'YCbCr Matrix: TV.709', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Base,Noto Kufi Arabic,56,&H00FFFFFF,&H000000FF,&H00141414,&H96000000,-1,0,0,0,100,100,0,0,1,4,2,2,80,80,300,1', '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  let t = 0;
  const lines = scenes.map((s, i) => {
    const start = t, end = t + durations[i] - 0.05;
    t += durations[i];
    const text = s.text.replace(/[{}]/g, '').replace(/\n/g, ' ');
    return `Dialogue: 0,${assTime(start)},${assTime(end)},Base,,0,0,0,,${text}`;
  });
  const p = path.join(job.dir, 'script', 'subs.ass');
  fs.writeFileSync(p, header.concat(lines).join('\n') + '\n', 'utf8');
  return p;
}

async function stepEditor(job, E, script, audio) {
  const A = 'editor', S = 'stills';
  E.status(A, 'working', 0.02);
  const scenes = script.scenes;
  const durations = audio.durations;
  const total = durations.reduce((a, b) => a + b, 0);
  E.chat(A, `بدأت التجميع: ${scenes.length} مشهد + الترجمة + الصوت. الطول ${mmss(total)}.`);

  // لو مشهد طويل واقف على كارت واحد: نطلب كت تاني من مصمم الصور
  const shots = scenes.map((s, i) => [{ still: `scene-${pad2(i + 1)}.png`, dur: durations[i] }]);
  const longIdx = durations.reduce((best, d, i) => (d > LONG_SCENE_SEC && d > (durations[best] || 0) ? i : best), -1);
  if (longIdx >= 0) {
    const d = durations[longIdx];
    E.chat(A, `مشهد ${longIdx + 1} واقف ${d.toFixed(1)} ثانية على كارت واحد. ده هيحسّس إن الفيديو وقف، محتاج كت تاني.`);
    E.status(S, 'working', 0.5);
    E.chat(S, `تمام، بعمل نسخة تانية من كارت ${longIdx + 1} بلون وتكوين مختلف.`);
    const variant = `scene-${pad2(longIdx + 1)}b.png`;
    await renderStills(job, stillsSpec(job, [scenes[longIdx]], {
      0: { out: variant, offset: 3, index: longIdx + 1, total: scenes.length, zoom: 1.4, shift: 0.22 },
    }));
    E.chat(S, `نسخة ${longIdx + 1}b جاهزة.`);
    E.status(S, 'done', 1);
    shots[longIdx] = [
      { still: `scene-${pad2(longIdx + 1)}.png`, dur: d * 0.55 },
      { still: variant, dur: d * 0.45 },
    ];
    E.chat(A, `قصّيت المشهد نصين: كت عند ${mmss(durations.slice(0, longIdx).reduce((a, b) => a + b, 0) + d * 0.55)}.`);
  }

  const flat = shots.flat();
  const inputs = [];
  const parts = [];
  flat.forEach((shot, i) => {
    const still = path.join(job.dir, 'stills', shot.still);
    if (!fs.existsSync(still)) throw new Error('كارت ناقص: ' + still);
    inputs.push('-loop', '1', '-framerate', '1', '-t', (shot.dur + 2).toFixed(3), '-i', still);
    const step = (0.5 / Math.max(shot.dur * FPS, 1)).toFixed(6);
    const z = i % 2 === 0 ? `min(1+${step}*on,1.10)` : `max(1.10-${step}*on,1.0)`;
    parts.push(`[${i}:v]fps=${FPS},zoompan=z='${z}':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${W}x${H}:fps=${FPS},trim=duration=${shot.dur.toFixed(3)},setpts=PTS-STARTPTS,setsar=1,format=yuv420p[v${i}]`);
  });

  const aIdx = flat.length;
  const subs = writeAss(job, scenes, durations);
  const finalPath = path.join(job.dir, 'final.mp4');
  const fadeOut = Math.max(0, total - 0.6);
  const concatIn = flat.map((_, i) => `[v${i}]`).join('');
  const graph = [
    ...parts,
    `${concatIn}concat=n=${flat.length}:v=1:a=0[cat]`,
    `[cat]ass=${subs},fade=t=in:st=0:d=0.35,fade=t=out:st=${fadeOut.toFixed(2)}:d=0.6[v]`,
    `[${aIdx}:a]apad,afade=t=in:st=0:d=0.2,afade=t=out:st=${fadeOut.toFixed(2)}:d=0.6[a]`,
  ].join(';');

  let lastPct = 0;
  await run('ffmpeg', ['-y', ...inputs, '-i', audio.audioPath,
    '-filter_complex', graph, '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats', finalPath], {
    onLine: (line) => {
      const m = line.match(/^out_time_ms=(\d+)/);
      if (!m) return;
      const t = Number(m[1]) / 1e6;
      const p = Math.min(0.97, t / total);
      E.status(A, 'working', p);
      const pct = Math.floor(p * 4) * 25;
      if (pct > lastPct && pct >= 25 && pct < 100) {
        lastPct = pct;
        E.chat(A, pct === 50 ? `وصلت نص المونتاج (${mmss(t)} من ${mmss(total)}).` : `شغال… ${mmss(t)} من ${mmss(total)}.`);
      }
    },
  });

  const finalDur = await mediaDuration(finalPath);
  const size = (fs.statSync(finalPath).size / (1024 * 1024)).toFixed(1);
  E.chat(A, `خلصت. الفيديو ${mmss(finalDur)}، ${size} ميجا، ${W}×${H}.`);
  if (audio.mode === 'silent') E.chat(A, 'الصوت اللي فيه صامت لحد ما يتحط التعليق الصوتي.');
  E.status(A, 'done', 1);

  return {
    video: path.join('jobs', job.id, 'final.mp4'),
    seconds: Number(finalDur.toFixed(1)),
    megabytes: Number(size),
    size: `${W}x${H}`,
    voiceMode: audio.mode,
    shots: flat.length,
    cuts: longIdx >= 0 ? 1 : 0,
  };
}

// ---------- تشغيل ----------
async function runJob(job, E) {
  const t0 = Date.now();
  fs.mkdirSync(path.join(job.dir, 'research'), { recursive: true });
  fs.mkdirSync(path.join(job.dir, 'script'), { recursive: true });

  const research = await stepResearch(job, E);
  job.researchSources = research.sources;
  const draft = await stepDraft(job, E, research);
  const script = await stepCritique(job, E, draft, research);
  const images = await stepImages(job, E, script);
  await stepStills(job, E, script);
  const audio = await stepVoice(job, E, script);
  if (audio.mode === 'waiting') {
    E.result({ waiting: true, voice: audio.wanted, scenes: script.scenes.length, narration: 'script/narration-for-voice.txt' });
    return { seconds: (Date.now() - t0) / 1000, waiting: true };
  }
  const out = await stepEditor(job, E, script, audio);
  E.result(Object.assign(out, {
    sources: research.sources,
    scenes: script.scenes.length,
    words: script.totalWords,
    revisions: script.revisions.length,
    verifiedFacts: script.verifiedFacts,
    images: images.length,
  }));
  return { seconds: (Date.now() - t0) / 1000 };
}

async function assembleOnly(job, E) {
  const scenesPath = path.join(job.dir, 'script', 'scenes.json');
  if (!fs.existsSync(scenesPath)) throw new Error('مفيش scenes.json — لازم تشغل الموضوع من الأول');
  const { scenes } = JSON.parse(fs.readFileSync(scenesPath, 'utf8'));
  for (const k of ['voice', 'editor']) E.status(k, 'idle', 0);
  const script = { scenes, totalWords: scenes.reduce((a, s) => a + s.words, 0) };
  const audio = await stepVoice(job, E, script);
  const out = await stepEditor(job, E, script, audio);
  E.result(Object.assign(out, { reassembled: true }));
  return out;
}

module.exports = { runJob, assembleOnly, AGENTS, W, H };
