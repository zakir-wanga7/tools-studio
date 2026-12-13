'use strict';
const $ = (s) => document.querySelector(s);
let TOOLS = [];
let CHANNELS = {};
const byId = {};
let job = null;
let es = null;
let lastAt = 0;
const away = new Map();
const params = new URLSearchParams(location.search);
const freeze = params.get('freeze') ? Number(params.get('freeze')) : null;

const fmtTime = (ts) => new Date(ts).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const tool = (id) => byId[id] || { name: id, emoji: '🧩', color: '#8899aa' };

function el(tag, cls, html) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html !== undefined) n.innerHTML = html;
  return n;
}

// ================= الغرفة (إيزومترك) =================
// على الموبايل الغرفة بتضيق وتتطول عشان المكاتب تفضل مقروءة
const MOBILE = typeof window !== 'undefined' && window.matchMedia('(max-width:430px)').matches;
const ISO = MOBILE
  ? { T: 34, K: 0.26, X: 0.866, RW: 8.4, RD: 7.6, WALL: 1.2 }
  : { T: 55, K: 0.22, X: 0.866, RW: 18, RD: 6, WALL: 1.45 };
let LAYOUT = { seats: [], tea: MOBILE ? { x: 0.9, y: 6.2 } : { x: 0.85, y: 4.55 }, wc: { x: ISO.RW - 2.4, y: 0.45 } };

function P(x, y, z = 0) {
  return [(x - y) * ISO.X * ISO.T, (x + y) * ISO.K * ISO.T - z * ISO.T];
}
const pt = (x, y, z = 0) => P(x, y, z).map((n) => n.toFixed(1)).join(',');

function poly(points, fill, extra = '') {
  return `<polygon points="${points.map((p) => pt(p[0], p[1], p[2] || 0)).join(' ')}" fill="${fill}" ${extra}/>`;
}

// صندوق إيزومتريك: وش علوي + وشين ظاهرين
function box(x, y, w, d, h, top, front, side, extraTop = '') {
  const t = poly([[x, y, h], [x + w, y, h], [x + w, y + d, h], [x, y + d, h]], top, extraTop);
  const f = poly([[x, y + d, 0], [x + w, y + d, 0], [x + w, y + d, h], [x, y + d, h]], front);
  const s = poly([[x + w, y, 0], [x + w, y + d, 0], [x + w, y + d, h], [x + w, y, h]], side);
  return { svg: s + f + t, depth: x + y };
}

function deskPositions(n) {
  // الموبايل: صفوف قصيرة (٣ في الصف) عشان المكاتب تبان كبيرة
  if (MOBILE) {
    const perRow = n > 6 ? 3 : 2;
    const step = (ISO.RW - 2.9) / Math.max(perRow - 1, 1);
    const startX = 1.35;
    return Array.from({ length: n }, (_, i) => {
      const row = Math.floor(i / perRow), col = i % perRow;
      return { x: startX + col * step, y: 1.15 + row * 2.15 };
    });
  }
  // صف واحد لو الأدوات قليلة، وصفّين لو زادت عشان تفضل جوه الأرضية
  if (n <= 7) {
    const step = n > 6 ? 2.3 : 2.45;
    const startX = n > 6 ? 1.6 : 2.2;
    return Array.from({ length: n }, (_, i) => ({ x: startX + i * step, y: 2.3 }));
  }
  const perRow = Math.ceil(n / 2);
  const step = Math.min(2.45, (ISO.RW - 2.4) / Math.max(perRow - 1, 1));
  const startX = (ISO.RW - (perRow - 1) * step) / 2;
  return Array.from({ length: n }, (_, i) => {
    const row = i < perRow ? 0 : 1;
    const col = row === 0 ? i : i - perRow;
    return { x: startX + col * step, y: row === 0 ? 1.45 : 4.15 };
  });
}

function statusOf(t) {
  if (t.handoff) return { cls: 'handoff', label: 'عن طريق الرئيس' };
  if (!t.wired) return { cls: 'unwired', label: 'مسجلة بس' };
  const st = (job && job.agents && job.agents[t.id]) || { status: 'idle' };
  const labels = { idle: 'فاضي', working: 'شغال', done: 'خلص', error: 'وقع' };
  return { cls: st.status, label: labels[st.status] || st.status };
}

