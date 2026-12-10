// Raah HQ command centre: renders the office server's snapshot (via WebSocket) into one screen.
const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const STAGES = [
  { id: 'next', name: 'Up next', c: 'var(--idle)' },
  { id: 'tests', name: 'Writing tests', c: 'var(--testing)' },
  { id: 'building', name: 'Building', c: 'var(--working)' },
  { id: 'review', name: 'In review', c: 'var(--reviewing)' },
  { id: 'checks', name: 'Checks', c: 'var(--testing)' },
  { id: 'merged', name: 'Merged today', c: 'var(--done)' },
];
const STATUS = {
  working: { label: 'Working', cls: 's-working' },
  testing: { label: 'Testing', cls: 's-testing' },
  reviewing: { label: 'Reviewing', cls: 's-reviewing' },
  waiting: { label: 'Waiting on you', cls: 's-waiting' },
  idle: { label: 'Idle', cls: 's-idle' },
};
const ORDER = { waiting: 0, working: 1, testing: 2, reviewing: 3, idle: 9 };

let snap = null;
let roster = new Map();
let openIdle = new Set();
let drawer = null; // { kind: 'agent'|'ticket'|'needs', id }
const seenFeed = new Set();

// ---------------------------------------------------------------- time helpers (IST)
const IST = 'Asia/Kolkata';
const dayIST = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: IST });
function ago(ts) {
  if (!ts) return '';
  const s = Math.max(0, (Date.now() - Date.parse(ts)) / 1000);
  if (s < 45) return 'now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60 ? `${m % 60}m` : ''}`.trim();
  return `${Math.floor(h / 24)}d`;
}
const clockTime = (ts) =>
  new Date(ts).toLocaleTimeString('en-IN', {
    timeZone: IST,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

// ---------------------------------------------------------------- plain-English agent line
function titleOf(id) {
  if (!id) return '';
  const t = snap?.state.titles?.[id];
  return t ? `${id} ${t}` : id;
}
function phaseLine(a) {
  const ph = a.phase;
  if (!ph) return '';
  const t = titleOf(a.ticket);
  if (ph === 'tests') return `Writing tests for ${t}`;
  if (ph === 'implement') return `Building ${t}`;
  if (ph.startsWith('review')) return a.pr ? `Reviewing PR #${a.pr} · ${t}` : `Reviewing ${t}`;
  if (ph.startsWith('fix-review')) return `Addressing review comments · ${t}`;
  if (ph === 'merge-main') return `Updating ${t} with the latest main`;
  if (ph.startsWith('fix-ci')) return `Fixing failing checks · ${t}`;
  return `Working on ${t}`;
}
function agentLine(a) {
  if (a.status === 'waiting')
    return a.ticket ? `Needs your decision · ${titleOf(a.ticket)}` : 'Waiting for your input';
  if (a.status === 'idle') return a.lastTs ? `Last active ${ago(a.lastTs)} ago` : 'Not started yet';
  return phaseLine(a) || a.detail || 'Working';
}
function avatar(role, cls = '') {
  const r = roster.get(role) || { initials: '?', dept: 'build', label: role };
  return `<span class="av ${cls}" data-dept="${r.dept}" title="${esc(r.label)}" aria-hidden="true">${esc(r.initials)}</span>`;
}

// ---------------------------------------------------------------- KPIs
function renderKpis() {
  const s = snap.state,
    gh = s.github;
  const n = gh.decisions.length;
  $('needs-value').textContent = n;
  $('needs-sub').textContent = n
    ? n === 1
      ? '1 decision is waiting for you'
      : `${n} decisions are waiting for you`
    : 'Nothing is waiting for you';
  $('kpi-needs').className = 'kpi' + (n ? ' tone-bad' : ' tone-good');

  const ci = gh.ci;
  const run = ci.status === 'in_progress' || ci.status === 'queued';
  const build = run
    ? 'Running'
    : ci.conclusion === 'success'
      ? 'Healthy'
      : ci.conclusion === 'failure'
        ? 'Failing'
        : gh.ok
          ? 'Unknown'
          : 'No data';
  $('build-value').textContent = build;
  $('build-sub').textContent = ci.at
    ? `CI on main · ${run ? 'started' : 'finished'} ${ago(ci.at)} ago`
    : gh.error
      ? `GitHub: ${gh.error}`
      : 'CI on main';
  $('kpi-build').className =
    'kpi ' +
    (run
      ? 'tone-run'
      : ci.conclusion === 'success'
        ? 'tone-good'
        : ci.conclusion === 'failure'
          ? 'tone-bad'
          : '');
  if (ci.url) $('kpi-build').href = ci.url;

  const total = gh.tickets.length;
  const merged = gh.tickets.filter((t) => t.state === 'closed').length;
  $('progress-value').textContent = merged;
  $('progress-of').textContent = `/ ${total}`;
  $('progress-bar').style.width = total ? `${(merged / total) * 100}%` : '0';
  $('progress-sub').textContent = total
    ? `${Math.round((merged / total) * 100)}% of planned tickets merged`
    : 'tickets merged';

  const today = dayIST(Date.now());
  const mergedToday = new Set(
    gh.tickets.filter((t) => t.closedAt && dayIST(t.closedAt) === today).map((t) => t.id),
  );
  for (const t of Object.values(s.tickets))
    if (t.stage === 'merged' && dayIST(t.since) === today) mergedToday.add(t.id);
  $('today-merged').textContent = mergedToday.size;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const usage = s.spend.today >= 1 ? ` · ~$${Math.round(s.spend.today)} usage` : '';
  $('today-sub').textContent =
    `${plural(s.today.testRuns, 'test run')} · ${plural(s.today.agentRuns, 'agent run')}${usage}`;
  return mergedToday;
}

// ---------------------------------------------------------------- flow board (keyed cards, FLIP moves)
const cardEls = new Map();
function boardTickets(mergedToday) {
  const s = snap.state,
    gh = s.github;
  const byId = new Map(gh.tickets.map((t) => [t.id, t]));
  const cols = Object.fromEntries(STAGES.map((st) => [st.id, []]));
  const placed = new Set();
  for (const t of Object.values(s.tickets)) {
    const issue = byId.get(t.id);
    const closed = issue?.state === 'closed';
    if (t.stage === 'merged' || closed) continue;
    const stage = t.stage === 'blocked' ? 'next' : t.stage;
    cols[stage]?.push({ id: t.id, t, issue, blocked: t.stage === 'blocked' });
    placed.add(t.id);
  }
  for (const id of mergedToday) {
    const t = s.tickets[id];
    const issue = byId.get(id);
    cols.merged.push({ id, t, issue, at: issue?.closedAt || t?.since });
    placed.add(id);
  }
  cols.merged.sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  const blocked = cols.next.filter((x) => x.blocked);
  const waiting = gh.tickets.filter((i) => i.state === 'open' && !placed.has(i.id));
  cols.next = [
    ...blocked,
    ...waiting.slice(0, Math.max(0, 4 - blocked.length)).map((issue) => ({ id: issue.id, issue })),
  ];
  cols.nextMore = waiting.length - (cols.next.length - blocked.length);
  for (const k of ['tests', 'building', 'review', 'checks'])
    cols[k].sort((a, b) => (a.t.since || '').localeCompare(b.t.since || ''));
  return cols;
}
function cardHtml(x, stage) {
  const title = x.issue?.name || snap.state.titles[x.id] || x.id;
  const owners = x.t?.owners?.length ? x.t.owners : [];
  let note = x.t?.note || '';
  let age = x.t?.since ? ago(x.t.since) : '';
  let tag = '';
  if (stage.id === 'next') {
    note = x.blocked ? note || 'Blocked' : '';
    age = x.issue ? x.issue.week.replace('week-', 'Week ') : '';
  }
  if (x.blocked) tag = '<span class="tag s-waiting">Blocked</span>';
  else if (stage.id === 'merged') {
    age = x.at ? clockTime(x.at) : '';
  } else if (x.t?.pr) tag = `<span class="tag" style="--c:${stage.c}">PR #${x.t.pr}</span>`;
  return `<div class="card-top"><span class="tid">${esc(x.id)}</span>${age ? `<span class="age" title="Time in this stage">${esc(age)}</span>` : ''}</div>
    <div class="card-title">${esc(title)}</div>
    ${note ? `<div class="card-note" title="${esc(note)}">${esc(note)}</div>` : ''}
    ${owners.length || tag ? `<div class="card-foot"><span class="avs">${owners.map((r) => avatar(r)).join('')}</span>${tag}</div>` : ''}`;
}
function renderBoard(mergedToday) {
  const host = $('columns');
  if (!host.childElementCount) {
    host.innerHTML = STAGES.map(
      (st) => `<div class="col" data-stage="${st.id}" style="--c:${st.c}">
      <div class="col-head"><span class="dot"></span>${st.name}<span class="count" data-count></span></div>
      <div class="col-body" data-body></div></div>`,
    ).join('');
  }
  const first = new Map();
  for (const [id, el] of cardEls) if (el.isConnected) first.set(id, el.getBoundingClientRect());
  const cols = boardTickets(mergedToday);
  const live = new Set();
  let active = 0;
  for (const st of STAGES) {
    const col = host.querySelector(`[data-stage="${st.id}"]`);
    const body = col.querySelector('[data-body]');
    const items = cols[st.id];
    if (['tests', 'building', 'review', 'checks'].includes(st.id)) active += items.length;
    col.querySelector('[data-count]').textContent =
      st.id === 'next' ? items.length + Math.max(0, cols.nextMore || 0) : items.length;
    const frag = [];
    for (const x of items) {
      live.add(x.id);
      let el = cardEls.get(x.id);
      if (!el) {
        el = document.createElement('button');
        el.type = 'button';
        el.className = 'card';
        el.addEventListener('click', () => openDrawer({ kind: 'ticket', id: x.id }));
        cardEls.set(x.id, el);
      }
      el.style.setProperty('--c', x.blocked ? 'var(--waiting)' : st.c);
      el.classList.toggle('compact', st.id === 'next' && !x.blocked);
      el.innerHTML = cardHtml(x, st);
      el.setAttribute('aria-label', `${x.id} ${x.issue?.name || ''}, ${st.name}`);
      frag.push(el);
    }
    if (st.id === 'next' && cols.nextMore > 0)
      frag.push(
        Object.assign(document.createElement('div'), {
          className: 'more',
          textContent: `+${cols.nextMore} more in the plan`,
        }),
      );
    body.replaceChildren(
      ...(frag.length
        ? frag
        : [
            Object.assign(document.createElement('div'), {
              className: 'empty',
              textContent: st.id === 'merged' ? 'Nothing merged yet today' : 'Nothing here right now',
            }),
          ]),
    );
  }
  for (const [id, el] of cardEls)
    if (!live.has(id)) {
      el.remove();
      cardEls.delete(id);
    }
  $('board-sub').textContent = active
    ? `${active} ticket${active === 1 ? '' : 's'} in progress`
    : 'No tickets in progress';
  if (reduceMotion) return;
  for (const [id, el] of cardEls) {
    const a = first.get(id),
      b = el.getBoundingClientRect();
    if (!a) {
      el.animate(
        [
          { opacity: 0, transform: 'translateY(6px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 220, easing: 'cubic-bezier(.2,.7,.2,1)' },
      );
      continue;
    }
    const dx = a.left - b.left,
      dy = a.top - b.top;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1)
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
        duration: 220,
        easing: 'cubic-bezier(.2,.7,.2,1)',
      });
  }
}

// ---------------------------------------------------------------- team
function renderTeam() {
  const s = snap.state;
  const agents = Object.values(s.agents);
  const activeCount = agents.filter((a) => a.status !== 'idle').length;
  $('team-sub').textContent = `${activeCount} active · ${agents.length - activeCount} idle`;
  const html = snap.depts
    .map((d) => {
      const list = agents
        .filter((a) => a.dept === d.id)
        .sort((a, b) => ORDER[a.status] - ORDER[b.status] || (b.lastTs || '').localeCompare(a.lastTs || ''));
      const active = list.filter((a) => a.status !== 'idle');
      const idle = list.filter((a) => a.status === 'idle');
      const showIdle = openIdle.has(d.id) || (!active.length && idle.length <= 2);
      const row = (a) => `<button class="member" type="button" data-role="${a.role}">
        ${avatar(a.role)}
        <span style="min-width:0"><div class="member-name">${esc(a.label)}</div><div class="member-line" title="${esc(agentLine(a))}">${esc(agentLine(a))}</div></span>
        <span class="pill ${STATUS[a.status].cls}">${STATUS[a.status].label}</span></button>`;
      const idleRow =
        idle.length && !showIdle
          ? `<button class="idle-row" type="button" data-expand="${d.id}"><span class="avs">${idle
              .slice(0, 5)
              .map((a) => avatar(a.role))
              .join('')}</span><span>+${idle.length} idle</span></button>`
          : '';
      return `<div class="dept"><div class="dept-name">${esc(d.name)}</div>${active.map(row).join('')}${showIdle ? idle.map(row).join('') : ''}${idleRow}</div>`;
    })
    .join('');
  $('team').innerHTML = html;
}
$('team').addEventListener('click', (e) => {
  const exp = e.target.closest('[data-expand]');
  if (exp) {
    openIdle.add(exp.dataset.expand);
    renderTeam();
    return;
  }
  const m = e.target.closest('[data-role]');
  if (m) openDrawer({ kind: 'agent', id: m.dataset.role });
});

// ---------------------------------------------------------------- needs-you card
function renderNeeds() {
  const d = snap.state.github.decisions[0];
  if (!d) {
    $('needs-card').innerHTML = '';
    return;
  }
  const more = snap.state.github.decisions.length - 1;
  $('needs-card').innerHTML = `<div class="needs" role="region" aria-label="Needs your decision">
    <span class="needs-label">Needs your decision${more > 0 ? ` · +${more} more` : ''}</span>
    <p class="needs-q">${md(d.question || d.title)}</p>
    ${
      d.options.length
        ? `<ol>${d.options
            .slice(0, 3)
            .map((o) => `<li>${md(o)}</li>`)
            .join('')}</ol>`
        : ''
    }
    ${d.recommendation ? `<p class="needs-rec"><b>Recommended:</b> ${md(d.recommendation)}</p>` : ''}
    ${d.url && d.url !== '#' ? `<a class="btn" href="${esc(d.url)}" target="_blank" rel="noopener">Answer on GitHub →</a>` : '<span class="muted">Demo example</span>'}
  </div>`;
}

// ---------------------------------------------------------------- activity feed
function renderFeed() {
  const items = snap.state.feed.slice(0, 6);
  $('feed').innerHTML = items.length
    ? items
        .map((f) => {
          const key = f.ts + f.text;
          const fresh = seenFeed.size && !seenFeed.has(key);
          seenFeed.add(key);
          return `<li class="feed-item${fresh ? ' fresh' : ''}"><span class="feed-time">${esc(ago(f.ts))}${ago(f.ts) === 'now' ? '' : ' ago'}</span>${avatar(f.role)}<span class="feed-text" title="${esc(f.text)}">${esc(f.text)}</span></li>`;
        })
        .join('')
    : '<li class="feed-item"><span></span><span></span><span class="muted">No activity yet. What the agents do appears here.</span></li>';
  if (!seenFeed.size) items.forEach((f) => seenFeed.add(f.ts + f.text));
}

// ---------------------------------------------------------------- drawer
function openDrawer(d) {
  drawer = d;
  renderDrawer();
  $('scrim').hidden = false;
  $('drawer').classList.add('open');
  $('drawer').setAttribute('aria-hidden', 'false');
  $('drawer').focus();
}
function closeDrawer() {
  drawer = null;
  $('scrim').hidden = true;
  $('drawer').classList.remove('open');
  $('drawer').setAttribute('aria-hidden', 'true');
}
$('drawer-close').onclick = closeDrawer;
$('scrim').onclick = closeDrawer;
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDrawer();
});
$('kpi-needs').onclick = () => openDrawer({ kind: 'needs' });

