// Raah Agent Office: pixel-art view of the agent team. All art is drawn here in code (original, no external assets).
const W = 1280,
  H = 720,
  PX = 3;
const cv = document.getElementById('office');
const g = cv.getContext('2d');
g.imageSmoothingEnabled = false;

const COLORS = {
  coding: '#4aa3ff',
  testing: '#4ed36b',
  reviewing: '#f5c542',
  waiting: '#ff7ac6',
  idle: '#6d6a7c',
};
const ROOM_STYLE = {
  product: { x: 8, y: 8, w: 400, h: 348, floor: ['#c79a5b', '#b98a4c'], wall: '#5b3f8a', shirt: '#8a5bd6' },
  engineering: {
    x: 416,
    y: 8,
    w: 460,
    h: 348,
    floor: ['#8a8fa6', '#7d8299'],
    wall: '#2f4a7a',
    shirt: '#3b7be0',
  },
  qa: { x: 884, y: 8, w: 388, h: 348, floor: ['#9cc7a4', '#8dba96'], wall: '#2e6b43', shirt: '#2fa35a' },
  review: { x: 8, y: 364, w: 400, h: 348, floor: ['#b7a27a', '#a8936b'], wall: '#7a5a1f', shirt: '#d19a2a' },
  server: {
    x: 416,
    y: 364,
    w: 460,
    h: 348,
    floor: ['#4a4a5c', '#41414f'],
    wall: '#1c1c28',
    shirt: '#7a7a92',
  },
  desk: { x: 884, y: 364, w: 388, h: 348, floor: ['#d8b98a', '#cbab7c'], wall: '#8a3a3a', shirt: '#d84a4a' },
};
const SHORT = {
  orchestrator: 'Orchestr.',
  'product-manager': 'PM',
  'india-distribution-expert': 'India exp.',
  'ux-designer': 'UX',
  'docs-writer': 'Docs',
  support: 'Support',
  architect: 'Architect',
  'backend-dev': 'Backend',
  'web-dev': 'Web',
  'mobile-dev': 'Mobile',
  'optimisation-engineer': 'Optimiser',
  'integrations-dev': 'Integr.',
  devops: 'DevOps',
  'qa-lead': 'QA lead',
  'test-engineer': 'Tester',
  performance: 'Perf',
  'reviewer-a': 'Review A',
  'reviewer-b': 'Review B',
  'red-team': 'Red team',
  security: 'Security',
  'release-guardian': 'Release',
};
const SKINS = ['#f1c7a0', '#d9a173', '#b07a4f', '#8a5a36'];

let data = null; // last snapshot from the server
const sprites = {}; // role -> {x, y, tx, ty, frame}
let decisions = [];
let t0 = performance.now();

// ---------------------------------------------------------------- layout
function deskSlots(roomId, n) {
  const r = ROOM_STYLE[roomId];
  const top = r.y + (roomId === 'product' || roomId === 'engineering' ? 205 : 150);
  const cols = roomId === 'engineering' ? 4 : roomId === 'qa' ? 3 : roomId === 'review' ? 2 : 3;
  const slots = [];
  for (let i = 0; i < n; i++) {
    const c = i % cols,
      row = Math.floor(i / cols);
    let x;
    if (roomId === 'review')
      x = c === 0 ? r.x + 70 : r.x + r.w - 70; // either side of the table
    else x = r.x + (r.w / cols) * (c + 0.5);
    const y =
      roomId === 'qa'
        ? top + 40
        : roomId === 'server'
          ? r.y + 230
          : top + row * (roomId === 'product' || roomId === 'engineering' ? 100 : 110);
    slots.push({ x: Math.round(x), y: Math.round(roomId === 'review' ? r.y + 150 + row * 110 : y) });
  }
  return slots;
}
function visitSpot(roomId, k) {
  const r = ROOM_STYLE[roomId];
  return { x: r.x + r.w / 2 - 60 + (k % 4) * 40, y: r.y + r.h - 46 };
}