const lastSaid = Object.create(null);
function setBubble(id, text) {
  lastSaid[id] = text;
  const b = document.querySelector(`.bubble[data-agent="${id}"]`);
  if (!b) return;
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  b.textContent = t.length > 78 ? `${t.slice(0, 76)}…` : t;
  document.querySelectorAll('.bubble.on').forEach((o) => { if (o !== b) o.classList.remove('on'); });
  b.classList.add('on');
  clearTimeout(b._t);
  b._t = setTimeout(() => b.classList.remove('on'), 12000);
}

function renderRoom() {
  const n = Math.max(TOOLS.length, 1);
  const seats = deskPositions(n);
  LAYOUT.seats = seats;

  const items = [];
  // أرضية + حيطة ورا
  const floor = poly([[0, 0], [ISO.RW, 0], [ISO.RW, ISO.RD], [0, ISO.RD]], 'url(#floorGrad)');
  const wallBack = poly([[0, 0, 0], [ISO.RW, 0, 0], [ISO.RW, 0, ISO.WALL], [0, 0, ISO.WALL]], '#1b2333');
  const wallSide = poly([[ISO.RW, 0, 0], [ISO.RW, ISO.RD, 0], [ISO.RW, ISO.RD, ISO.WALL], [ISO.RW, 0, ISO.WALL]], '#151c29');
  const wallTop = poly([[0, 0, ISO.WALL], [ISO.RW, 0, ISO.WALL], [ISO.RW, 0, ISO.WALL - 0.12], [0, 0, ISO.WALL - 0.12]], '#26314a');

  items.push({ svg: wallBack + wallSide + wallTop + floor, depth: -100 });

  // سجادة
  items.push({ svg: poly(MOBILE
    ? [[0.8, 0.9], [ISO.RW - 0.5, 0.9], [ISO.RW - 0.2, ISO.RD - 0.5], [0.6, ISO.RD - 0.5]]
    : [[1.2, 1.6], [17.2, 1.6], [17.6, 4.6], [1.6, 4.6]], '#1a2333', 'opacity=".8"'), depth: -50 });

  // مكتبة على الحيطة الشمالية
  const shelf = box(MOBILE ? 5.5 : 0.4, 0, MOBILE ? 0.4 : 2.2, 0.55, 1.05, '#3a2f26', '#2a2119', '#221a13');
  let books = '';
  for (let i = 0; i < 9; i++) {
    const bx = (MOBILE ? 5.65 : 0.55) + (i % 5) * 0.4;
    const bz = 0.18 + Math.floor(i / 5) * 0.42;
    books += poly([[bx, 0.06, bz], [bx + 0.22, 0.06, bz], [bx + 0.22, 0.06, bz + 0.3], [bx, 0.06, bz + 0.3]], ['#8b5e3c', '#4c7a8a', '#7a4b6b', '#5b7a4c', '#8a7a3c'][i % 5], 'opacity=".9"');
  }
  items.push({ svg: shelf.svg + books, depth: 0.5 });

  // شاشة كبيرة على الحيطة (لوحة عرض)
  const bX = MOBILE ? 1.6 : 6.0, bW = MOBILE ? 3.6 : 4.4;
  let board = poly([[bX, 0.02, 0.45], [bX + bW, 0.02, 0.45], [bX + bW, 0.02, 1.3], [bX, 0.02, 1.3]], '#0d1622', 'stroke="#2b3d57" stroke-width="1.5"');
  const cols = MOBILE ? 3 : 4;
  for (let i = 0; i < cols; i++) {
    const cw = (bW - 0.35) / cols, x0 = bX + 0.2 + i * cw;
    board += poly([[x0, 0.02, 0.62], [x0 + cw - 0.12, 0.02, 0.62], [x0 + cw - 0.12, 0.02, 1.12], [x0, 0.02, 1.12]], ['#1d4f6b', '#1b5f5a', '#4a3a6b', '#5a4a1b'][i], 'opacity=".8"');
  }
  items.push({ svg: board, depth: 1 });

  // باب الحمام على الحيطة اليمين
  const wcX = ISO.RW - 0.03;
  let door = poly([[wcX, 0.9, 0], [wcX, 2.1, 0], [wcX, 2.1, 1.15], [wcX, 0.9, 1.15]], '#3a2b1d', 'stroke="#4a3722" stroke-width="1.5"');
  door += `<circle cx="${P(wcX, 1.95, 0.55)[0]}" cy="${P(wcX, 1.95, 0.55)[1]}" r="2.6" fill="#d8b46a"/>`;
  door += `<text x="${P(wcX, 1.5, 0.85)[0]}" y="${P(wcX, 1.5, 0.85)[1]}" fill="#c9b28f" font-size="10" text-anchor="middle" font-family="system-ui">WC</text>`;
  door += `<text x="${P(wcX - 0.35, 1.5, 0.2)[0]}" y="${P(wcX - 0.35, 1.5, 0.2)[1]}" fill="#8b96a9" font-size="10" text-anchor="middle" font-family="Noto Sans Arabic">الحمام</text>`;
  items.push({ svg: door, depth: ISO.RW });

  // ركنة الشاي
  const tea = box(LAYOUT.tea.x - 0.55, LAYOUT.tea.y - 0.55, 1.1, 1.1, 0.42, '#3b2c1d', '#2a1f14', '#231a10');
  let cups = '';
  [[-0.2, -0.2], [0.2, -0.15], [0, 0.22]].forEach(([dx, dy]) => {
    cups += poly([[LAYOUT.tea.x + dx, LAYOUT.tea.y + dy, 0.42], [LAYOUT.tea.x + dx + 0.18, LAYOUT.tea.y + dy, 0.42], [LAYOUT.tea.x + dx + 0.18, LAYOUT.tea.y + dy + 0.18, 0.42], [LAYOUT.tea.x + dx, LAYOUT.tea.y + dy + 0.18, 0.42]], '#e8d3ae');
  });
  const kettle = box(LAYOUT.tea.x + 0.55, LAYOUT.tea.y + 0.4, 0.28, 0.28, 0.55, '#8a8f98', '#5e636b', '#4a4f56');
  const teaLabel = `<text x="${P(LAYOUT.tea.x, LAYOUT.tea.y + 1.05, 0)[0]}" y="${P(LAYOUT.tea.x, LAYOUT.tea.y + 1.05, 0)[1]}" fill="#c9b28f" font-size="11" text-anchor="middle" font-family="Noto Sans Arabic">الاستراحة</text>`;
  items.push({ svg: tea.svg + cups + kettle.svg + teaLabel, depth: LAYOUT.tea.x + LAYOUT.tea.y });

  // زرع في الأركان
  const plants = MOBILE ? [[ISO.RW - 0.9, 0.9], [0.9, ISO.RD - 0.7]] : [[3.1, 5.55], [11.9, 5.35], [16.9, 0.8]];
  plants.forEach(([px, py]) => {
    const pot = box(px - 0.22, py - 0.22, 0.44, 0.44, 0.35, '#4a3a2a', '#33281d', '#2a2016');
    const leaf = `<ellipse cx="${P(px, py, 0.75)[0]}" cy="${P(px, py, 0.75)[1]}" rx="14" ry="11" fill="#2f6b4f" opacity=".95"/>
      <ellipse cx="${P(px - 0.18, py + 0.12, 0.95)[0]}" cy="${P(px - 0.18, py + 0.12, 0.95)[1]}" rx="9" ry="7" fill="#3d8560" opacity=".9"/>`;
    items.push({ svg: pot.svg + leaf, depth: px + py });
  });

  // مكاتب + كرسي + مونيتور
  TOOLS.forEach((t, i) => {
    const s = seats[i] || { x: 2, y: 1.5 };
    const st = statusOf(t);
    const desk = box(s.x, s.y, 1.5, 0.85, 0.42, '#39445c', '#2a3346', '#232b3b');
    const monitor = box(s.x + 0.28, s.y + 0.06, 0.9, 0.16, 0.78, '#0f1724', '#0b111c', '#0a0f18');
    const screenCol = st.cls === 'working' ? (t.color || '#a78bfa')
      : st.cls === 'done' ? '#34d399' : st.cls === 'error' ? '#f87171' : '#233049';
    const screen = poly([[s.x + 0.33, s.y + 0.055, 0.36], [s.x + 1.13, s.y + 0.055, 0.36], [s.x + 1.13, s.y + 0.055, 0.72], [s.x + 0.33, s.y + 0.055, 0.72]],
      screenCol, `opacity="${st.cls === 'working' ? '.95' : '.8'}" class="screen ${st.cls}"`);
    const chair = `<ellipse cx="${P(s.x + 0.75, s.y + 1.15)[0]}" cy="${P(s.x + 0.75, s.y + 1.15)[1]}" rx="15" ry="8" fill="#1b2231" stroke="#2b3648"/>`;
    items.push({ svg: chair + desk.svg + monitor.svg + screen, depth: s.x + s.y + 1.4 });
  });

  // ترتيب الرسم من الخلف للأمام
  items.sort((a, b) => a.depth - b.depth);
  const svgBody = items.map((i) => i.svg).join('');

  // حدود الرسم
  const corners = [P(0, 0, 0), P(ISO.RW, 0, 0), P(ISO.RW, ISO.RD, 0), P(0, ISO.RD, 0), P(0, 0, ISO.WALL), P(ISO.RW, 0, ISO.WALL), P(ISO.RW, ISO.RD, ISO.WALL)];
  const minX = Math.min(...corners.map((c) => c[0])) - 30;
  const maxX = Math.max(...corners.map((c) => c[0])) + 30;
  const minY = Math.min(...corners.map((c) => c[1])) - 24;
  const maxY = Math.max(...corners.map((c) => c[1])) + 34;
  const w = maxX - minX, h = maxY - minY;

  const svg = $('#roomsvg');
  svg.setAttribute('viewBox', `${minX} ${minY} ${w} ${h}`);
  svg.setAttribute('width', w);
  svg.setAttribute('height', h);
  svg.innerHTML = `<defs>
      <linearGradient id="floorGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#141c2b"/><stop offset="1" stop-color="#0e141f"/>
      </linearGradient>
    </defs>${svgBody}`;

  const scene = $('#scene');
  scene.style.width = `${w}px`;
  scene.style.height = `${h}px`;
  scene.dataset.minX = minX;
  scene.dataset.minY = minY;

  // الأشخاص + اللوحات
  const actors = $('#actors'), plates = $('#plates');
  actors.innerHTML = '';
  plates.innerHTML = '';
  TOOLS.forEach((t, i) => {
    const s = seats[i] || { x: 2, y: 1.5 };
    const st = statusOf(t);
    const seat = P(s.x + 0.75, s.y + 0.95, 0.28);
    const a = el('div', `actor ${st.cls}`);
    a.dataset.agent = t.id;
    a.style.setProperty('--c', t.color || '#8899aa');
    a.style.transform = `translate(${seat[0] - minX}px, ${seat[1] - minY}px)`;
    a.textContent = (t.name || '?').trim().slice(0, 1);
    actors.appendChild(a);

    const platePos = P(s.x + 0.75, s.y + 1.55, -0.05);
    const p = el('div', `plate ${st.cls}`);
    p.style.transform = `translate(${platePos[0] - minX}px, ${platePos[1] - minY}px)`;
    p.innerHTML = `<span class="pdot" style="background:${t.color || '#8899aa'}"></span><b>${t.name}</b><i>${st.label}</i>`;
    p.dataset.tool = t.id;
    p.style.cursor = 'pointer';
    p.title = 'اضغط تشوف رأي الأداة فيها';
    p.addEventListener('click', () => openTool(t.id));
    plates.appendChild(p);

    // فقاعة كلام فوق المكتب: آخر حاجة الأداة قالتها بتطلع من مكانها
    const bPos = P(s.x + 0.75, s.y + 0.15, 1.5);
    const b = el('div', 'bubble');
    b.dataset.agent = t.id;
    b.style.transform = `translate(${bPos[0] - minX}px, ${bPos[1] - minY}px)`;
    b.style.setProperty('--c', t.color || '#8899aa');
    actors.appendChild(b);
    const said = lastSaid[t.id];
    if (said) setBubble(t.id, said);
  });
  applyAway();
  fitRoom();
}

