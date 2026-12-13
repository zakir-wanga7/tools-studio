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
const job = { id, topic, status: 'running', createdAt: Date.now(), startedAt: Date.now(), events, agents: {}, output: {} };
for (const k of Object.keys(AGENTS)) job.agents[k] = { status: 'idle', progress: 0 };

function save() {
  fs.writeFileSync(path.join(dir, 'events.json'), JSON.stringify(events), 'utf8');
  fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(job, null, 1), 'utf8');
}
const E = {
  chat: (a, t) => { events.push({ type: 'chat', agent: a, text: t, at: Date.now() }); console.log(`${a}: ${t}`); save(); },
  status: (a, s, p) => { job.agents[a] = { status: s, progress: p }; events.push({ type: 'status', agent: a, status: s, progress: p, at: Date.now() }); save(); },
  system: (t) => { events.push({ type: 'system', text: t, at: Date.now() }); console.log(`== ${t}`); save(); },
  result: (o) => { Object.assign(job.output, o); },
};

runJob(job, E)
  .then((r) => { job.status = 'done'; job.seconds = r.seconds; save(); console.log('DONE', r.seconds); })
  .catch((e) => { job.status = 'error'; job.error = e.message; save(); console.error('FAIL', e.message); process.exit(1); });