// ---------------------------------------------------------------- drawing helpers
const rect = (x, y, w, h, c) => {
  g.fillStyle = c;
  g.fillRect(Math.round(x), Math.round(y), w, h);
};
function text(s, x, y, size = 8, c = '#f1ecd9', align = 'left') {
  g.font = `${size}px "Press Start 2P", monospace`;
  g.fillStyle = c;
  g.textAlign = align;
  g.textBaseline = 'top';
  g.fillText(s, Math.round(x), Math.round(y));
}
const clip = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s || '');

const BODY = [
  '..HHHHHH..',
  '.HHHHHHHH.',
  '.HHSSSSHH.',
  '.HSSSSSSH.',
  '.SSESSESS.',
  '.SSSSSSSS.',
  '..SSMMSS..',
  '.BBBBBBBB.',
  'ABBBBBBBBA',
  'ABBBBBBBBA',
  'SBBBBBBBBS',
  '..LLLLLL..',
];
const LEGS = [
  ['..LL..LL..', '..KK..KK..'],
  ['...LL.LL..', '..KK...KK.'],
  ['..LL.LL...', '.KK...KK..'],
];
function drawPerson(x, y, hair, skin, shirt, frame) {
  const rows = [...BODY, ...LEGS[frame]];
  const pal = { H: hair, S: skin, E: '#1a1a1a', M: '#b5524a', B: shirt, A: shirt, L: '#2c3554', K: '#111' };
  const ox = x - 5 * PX,
    oy = y - rows.length * PX;
  rows.forEach((row, j) =>
    [...row].forEach((ch, i) => {
      if (pal[ch]) rect(ox + i * PX, oy + j * PX, PX, PX, pal[ch]);
    }),
  );
}
function drawDesk(x, y, status, t) {
  rect(x - 26, y + 2, 52, 14, '#6b4423');
  rect(x - 26, y + 2, 52, 3, '#8a5a30'); // desk top
  rect(x - 24, y + 16, 4, 10, '#4a2f18');
  rect(x + 20, y + 16, 4, 10, '#4a2f18'); // legs
  rect(x + 6, y - 14, 18, 14, '#111'); // monitor
  const on = status !== 'idle';
  const c = COLORS[status] || COLORS.idle;
  rect(x + 8, y - 12, 14, 10, on && Math.floor(t / 400) % 2 ? shade(c) : c);
  if (on)
    for (let i = 0; i < 3; i++)
      rect(x + 10, y - 10 + i * 3, 6 + ((i * 5 + Math.floor(t / 300)) % 5), 1, '#0008');
  rect(x + 13, y, 4, 2, '#333');
}
function shade(c) {
  return c + 'cc';
}
function bubble(x, y, s, waiting) {
  const msg = clip(s, 18);
  g.font = `7px "Press Start 2P", monospace`;
  const w = Math.max(30, g.measureText(msg).width + 10);
  const bx = Math.min(Math.max(x - w / 2, 10), W - w - 10),
    by = y - 18;
  rect(bx, by, w, 14, waiting ? '#ffd1ec' : '#fffdf2');
  rect(bx, by + 14, w, 2, '#000');
  rect(bx - 2, by, 2, 14, '#000');
  rect(bx + w, by, 2, 14, '#000');
  rect(bx, by - 2, w, 2, '#000');
  rect(x - 2, by + 16, 4, 4, '#fffdf2');
  text(msg, bx + 5, by + 4, 7, '#111');
}