// تفاصيل الأداة: بتتفتح لما تدوس على كارت الأداة في الأوضة
function openTool(id) {
  const t = tool(id);
  if (!t) return;
  let m = document.getElementById('toolmodal');
  if (!m) { m = el('div', 'modal'); m.id = 'toolmodal'; m.hidden = true; document.body.appendChild(m); }
  m.innerHTML = `<div class="mcard">
    <div class="mh2"><b style="color:${t.color || '#e6edf8'}">${t.emoji || '🧩'} ${t.name}</b><button class="btn2" type="button" data-x="1">قفل</button></div>
    ${t.role ? `<p><span>شغلها:</span> ${t.role}</p>` : ''}
    ${t.does ? `<p><span>بتعمل إيه:</span> ${t.does}</p>` : ''}
    ${t.free ? `<p><span>المجاني:</span> ${t.free}</p>` : ''}
    ${t.ageCard ? `<p><span>السن/البطاقة:</span> ${t.ageCard}</p>` : ''}
    ${t.verdict ? `<p class="vd"><span>رأيي فيها:</span> ${t.verdict}</p>` : ''}
    ${t.handoff ? `<p class="hd"><span>التنفيذ:</span> ${t.handoff}</p>` : ''}
    ${t.official ? `<p><a href="${t.official}" target="_blank" rel="noopener">الموقع الرسمي</a></p>` : ''}
  </div>`;
  m.hidden = false;
  m.querySelector('[data-x]').onclick = () => { m.hidden = true; };
  m.onclick = (e) => { if (e.target === m) m.hidden = true; };
}

