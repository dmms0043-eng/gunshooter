const http = require('http');
const path = require('path');
const express = require('express');
const session = require('express-session');
const passport = require('passport');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-secret-change-me';
const ALLOW_GUEST = process.env.ALLOW_GUEST === 'true';

/* ---------------- 인증 ---------------- */
const providers = { github: false, google: false };

passport.serializeUser((u, done) => done(null, u));
passport.deserializeUser((u, done) => done(null, u));

if (process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) {
  const GitHubStrategy = require('passport-github2').Strategy;
  passport.use(new GitHubStrategy({
    clientID: process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.GITHUB_CLIENT_SECRET,
    callbackURL: `${BASE_URL}/auth/github/callback`,
    scope: ['read:user'],
  }, (at, rt, profile, done) => done(null, {
    id: `github:${profile.id}`,
    name: profile.displayName || profile.username,
    avatar: profile.photos && profile.photos[0] && profile.photos[0].value,
  })));
  providers.github = true;
}

if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  const GoogleStrategy = require('passport-google-oauth20').Strategy;
  passport.use(new GoogleStrategy({
    clientID: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackURL: `${BASE_URL}/auth/google/callback`,
    scope: ['profile'],
  }, (at, rt, profile, done) => done(null, {
    id: `google:${profile.id}`,
    name: profile.displayName,
    avatar: profile.photos && profile.photos[0] && profile.photos[0].value,
  })));
  providers.google = true;
}

const app = express();
const sessionMiddleware = session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: BASE_URL.startsWith('https') },
});
app.set('trust proxy', 1);
app.use(sessionMiddleware);
app.use(passport.initialize());
app.use(passport.session());

app.get('/auth/github', (req, res, next) =>
  providers.github ? passport.authenticate('github')(req, res, next) : res.status(501).send('GitHub 로그인이 설정되지 않았습니다.'));
app.get('/auth/github/callback', (req, res, next) =>
  providers.github ? passport.authenticate('github', { failureRedirect: '/' })(req, res, next) : res.redirect('/'),
  (req, res) => res.redirect('/'));

app.get('/auth/google', (req, res, next) =>
  providers.google ? passport.authenticate('google')(req, res, next) : res.status(501).send('Google 로그인이 설정되지 않았습니다.'));
app.get('/auth/google/callback', (req, res, next) =>
  providers.google ? passport.authenticate('google', { failureRedirect: '/' })(req, res, next) : res.redirect('/'),
  (req, res) => res.redirect('/'));

app.get('/auth/guest', (req, res, next) => {
  if (!ALLOW_GUEST) return res.status(403).send('게스트 로그인이 꺼져 있습니다.');
  const n = Math.floor(Math.random() * 9000 + 1000);
  req.login({ id: `guest:${n}${Date.now()}`, name: `Guest${n}` }, (err) => err ? next(err) : res.redirect('/'));
});

app.post('/auth/logout', (req, res, next) => {
  req.logout((err) => err ? next(err) : res.json({ ok: true }));
});

app.get('/api/me', (req, res) => {
  res.json({ user: req.user ? { id: req.user.id, name: req.user.name, avatar: req.user.avatar } : null,
    providers: { ...providers, guest: ALLOW_GUEST } });
});

app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);

/* ---------------- 게임 설정 ---------------- */
const W = 1600, H = 900;
const TICK = 30;
const PLAYER_R = 16, SPEED = 230;
const RESPAWN_TIME = 3;
const SLOTS = 4;                              // 인벤토리 칸 수
const BOOST_MULT = 1.5, DRINK_TIME = 8, DRINK_USE = 0.7;   // 에너지 드링크
const MEDKIT_HEAL = 60, MEDKIT_USE = 1.5;                  // 구급상자
const LOOT_TARGET = 18, LOOT_EVERY = 2.5, MAX_GROUND = 60; // 바닥 아이템
const PICK_R = PLAYER_R + 16, SWAP_R = 52;