// ---------------------------------------------------------------- rooms and furniture
function drawRoom(id, name) {
  const r = ROOM_STYLE[id];
  for (let yy = r.y + 40; yy < r.y + r.h; yy += 16)
    for (let xx = r.x; xx < r.x + r.w; xx += 16)
      rect(
        xx,
        yy,
        Math.min(16, r.x + r.w - xx),
        Math.min(16, r.y + r.h - yy),
        r.floor[((xx - r.x) / 16 + (yy - r.y) / 16) % 2 ? 1 : 0],
      );
  rect(r.x, r.y, r.w, 40, r.wall);
  rect(r.x, r.y + 36, r.w, 4, '#0006');
  rect(r.x + 10, r.y + 10, name.length * 9 + 14, 20, '#000');
  text(name, r.x + 17, r.y + 16, 8, '#fff');
}
function drawWhiteboard(r, stories) {
  const x = r.x + 190,
    y = r.y + 46,
    w = 196,
    h = 88;
  rect(x - 4, y - 4, w + 8, h + 8, '#555');
  rect(x, y, w, h, '#f4f4ee');
  text('Current stories', x + 6, y + 6, 7, '#333');
  stories.slice(0, 4).forEach((s, i) => {
    rect(x + 6, y + 22 + i * 16, 5, 5, ['#ff7ac6', '#4aa3ff', '#f5c542', '#4ed36b'][i]);
    text(clip(s, 22), x + 16, y + 21 + i * 16, 6, '#222');
  });
  if (!stories.length) text('(none yet)', x + 6, y + 26, 6, '#777');
}
function drawKanban(r, gh) {
  const x = r.x + 130,
    y = r.y + 46,
    w = 320,
    h = 90;
  rect(x - 4, y - 4, w + 8, h + 8, '#3a2a1a');
  rect(x, y, w, h, '#c8a878');
  const cols = [
    ['Backlog', gh.issues.backlog.length, '#f5c542'],
    ['In review', gh.issues.inReview.length, '#4aa3ff'],
    ['Done', gh.issues.closedRecent.length, '#4ed36b'],
  ];
  cols.forEach(([n, count, c], i) => {
    const cx = x + 6 + i * 106;
    text(`${n} ${count}`, cx, y + 6, 6, '#2a1a0a');
    for (let k = 0; k < Math.min(count, 12); k++)
      rect(cx + (k % 6) * 15, y + 22 + Math.floor(k / 6) * 15, 12, 12, c);
  });
}
function drawCiLamp(r, ci, t) {
  const x = r.x + r.w - 70,
    y = r.y + 50;
  const c =
    ci.conclusion === 'success'
      ? '#4ed36b'
      : ci.conclusion === 'failure'
        ? '#f0534f'
        : ci.status === 'in_progress' || ci.status === 'queued'
          ? '#f5c542'
          : '#6d6a7c';
  rect(x + 18, y + 60, 12, 28, '#333');
  rect(x + 6, y + 86, 36, 8, '#222');
  const pulse = ci.status === 'in_progress' ? Math.floor(t / 300) % 2 : 0;
  for (let i = 0; i < 8; i++) {
    const ww = [16, 28, 36, 40, 40, 36, 28, 16][i];
    rect(x + 24 - ww / 2, y + i * 7, ww, 7, pulse ? '#fff3' : c);
  }
  rect(x + 14, y + 8, 6, 6, '#fff8');
  text('CI', x + 15, y + 100, 8, '#fff');
  return { x, y, w: 48, h: 110 };
}
function drawTable(r, pr) {
  const x = r.x + r.w / 2 - 70,
    y = r.y + 170,
    w = 140,
    h = 70;
  rect(x, y, w, h, '#7a4b28');
  rect(x, y, w, 6, '#9a643a');
  rect(x + 6, y + h, 8, 12, '#4a2f18');
  rect(x + w - 14, y + h, 8, 12, '#4a2f18');
  rect(x + 20, y + 14, 100, 44, '#fffdf2');
  if (pr) {
    text(`PR #${pr.number}`, x + 26, y + 20, 7, '#111');
    text(clip(pr.title, 14), x + 26, y + 34, 6, '#333');
    text(clip(pr.branch, 14), x + 26, y + 46, 6, '#777');
  } else text('No open PR', x + 26, y + 30, 6, '#777');
}
function drawRacks(r, t) {
  for (let i = 0; i < 4; i++) {
    const x = r.x + 30 + i * 104,
      y = r.y + 56;
    rect(x, y, 70, 130, '#0d0d14');
    rect(x + 4, y + 4, 62, 122, '#22222e');
    for (let k = 0; k < 7; k++) {
      rect(x + 8, y + 10 + k * 16, 54, 10, '#30303e');
      const blink = (Math.floor(t / 250) + i * 3 + k * 5) % 7;
      rect(x + 12, y + 13 + k * 16, 4, 4, blink < 3 ? '#4ed36b' : '#1a3a22');
      rect(x + 20, y + 13 + k * 16, 4, 4, blink === 5 ? '#f5c542' : '#3a3214');
    }
  }
}
function drawBell(r, n, t) {
  const x = r.x + r.w - 90,
    y = r.y + 120;
  const ring = n > 0 ? Math.sin(t / 90) * 4 : 0;
  g.save();
  g.translate(x + 24, y);
  g.rotate((ring * Math.PI) / 180);
  rect(-4, -6, 8, 6, '#8a6a1a');
  for (let i = 0; i < 6; i++) {
    const ww = [12, 20, 26, 30, 34, 40][i];
    rect(-ww / 2, i * 6, ww, 6, n ? '#f5c542' : '#9a8a5a');
  }
  rect(-4, 36, 8, 6, '#8a6a1a');
  g.restore();
  if (n) {
    rect(x + 38, y - 10, 22, 18, '#f0534f');
    text(String(n), x + 44 + (n > 9 ? -4 : 0), y - 5, 8, '#fff');
    if (Math.floor(t / 500) % 2) text('DING!', x - 10, y + 50, 7, '#ff7ac6');
  }
  text('Decisions', x - 14, y + 66, 6, '#2a1a0a');
  return { x: x - 10, y: y - 12, w: 76, h: 90 };
}
function drawSaurabh(r, t) {
  const x = r.x + 110,
    y = r.y + 230;
  drawPerson(x, y, '#1a1a1a', SKINS[1], '#d84a4a', 0);
  drawDesk(x, y, 'waiting', t);
  rect(x - 60, y - 70, 120, 18, '#000');
  text('Saurabh', x - 52, y - 65, 7, '#fff');
}