function applyAway() {
  const scene = $('#scene');
  const minX = Number(scene.dataset.minX || 0), minY = Number(scene.dataset.minY || 0);
  document.querySelectorAll('.actor').forEach((a) => {
    const id = a.dataset.agent;
    const idx = TOOLS.findIndex((t) => t.id === id);
    const s = LAYOUT.seats[idx] || { x: 2, y: 1.5 };
    const seat = P(s.x + 0.75, s.y + 0.95, 0.28);
    const place = away.get(id);
    let target = seat;
    if (place === 'tea') target = P(LAYOUT.tea.x - 0.75, LAYOUT.tea.y + 0.55, 0.2);
    if (place === 'wc') target = P(LAYOUT.wc.x - 0.9, LAYOUT.wc.y + 0.75, 0.2);
    a.style.transform = `translate(${target[0] - minX}px, ${target[1] - minY}px)`;
    a.classList.toggle('away', !!place);
  });
}

function goBreak(agent, place) {
  away.set(agent, place);
  applyAway();
  setTimeout(() => { away.delete(agent); applyAway(); }, 16000);
}

function renderState() {
  const box = $('#state'), txt = $('#statetext');
  box.className = 'state';
  if (!job) { txt.textContent = 'جاهزة'; return; }
  if (job.status === 'running') { box.classList.add('running'); txt.textContent = 'بتشتغل'; }
  else if (job.status === 'done') { box.classList.add('done'); txt.textContent = job.seconds ? `خلصت في ${Math.round(job.seconds)} ثانية` : 'خلصت'; }
  else { box.classList.add('error'); txt.textContent = 'وقفت'; }
}