// weight: 루팅 등장 확률 가중치 / col,len,wid: 클라이언트 표시용
const WEAPONS = {
  pistol:   { name: '권총',     dmg: 18, delay: 0.26,  mag: 12, reload: 1.0, speed: 950,  life: 0.9,  pellets: 1, spread: 0.02,  weight: 10,  col: '#ffd33d', len: 16, wid: 5 },
  revolver: { name: '리볼버',   dmg: 42, delay: 0.55,  mag: 6,  reload: 1.7, speed: 1050, life: 1.0,  pellets: 1, spread: 0.01,  weight: 7,   col: '#f0883e', len: 18, wid: 5 },
  smg:      { name: '기관단총', dmg: 9,  delay: 0.07,  mag: 30, reload: 1.5, speed: 900,  life: 0.8,  pellets: 1, spread: 0.10,  weight: 9,   col: '#7ee787', len: 22, wid: 6 },
  rifle:    { name: '돌격소총', dmg: 14, delay: 0.12,  mag: 30, reload: 2.0, speed: 1100, life: 1.0,  pellets: 1, spread: 0.05,  weight: 7,   col: '#58a6ff', len: 30, wid: 6 },
  shotgun:  { name: '샷건',     dmg: 12, delay: 0.85,  mag: 6,  reload: 1.9, speed: 820,  life: 0.45, pellets: 7, spread: 0.28,  weight: 6,   col: '#c69026', len: 28, wid: 8 },
  dmr:      { name: '지정소총', dmg: 38, delay: 0.45,  mag: 10, reload: 2.0, speed: 1500, life: 1.1,  pellets: 1, spread: 0.005, weight: 4,   col: '#d2a8ff', len: 34, wid: 5 },
  sniper:   { name: '저격총',   dmg: 90, delay: 1.25,  mag: 4,  reload: 2.4, speed: 2000, life: 1.2,  pellets: 1, spread: 0,     weight: 2,   col: '#e6edf3', len: 40, wid: 4 },
  lmg:      { name: '경기관총', dmg: 10, delay: 0.075, mag: 60, reload: 3.6, speed: 1000, life: 0.9,  pellets: 1, spread: 0.11,  weight: 2,   col: '#ff9bce', len: 32, wid: 8 },
  rocket:   { name: '로켓런처', dmg: 0,  delay: 1.6,   mag: 2,  reload: 2.8, speed: 560,  life: 1.5,  pellets: 1, spread: 0,     weight: 1.5, col: '#ff4d4d', len: 32, wid: 10,
              splash: { r: 115, dmg: 85 } },
};
const ORDER = Object.keys(WEAPONS);
const TOTAL_WEIGHT = ORDER.reduce((s, k) => s + WEAPONS[k].weight, 0);

const walls = [
  { x: 0, y: -20, w: W, h: 20 }, { x: 0, y: H, w: W, h: 20 },
  { x: -20, y: 0, w: 20, h: H }, { x: W, y: 0, w: 20, h: H },
  { x: 300, y: 200, w: 40, h: 220 }, { x: 1260, y: 480, w: 40, h: 220 },
  { x: 700, y: 120, w: 200, h: 40 }, { x: 700, y: 740, w: 200, h: 40 },
  { x: 740, y: 400, w: 120, h: 100 },
  { x: 380, y: 600, w: 180, h: 40 }, { x: 1040, y: 260, w: 180, h: 40 },
];

const players = new Map(); // userId -> player
const sockets = new Map(); // userId -> ws
let bullets = [];
let bulletSeq = 1;
let items = [];            // 바닥 아이템 { id, item, x, y, lock }
let itemSeq = 1;
let nextLootAt = 0;
let events = [];

