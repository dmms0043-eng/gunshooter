const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const $ = (id) => document.getElementById(id);

let ws, myId = null, world = { W: 1600, H: 900, walls: [], playerR: 16 };
let players = [], bullets = [];
const prev = new Map(); // id -> {x,y}  (보간용)
let lastStateAt = 0;
const input = { up: false, down: false, left: false, right: false, shoot: false, angle: 0 };
const mouse = { x: 0, y: 0 };

function resize() { canvas.width = innerWidth; canvas.height = innerHeight; }
addEventListener('resize', resize); resize();

async function boot() {
  const r = await fetch('/api/me');
  const { user, providers } = await r.json();
  if (!user) {
    $('login').style.display = 'flex';
    $('b-github').style.display = providers.github ? 'block' : 'none';
    $('b-google').style.display = providers.google ? 'block' : 'none';
    $('b-guest').style.display = providers.guest ? 'block' : 'none';
    if (!providers.github && !providers.google && !providers.guest) $('none').style.display = 'block';
    return;
  }
  $('who').textContent = user.name;
  connect();
}

function showMsg(t) { const m = $('msg'); if (t) { m.textContent = t; m.style.display = 'flex'; } else m.style.display = 'none'; }

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => showMsg('');
  ws.onclose = () => showMsg('연결이 끊어졌습니다. 새로고침 해주세요.');
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'init') { myId = m.id; world = { W: m.W, H: m.H, walls: m.walls, playerR: m.playerR }; }
    else if (m.t === 'state') {
      for (const p of players) prev.set(p.id, { x: p.x, y: p.y });
      players = m.players; bullets = m.bullets; lastStateAt = performance.now();
      renderBoard();
    } else if (m.t === 'feed') addFeed(m.msg);
    else if (m.t === 'chat') addChat(m.name, m.msg);
    else if (m.t === 'kicked') { ws.onclose = null; showMsg('다른 곳에서 접속하여 연결이 종료되었습니다.'); }
  };
}

function addFeed(msg) {
  const d = document.createElement('div'); d.textContent = msg; $('feed').appendChild(d);
  setTimeout(() => d.remove(), 6000);
  while ($('feed').children.length > 6) $('feed').firstChild.remove();
}

function renderBoard() {
  const top = [...players].sort((a, b) => b.score - a.score).slice(0, 8);
  const b = $('board'); b.innerHTML = '<h4>SCOREBOARD (K / D)</h4>';
  for (const p of top) {
    const row = document.createElement('div');
    row.style.fontWeight = p.id === myId ? '700' : '400';
    const n = document.createElement('span'); n.textContent = p.name;
    const s = document.createElement('span'); s.textContent = `${p.score} / ${p.deaths}`;
    row.append(n, s); b.appendChild(row);
  }
}

/* 입력 */
const keys = { KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
const chatInput = $('chatinput');
let typing = false;

function addChat(name, msg) {
  const log = $('chatlog');
  const d = document.createElement('div');
  const b = document.createElement('b'); b.textContent = name + ': ';
  const t = document.createElement('span'); t.textContent = msg;
  d.append(b, t); log.appendChild(d);
  while (log.children.length > 8) log.firstChild.remove();
  setTimeout(() => d.classList.add('old'), 12000);
  setTimeout(() => d.remove(), 12600);
}

function openChat() {
  typing = true;
  input.up = input.down = input.left = input.right = input.shoot = false;
  chatInput.style.display = 'block'; $('chathint').style.display = 'none';
  chatInput.value = ''; chatInput.focus();
}
function closeChat(send) {
  const text = chatInput.value.trim();
  if (send && text && ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'chat', msg: text }));
  typing = false;
  chatInput.style.display = 'none'; $('chathint').style.display = 'block';
  chatInput.blur();
}