// ================= الشات =================
const chatEvents = () => (job ? job.events.filter((e) => ['chat', 'system', 'lounge'].includes(e.type)) : []);

function addMsg(ev) {
  const box = $('#msgs');
  if (box.querySelector('.empty')) box.innerHTML = '';
  if (ev.type === 'system') {
    const m = el('div', 'msg sys');
    m.appendChild(el('div', 'tx', ev.text));
    box.appendChild(m);
    return;
  }
  const a = tool(ev.agent);
  const lounge = ev.type === 'lounge';
  const m = el('div', `msg${lounge ? ' lounge' : ''}`);
  m.innerHTML = `
    <div class="av" style="border-color:${a.color}44;color:${a.color}">${(a.name || '?').trim().slice(0, 1)}</div>
    <div class="bd">
      <div class="mh"><b style="color:${a.color}">${a.name}</b><span>${fmtTime(ev.at)}</span></div>
      <div class="tx"></div>
    </div>`;
  m.querySelector('.tx').textContent = ev.text;
  box.appendChild(m);
}

function renderChat() {
  const box = $('#msgs');
  const evs = chatEvents();
  box.innerHTML = '';
  if (!evs.length) box.appendChild(el('div', 'empty', 'الغرفة فاضية.<br>اكتب موضوع فوق واضغط «ابدأ».'));
  evs.forEach(addMsg);
  box.scrollTop = box.scrollHeight;
  $('#chatcount').textContent = evs.length ? `${evs.length} رسالة` : '';
}