/* ---------------- 유틸 ---------------- */
function circleHitsRect(x, y, r, rc) {
  const cx = Math.max(rc.x, Math.min(x, rc.x + rc.w));
  const cy = Math.max(rc.y, Math.min(y, rc.y + rc.h));
  const dx = x - cx, dy = y - cy;
  return dx * dx + dy * dy < r * r;
}
function blocked(x, y, r) { return walls.some((w) => circleHitsRect(x, y, r, w)); }

function randomFreeSpot(margin, avoidPlayers) {
  for (let i = 0; i < 60; i++) {
    const x = 60 + Math.random() * (W - 120), y = 60 + Math.random() * (H - 120);
    if (blocked(x, y, margin)) continue;
    if (avoidPlayers) {
      let ok = true;
      for (const p of players.values()) {
        if (p.alive && Math.hypot(p.x - x, p.y - y) < 250) { ok = false; break; }
      }
      if (!ok) continue;
    }
    return { x, y };
  }
  return { x: 100, y: 100 };
}

function sanitizeName(n) {
  const s = String(n || '').replace(/[<>\r\n]/g, '').trim().slice(0, 12);
  return s || 'Player';
}

/* ---------------- 아이템 / 인벤토리 ---------------- */
function gunItem(w) { return { kind: 'gun', w, ammo: WEAPONS[w].mag }; }

function randomLoot() {
  const r = Math.random();
  if (r < 0.15) return { kind: 'medkit' };
  if (r < 0.30) return { kind: 'drink' };
  let t = Math.random() * TOTAL_WEIGHT;
  for (const k of ORDER) {
    t -= WEAPONS[k].weight;
    if (t <= 0) return gunItem(k);
  }
  return gunItem('pistol');
}

function makeGround(item, x, y, lock) {
  const g = { id: itemSeq++, item, x, y, lock: lock || 0 };
  items.push(g);
  if (items.length > MAX_GROUND) items.shift();
  return g;
}
function removeGround(g) {
  const i = items.indexOf(g);
  if (i >= 0) items.splice(i, 1);
}
function spawnLoot() {
  const s = randomFreeSpot(20, false);
  makeGround(randomLoot(), Math.round(s.x), Math.round(s.y), 0);
}

function freeSlot(p) {
  if (!p.inv[p.sel]) return p.sel;
  return p.inv.findIndex((s) => !s);
}

function cancelActions(p) {
  p.reloadUntil = 0;
  p.using = null;
}

function dropAll(p, now) {
  for (let i = 0; i < p.inv.length; i++) {
    const it = p.inv[i];
    if (!it) continue;
    p.inv[i] = null;
    const a = Math.random() * Math.PI * 2, d = 18 + Math.random() * 22;
    let gx = p.x + Math.cos(a) * d, gy = p.y + Math.sin(a) * d;
    if (blocked(gx, gy, 10)) { gx = p.x; gy = p.y; }
    makeGround(it, Math.round(gx), Math.round(gy), now + 0.8);
  }
}

function newPlayer(id, name) {
  return {
    id, name, x: 0, y: 0, hp: 100, alive: true,
    angle: 0, score: 0, deaths: 0, swapUntil: 0, respawnAt: 0, lastChat: 0,
    inv: new Array(SLOTS).fill(null), sel: 0,
    reloadUntil: 0, reloadSlot: -1, using: null, boostUntil: 0, lastMe: null,
    input: { mx: 0, my: 0, shoot: false, reload: false, use: false, pick: false, drop: false },
  };
}

function respawn(p) {
  const s = randomFreeSpot(PLAYER_R + 4, true);
  p.x = s.x; p.y = s.y; p.hp = 100; p.alive = true;
  p.inv = new Array(SLOTS).fill(null);   // 맨손으로 시작 → 총은 주워서 사용
  p.reloadUntil = 0; p.using = null; p.boostUntil = 0;
  p.input.reload = p.input.use = p.input.pick = p.input.drop = false;
}

