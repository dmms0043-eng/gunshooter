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

/* ---------------- 게임 상태 ---------------- */
const W = 1600, H = 900;
const TICK = 30;
const PLAYER_R = 16, SPEED = 230;
const BULLET_SPEED = 900, BULLET_LIFE = 0.9, DAMAGE = 25, FIRE_DELAY = 0.18;
const RESPAWN_TIME = 3;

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

function circleHitsRect(x, y, r, rc) {
  const cx = Math.max(rc.x, Math.min(x, rc.x + rc.w));
  const cy = Math.max(rc.y, Math.min(y, rc.y + rc.h));
  const dx = x - cx, dy = y - cy;
  return dx * dx + dy * dy < r * r;
}
function blocked(x, y, r) { return walls.some((w) => circleHitsRect(x, y, r, w)); }

function spawnPoint() {
  for (let i = 0; i < 50; i++) {
    const x = 60 + Math.random() * (W - 120), y = 60 + Math.random() * (H - 120);
    if (blocked(x, y, PLAYER_R + 4)) continue;
    let ok = true;
    for (const p of players.values()) {
      if (p.alive && Math.hypot(p.x - x, p.y - y) < 250) { ok = false; break; }
    }
    if (ok) return { x, y };
  }
  return { x: 100, y: 100 };
}

function respawn(p) {
  const s = spawnPoint();
  p.x = s.x; p.y = s.y; p.hp = 100; p.alive = true;
}

function sanitizeName(n) {
  return String(n || 'Player').replace(/[<>]/g, '').slice(0, 20);
}

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  if (!req.url.startsWith('/ws')) return socket.destroy();
  const res = new http.ServerResponse(req);
  sessionMiddleware(req, res, () => {
    passport.initialize()(req, res, () => {
      passport.session()(req, res, () => {
        if (!req.user) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          return socket.destroy();
        }
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
      });
    });
  });
});

function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcast(obj) {
  const data = JSON.stringify(obj);
  for (const ws of sockets.values()) if (ws.readyState === 1) ws.send(data);
}

wss.on('connection', (ws, req) => {
  const user = req.user;
  // 같은 계정의 기존 접속 종료
  const old = sockets.get(user.id);
  if (old && old !== ws) { send(old, { t: 'kicked' }); old.close(); }
  sockets.set(user.id, ws);

  let p = players.get(user.id);
  if (!p) {
    p = { id: user.id, name: sanitizeName(user.name), x: 0, y: 0, hp: 100, alive: true,
      angle: 0, score: 0, deaths: 0, lastShot: 0, respawnAt: 0,
      input: { up: false, down: false, left: false, right: false, shoot: false } };
    players.set(user.id, p);
    respawn(p);
  }

  send(ws, { t: 'init', id: user.id, W, H, walls, playerR: PLAYER_R });
  broadcast({ t: 'feed', msg: `${p.name} 님이 입장했습니다.` });

  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'input') {
      p.input.up = !!m.up; p.input.down = !!m.down;
      p.input.left = !!m.left; p.input.right = !!m.right;
      p.input.shoot = !!m.shoot;
      if (Number.isFinite(m.angle)) p.angle = m.angle;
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

  for (const p of players.values()) {
    if (!p.alive) {
      if (now >= p.respawnAt) respawn(p);
      continue;
    }
    let dx = (p.input.right ? 1 : 0) - (p.input.left ? 1 : 0);
    let dy = (p.input.down ? 1 : 0) - (p.input.up ? 1 : 0);
    if (dx || dy) {
      const len = Math.hypot(dx, dy); dx /= len; dy /= len;
      const nx = p.x + dx * SPEED * dt, ny = p.y + dy * SPEED * dt;
      if (!blocked(nx, p.y, PLAYER_R)) p.x = nx;
      if (!blocked(p.x, ny, PLAYER_R)) p.y = ny;
    }
    if (p.input.shoot && now - p.lastShot >= FIRE_DELAY) {
      p.lastShot = now;
      bullets.push({ id: bulletSeq++, owner: p.id,
        x: p.x + Math.cos(p.angle) * (PLAYER_R + 4), y: p.y + Math.sin(p.angle) * (PLAYER_R + 4),
        vx: Math.cos(p.angle) * BULLET_SPEED, vy: Math.sin(p.angle) * BULLET_SPEED, life: BULLET_LIFE });
    }
  }

  const next = [];
  for (const b of bullets) {
    // 터널링 방지를 위해 두 번에 나눠 이동
    let dead = false;
    for (let s = 0; s < 2 && !dead; s++) {
      b.x += b.vx * dt / 2; b.y += b.vy * dt / 2;
      if (walls.some((w) => b.x >= w.x && b.x <= w.x + w.w && b.y >= w.y && b.y <= w.y + w.h)) { dead = true; break; }
      for (const p of players.values()) {
        if (!p.alive || p.id === b.owner) continue;
        if (Math.hypot(p.x - b.x, p.y - b.y) < PLAYER_R + 3) {
          p.hp -= DAMAGE; dead = true;
          if (p.hp <= 0) {
            p.alive = false; p.hp = 0; p.deaths++; p.respawnAt = now + RESPAWN_TIME;
            const killer = players.get(b.owner);
            if (killer) killer.score++;
            broadcast({ t: 'feed', msg: `${killer ? killer.name : '???'} ➜ ${p.name}` });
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
    })),
    bullets: bullets.map((b) => [Math.round(b.x), Math.round(b.y)]),
  };
  broadcast(state);
}, 1000 / TICK);

server.listen(PORT, () => {
  console.log(`서버 실행: ${BASE_URL}`);
  console.log(`로그인 제공자 → GitHub: ${providers.github}, Google: ${providers.google}, Guest: ${ALLOW_GUEST}`);
});
