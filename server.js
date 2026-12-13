'use strict';
// سيرفر محلي بدون مكتبات خارجية: صفحات + API + بث أحداث (SSE) + استراحة الأدوات
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { runJob, assembleOnly, AGENTS } = require('./pipeline');

const PORT = Number(process.env.PORT || 4173);
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const JOBS = path.join(ROOT, 'jobs');
fs.mkdirSync(JOBS, { recursive: true });

const TOOLS_FILE = path.join(ROOT, 'tools.json');
const CHANNELS_FILE = path.join(ROOT, 'channels.json');

function loadChannels() {
  try { return JSON.parse(fs.readFileSync(CHANNELS_FILE, 'utf8')); } catch { return {}; }
}
function loadVideoTools() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'tools-ai.json'), 'utf8')); } catch { return []; }
}
const CHANNELS = loadChannels();

// المواضيع اللي اتعملت قبل كده على القناة (قاعدة عدم التكرار)
function usedTopics(channel) {
  const used = [];
  for (const j of jobs.values()) if (j.channel === channel && j.topic) used.push(j.topic.trim());
  return used;
}

function loadTools() {
  let custom = [];
  try { custom = JSON.parse(fs.readFileSync(TOOLS_FILE, 'utf8')); } catch { custom = []; }
  if (!Array.isArray(custom)) custom = [];
  const builtin = Object.entries(AGENTS).map(([id, a]) => ({
    id, name: a.name, role: a.role, emoji: a.emoji, color: a.color,
    wired: true, connection: { type: 'builtin' },
  }));
  return [...builtin, ...custom.map((t) => ({
    wired: false, emoji: t.emoji || '🧩', color: t.color || '#8899aa',
    connection: t.connection || { type: 'none' },
    ...t,
  }))];
}
let TOOLS = loadTools();

const jobs = new Map();
const streams = new Map();
const lounging = new Set();

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.mp4': 'video/mp4',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.ass': 'text/plain; charset=utf-8',
};

// كلام الاستراحة: عادي، خفيف، بالعامية
const LOUNGE_OPENERS = [
  ['writer', 'أنا رايح أشرب شاي. حد معايا؟', 'tea'],
];
const LOUNGE_LINES = [
  ['writer', 'حد يشرب شاي؟ أنا قعدت على مشهد واحد لحد ما عيني وجعت.'],
  ['stills', 'بالنعناع. والسكر زيادة، أنا مش مسؤول عن أي حاجة بعد كده.'],
  ['critic', 'أنا مش بشرب شاي وأنا براجع. بيفتح نفسي على الكلام الحلو.'],
  ['editor', 'أنا قهوة سادة، ومش بكلم حد أول عشر دقايق.'],
  ['voice', 'وأنا لسه مستني حد يسجّل الصوت. مش هقعد أقول الكلام لوحدي.'],
  ['researcher', 'أنا بحب اللحظة اللي بلاقي فيها المصدر. بتحسّسني إني بعمل حاجة صح.'],
  ['writer', 'الكارت اللي اتقسم نصين ده أحسن حاجة حصلت النهارده.'],
  ['stills', 'لو حد لمس اللون الدهبي ده تاني هزعل.'],
  ['editor', 'الفيديو ٣٩ ثانية وانتوا قاعدين بتشربوا. أنا اللي شغال.'],
  ['critic', 'ما انت اللي بتاخد الكريدت في الآخر.'],
  ['voice', 'الشاي برد. مين اللي عمل الشاي ده؟'],
  ['researcher', 'أنا. ومش هعتذر.'],
  ['editor', 'أنا رايح الحمام، لو حد سأل عني قولوا بيراجع.', 'wc'],
  ['stills', 'الحمام اللي في الركن ده معمول عشان يبان المكتب حقيقي. محدش فتحه لحد دلوقتي.'],
  ['stills', 'أنا بحب الشغل بتاع الوادي. رملة ودهبي، مفيش حاجة صعبة.'],
];

function createJob(topic) {
  const id = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + crypto.randomBytes(2).toString('hex');
  const dir = path.join(JOBS, id);
  for (const sub of ['research', 'script', 'voice', 'stills']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  const agents = {};
  for (const k of Object.keys(AGENTS)) agents[k] = { status: 'idle', progress: 0 };
  const job = {
    id, topic, dir, createdAt: new Date().toISOString(), startedAt: Date.now(),
    status: 'running', events: [], agents, output: {}, error: null, seconds: null,
  };
  jobs.set(id, job);
  return job;
}

function persist(job) {
  try {
    fs.writeFileSync(path.join(job.dir, 'events.json'), JSON.stringify(job.events));
    fs.writeFileSync(path.join(job.dir, 'job.json'), JSON.stringify({
      id: job.id, topic: job.topic, channel: job.channel || null, status: job.status, createdAt: job.createdAt,
      startedAt: job.startedAt, seconds: job.seconds, error: job.error,
      output: job.output, agents: job.agents,
    }));
  } catch {}
}

function broadcast(jobId, ev) {
  const set = streams.get(jobId);
  if (!set) return;
  const payload = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of set) res.write(payload);
}

