# 따릉이냐 버스냐

지능사물인터넷 기말 프로젝트. 가까운 거리(1~4km)를 갈 때 **지금은 따릉이와 버스 중 무엇이 더 빠른지** 실시간 데이터로 비교해 알려 주는 웹 서비스입니다.

> 만드는 중입니다. 화면과 수집 기능은 아직 없습니다.

## 쓰는 실시간 데이터 (Open API)

| 데이터 | 제공처 |
|---|---|
| 서울 버스 도착·위치·노선·정류소 정보 | 공공데이터포털 (서울특별시) |
| 따릉이 대여소별 실시간 자전거 수 | 서울 열린데이터광장 |
| 날씨 | Open-Meteo |

## 기술

- Next.js (App Router) + TypeScript + Tailwind CSS
- Neon Postgres (`postgres` 패키지)
- Vercel 배포

## 실행 방법

```bash
pnpm install
cp .env.example .env.local   # 인증키와 DB 주소를 채운다
pnpm dev
```

브라우저에서 http://localhost:3000 을 엽니다.

## AI 활용 내역

프로젝트를 마치면 이곳에 적습니다.