addEventListener('keydown', (e) => {
  if (typing) {
    if (e.key === 'Enter') { closeChat(true); e.preventDefault(); }
    else if (e.key === 'Escape') { closeChat(false); e.preventDefault(); }
    return;
  }
  if (e.key === 'Enter' && myId) { openChat(); e.preventDefault(); return; }
  if (keys[e.code]) { input[keys[e.code]] = true; e.preventDefault(); }
});
addEventListener('keyup', (e) => { if (keys[e.code]) input[keys[e.code]] = false; });
canvas.addEventListener('mousemove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; });
canvas.addEventListener('mousedown', (e) => { if (e.button === 0 && !typing) input.shoot = true; });
addEventListener('mouseup', (e) => { if (e.button === 0) input.shoot = false; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('blur', () => { input.up = input.down = input.left = input.right = input.shoot = false; });

function cameraFor(me) {
  const x = me ? me.rx : world.W / 2, y = me ? me.ry : world.H / 2;
  return { x: x - canvas.width / 2, y: y - canvas.height / 2 };
}

setInterval(() => {
  if (!ws || ws.readyState !== 1) return;
  const me = players.find((p) => p.id === myId);
  if (me) {
    const cam = cameraFor(me);
    input.angle = Math.atan2(mouse.y + cam.y - me.ry, mouse.x + cam.x - me.rx);
  }
  ws.send(JSON.stringify({ t: 'input', ...input }));
}, 1000 / 30);

/* 렌더 */
function draw() {
  requestAnimationFrame(draw);
  const k = Math.min(1, (performance.now() - lastStateAt) / 33);
  for (const p of players) {
    const o = prev.get(p.id);
    p.rx = o ? o.x + (p.x - o.x) * k : p.x;
    p.ry = o ? o.y + (p.y - o.y) * k : p.y;
  }
  const me = players.find((p) => p.id === myId);
  const cam = cameraFor(me);

  ctx.fillStyle = '#0e1117'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save(); ctx.translate(-cam.x, -cam.y);

  ctx.fillStyle = '#12171f'; ctx.fillRect(0, 0, world.W, world.H);
  ctx.strokeStyle = '#1b2230'; ctx.lineWidth = 1;
  for (let x = 0; x <= world.W; x += 50) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, world.H); ctx.stroke(); }
  for (let y = 0; y <= world.H; y += 50) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(world.W, y); ctx.stroke(); }

  ctx.fillStyle = '#30363d';
  for (const w of world.walls) ctx.fillRect(w.x, w.y, w.w, w.h);

  ctx.fillStyle = '#ffd33d';
  for (const b of bullets) { ctx.beginPath(); ctx.arc(b[0], b[1], 3.5, 0, Math.PI * 2); ctx.fill(); }

  for (const p of players) {
    if (!p.alive) continue;
    const mine = p.id === myId;
    ctx.save(); ctx.translate(p.rx, p.ry); ctx.rotate(p.a);
    ctx.fillStyle = '#8b949e'; ctx.fillRect(0, -3, world.playerR + 10, 6); // 총
    ctx.restore();
    ctx.fillStyle = mine ? '#2f81f7' : '#f85149';
    ctx.beginPath(); ctx.arc(p.rx, p.ry, world.playerR, 0, Math.PI * 2); ctx.fill();
    // 체력바
    ctx.fillStyle = '#000a'; ctx.fillRect(p.rx - 20, p.ry - 30, 40, 5);
    ctx.fillStyle = p.hp > 50 ? '#3fb950' : p.hp > 25 ? '#d29922' : '#f85149';
    ctx.fillRect(p.rx - 20, p.ry - 30, 40 * (p.hp / 100), 5);
    ctx.fillStyle = '#e6edf3'; ctx.font = '12px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(p.name, p.rx, p.ry - 36);
  }
  ctx.restore();

  if (me && !me.alive) {
    ctx.fillStyle = '#0008'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fff'; ctx.font = '28px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(`사망 — ${me.rt.toFixed(1)}초 후 부활`, canvas.width / 2, canvas.height / 2);
  }
}
requestAnimationFrame(draw);

$('logout').onclick = async () => { await fetch('/auth/logout', { method: 'POST' }); location.reload(); };
boot();