/* ---------------- 피해 / 폭발 ---------------- */
function hurt(target, amount, ownerId, wkey, now) {
  if (!target.alive) return false;
  target.hp -= amount;
  if (target.hp > 0) return false;
  target.alive = false; target.hp = 0; target.deaths++;
  target.respawnAt = now + RESPAWN_TIME;
  target.reloadUntil = 0; target.using = null; target.input.shoot = false;
  dropAll(target, now);
  const killer = players.get(ownerId);
  if (killer === target) {
    broadcast({ t: 'feed', msg: `${target.name} 자폭 💥` });
  } else {
    if (killer) killer.score++;
    broadcast({ t: 'feed', msg: `${killer ? killer.name : '???'} [${WEAPONS[wkey].name}] ➜ ${target.name}` });
  }
  return true;
}

function explode(x, y, b, now) {
  const sp = WEAPONS[b.w].splash;
  events.push({ k: 'boom', x: Math.round(x), y: Math.round(y), r: sp.r });
  for (const p of players.values()) {
    if (!p.alive) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d > sp.r + PLAYER_R) continue;
    let dmg = sp.dmg * (1 - 0.6 * Math.min(1, d / sp.r));
    if (p.id === b.owner) dmg *= 0.5;       // 자폭 피해 절반
    const killed = hurt(p, Math.round(dmg), b.owner, b.w, now);
    events.push({ k: 'hit', x: Math.round(p.x), y: Math.round(p.y), by: b.owner, target: p.id, kill: killed });
  }
}

function startUse(p, now) {
  const it = p.inv[p.sel];
  if (!it || it.kind === 'gun' || p.using) return;
  if (it.kind === 'medkit' && p.hp >= 100) return;
  const dur = it.kind === 'medkit' ? MEDKIT_USE : DRINK_USE;
  p.reloadUntil = 0;
  p.using = { slot: p.sel, kind: it.kind, until: now + dur, dur };
}

/* ---------------- WebSocket ---------------- */
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  console.log('[ws] upgrade 요청', req.url);
  if (!req.url.startsWith('/ws')) return socket.destroy();
  socket.on('error', (e) => console.log('[ws] socket error', e.message));
  const res = new http.ServerResponse(req);
  try {
    sessionMiddleware(req, res, (err) => {
      if (err) { console.log('[ws] session 오류', err); return socket.destroy(); }
      passport.initialize()(req, res, () => {
        passport.session()(req, res, (err2) => {
          if (err2) { console.log('[ws] passport 오류', err2); return socket.destroy(); }
          if (!req.user) {
            console.log('[ws] 로그인 정보 없음 → 401');
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            return socket.destroy();
          }
          console.log('[ws] 인증 성공:', req.user.name);
          wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
        });
      });
    });
  } catch (e) {
    console.log('[ws] upgrade 예외', e);
    socket.destroy();
  }
});

function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcast(obj) {
  const data = JSON.stringify(obj);
  for (const ws of sockets.values()) if (ws.readyState === 1) ws.send(data);
}