// ================= المخرج =================
function renderOut() {
  const box = $('#outbody');
  const o = (job && job.output) || {};
  box.innerHTML = '';
  if (o.video) {
    const wrap = el('div', 'vidwrap');
    // مفيش تحميل تلقائي: الفيديو مش بيتحمّل غير لما هو يضغط
    const src = /^https?:/.test(o.video) ? o.video : `/${o.video}`;
    wrap.innerHTML = `<button class="btn2" type="button" data-play="1">شوف الفيديو${o.seconds ? ` (${Math.round(o.seconds)} ثانية)` : ''}</button>`;
    wrap.querySelector('[data-play]').addEventListener('click', () => {
      const v = document.createElement('video');
      v.controls = true;
      v.playsInline = true;
      v.preload = 'metadata';
      v.src = src;
      wrap.innerHTML = '';
      wrap.appendChild(v);
      v.play().catch(() => {});
    });
    box.appendChild(wrap);
    const kv = el('div', 'kv');
    kv.innerHTML = `
      <div class="row"><span>الطول</span><span>${o.seconds} ثانية</span></div>
      <div class="row"><span>المقاس</span><span>${o.size} · ${o.megabytes} ميجا</span></div>
      <div class="row"><span>المشاهد</span><span>${o.scenes || '—'} · ${o.words || '—'} كلمة</span></div>
      <div class="row"><span>الصوت</span><span>${o.voiceMode === 'silent' ? 'صامت مؤقت' : 'تعليق صوتي'}</span></div>
      <div class="row"><span>نقد وتعديل</span><span>${o.revisions ? `${o.revisions} تعديل` : 'مفيش'}${o.cuts ? ` · ${o.cuts} كت زيادة` : ''}</span></div>
      <div class="row"><span>صور حقيقية</span><span>${o.images || 0}</span></div>`;
    box.appendChild(kv);
    if (o.voiceMode === 'silent') {
      box.appendChild(el('div', 'tag warn', 'الصوت صامت لحد ما تحط narration.mp3 في مجلد voice/ وتضغط «ركّب تاني»'));
      const b = el('button', 'btn2', 'ركّب تاني بعد الصوت');
      b.onclick = async () => {
        b.disabled = true; b.textContent = 'بيركّب…';
        await fetch(`/api/job/${job.id}/assemble`, { method: 'POST' });
        attach(job.id);
      };
      box.appendChild(b);
    }
    const files = el('div', 'files');
    files.innerHTML = `
      <a href="/${o.video}" target="_blank">الفيديو</a>
      <a href="/jobs/${job.id}/script/narration.txt" target="_blank">نص التعليق</a>
      <a href="/jobs/${job.id}/script/script.md" target="_blank">السكربت</a>
      <a href="/jobs/${job.id}/script/revisions.json" target="_blank">التعديلات</a>
      <a href="/jobs/${job.id}/research/images.json" target="_blank">الصور والنسب</a>`;
    box.appendChild(files);
    if (o.sources && o.sources.length) {
      const s = el('div', 'srcs');
      s.innerHTML = '<b>المصادر:</b><br>' + o.sources.map((x) => `<a href="${x.url}" target="_blank">${x.title}</a>`).join('<br>');
      box.appendChild(s);
    }
  } else if (job && job.status === 'running') {
    box.appendChild(el('div', 'placeholder', 'الأدوات بتشتغل… الفيديو هيظهر هنا أول ما يخلص.'));
  } else if (job && job.status === 'error') {
    box.appendChild(el('div', 'placeholder', `الغرفة وقفت: ${job.error || ''}`));
  } else {
    box.appendChild(el('div', 'placeholder', 'لسه مفيش فيديو.<br>اكتب موضوع فوق واضغط «ابدأ» وهتشوف الأدوات بتشتغل وتتناقش.'));
  }
  $('#outstate').textContent = job ? `${job.topic}${job.channel ? ' · ' + ((CHANNELS[job.channel] || {}).name || job.channel) : ''}` : '';
}

