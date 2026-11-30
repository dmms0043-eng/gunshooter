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
const BOOST_MULT = 1.5, BOOST_TIME = 6;
const HEAL = 40;
const MAX_ITEMS = 6, ITEM_SPAWN_EVERY = 7;

const WEAPONS = {
  pistol:  { name: '권총',     dmg: 20, delay: 0.28, mag: 12, reload: 1.0, speed: 950,  life: 0.9,  pellets: 1, spread: 0.02 },
  shotgun: { name: '샷건',     dmg: 12, delay: 0.85, mag: 6,  reload: 1.8, speed: 820,  life: 0.45, pellets: 6, spread: 0.28 },
  smg:     { name: '기관단총', dmg: 9,  delay: 0.08, mag: 30, reload: 1.5, speed: 900,  life: 0.8,  pellets: 1, spread: 0.10 },
  sniper:  { name: '저격총',   dmg: 80, delay: 1.2,  mag: 4,  reload: 2.2, speed: 1800, life: 1.1,  pellets: 1, spread: 0 },
};
const ORDER = ['pistol', 'shotgun', 'smg', 'sniper'];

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
let items = [];
let itemSeq = 1;
let nextItemAt = 0;
let events = [];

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

function fullAmmo() {
  const a = {};
  for (const k of ORDER) a[k] = WEAPONS[k].mag;
  return a;
}

function respawn(p) {
  const s = randomFreeSpot(PLAYER_R + 4, true);
  p.x = s.x; p.y = s.y; p.hp = 100; p.alive = true;
  p.weapon = 'pistol'; p.ammo = fullAmmo(); p.reloadUntil = 0; p.boostUntil = 0;
}

function sanitizeName(n) {
  const s = String(n || '').replace(/[<>\r\n]/g, '').trim().slice(0, 12);
  return s || 'Player';
}