wss.on('connection', (ws, req) => {
  const user = { ...req.user };
  // 게스트는 접속(탭)마다 별개 플레이어로 취급
  if (String(user.id).startsWith('guest:')) {
    user.id = `${user.id}:${Math.random().toString(36).slice(2, 8)}`;
  }
  let wantedName = null;
  try { wantedName = new URL(req.url, 'http://x').searchParams.get('name'); } catch {}
  const name = sanitizeName(wantedName || user.name);

  // 같은 계정의 기존 접속 종료
  const old = sockets.get(user.id);
  if (old && old !== ws) { send(old, { t: 'kicked' }); old.close(); }
  sockets.set(user.id, ws);

  let p = players.get(user.id);
  if (!p) {
    p = newPlayer(user.id, name);
    players.set(user.id, p);
    respawn(p);
  } else {
    p.name = name;
  }
  p.lastMe = null;

  const weaponInfo = {};
  for (const k of ORDER) {
    const w = WEAPONS[k];
    weaponInfo[k] = { name: w.name, mag: w.mag, reload: w.reload, col: w.col, len: w.len, wid: w.wid };
  }
  send(ws, { t: 'init', id: user.id, W, H, walls, playerR: PLAYER_R, weapons: weaponInfo, order: ORDER, slots: SLOTS });
  broadcast({ t: 'feed', msg: `${p.name} 님이 입장했습니다.` });

  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'input') {
      const i = p.input;
      i.mx = Number.isFinite(m.mx) ? Math.max(-1, Math.min(1, m.mx)) : 0;
      i.my = Number.isFinite(m.my) ? Math.max(-1, Math.min(1, m.my)) : 0;
      i.shoot = !!m.shoot;
      if (m.reload) i.reload = true;
      if (m.use) i.use = true;
      if (m.pick) i.pick = true;
      if (m.drop) i.drop = true;
      if (Number.isFinite(m.angle)) p.angle = m.angle;
      if (Number.isInteger(m.slot) && m.slot >= 0 && m.slot < SLOTS && m.slot !== p.sel && p.alive) {
        p.sel = m.slot;
        cancelActions(p);                       // 슬롯을 바꾸면 재장전/사용 취소
        p.swapUntil = Date.now() / 1000 + 0.2;  // 무기 교체 딜레이 (발사 간격은 총마다 따로 계산)
      }
    } else if (m.t === 'chat') {
      const now = Date.now();
      if (now - (p.lastChat || 0) < 700) return; // 도배 방지
      const text = String(m.msg || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
      if (!text) return;
      p.lastChat = now;
      broadcast({ t: 'chat', name: p.name, id: p.id, msg: text });
    }
  });

  ws.on('close', () => {
    if (sockets.get(user.id) === ws) {
      sockets.delete(user.id);
      players.delete(user.id);
      broadcast({ t: 'feed', msg: `${p.name} 님이 퇴장했습니다.` });
    }
  });
});

/* ---------------- 게임 루프 ---------------- */
const dt = 1 / TICK;

function meMsg(p, now) {
  const held = p.inv[p.sel];
  const wp = held && held.kind === 'gun' ? WEAPONS[held.w] : null;
  return {
    t: 'me', sel: p.sel,
    inv: p.inv.map((it) => !it ? 0 : it.kind === 'gun' ? [it.w, it.ammo] : it.kind),
    rl: p.reloadUntil ? +(p.reloadUntil - now).toFixed(2) : 0,
    rd: wp ? wp.reload : 0,
    use: p.using ? { s: p.using.slot, l: +(p.using.until - now).toFixed(2), d: p.using.dur } : null,
    bst: now < p.boostUntil ? +(p.boostUntil - now).toFixed(1) : 0,
  };
}