function hydrateSaid() {
  for (const k of Object.keys(lastSaid)) delete lastSaid[k];
  if (!job) return;
  for (const e of job.events) if (e.type === 'chat' && e.agent) lastSaid[e.agent] = e.text;
}

function hydrateAway() {
  away.clear();
  if (!job) return;
  const now = Date.now();
  for (const e of job.events) if (e.type === 'lounge' && e.place && now - e.at < 16000) away.set(e.agent, e.place);
}

function renderAll() {
  hydrateSaid();
  hydrateAway();
  renderRoom();
  renderState();
  renderChat();
  renderOut();
}

function applyEvent(ev) {
  if (ev.at && ev.at <= lastAt) return; // الأحداث اللي اتقرأت قبل كده مع إعادة البث
  if (ev.at) lastAt = ev.at;
  if (ev.type === 'status') {
    job.agents[ev.agent] = { status: ev.status, progress: ev.progress };
    renderRoom();
    renderState();
  } else if (ev.type === 'chat' || ev.type === 'system') {
    job.events.push(ev);
    if (ev.type === 'chat' && ev.agent) setBubble(ev.agent, ev.text);
    const box = $('#msgs');
    if (box.querySelector('.empty')) box.innerHTML = '';
    addMsg(ev);
    box.scrollTop = box.scrollHeight;
    $('#chatcount').textContent = `${chatEvents().length} رسالة`;
  } else if (ev.type === 'lounge') {
    job.events.push(ev);
    const box = $('#msgs');
    addMsg(ev);
    box.scrollTop = box.scrollHeight;
    goBreak(ev.agent, ev.place || 'tea');
  } else if (ev.type === 'result') {
    job.output = ev.output;
    renderOut();
  } else if (ev.type === 'done') {
    job.status = ev.status;
    job.error = ev.error;
    renderState();
    renderOut();
    $('#go').disabled = false;
  }
}

function attach(id) {
  if (params.get('nofeed')) return;
  if (es) { es.close(); es = null; }
  es = new EventSource(`/api/job/${id}/events`);
  es.onmessage = (m) => { try { applyEvent(JSON.parse(m.data)); } catch {} };
  es.onerror = () => { if (job && job.status !== 'running') { es.close(); es = null; } };
}

async function loadJob(id) {
  const res = await fetch(`/api/job/${id}`);
  if (!res.ok) return false;
  job = await res.json();
  if (freeze !== null) {
    const t0 = job.startedAt;
    job.events = job.events.filter((e) => e.at - t0 <= freeze);
    for (const e of job.events) if (e.type === 'status') job.agents[e.agent] = { status: e.status, progress: e.progress };
    renderAll();
    return true;
  }
  lastAt = job.events.length ? job.events[job.events.length - 1].at : 0;
  renderAll();
  attach(id); // بنفضل سامعين: الاستراحة بتيجي بعد ما الشغل يخلص
  return true;
}

