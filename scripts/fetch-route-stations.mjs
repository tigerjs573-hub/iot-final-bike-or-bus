// 서울 버스 노선마다 정류장 순서를 받아 CSV 하나에 모은다 (한 번만 돌리면 되는 준비 작업)
// "출발 정류장에서 탄 버스가 도착 정류장에 서는지, 몇 정거장 뒤인지" 계산에 쓴다
// 실행: node scripts/fetch-route-stations.mjs   (이미 받은 노선은 건너뛰므로 여러 번 돌려도 된다)
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

process.loadEnvFile('.env.local');
const KEY = decodeURIComponent(process.env.DATA_GO_KR_KEY ?? '');
// 서울 시내 노선 유형: 2 마을, 3 간선, 4 지선, 5 순환, 6 광역, 10·14 기타, 15 심야 (1 공항, 7 인천, 8 경기는 제외)
const TYPES = new Set(['2', '3', '4', '5', '6', '10', '14', '15']);
// 정류장 목록 상세기능도 하루 1,000건 한도라 한 번 실행에 최대 이만큼만 부른다
const MAX_CALLS = 850;
const FILE = 'data/route_stations_all.csv';
const COLS = ['route_id', 'route_nm', 'route_type', 'seq', 'station', 'ars_id', 'station_nm', 'direction', 'gps_x', 'gps_y', 'full_sect_dist'];

async function callApi(path, params) {
  const qs = new URLSearchParams({ serviceKey: KEY, resultType: 'json', ...params });
  const res = await fetch(`http://ws.bus.go.kr/api/rest/${path}?${qs}`, { signal: AbortSignal.timeout(15000) });
  const data = await res.json();
  if (data.msgHeader?.headerCd !== '0') throw new Error(`${data.msgHeader?.headerCd} ${data.msgHeader?.headerMsg}`);
  return data.msgBody?.itemList ?? [];
}
const cell = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

const routes = (await callApi('busRouteInfo/getBusRouteList', { strSrch: '' })).filter((r) => TYPES.has(r.routeType));
if (!existsSync(FILE)) appendFileSync(FILE, COLS.join(',') + '\n');
// 이미 받은 노선 ID (각 줄의 첫 칸)
const done = new Set(readFileSync(FILE, 'utf8').split('\n').slice(1).map((l) => l.split(',')[0]).filter(Boolean));
const todo = routes.filter((r) => !done.has(r.busRouteId));
console.log(`서울 시내 노선 ${routes.length}개, 이미 받음 ${done.size}개, 이번에 받을 노선 ${Math.min(todo.length, MAX_CALLS)}개`);

let ok = 0;
for (const r of todo.slice(0, MAX_CALLS)) {
  try {
    const items = await callApi('busRouteInfo/getStaionByRoute', { busRouteId: r.busRouteId });
    appendFileSync(FILE, items.map((s) => [r.busRouteId, r.busRouteNm, r.routeType, s.seq, s.station, s.arsId,
      s.stationNm, s.direction, s.gpsX, s.gpsY, s.fullSectDist].map(cell).join(',')).join('\n') + '\n');
    ok++;
  } catch (e) {
    console.log(`${r.busRouteNm} 실패: ${e.message}`);
    if (e.message.includes('LIMITED')) break; // 하루 한도에 닿으면 멈춘다
  }
}
console.log(`완료: ${ok}개 노선 저장`);
