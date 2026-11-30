const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const $ = (id) => document.getElementById(id);

let ws, myId = null;
let world = { W: 1600, H: 900, walls: [], playerR: 16 };
let weapons = {}, order = ['pistol', 'shotgun', 'smg', 'sniper'];
let players = [], bullets = [], items = [];
const prev = new Map(); // id -> {x,y}  (보간용)
let lastStateAt = 0;
let wasAlive = true;

const input = { up: false, down: false, left: false, right: false, shoot: false, angle: 0, weapon: 'pistol', reload: false };
const mouse = { x: 0, y: 0 };

/* 이펙트 상태 */
const particles = [];
const flashes = [];      // 총구 화염
let shake = 0;
let damageFlash = 0;
let hitMarker = 0;
let killMarker = 0;

const BULLET_COLOR = { pistol: '#ffd33d', shotgun: '#ff9f43', smg: '#7ee787', sniper: '#79c0ff' };

function resize() { canvas.width = innerWidth; canvas.height = innerHeight; }
addEventListener('resize', resize); resize();

/* ---------------- 사운드 (WebAudio 합성, 파일 불필요) ---------------- */
let actx = null;
function ac() {
  if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { actx = null; } }
  if (actx && actx.state === 'suspended') actx.resume();
  return actx;
}
function tone(freq, dur, type = 'square', vol = 0.08, slideTo = null) {
  const a = ac(); if (!a || vol <= 0.001) return;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, a.currentTime);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, a.currentTime + dur);
  g.gain.setValueAtTime(vol, a.currentTime);
  g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + dur);
  o.connect(g).connect(a.destination);
  o.start(); o.stop(a.currentTime + dur);
}
function noise(dur, vol = 0.15, cutoff = 2500) {
  const a = ac(); if (!a || vol <= 0.001) return;
  const len = Math.max(1, Math.floor(a.sampleRate * dur));
  const buf = a.createBuffer(1, len, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = a.createBufferSource(); src.buffer = buf;
  const f = a.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff;
  const g = a.createGain(); g.gain.value = vol;
  src.connect(f).connect(g).connect(a.destination); src.start();
}
function volAt(x, y) {
  const me = players.find((p) => p.id === myId);
  if (!me) return 1;
  return Math.max(0, 1 - Math.hypot(me.x - x, me.y - y) / 1100);
}
const SFX = {
  shot(w, v) {
    if (w === 'shotgun') { noise(0.22, 0.30 * v, 1800); tone(110, 0.15, 'sawtooth', 0.10 * v, 50); }
    else if (w === 'smg') { noise(0.06, 0.14 * v, 3500); tone(260, 0.05, 'square', 0.04 * v, 120); }
    else if (w === 'sniper') { noise(0.32, 0.34 * v, 1500); tone(90, 0.3, 'sawtooth', 0.14 * v, 35); }
    else { noise(0.09, 0.20 * v, 3000); tone(200, 0.08, 'square', 0.07 * v, 90); }
  },
  hit(v) { tone(620, 0.06, 'square', 0.07 * v, 380); },
  kill(v) { tone(440, 0.22, 'sawtooth', 0.09 * v, 120); noise(0.15, 0.12 * v, 1200); },
  wall(v) { noise(0.04, 0.05 * v, 5000); },
  reload(v) { tone(900, 0.04, 'square', 0.05 * v); setTimeout(() => tone(600, 0.05, 'square', 0.05 * v), 160); },
  pick(v) { tone(660, 0.08, 'triangle', 0.09 * v); setTimeout(() => tone(990, 0.1, 'triangle', 0.09 * v), 80); },
  hurt() { tone(140, 0.18, 'sawtooth', 0.12, 60); },
  dingMe() { tone(1100, 0.07, 'triangle', 0.09, 1500); },
};

/* ---------------- 파티클 ---------------- */
function burst(x, y, n, color, speed, life) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, s = speed * (0.3 + Math.random() * 0.7);
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: life * (0.6 + Math.random() * 0.4), max: life, color });
  }
}