// ---------------------------------------------------------------- main render
let hit = [];
function render(t) {
  g.fillStyle = '#14131c';
  g.fillRect(0, 0, W, H);
  hit = [];
  if (!data) {
    text('Connecting to the office…', 40, 40, 10);
    return;
  }
  const s = data.state,
    gh = s.github;
  for (const room of data.rooms) drawRoom(room.id, room.name);
  drawWhiteboard(
    ROOM_STYLE.product,
    gh.issues.backlog.map((i) => i.title),
  );
  drawKanban(ROOM_STYLE.engineering, gh);
  const lamp = drawCiLamp(ROOM_STYLE.qa, gh.ci, t);
  hit.push({ ...lamp, kind: 'ci' });
  drawTable(ROOM_STYLE.review, gh.prs[0]);
  drawRacks(ROOM_STYLE.server, t);
  drawSaurabh(ROOM_STYLE.desk, t);
  const bell = drawBell(ROOM_STYLE.desk, gh.decisions.length, t);
  hit.push({ ...bell, kind: 'bell' });

  // desks and agents
  const byRoom = {};
  for (const a of data.roster) (byRoom[a.room] ||= []).push(a);
  const visitors = {};
  for (const [roomId, list] of Object.entries(byRoom)) {
    const slots = deskSlots(roomId, list.length);
    list.forEach((def, i) => {
      const st = s.agents[def.role];
      const home = slots[i];
      drawDesk(home.x, home.y, st.status, t);
      text(SHORT[def.role] || def.role, home.x, home.y + 30, 6, '#1a1a1a', 'center');
      let target = home;
      if (st.visiting) {
        const k = (visitors[st.visiting] = (visitors[st.visiting] || 0) + 1) - 1;
        target = visitSpot(st.visiting, k);
      }
      const sp = (sprites[def.role] ||= { x: home.x, y: home.y, frame: 0 });
      const dx = target.x - sp.x,
        dy = target.y - sp.y,
        d = Math.hypot(dx, dy);
      const moving = d > 2;
      if (moving) {
        const v = Math.min(d, 4);
        sp.x += (dx / d) * v;
        sp.y += (dy / d) * v;
        sp.frame = 1 + (Math.floor(t / 150) % 2);
      } else sp.frame = 0;
      const skin = SKINS[(def.role.length + i) % SKINS.length];
      drawPerson(sp.x - 6, sp.y + (moving ? 0 : -2), def.hair, skin, ROOM_STYLE[def.room].shirt, sp.frame);
      if (st.status === 'waiting') text('!', sp.x - 9, sp.y - 74, 10, '#ff7ac6');
      if (st.activity && st.status !== 'idle')
        bubble(sp.x - 6, sp.y - 46 - (i % 2) * 16, st.activity, st.status === 'waiting');
      hit.push({ x: sp.x - 26, y: sp.y - 50, w: 52, h: 76, kind: 'agent', role: def.role });
    });
  }
  if (s.demo) {
    rect(W - 150, H - 34, 140, 26, '#ff7ac6');
    text('DEMO MODE', W - 140, H - 26, 8, '#000');
  }
}
function loop(t) {
  render(t - t0);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// ---------------------------------------------------------------- top bar
function setChip(id, label, cls, href) {
  const el = document.getElementById(id);
  el.textContent = label;
  el.className = 'chip' + (cls ? ' ' + cls : '');
  if (href) el.href = href;
}
function updateBar() {
  const s = data.state,
    gh = s.github;
  document.getElementById('mode').hidden = !s.demo;
  document.getElementById('demo-toggle').checked = s.demo;
  document.getElementById('live').className = 'live' + (gh.ok || s.demo ? '' : ' off');
  const ci = gh.ci;
  const ciLabel =
    ci.conclusion === 'success'
      ? 'CI ✓ green'
      : ci.conclusion === 'failure'
        ? 'CI ✗ red'
        : ci.status === 'unknown'
          ? 'CI ?'
          : `CI ${ci.status}`;
  setChip(
    'chip-ci',
    ciLabel,
    ci.conclusion === 'success' ? 'ok' : ci.conclusion === 'failure' ? 'bad' : 'run',
    ci.url,
  );
  const lastTests = Object.values(s.agents)
    .filter((a) => a.tests)
    .sort((a, b) => (a.tests.ts < b.tests.ts ? 1 : -1))[0];
  if (lastTests)
    setChip(
      'chip-tests',
      `Tests ${lastTests.tests.passed}✓ ${lastTests.tests.failed}✗`,
      lastTests.tests.failed ? 'bad' : 'ok',
    );
  else {
    const done = ci.jobs.filter((j) => j.conclusion === 'success' || j.conclusion === 'skipped').length;
    setChip(
      'chip-tests',
      `Checks ${done}/${ci.jobs.length}`,
      ci.jobs.some((j) => j.conclusion === 'failure') ? 'bad' : 'ok',
    );
  }
  setChip(
    'chip-prs',
    `PRs ${gh.prs.length} · Issues ${gh.issues.open}`,
    '',
    gh.repo ? `https://github.com/${gh.repo}/pulls` : undefined,
  );
  const sp = s.spend;
  setChip(
    'chip-spend',
    sp.today == null ? 'Usage today: -' : `Usage today ~$${sp.today.toFixed(2)} list · Max plan`,
    '',
  );
  decisions = gh.decisions;
}
setInterval(() => {
  document.getElementById('chip-clock').textContent = new Date().toLocaleTimeString('en-IN', {
    hour12: false,
  });
}, 1000);

// ---------------------------------------------------------------- side panel
const panel = document.getElementById('panel'),
  body = document.getElementById('panel-body');
document.getElementById('panel-close').onclick = () => {
  panel.hidden = true;
  openPanel = null;
};
let openPanel = null;
const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const time = (ts) => (ts ? new Date(ts).toLocaleTimeString('en-IN', { hour12: false }) : '');
const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
function renderPanel() {
  if (!openPanel || !data) return;
  if (openPanel.kind === 'agent') {
    const a = data.state.agents[openPanel.role];
    const repo = data.state.github.repo;
    body.innerHTML = `<h2>${esc(a.label)}</h2>
      <span class="badge" style="background:${COLORS[a.status]}">${a.status}</span>
      <h3>Room</h3>${esc(data.rooms.find((r) => r.id === a.room)?.name)}${a.visiting ? ` (visiting ${esc(a.visiting)})` : ''}
      <h3>Now</h3>${esc(a.activity || 'Idle')}
      <h3>Ticket / branch</h3>${a.ticket ? `<a target="_blank" rel="noopener" href="https://github.com/${esc(repo)}/issues?q=${encodeURIComponent(a.ticket)}">${esc(a.ticket)}</a>` : '-'} ${a.branch ? `· ${esc(a.branch)}` : ''}
      <h3>Tests</h3>${a.tests ? `${a.tests.passed} passed, ${a.tests.failed} failed <span class="t">(${time(a.tests.ts)})</span>` : '-'}
      <h3>Files touched</h3><ul>${a.files.map((f) => `<li>${esc(f)}</li>`).join('') || '<li>-</li>'}</ul>
      <h3>Last actions</h3><ul>${a.actions.map((x) => `<li><span class="t">${time(x.ts)}</span> ${esc(x.summary)}</li>`).join('') || '<li>No activity yet</li>'}</ul>`;
  } else if (openPanel.kind === 'bell') {
    body.innerHTML =
      `<h2>Decisions needed (${decisions.length})</h2>` +
      (decisions
        .map(
          (d) => `<div class="decision">
        <a target="_blank" rel="noopener" href="${esc(d.url)}">#${d.number} ${esc(d.title)}</a>
        <p>${md(d.question)}</p>
        <ol>${d.options.map((o) => `<li>${md(o)}</li>`).join('')}</ol>
        ${d.recommendation ? `<p class="rec">Recommendation: ${md(d.recommendation)}</p>` : ''}</div>`,
        )
        .join('') || '<p>Nothing waiting for you.</p>');
  } else if (openPanel.kind === 'ci') {
    const ci = data.state.github.ci;
    body.innerHTML = `<h2>CI on main</h2><p>${esc(ci.status)} · ${esc(ci.conclusion ?? '')}</p>
      <ul>${ci.jobs.map((j) => `<li>${esc(j.name)}: ${esc(j.conclusion ?? 'running')}</li>`).join('')}</ul>
      ${ci.url ? `<p><a target="_blank" rel="noopener" href="${esc(ci.url)}">Open run on GitHub</a></p>` : ''}
      <h3>Open PRs</h3><ul>${data.state.github.prs.map((p) => `<li><a target="_blank" rel="noopener" href="${esc(p.url)}">#${p.number}</a> ${esc(p.title)}</li>`).join('') || '<li>None</li>'}</ul>`;
  }
  panel.hidden = false;
}
cv.addEventListener('click', (e) => {
  const r = cv.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width) * W,
    y = ((e.clientY - r.top) / r.height) * H;
  const h = [...hit].reverse().find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  if (h) {
    openPanel = h;
    renderPanel();
  }
});
document.getElementById('demo-toggle').addEventListener('change', (e) =>
  fetch('/api/demo', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ on: e.target.checked }),
  }),
);

// ---------------------------------------------------------------- live connection
let backoff = 1000;
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
    backoff = 1000;
    document.getElementById('conn').hidden = true;
  };
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.type === 'snapshot') {
      data = msg;
      updateBar();
      renderPanel();
    }
  };
  ws.onclose = () => {
    document.getElementById('conn').hidden = false;
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 15000);
  };
}
connect();