function emitter(job) {
  const push = (ev) => {
    ev.at = Date.now();
    job.events.push(ev);
    broadcast(job.id, ev);
    persist(job);
  };
  return {
    chat: (agent, text) => push({ type: 'chat', agent, text }),
    status: (agent, status, progress = 0) => {
      job.agents[agent] = { status, progress };
      push({ type: 'status', agent, status, progress });
    },
    system: (text) => push({ type: 'system', text }),
    lounge: (agent, text, place) => push({ type: 'lounge', agent, text, place: place || 'tea' }),
    result: (patch) => {
      Object.assign(job.output, patch);
      push({ type: 'result', output: job.output });
    },
  };
}

async function start(job) {
  const E = emitter(job);
  lounging.delete(job.id);
  E.system(`الغرفة بدأت على: «${job.topic}»${job.channel ? ` — قناة ${(CHANNELS[job.channel] || {}).name || job.channel}` : ''}`);
  for (const t of TOOLS) if (!t.wired) E.chat(t.id, 'أنا لسه مش متوصلة، مش هشارك في الشغل ده.');
  try {
    const res = await runJob(job, E);
    job.status = 'done';
    job.seconds = Number(res.seconds.toFixed(1));
    E.system(`خلصنا في ${job.seconds} ثانية.`);
  } catch (e) {
    job.status = 'error';
    job.error = e.message;
    E.system(`الغرفة وقفت: ${e.message}`);
    console.error('[job]', job.id, e);
  }
  persist(job);
  broadcast(job.id, { type: 'done', status: job.status, error: job.error, at: Date.now() });
  if (job.status === 'done') startLounge(job, E);
}