function handleEvents(evs) {
  const me = players.find((p) => p.id === myId);
  for (const e of evs) {
    const v = volAt(e.x != null ? e.x : 0, e.y != null ? e.y : 0);
    if (e.k === 'shot') {
      SFX.shot(e.w, v);
      flashes.push({ x: e.x + Math.cos(e.a) * 24, y: e.y + Math.sin(e.a) * 24, life: 0.06 });
      if (e.id === myId) shake = Math.max(shake, e.w === 'sniper' ? 9 : e.w === 'shotgun' ? 7 : e.w === 'smg' ? 2 : 4);
    } else if (e.k === 'hit') {
      burst(e.x, e.y, e.kill ? 22 : 8, e.kill ? '#f85149' : '#ff7b72', e.kill ? 220 : 130, e.kill ? 0.6 : 0.35);
      if (e.kill) SFX.kill(v); else SFX.hit(v);
      if (e.by === myId) { hitMarker = 0.18; if (e.kill) killMarker = 0.5; SFX.dingMe(); }
      if (e.target === myId) { damageFlash = 0.45; shake = Math.max(shake, 6); SFX.hurt(); }
    } else if (e.k === 'wall') {
      burst(e.x, e.y, 3, '#8b949e', 90, 0.2);
      SFX.wall(v * 0.6);
    } else if (e.k === 'reload') {
      SFX.reload(v);
    } else if (e.k === 'pick') {
      burst(e.x, e.y, 14, e.t === 'health' ? '#3fb950' : '#e3b341', 140, 0.5);
      SFX.pick(e.id === myId ? 1 : v);
    }
  }
}

/* ---------------- 접속 ---------------- */
async function boot() {
  let user, providers;
  try {
    const r = await fetch('/api/me');
    ({ user, providers } = await r.json());
  } catch (err) {
    showMsg('게임 서버에 연결할 수 없습니다.\n정적 사이트(GitHub Pages 등)로 열었거나 Node 서버가 실행 중이 아닙니다.');
    $('msg').style.whiteSpace = 'pre-line';
    return;
  }
  if (!user) {
    $('login').style.display = 'flex';
    $('b-github').style.display = providers.github ? 'block' : 'none';
    $('b-google').style.display = providers.google ? 'block' : 'none';
    $('b-guest').style.display = providers.guest ? 'block' : 'none';
    if (!providers.github && !providers.google && !providers.guest) $('none').style.display = 'block';
    return;
  }
  $('who').textContent = user.name;
  askNickname(user.name);
}

function askNickname(defaultName) {
  let saved = '';
  try { saved = localStorage.getItem('nick') || ''; } catch (e) {}
  const box = $('nick'), inp = $('nickinput');
  box.style.display = 'flex';
  inp.value = saved || defaultName || '';
  inp.focus(); inp.select();
  const go = () => {
    const name = inp.value.replace(/[<>]/g, '').trim().slice(0, 12) || defaultName || 'Player';
    try { localStorage.setItem('nick', name); } catch (e) {}
    box.style.display = 'none';
    $('who').textContent = name;
    ac(); // 사용자 클릭 시점에 오디오 활성화
    connect(name);
  };
  $('nickbtn').onclick = go;
  inp.onkeydown = (e) => { if (e.key === 'Enter') go(); };
}

function showMsg(t) { const m = $('msg'); if (t) { m.textContent = t; m.style.display = 'flex'; } else m.style.display = 'none'; }