setInterval(() => {
  const now = Date.now() / 1000;
  events = [];

  // 바닥 아이템 보충
  if (items.length < LOOT_TARGET && now >= nextLootAt) {
    spawnLoot();
    nextLootAt = now + LOOT_EVERY;
  }

  for (const p of players.values()) {
    if (!p.alive) {
      if (now >= p.respawnAt) respawn(p);
      continue;
    }
    const inp = p.input;

    // 이동 (아날로그 입력: 길이 1 초과는 정규화)
    let mx = inp.mx, my = inp.my;
    const len = Math.hypot(mx, my);
    if (len > 0.05) {
      if (len > 1) { mx /= len; my /= len; }
      const sp = SPEED * (now < p.boostUntil ? BOOST_MULT : 1);
      const nx = p.x + mx * sp * dt, ny = p.y + my * sp * dt;
      if (!blocked(nx, p.y, PLAYER_R)) p.x = nx;
      if (!blocked(p.x, ny, PLAYER_R)) p.y = ny;
    }

    // 소모품 사용 완료
    if (p.using && now >= p.using.until) {
      const u = p.using; p.using = null;
      const it = p.inv[u.slot];
      if (it && it.kind === u.kind) {
        p.inv[u.slot] = null;
        if (u.kind === 'medkit') {
          p.hp = Math.min(100, p.hp + MEDKIT_HEAL);
          events.push({ k: 'heal', x: Math.round(p.x), y: Math.round(p.y), id: p.id });
        } else {
          p.boostUntil = now + DRINK_TIME;
          events.push({ k: 'boost', x: Math.round(p.x), y: Math.round(p.y), id: p.id });
        }
      }
    }

    // 버리기 (Q)
    if (inp.drop) {
      inp.drop = false;
      const it = p.inv[p.sel];
      if (it) {
        p.inv[p.sel] = null;
        cancelActions(p);
        let gx = p.x + Math.cos(p.angle) * 34, gy = p.y + Math.sin(p.angle) * 34;
        if (blocked(gx, gy, 10)) { gx = p.x; gy = p.y; }
        makeGround(it, Math.round(gx), Math.round(gy), now + 1.2);
      }
    }

    // 줍기 / 교체 (E)
    if (inp.pick) {
      inp.pick = false;
      let best = null, bd = SWAP_R;
      for (const g of items) {
        if (now < g.lock) continue;
        const d = Math.hypot(g.x - p.x, g.y - p.y);
        if (d < bd) { bd = d; best = g; }
      }
      if (best) {
        const s = freeSlot(p);
        if (s >= 0) {
          p.inv[s] = best.item;
          removeGround(best);
        } else {
          const oldItem = p.inv[p.sel];     // 가득 차 있으면 들고 있는 것과 교체
          p.inv[p.sel] = best.item;
          removeGround(best);
          cancelActions(p);
          makeGround(oldItem, Math.round(p.x), Math.round(p.y), now + 1.0);
        }
        events.push({ k: 'pick', t: best.item.kind, w: best.item.w, x: Math.round(p.x), y: Math.round(p.y), id: p.id });
      }
    }

    // 소모품 사용 시작 (F / 클릭)
    if (inp.use) { inp.use = false; startUse(p, now); }

    // 들고 있는 무기
    const held = p.inv[p.sel];
    const wp = held && held.kind === 'gun' ? WEAPONS[held.w] : null;

    // 재장전 완료 / 시작
    if (p.reloadUntil && now >= p.reloadUntil) {
      if (wp && p.reloadSlot === p.sel) held.ammo = wp.mag;
      p.reloadUntil = 0;
    }
    if (inp.reload) {
      inp.reload = false;
      if (wp && !p.reloadUntil && held.ammo < wp.mag) {
        p.reloadUntil = now + wp.reload;
        p.reloadSlot = p.sel;
        events.push({ k: 'reload', x: Math.round(p.x), y: Math.round(p.y) });
      }
    }

    // 발사
    if (wp && inp.shoot && !p.reloadUntil && now >= p.swapUntil && now >= (held.nextShot || 0)) {
      if (held.ammo > 0) {
        held.nextShot = now + wp.delay;
        held.ammo--;
        for (let i = 0; i < wp.pellets; i++) {
          const a = p.angle + (Math.random() - 0.5) * 2 * wp.spread;
          bullets.push({ id: bulletSeq++, owner: p.id, w: held.w, dmg: wp.dmg,
            x: p.x + Math.cos(a) * (PLAYER_R + 4), y: p.y + Math.sin(a) * (PLAYER_R + 4),
            vx: Math.cos(a) * wp.speed, vy: Math.sin(a) * wp.speed, life: wp.life });
        }
        events.push({ k: 'shot', id: p.id, w: held.w, x: Math.round(p.x), y: Math.round(p.y), a: +p.angle.toFixed(3) });
        if (held.ammo === 0) { // 탄창이 비면 자동 재장전
          p.reloadUntil = now + wp.reload; p.reloadSlot = p.sel;
          events.push({ k: 'reload', x: Math.round(p.x), y: Math.round(p.y) });
        }
      } else {
        p.reloadUntil = now + wp.reload; p.reloadSlot = p.sel;
        events.push({ k: 'reload', x: Math.round(p.x), y: Math.round(p.y) });
      }
    }

    // 자동 줍기 (빈 칸이 있을 때)
    for (let i = items.length - 1; i >= 0; i--) {
      const g = items[i];
      if (now < g.lock) continue;
      if (Math.hypot(g.x - p.x, g.y - p.y) > PICK_R) continue;
      const s = freeSlot(p);
      if (s < 0) break;
      p.inv[s] = g.item;
      items.splice(i, 1);
      events.push({ k: 'pick', t: g.item.kind, w: g.item.w, x: Math.round(p.x), y: Math.round(p.y), id: p.id });
    }
  }

  // 총알
  const next = [];
  for (const b of bullets) {
    const sp = WEAPONS[b.w].splash;
    let dead = false;
    for (let s = 0; s < 3 && !dead; s++) { // 터널링 방지: 3등분 이동
      b.x += b.vx * dt / 3; b.y += b.vy * dt / 3;
      if (walls.some((w) => b.x >= w.x && b.x <= w.x + w.w && b.y >= w.y && b.y <= w.y + w.h)) {
        if (sp) explode(b.x, b.y, b, now);
        else events.push({ k: 'wall', x: Math.round(b.x), y: Math.round(b.y) });
        dead = true; break;
      }
      for (const p of players.values()) {
        if (!p.alive || p.id === b.owner) continue;
        if (Math.hypot(p.x - b.x, p.y - b.y) < PLAYER_R + 3) {
          if (sp) explode(b.x, b.y, b, now);
          else {
            const killed = hurt(p, b.dmg, b.owner, b.w, now);
            events.push({ k: 'hit', x: Math.round(b.x), y: Math.round(b.y), by: b.owner, target: p.id, kill: killed });
          }
          dead = true; break;
        }
      }
    }
    b.life -= dt;
    if (!dead) {
      if (b.life > 0) next.push(b);
      else if (sp) explode(b.x, b.y, b, now);  // 로켓은 사거리 끝에서 폭발
    }
  }
  bullets = next;

  const state = {
    t: 'state',
    players: [...players.values()].map((p) => {
      const h = p.inv[p.sel];
      return {
        id: p.id, name: p.name, x: Math.round(p.x), y: Math.round(p.y), a: +p.angle.toFixed(3),
        hp: p.hp, alive: p.alive, score: p.score, deaths: p.deaths,
        rt: p.alive ? 0 : Math.max(0, +(p.respawnAt - now).toFixed(1)),
        h: h ? (h.kind === 'gun' ? h.w : h.kind) : '',
        bst: now < p.boostUntil, u: p.using ? 1 : 0,
      };
    }),
    bullets: bullets.map((b) => [Math.round(b.x), Math.round(b.y), b.w]),
    items: items.map((g) => [g.id, g.item.kind, Math.round(g.x), Math.round(g.y), g.item.w || '']),
  };
  if (events.length) state.ev = events;
  broadcast(state);

  // 개인 정보(인벤토리 등)는 바뀐 경우에만 해당 플레이어에게 전송
  for (const p of players.values()) {
    const ws = sockets.get(p.id);
    if (!ws || ws.readyState !== 1) continue;
    const s = JSON.stringify(meMsg(p, now));
    if (s !== p.lastMe) { p.lastMe = s; ws.send(s); }
  }
}, 1000 / TICK);

// 시작할 때 바닥에 아이템을 미리 깔아둠
for (let i = 0; i < 14; i++) spawnLoot();

server.listen(PORT, () => {
  console.log(`서버 실행: ${BASE_URL}`);
  console.log(`로그인 제공자 → GitHub: ${providers.github}, Google: ${providers.google}, Guest: ${ALLOW_GUEST}`);
});
