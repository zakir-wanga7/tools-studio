'use strict';
// تشغيل الغرفة من غير السيرفر: بيسجّل الأحداث والنتيجة عشان الصفحة تعرضهم
const fs = require('fs');
const path = require('path');
const { runJob, AGENTS } = require('./pipeline');

const topic = (process.argv[2] || '').trim();
if (!topic) { console.error('محتاج موضوع'); process.exit(2); }
const id = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-gh';
const dir = path.join(__dirname, 'jobs', id);
fs.mkdirSync(dir, { recursive: true });
const events = [];
const job = { id, topic, dir, status: 'running', createdAt: Date.now(), startedAt: Date.now(), events, agents: {}, output: {} };
for (const k of Object.keys(AGENTS)) job.agents[k] = { status: 'idle', progress: 0 };

function save() {
  fs.writeFileSync(path.join(dir, 'events.json'), JSON.stringify(events), 'utf8');
  fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(job, null, 1), 'utf8');
}
const CH = (process.env.CHANNEL || '').trim();
const NTFY = process.env.NTFY || 'https://ntfy.sh';
let pending = null, sending = false;
async function pub(ev) {
  if (!CH) return;
  pending = ev;
  if (sending) return;
  sending = true;
  while (pending) {
    const e = pending; pending = null;
    try {
      await fetch(`${NTFY}/${CH}`, { method: 'POST', body: JSON.stringify(e), headers: { 'Content-Type': 'text/plain' } });
    } catch (err) { /* الشبكة وقعت، نكمل الشغل */ }
    await new Promise((r) => setTimeout(r, 800));
  }
  sending = false;
}
async function drain() { for (let i = 0; i < 40 && (sending || pending); i++) await new Promise((r) => setTimeout(r, 250)); }

const E = {
  chat: (a, t) => { const ev = { type: 'chat', agent: a, text: t, at: Date.now() }; events.push(ev); console.log(`${a}: ${t}`); save(); pub(ev); },
  status: (a, s, p) => { job.agents[a] = { status: s, progress: p }; const ev = { type: 'status', agent: a, status: s, progress: p, at: Date.now() }; events.push(ev); save(); pub(ev); },
  system: (t) => { const ev = { type: 'system', text: t, at: Date.now() }; events.push(ev); console.log(`== ${t}`); save(); pub(ev); },
  result: (o) => { Object.assign(job.output, o); },
};

runJob(job, E)
  .then(async (r) => { job.status = 'done'; job.seconds = r.seconds; save(); pub({ type: 'done', status: 'done' }); await drain(); console.log('DONE', r.seconds); })
  .catch(async (e) => { job.status = 'error'; job.error = e.message; save(); pub({ type: 'done', status: 'error', error: e.message }); await drain(); console.error('FAIL', e.message); process.exit(1); });