// ================= أدوات =================
$('#addbtn').addEventListener('click', () => {
  const f = $('#toolform');
  f.hidden = !f.hidden;
  if (!f.hidden) $('#tname').focus();
});
$('#tcancel').addEventListener('click', () => { $('#toolform').hidden = true; });
$('#toolform').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#tname').value.trim();
  if (!name) return;
  const res = await fetch('/api/tools', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, role: $('#trole').value.trim(), link: $('#tlink').value.trim() }),
  });
  const data = await res.json();
  if (data.tools) {
    TOOLS = data.tools;
    TOOLS.forEach((t) => { byId[t.id] = t; });
    $('#tname').value = ''; $('#trole').value = ''; $('#tlink').value = '';
    $('#toolform').hidden = true;
    renderRoom();
    renderChat();
  }
});

$('#composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const topic = $('#topic').value.trim();
  if (!topic) return;
  $('#go').disabled = true;
  const channel = $('#channel').value;
  const res = await fetch('/api/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic, channel }),
  });
  const data = await res.json();
  if (!data.id) { $('#go').disabled = false; return; }
  history.replaceState(null, '', `/?job=${data.id}`);
  away.clear();
  job = { id: data.id, topic, status: 'running', agents: {}, events: [], output: {} };
  for (const t of TOOLS) if (t.wired) job.agents[t.id] = { status: 'idle', progress: 0 };
  renderAll();
  attach(data.id);
});

// كروت أدوات الفيديو: نص بس، من غير صور، وبتفتح التفاصيل بالضغط
function renderVideoTools(list) {
  const box = $('#vcards');
  if (!box || !list || !list.length) return;
  list.forEach((t) => byId[t.id] = t);
  box.innerHTML = '';
  const head = el('div', 'panel-h');
  head.innerHTML = `<h2>أدوات فيديو</h2><span class="muted">${list.length} أداة — اضغط على أي واحدة</span>`;
  box.appendChild(head);
  const wrap = el('div', 'vtools');
  list.forEach((t) => {
    const b = el('button', 'vtool');
    b.type = 'button';
    b.innerHTML = `<b style="color:${t.color || '#e6edf8'}">${t.emoji || '🎬'} ${t.name}</b><i>${t.role || ''}</i>`;
    b.addEventListener('click', () => openTool(t.id));
    wrap.appendChild(b);
  });
  box.appendChild(wrap);
  box.hidden = false;
}

(async function init() {
  const meta = await (await fetch('/api/meta')).json();
  TOOLS = meta.tools || [];
  renderVideoTools(meta.videoTools || []);
  CHANNELS = meta.channels || {};
  const sel = $('#channel');
  sel.innerHTML = '<option value="">بدون قناة</option>' +
    Object.entries(CHANNELS).map(([id, c]) => `<option value="${id}">${c.name}</option>`).join('');
  TOOLS.forEach((t) => { byId[t.id] = t; });
  renderRoom();
  const want = params.get('job');
  if (want && (await loadJob(want))) return;
  const { jobs } = await (await fetch('/api/jobs')).json();
  if (jobs && jobs.length && (await loadJob(jobs[0].id))) return;
  renderAll();
})();

// على الموبايل: نصغّر الأوضة كلها عشان تبان كاملة بدل ما تتقص
function fitRoom() {
  const scene = document.querySelector('#scene');
  const room = document.querySelector('#room');
  if (!scene || !room) return;
  const w = parseFloat(scene.style.width) || 0;
  const h = parseFloat(scene.style.height) || 0;
  if (!w) return;
  const avail = Math.max(240, room.clientWidth - 16);
  const availH = Math.max(200, room.clientHeight - 12);
  const s = Math.min(1, avail / w, availH / h);
  scene.style.transform = `translateX(-50%) scale(${s})`;
  scene.style.transformOrigin = 'top center';
  // الكلام واللوحات بحجم ثابت: بنعكس التصغير عشان يفضل يتقرأ على الموبايل
  const inv = s > 0 ? Math.min(1 / s, 1.5) : 1;
  scene.querySelectorAll('.bubble').forEach((n) => {
    if (!n._base) n._base = n.style.transform;
    n.style.transform = `${n._base} scale(${inv})`;
  });
  room.style.height = `${Math.max(220, Math.min(446, h * s + 18))}px`;
}
window.addEventListener('resize', () => fitRoom());