function renderDrawer() {
  if (!drawer || !snap) return;
  const s = snap.state,
    gh = s.github,
    repo = gh.repo;
  let html = '';
  if (drawer.kind === 'agent') {
    const a = s.agents[drawer.id];
    const st = STATUS[a.status];
    html = `<div class="d-head">${avatar(a.role)}<div><div class="d-title">${esc(a.label)}</div><span class="pill ${st.cls}">${st.label}</span></div></div>
      <p>${esc(agentLine(a))}</p>
      <dl class="d-kv d-sec">
        <dt>Ticket</dt><dd>${a.ticket ? esc(titleOf(a.ticket)) : '–'}</dd>
        <dt>Pull request</dt><dd>${a.pr ? `<a class="d-link" target="_blank" rel="noopener" href="https://github.com/${esc(repo)}/pull/${a.pr}">#${a.pr}</a>` : '–'}</dd>
        <dt>Right now</dt><dd>${esc(a.detail || '–')}</dd>
        <dt>Last tests</dt><dd>${a.tests ? `${a.tests.passed} passed, ${a.tests.failed} failed · ${ago(a.tests.ts)} ago` : '–'}</dd>
      </dl>
      <div class="d-sec"><h3>Recent actions</h3><ul class="d-list">${a.actions.map((x) => `<li><span class="t">${clockTime(x.ts)}</span><span>${esc(x.text)}</span></li>`).join('') || '<li><span></span><span class="muted">Nothing yet</span></li>'}</ul></div>
      <div class="d-sec"><h3>Files changed</h3><ul class="d-list">${a.files.map((f) => `<li><span></span><span class="code">${esc(f)}</span></li>`).join('') || '<li><span></span><span class="muted">None yet</span></li>'}</ul></div>`;
  } else if (drawer.kind === 'ticket') {
    const t = s.tickets[drawer.id];
    const issue = gh.tickets.find((i) => i.id === drawer.id);
    const stage = t ? STAGES.find((x) => x.id === t.stage) : null;
    const feed = s.feed.filter((f) => f.ticket === drawer.id).slice(0, 15);
    html = `<div class="d-head"><div><div class="muted">${esc(drawer.id)}</div><div class="d-title">${esc(issue?.name || s.titles[drawer.id] || drawer.id)}</div></div></div>
      <dl class="d-kv">
        <dt>Stage</dt><dd>${issue?.state === 'closed' ? 'Merged' : stage ? esc(stage.name) + (t.stage !== 'next' ? ` · ${ago(t.since)}` : '') : t?.stage === 'blocked' ? 'Blocked' : 'Up next'}</dd>
        <dt>Team</dt><dd>${t?.owners?.length ? t.owners.map((r) => esc(roster.get(r)?.label || r)).join(', ') : '–'}</dd>
        <dt>Status</dt><dd>${esc(t?.note || '–')}</dd>
        <dt>Links</dt><dd>${issue ? `<a class="d-link" target="_blank" rel="noopener" href="${esc(issue.url)}">Issue #${issue.number}</a>` : ''}${t?.pr ? ` · <a class="d-link" target="_blank" rel="noopener" href="https://github.com/${esc(repo)}/pull/${t.pr}">PR #${t.pr}</a>` : ''}</dd>
      </dl>
      <div class="d-sec"><h3>History</h3><ul class="d-list">${feed.map((f) => `<li><span class="t">${clockTime(f.ts)}</span><span>${esc(f.text.split(' · ')[0])}</span></li>`).join('') || '<li><span></span><span class="muted">No activity recorded yet</span></li>'}</ul></div>`;
  } else if (drawer.kind === 'needs') {
    const ds = gh.decisions;
    html =
      `<div class="d-title" style="margin-bottom:16px">Decisions waiting for you</div>` +
      (ds.length
        ? ds
            .map(
              (
                d,
              ) => `<div class="needs" style="margin:0 0 12px"><p class="needs-q">${md(d.question || d.title)}</p>
        ${d.options.length ? `<ol>${d.options.map((o) => `<li>${md(o)}</li>`).join('')}</ol>` : ''}
        ${d.recommendation ? `<p class="needs-rec"><b>Recommended:</b> ${md(d.recommendation)}</p>` : ''}
        ${d.url && d.url !== '#' ? `<a class="btn" href="${esc(d.url)}" target="_blank" rel="noopener">Answer on GitHub →</a>` : ''}</div>`,
            )
            .join('')
        : '<p class="muted">Nothing needs you right now. When an agent needs a decision it opens a GitHub issue labelled “decision-needed”, and it shows up here.</p>');
  }
  $('drawer-body').innerHTML = html;
}

// ---------------------------------------------------------------- top bar
function renderTop() {
  const s = snap.state;
  $('demo-badge').hidden = !s.demo;
  $('demo-toggle').checked = s.demo;
  $('live').classList.toggle('off', !s.github.ok && !s.demo);
  $('live-text').textContent = s.github.ok || s.demo ? 'Live' : 'GitHub offline';
}
function tickClock() {
  $('clock').textContent = new Date().toLocaleTimeString('en-IN', {
    timeZone: IST,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}
setInterval(tickClock, 1000);
tickClock();
$('demo-toggle').addEventListener('change', (e) =>
  fetch('/api/demo', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ on: e.target.checked }),
  }),
);

function render() {
  if (!snap) return;
  roster = new Map(snap.roster.map((r) => [r.role, r]));
  renderTop();
  const mergedToday = renderKpis();
  renderBoard(mergedToday);
  renderNeeds();
  renderTeam();
  renderFeed();
  renderDrawer();
}
setInterval(() => {
  if (snap) {
    renderKpis();
    renderFeed();
  }
}, 30000);

// ---------------------------------------------------------------- live connection
let backoff = 1000;
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
    backoff = 1000;
    $('live-text').textContent = 'Live';
  };
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.type === 'snapshot') {
      snap = msg;
      render();
    }
  };
  ws.onclose = () => {
    $('live').classList.add('off');
    $('live-text').textContent = 'Reconnecting…';
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 15000);
  };
}
connect();