function connect(name) {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?name=${encodeURIComponent(name)}`);
  showMsg('서버에 연결하는 중... (10초 이상 걸리면 잠시 후 새로고침)');
  ws.onopen = () => showMsg('연결됨, 게임 데이터를 기다리는 중...');
  ws.onerror = () => showMsg('연결 오류가 발생했습니다. 새로고침 해주세요.');
  ws.onclose = (e) => showMsg(`연결이 끊어졌습니다 (코드 ${e.code}). 새로고침 해주세요.`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'init') {
      showMsg('');
      myId = m.id;
      world = { W: m.W, H: m.H, walls: m.walls, playerR: m.playerR };
      weapons = m.weapons || {}; order = m.order || order;
    } else if (m.t === 'state') {
      for (const p of players) prev.set(p.id, { x: p.x, y: p.y });
      players = m.players; bullets = m.bullets; items = m.items || [];
      lastStateAt = performance.now();
      const me = players.find((p) => p.id === myId);
      if (me) {
        if (me.alive && !wasAlive) { input.weapon = 'pistol'; }
        wasAlive = me.alive;
      }
      if (m.ev) handleEvents(m.ev);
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

/* ---------------- 입력 ---------------- */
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
  if (e.target && e.target.tagName === 'INPUT' && e.target !== chatInput) return; // 닉네임 입력 중
  ac();
  if (typing) {
    if (e.key === 'Enter') { closeChat(true); e.preventDefault(); }
    else if (e.key === 'Escape') { closeChat(false); e.preventDefault(); }
    return;
  }
  if (e.key === 'Enter' && myId) { openChat(); e.preventDefault(); return; }
  if (!myId) return;
  if (e.code.startsWith('Digit')) {
    const i = parseInt(e.code.slice(5), 10) - 1;
    if (order[i]) input.weapon = order[i];
    return;
  }
  if (e.code === 'KeyR') { input.reload = true; return; }
  if (keys[e.code]) { input[keys[e.code]] = true; e.preventDefault(); }
});
addEventListener('keyup', (e) => { if (keys[e.code]) input[keys[e.code]] = false; });
canvas.addEventListener('mousemove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; });
canvas.addEventListener('mousedown', (e) => { ac(); if (e.button === 0 && !typing) input.shoot = true; });
addEventListener('mouseup', (e) => { if (e.button === 0) input.shoot = false; });
canvas.addEventListener('wheel', (e) => {
  if (!myId || typing) return;
  const i = order.indexOf(input.weapon);
  const n = (i + (e.deltaY > 0 ? 1 : -1) + order.length) % order.length;
  input.weapon = order[n];
}, { passive: true });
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
  input.reload = false; // 재장전은 한 번만 전송
}, 1000 / 30);

/* ---------------- 렌더 ---------------- */
let lastFrame = performance.now();

function gunLen(w) { return w === 'sniper' ? 34 : w === 'shotgun' ? 26 : w === 'smg' ? 24 : 22; }
function gunWidth(w) { return w === 'shotgun' ? 8 : w === 'sniper' ? 4 : 6; }

function draw() {
  requestAnimationFrame(draw);
  const nowT = performance.now();
  const fdt = Math.min(0.05, (nowT - lastFrame) / 1000);
  lastFrame = nowT;

  const k = Math.min(1, (nowT - lastStateAt) / 33);
  for (const p of players) {
    const o = prev.get(p.id);
    p.rx = o ? o.x + (p.x - o.x) * k : p.x;
    p.ry = o ? o.y + (p.y - o.y) * k : p.y;
  }
  const me = players.find((p) => p.id === myId);
  const cam = cameraFor(me);

  // 효과 갱신
  shake = Math.max(0, shake - 40 * fdt);
  damageFlash = Math.max(0, damageFlash - fdt);
  hitMarker = Math.max(0, hitMarker - fdt);
  killMarker = Math.max(0, killMarker - fdt);
  for (let i = particles.length - 1; i >= 0; i--) {
    const q = particles[i];
    q.life -= fdt; q.x += q.vx * fdt; q.y += q.vy * fdt; q.vx *= 0.92; q.vy *= 0.92;
    if (q.life <= 0) particles.splice(i, 1);
  }
  for (let i = flashes.length - 1; i >= 0; i--) { flashes[i].life -= fdt; if (flashes[i].life <= 0) flashes.splice(i, 1); }

  ctx.fillStyle = '#0e1117'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  const sx = shake ? (Math.random() - 0.5) * shake : 0, sy = shake ? (Math.random() - 0.5) * shake : 0;
  ctx.translate(-cam.x + sx, -cam.y + sy);

  ctx.fillStyle = '#12171f'; ctx.fillRect(0, 0, world.W, world.H);
  ctx.strokeStyle = '#1b2230'; ctx.lineWidth = 1;
  for (let x = 0; x <= world.W; x += 50) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, world.H); ctx.stroke(); }
  for (let y = 0; y <= world.H; y += 50) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(world.W, y); ctx.stroke(); }

  ctx.fillStyle = '#30363d';
  for (const w of world.walls) ctx.fillRect(w.x, w.y, w.w, w.h);

  // 아이템
  const pulse = 1 + Math.sin(nowT / 220) * 0.12;
  for (const it of items) {
    const [, type, x, y] = it;
    ctx.save(); ctx.translate(x, y); ctx.scale(pulse, pulse);
    ctx.fillStyle = type === 'health' ? '#238636' : '#9e6a03';
    ctx.strokeStyle = type === 'health' ? '#3fb950' : '#e3b341';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(0, 0, 13, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff';
    if (type === 'health') { ctx.fillRect(-2.5, -7, 5, 14); ctx.fillRect(-7, -2.5, 14, 5); }
    else { ctx.beginPath(); ctx.moveTo(2, -8); ctx.lineTo(-5, 2); ctx.lineTo(0, 2); ctx.lineTo(-2, 8); ctx.lineTo(5, -2); ctx.lineTo(0, -2); ctx.closePath(); ctx.fill(); }
    ctx.restore();
  }

  // 총알
  for (const b of bullets) {
    ctx.fillStyle = BULLET_COLOR[b[2]] || '#ffd33d';
    ctx.beginPath(); ctx.arc(b[0], b[1], b[2] === 'sniper' ? 4.5 : b[2] === 'shotgun' ? 2.5 : 3.5, 0, Math.PI * 2); ctx.fill();
  }

  // 플레이어
  for (const p of players) {
    if (!p.alive) continue;
    const mine = p.id === myId;
    if (p.bst) {
      ctx.strokeStyle = 'rgba(227,179,65,.8)'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(p.rx, p.ry, world.playerR + 5 + Math.sin(nowT / 100) * 1.5, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.save(); ctx.translate(p.rx, p.ry); ctx.rotate(p.a);
    ctx.fillStyle = '#8b949e'; ctx.fillRect(0, -gunWidth(p.w) / 2, gunLen(p.w), gunWidth(p.w));
    ctx.restore();
    ctx.fillStyle = mine ? '#2f81f7' : '#f85149';
    ctx.beginPath(); ctx.arc(p.rx, p.ry, world.playerR, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#000a'; ctx.fillRect(p.rx - 20, p.ry - 30, 40, 5);
    ctx.fillStyle = p.hp > 50 ? '#3fb950' : p.hp > 25 ? '#d29922' : '#f85149';
    ctx.fillRect(p.rx - 20, p.ry - 30, 40 * (p.hp / 100), 5);
    ctx.fillStyle = '#e6edf3'; ctx.font = '12px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(p.name, p.rx, p.ry - 36);
  }

  // 총구 화염
  for (const f of flashes) {
    ctx.fillStyle = `rgba(255,220,120,${Math.min(1, f.life / 0.06)})`;
    ctx.beginPath(); ctx.arc(f.x, f.y, 9, 0, Math.PI * 2); ctx.fill();
  }
  // 파티클
  for (const q of particles) {
    ctx.globalAlpha = Math.max(0, q.life / q.max);
    ctx.fillStyle = q.color;
    ctx.fillRect(q.x - 2, q.y - 2, 4, 4);
  }
  ctx.globalAlpha = 1;
  ctx.restore();

  // 피격 시 붉은 화면
  if (damageFlash > 0) {
    const g = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, canvas.height * 0.25, canvas.width / 2, canvas.height / 2, canvas.height * 0.8);
    g.addColorStop(0, 'rgba(248,81,73,0)');
    g.addColorStop(1, `rgba(248,81,73,${Math.min(0.6, damageFlash * 1.4)})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  // 히트마커
  if (hitMarker > 0 && me && me.alive) {
    ctx.strokeStyle = killMarker > 0 ? '#f85149' : '#fff';
    ctx.lineWidth = 2.5;
    const s = killMarker > 0 ? 12 : 8, g = 4;
    ctx.beginPath();
    for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      ctx.moveTo(mouse.x + a * g, mouse.y + b * g);
      ctx.lineTo(mouse.x + a * s, mouse.y + b * s);
    }
    ctx.stroke();
  }

  drawHud(me);

  if (me && !me.alive) {
    ctx.fillStyle = '#0008'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fff'; ctx.font = '28px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(`사망 — ${me.rt.toFixed(1)}초 후 부활`, canvas.width / 2, canvas.height / 2);
  }
}