async function startLounge(job, E) {
  lounging.add(job.id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  E.system('☕ الشغل خلص، الأدوات راحت الاستراحة.');
  const pool = [...LOUNGE_OPENERS, ...[...LOUNGE_LINES].sort(() => Math.random() - 0.5).slice(0, 5)];
  for (const [agent, text, place] of pool) {
    await sleep(2200 + Math.random() * 1200);
    if (!lounging.has(job.id)) return;
    E.lounge(agent, text, place);
  }
  await sleep(1500);
  if (!lounging.has(job.id)) return;
  E.system('الاستراحة مفتوحة لحد ما يبدأ شغل جديد.');
}

function publicJob(job) {
  return {
    id: job.id, topic: job.topic, channel: job.channel || null, status: job.status, error: job.error,
    createdAt: job.createdAt, startedAt: job.startedAt, seconds: job.seconds || null,
    agents: job.agents, output: job.output, events: job.events,
  };
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function serveFile(req, res, filePath) {
  let st;
  try { st = fs.statSync(filePath); } catch { res.writeHead(404); return res.end('مش موجود'); }
  const type = TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;
  if (range && /^bytes=/.test(range)) {
    const [s, e] = range.replace('bytes=', '').split('-');
    const start = Number(s) || 0;
    const end = e ? Math.min(Number(e), st.size - 1) : st.size - 1;
    res.writeHead(206, {
      'Content-Type': type, 'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes',
    });
    return fs.createReadStream(filePath, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = decodeURIComponent(url.pathname);

  if (p === '/api/meta') return sendJson(res, 200, { agents: AGENTS, tools: TOOLS, videoTools: loadVideoTools(), channels: CHANNELS });

  if (p === '/api/tools' && req.method === 'GET') return sendJson(res, 200, { tools: TOOLS });

  if (p === '/api/tools/reload' && req.method === 'POST') {
    TOOLS = loadTools();
    return sendJson(res, 200, { tools: TOOLS });
  }

  if (p === '/api/tools' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let t = {};
      try { t = JSON.parse(body || '{}'); } catch {}
      const name = (t.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'اسم الأداة مطلوب' });
      let custom = [];
      try { custom = JSON.parse(fs.readFileSync(TOOLS_FILE, 'utf8')); } catch {}
      if (!Array.isArray(custom)) custom = [];
      const id = (t.id || name).toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]+/g, '-').replace(/^-|-$/g, '') || 'tool-' + custom.length;
      custom.push({
        id, name, role: (t.role || 'أداة جديدة').trim(), emoji: (t.emoji || '🧩').trim(),
        connection: { type: t.link ? 'manual' : 'none', link: (t.link || '').trim() },
        addedAt: new Date().toISOString(),
      });
      fs.writeFileSync(TOOLS_FILE, JSON.stringify(custom, null, 2), 'utf8');
      TOOLS = loadTools();
      sendJson(res, 200, { tools: TOOLS });
    });
    return;
  }

  if (p === '/api/jobs') {
    const list = [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, 12)
      .map((j) => ({ id: j.id, topic: j.topic, status: j.status, createdAt: j.createdAt }));
    return sendJson(res, 200, { jobs: list });
  }

  if (p === '/api/run' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let payload = {};
      try { payload = JSON.parse(body || '{}'); } catch {}
      let topic = (payload.topic || '').trim();
      const channelId = (payload.channel || '').trim();
      const channel = channelId ? CHANNELS[channelId] : null;
      if (channel && !topic) {
        const used = usedTopics(channelId);
        topic = channel.topics.find((t) => !used.includes(t)) || '';
        if (!topic) return sendJson(res, 400, { error: 'مواضيع القناة خلصت، محتاج موضوع جديد' });
      }
      if (!topic) return sendJson(res, 400, { error: 'اكتب موضوع الأول' });
      if (channel) {
        const used = usedTopics(channelId);
        if (used.includes(topic.trim())) {
          const alt = channel.topics.find((t) => !used.includes(t));
          if (!alt) return sendJson(res, 409, { error: `«${topic}» اتعمل قبل كده على القناة، ومفيش بديل` });
          topic = alt;
        }
      }
      if (payload.check) {
        return sendJson(res, 200, { topic, channel: channelId || null, wouldRun: true });
      }
      for (const j of jobs.values()) if (j.status === 'running') lounging.delete(j.id);
      const job = createJob(topic.slice(0, 120));
      job.channel = channelId || null;
      job.register = channel ? channel.register : 'conversational';
      if (channel && channel.voice) job.voiceConfig = channel.voice;
      job.targetSeconds = channel ? channel.targetSeconds : null;
      start(job);
      sendJson(res, 200, { id: job.id, topic: job.topic, channel: job.channel });
    });
    return;
  }

  const m = p.match(/^\/api\/job\/([^/]+)(\/events|\/assemble)?$/);
  if (m) {
    const job = jobs.get(m[1]);
    if (!job) return sendJson(res, 404, { error: 'مفيش الغرفة دي' });
    if (m[2] === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': ok\n\n');
      for (const ev of job.events) res.write(`data: ${JSON.stringify(ev)}\n\n`);
      if (job.status !== 'running') res.write(`data: ${JSON.stringify({ type: 'done', status: job.status, error: job.error })}\n\n`);
      if (!streams.has(job.id)) streams.set(job.id, new Set());
      streams.get(job.id).add(res);
      const hb = setInterval(() => res.write(': ping\n\n'), 15000);
      req.on('close', () => { clearInterval(hb); streams.get(job.id).delete(res); });
      return;
    }
    if (m[2] === '/assemble' && req.method === 'POST') {
      if (job.status === 'running') return sendJson(res, 409, { error: 'الغرفة لسه شغالة' });
      job.status = 'running';
      const E = emitter(job);
      E.system('إعادة تركيب: بدور على الصوت من جديد…');
      (async () => {
        try {
          await assembleOnly(job, E);
          job.status = 'done';
          E.system('التركيب التاني خلص.');
        } catch (e) {
          job.status = 'error'; job.error = e.message;
          E.system(`التركيب وقف: ${e.message}`);
        }
        persist(job);
        broadcast(job.id, { type: 'done', status: job.status, error: job.error });
      })();
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 200, publicJob(job));
  }

  if (p.startsWith('/jobs/')) {
    const filePath = path.join(ROOT, p);
    if (!filePath.startsWith(JOBS)) { res.writeHead(403); return res.end(); }
    return serveFile(req, res, filePath);
  }

  const filePath = path.join(PUBLIC, p === '/' ? 'index.html' : p);
  if (!filePath.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) return serveFile(req, res, filePath);
  res.writeHead(404); res.end('مش موجود');
});

// استرجاع الشغل القديم بعد أي إعادة تشغيل
for (const d of fs.readdirSync(JOBS)) {
  const metaPath = path.join(JOBS, d, 'job.json');
  if (!fs.existsSync(metaPath)) continue;
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const evPath = path.join(JOBS, d, 'events.json');
    const events = fs.existsSync(evPath) ? JSON.parse(fs.readFileSync(evPath, 'utf8')) : [];
    jobs.set(meta.id, { ...meta, dir: path.join(JOBS, d), events });
  } catch {}
}

server.listen(PORT, () => {
  console.log(`غرفة الأدوات شغالة على http://localhost:${PORT}`);
});