function spawnItem() {
  const s = randomFreeSpot(20, false);
  items.push({ id: itemSeq++, type: Math.random() < 0.6 ? 'health' : 'boost', x: Math.round(s.x), y: Math.round(s.y) });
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
    p = { id: user.id, name, x: 0, y: 0, hp: 100, alive: true,
      angle: 0, score: 0, deaths: 0, lastShot: 0, respawnAt: 0,
      weapon: 'pistol', ammo: fullAmmo(), reloadUntil: 0, boostUntil: 0, lastChat: 0,
      input: { up: false, down: false, left: false, right: false, shoot: false, reload: false } };
    players.set(user.id, p);
    respawn(p);
  } else {
    p.name = name;
  }

  const weaponInfo = {};
  for (const k of ORDER) weaponInfo[k] = { name: WEAPONS[k].name, mag: WEAPONS[k].mag, reload: WEAPONS[k].reload };
  send(ws, { t: 'init', id: user.id, W, H, walls, playerR: PLAYER_R, weapons: weaponInfo, order: ORDER });
  broadcast({ t: 'feed', msg: `${p.name} 님이 입장했습니다.` });

  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'input') {
      p.input.up = !!m.up; p.input.down = !!m.down;
      p.input.left = !!m.left; p.input.right = !!m.right;
      p.input.shoot = !!m.shoot;
      if (m.reload) p.input.reload = true;
      if (Number.isFinite(m.angle)) p.angle = m.angle;
      if (WEAPONS[m.weapon] && m.weapon !== p.weapon && p.alive) {
        p.weapon = m.weapon;
        p.reloadUntil = 0; // 무기 교체 시 재장전 취소
        p.lastShot = Date.now() / 1000 + 0.15; // 교체 딜레이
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
setInterval(() => {
  const now = Date.now() / 1000;
  events = [];

  // 아이템 생성
  if (items.length < MAX_ITEMS && now >= nextItemAt) {
    spawnItem();
    nextItemAt = now + ITEM_SPAWN_EVERY;
  }

  for (const p of players.values()) {
    if (!p.alive) {
      if (now >= p.respawnAt) respawn(p);
      continue;
    }
    const wp = WEAPONS[p.weapon];

    // 이동
    let dx = (p.input.right ? 1 : 0) - (p.input.left ? 1 : 0);
    let dy = (p.input.down ? 1 : 0) - (p.input.up ? 1 : 0);
    if (dx || dy) {
      const len = Math.hypot(dx, dy); dx /= len; dy /= len;
      const sp = SPEED * (now < p.boostUntil ? BOOST_MULT : 1);
      const nx = p.x + dx * sp * dt, ny = p.y + dy * sp * dt;
      if (!blocked(nx, p.y, PLAYER_R)) p.x = nx;
      if (!blocked(p.x, ny, PLAYER_R)) p.y = ny;
    }

    // 재장전 완료
    if (p.reloadUntil && now >= p.reloadUntil) {
      p.ammo[p.weapon] = wp.mag;
      p.reloadUntil = 0;
    }
    // 재장전 시작 (R 키)
    if (p.input.reload) {
      p.input.reload = false;
      if (!p.reloadUntil && p.ammo[p.weapon] < wp.mag) {
        p.reloadUntil = now + wp.reload;
        events.push({ k: 'reload', x: Math.round(p.x), y: Math.round(p.y) });
      }
    }

    // 발사
    if (p.input.shoot && !p.reloadUntil && now - p.lastShot >= wp.delay) {
      if (p.ammo[p.weapon] > 0) {
        p.lastShot = now;
        p.ammo[p.weapon]--;
        for (let i = 0; i < wp.pellets; i++) {
          const a = p.angle + (Math.random() - 0.5) * 2 * wp.spread;
          bullets.push({ id: bulletSeq++, owner: p.id, w: p.weapon, dmg: wp.dmg,
            x: p.x + Math.cos(a) * (PLAYER_R + 4), y: p.y + Math.sin(a) * (PLAYER_R + 4),
            vx: Math.cos(a) * wp.speed, vy: Math.sin(a) * wp.speed, life: wp.life });
        }
        events.push({ k: 'shot', id: p.id, w: p.weapon, x: Math.round(p.x), y: Math.round(p.y), a: +p.angle.toFixed(3) });
        if (p.ammo[p.weapon] === 0) { // 탄창이 비면 자동 재장전
          p.reloadUntil = now + wp.reload;
          events.push({ k: 'reload', x: Math.round(p.x), y: Math.round(p.y) });
        }
      } else {
        p.reloadUntil = now + wp.reload;
        events.push({ k: 'reload', x: Math.round(p.x), y: Math.round(p.y) });
      }
    }

    // 아이템 획득
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (Math.hypot(p.x - it.x, p.y - it.y) > PLAYER_R + 14) continue;
      if (it.type === 'health') {
        if (p.hp >= 100) continue; // 체력이 가득이면 남겨둠
        p.hp = Math.min(100, p.hp + HEAL);
      } else {
        p.boostUntil = now + BOOST_TIME;
      }
      events.push({ k: 'pick', t: it.type, x: it.x, y: it.y, id: p.id });
      items.splice(i, 1);
    }
  }

  // 총알
  const next = [];
  for (const b of bullets) {
    let dead = false;
    for (let s = 0; s < 3 && !dead; s++) { // 터널링 방지: 3등분 이동
      b.x += b.vx * dt / 3; b.y += b.vy * dt / 3;
      if (walls.some((w) => b.x >= w.x && b.x <= w.x + w.w && b.y >= w.y && b.y <= w.y + w.h)) {
        events.push({ k: 'wall', x: Math.round(b.x), y: Math.round(b.y) });
        dead = true; break;
      }
      for (const p of players.values()) {
        if (!p.alive || p.id === b.owner) continue;
        if (Math.hypot(p.x - b.x, p.y - b.y) < PLAYER_R + 3) {
          p.hp -= b.dmg; dead = true;
          const killed = p.hp <= 0;
          events.push({ k: 'hit', x: Math.round(b.x), y: Math.round(b.y), by: b.owner, target: p.id, kill: killed });
          if (killed) {
            p.alive = false; p.hp = 0; p.deaths++; p.respawnAt = now + RESPAWN_TIME;
            p.reloadUntil = 0; p.input.shoot = false;
            const killer = players.get(b.owner);
            if (killer) killer.score++;
            broadcast({ t: 'feed', msg: `${killer ? killer.name : '???'} [${WEAPONS[b.w].name}] ➜ ${p.name}` });
          }
          break;
        }
      }
    }
    b.life -= dt;
    if (!dead && b.life > 0) next.push(b);
  }
  bullets = next;

  const state = {
    t: 'state',
    players: [...players.values()].map((p) => ({
      id: p.id, name: p.name, x: Math.round(p.x), y: Math.round(p.y), a: +p.angle.toFixed(3),
      hp: p.hp, alive: p.alive, score: p.score, deaths: p.deaths,
      rt: p.alive ? 0 : Math.max(0, +(p.respawnAt - now).toFixed(1)),
      w: p.weapon, am: p.ammo[p.weapon],
      rl: p.reloadUntil ? +(p.reloadUntil - now).toFixed(2) : 0,
      bst: now < p.boostUntil,
    })),
    bullets: bullets.map((b) => [Math.round(b.x), Math.round(b.y), b.w]),
    items: items.map((i) => [i.id, i.type, i.x, i.y]),
  };
  if (events.length) state.ev = events;
  broadcast(state);
}, 1000 / TICK);

server.listen(PORT, () => {
  console.log(`서버 실행: ${BASE_URL}`);
  console.log(`로그인 제공자 → GitHub: ${providers.github}, Google: ${providers.google}, Guest: ${ALLOW_GUEST}`);
});