function drawHud(me) {
  if (!me || !order.length) return;
  const cx = canvas.width / 2, bottom = canvas.height - 14;
  const slotW = 104, slotH = 44, gap = 6;
  const totalW = order.length * slotW + (order.length - 1) * gap;
  const x0 = cx - totalW / 2, y0 = bottom - slotH;

  // 체력바
  const hbW = 240;
  ctx.fillStyle = '#000a'; ctx.fillRect(cx - hbW / 2, y0 - 50, hbW, 12);
  ctx.fillStyle = me.hp > 50 ? '#3fb950' : me.hp > 25 ? '#d29922' : '#f85149';
  ctx.fillRect(cx - hbW / 2, y0 - 50, hbW * (me.hp / 100), 12);
  ctx.fillStyle = '#e6edf3'; ctx.font = '12px system-ui'; ctx.textAlign = 'center';
  ctx.fillText(`HP ${Math.max(0, me.hp)}`, cx, y0 - 52);

  // 탄약 / 재장전
  const cur = weapons[me.w] || { name: me.w, mag: 0, reload: 1 };
  ctx.font = 'bold 22px system-ui';
  if (me.rl > 0) {
    ctx.fillStyle = '#d29922'; ctx.fillText('재장전 중...', cx, y0 - 14);
    const frac = 1 - Math.min(1, me.rl / cur.reload);
    ctx.fillStyle = '#000a'; ctx.fillRect(cx - 60, y0 - 8, 120, 4);
    ctx.fillStyle = '#d29922'; ctx.fillRect(cx - 60, y0 - 8, 120 * frac, 4);
  } else {
    ctx.fillStyle = me.am === 0 ? '#f85149' : '#e6edf3';
    ctx.fillText(`${me.am} / ${cur.mag}`, cx, y0 - 14);
  }
  if (me.bst) { ctx.font = '13px system-ui'; ctx.fillStyle = '#e3b341'; ctx.fillText('⚡ 속도 증가', cx + 120, y0 - 18); }

  // 무기 슬롯
  order.forEach((key, i) => {
    const x = x0 + i * (slotW + gap);
    const active = key === me.w;
    ctx.fillStyle = active ? 'rgba(47,129,247,.35)' : 'rgba(22,27,34,.8)';
    ctx.fillRect(x, y0, slotW, slotH);
    ctx.strokeStyle = active ? '#2f81f7' : '#30363d'; ctx.lineWidth = 2;
    ctx.strokeRect(x, y0, slotW, slotH);
    ctx.fillStyle = '#8b949e'; ctx.font = '11px system-ui'; ctx.textAlign = 'left';
    ctx.fillText(String(i + 1), x + 6, y0 + 14);
    ctx.fillStyle = active ? '#fff' : '#c9d1d9'; ctx.font = '14px system-ui'; ctx.textAlign = 'center';
    ctx.fillText((weapons[key] && weapons[key].name) || key, x + slotW / 2, y0 + 30);
  });
}
requestAnimationFrame(draw);

$('logout').onclick = async () => { await fetch('/auth/logout', { method: 'POST' }); location.reload(); };
boot();
