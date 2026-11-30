# 🔫 Online Shooter

GitHub / Google 로그인으로 접속하는 실시간 2D 총싸움 게임입니다.
서버 권위(server-authoritative) 방식이라 위치·피격·점수를 모두 서버가 판정합니다.

## 실행

```bash
npm install
cp .env.example .env     # 값 채우기
npm start                # Node 20.6+ 필요 (.env 자동 로드)
```

브라우저에서 http://localhost:3000 접속 → 여러 탭/기기로 접속해 대전.
로컬 테스트는 `.env` 의 `ALLOW_GUEST=true` 로 OAuth 설정 없이 "게스트 입장"이 가능합니다.

## OAuth 설정

| 제공자 | 발급 위치 | 콜백 URL |
|---|---|---|
| GitHub | https://github.com/settings/developers → New OAuth App | `{BASE_URL}/auth/github/callback` |
| Google | https://console.cloud.google.com/apis/credentials → OAuth 클라이언트 ID(웹) | `{BASE_URL}/auth/google/callback` |

발급받은 ID/Secret 을 `.env` 에 넣으면 해당 로그인 버튼이 자동으로 나타납니다.

## 조작

- `WASD` / 방향키: 이동
- 마우스: 조준, 좌클릭(꾹): 발사

## 규칙

- 총알 1발 25 데미지, 체력 100 → 4발에 사망
- 사망 후 3초 뒤 랜덤 위치에서 부활
- 우측 상단 스코어보드에 킬/데스 표시

## 구조

- `server.js` — Express + Passport(OAuth) + ws(WebSocket), 30Hz 게임 루프
- `public/` — 캔버스 클라이언트 (`index.html`, `game.js`)

## 배포 시 참고

- `BASE_URL` 을 실제 https 주소로 바꾸고 OAuth 콜백도 같은 주소로 등록하세요.
- `SESSION_SECRET` 을 긴 랜덤 문자열로, `ALLOW_GUEST=false` 로 바꾸세요.
- 세션은 메모리 저장이라 서버 재시작 시 로그인이 풀립니다. 운영 환경에서는 Redis 등 세션 스토어를 권장합니다.
- 실시간 WebSocket 서버가 필요하므로 Render, Fly.io, Railway 같은 상시 실행 서버에 배포하세요 (Vercel 같은 서버리스는 부적합).
