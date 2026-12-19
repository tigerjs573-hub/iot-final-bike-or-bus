// 서울 버스 도착·위치 정보를 주기적으로 받아 CSV 파일과 Neon DB에 쌓는 수집기 (데이터 로거)
// 실행: node scripts/collect.mjs        (계속 실행)
//       node scripts/collect.mjs --once (한 번만 실행해서 확인)
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import postgres from 'postgres';

process.loadEnvFile('.env.local');
// Encoding 형식 키를 넣었어도 동작하도록 한 번 풀어 준다
const KEY = decodeURIComponent(process.env.DATA_GO_KR_KEY ?? '');
if (!KEY) throw new Error('.env.local에 DATA_GO_KR_KEY가 없습니다');
// DB 주소가 없으면 CSV에만 쓴다. 3분 사이에는 접속을 닫아 둔다
const sql = process.env.POSTGRES_URL ? postgres(process.env.POSTGRES_URL, { ssl: 'require', idle_timeout: 20 }) : null;

// 도착 정보: API 예측("N분 후")이 맞는지 채점용. 도착 시각을 촘촘히 잡아야 해서 3분마다
const ARR_ROUTES = [
  { nm: '7016', id: '100100447' },
  { nm: '7611', id: '100100345' },
  { nm: 'N26', id: '100100586' },
];
// 위치 정보: 시간대별 버스 속도 표본용, 10분마다
// 서울 7개 권역마다 권역 안을 도는 지선 중 배차가 가장 짧은 노선. 따릉이가 서울에만 있으므로 경기도로 가는 노선은 뺐다
const POS_ROUTES = [
  { nm: '1164', id: '100100171' }, // 동북 (도봉·강북·성북·노원)
  { nm: '2211', id: '100100194' }, // 동부 (동대문·중랑·성동·광진)
  { nm: '3315', id: '100100221' }, // 동남 (강동·송파)
  { nm: '4433', id: '100100247' }, // 강남 (서초·강남)
  { nm: '5511', id: '100100250' }, // 서남 (동작·관악·금천)
  { nm: '6628', id: '100100305' }, // 서남 (강서·양천·영등포·구로)
  { nm: '7738', id: '100100364' }, // 서북 (은평·마포·서대문)
];
const ALL_ROUTES = [...ARR_ROUTES, ...POS_ROUTES];
const ARR_INTERVAL_MS = 3 * 60 * 1000;
const POS_INTERVAL_MS = 10 * 60 * 1000;
// 따릉이 대여소 현황: 한 번에 3번 호출(약 2,700곳). 5분마다면 하루 864번
const BIKE_INTERVAL_MS = 5 * 60 * 1000;
const SEOUL_KEY = encodeURIComponent((process.env.SEOUL_OPEN_API_KEY ?? '').trim());
// 상세기능마다 하루 1,000건 한도. 시험 호출용으로 50건을 남긴다
const DAILY_CAP = 950;
const DIR = 'data';
mkdirSync(DIR, { recursive: true });

// 한국 시각 문자열 (예: 2026-12-19T21:50:00.000+09:00)
const kstNow = () => new Date(Date.now() + 9 * 3600e3).toISOString().replace('Z', '+09:00');
const kstDate = () => kstNow().slice(0, 10);
const kstMinutes = () => {
  const t = kstNow();
  return Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16));
};

// ---- 수집기가 두 개 동시에 돌지 않게 막기 ----
const PID_FILE = `${DIR}/collector.pid`;
if (existsSync(PID_FILE)) {
  const old = Number(readFileSync(PID_FILE, 'utf8'));
  try {
    process.kill(old, 0);
    console.log(`이미 수집기가 실행 중입니다 (pid ${old}). 종료합니다.`);
    process.exit(0);
  } catch {
    // 남아 있던 파일일 뿐, 그 프로세스는 없다
  }
}
writeFileSync(PID_FILE, String(process.pid));
const cleanup = () => { try { unlinkSync(PID_FILE); } catch {} process.exit(0); };
process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);

// ---- 하루 호출 횟수 세기 (상세기능별) ----
const CALLS_FILE = `${DIR}/calls.json`;
function loadCalls() {
  const c = existsSync(CALLS_FILE) ? JSON.parse(readFileSync(CALLS_FILE, 'utf8')) : {};
  return c.date === kstDate() ? c : { date: kstDate() };
}
function canCall(op) {
  return (loadCalls()[op] ?? 0) < DAILY_CAP;
}
function countCall(op) {
  const c = loadCalls();
  c[op] = (c[op] ?? 0) + 1;
  writeFileSync(CALLS_FILE, JSON.stringify(c));
}

// ---- API 호출 ----
async function callApi(path, params) {
  const op = path.split('/')[1];
  if (!canCall(op)) throw new Error(`${op} 오늘 한도(${DAILY_CAP}) 도달`);
  const qs = new URLSearchParams({ serviceKey: KEY, resultType: 'json', ...params });
  countCall(op);
  // 이 API는 https가 안 되고 http만 된다
  const res = await fetch(`http://ws.bus.go.kr/api/rest/${path}?${qs}`, { signal: AbortSignal.timeout(15000) });
  const data = await res.json();
  const head = data.msgHeader ?? {};
  if (head.headerCd !== '0' && head.headerCd !== '4') {
    // 4 = 결과 없음(운행 중인 버스 없음 등). 그 밖의 코드는 오류
    throw new Error(`${op} 오류 ${head.headerCd} ${head.headerMsg}`);
  }
  return data.msgBody?.itemList ?? [];
}

// ---- CSV 저장 ----
const cell = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
function appendCsv(name, columns, rows) {
  const file = `${DIR}/${name}_${kstDate()}.csv`;
  if (!existsSync(file)) appendFileSync(file, columns.join(',') + '\n');
  if (rows.length) appendFileSync(file, rows.map((r) => r.map(cell).join(',')).join('\n') + '\n');
}

const ARR_COLS = ['collected_at', 'route_nm', 'route_id', 'sta_ord', 'st_id', 'ars_id', 'st_nm',
  'veh_id1', 'plain_no1', 'tra_time1', 'exps1', 'kals1', 'neus1', 'is_arrive1', 'is_last1', 'arrmsg1',
  'veh_id2', 'tra_time2', 'exps2', 'kals2', 'neus2', 'mk_tm'];
const POS_COLS = ['collected_at', 'route_nm', 'route_id', 'veh_id', 'plain_no', 'sect_ord', 'sect_dist',
  'full_sect_dist', 'stop_flag', 'is_run', 'last_st_id', 'next_st_id', 'next_st_tm', 'data_tm',
  'gps_x', 'gps_y', 'congetion'];

// ---- 노선별 운행 시간 (첫차 15분 전 ~ 막차 출발 90분 뒤) ----
// 막차 출발 시각 뒤에도 막차가 계속 달리므로 90분을 더 본다
let windows = { date: '' };
async function refreshWindows() {
  if (windows.date === kstDate()) return;
  const next = { date: kstDate() };
  for (const r of ALL_ROUTES) {
    try {
      const [info] = (await callApi('busRouteInfo/getBusRouteList', { strSrch: r.nm }))
        .filter((x) => x.busRouteId === r.id);
      const hm = (s) => Number(s.slice(8, 10)) * 60 + Number(s.slice(10, 12));
      next[r.nm] = { start: (hm(info.firstBusTm) - 15 + 1440) % 1440, end: (hm(info.lastBusTm) + 90) % 1440 };
    } catch (e) {
      console.log(`${kstNow()} ${r.nm} 운행 시간 조회 실패, 계속 수집: ${e.message}`);
      next[r.nm] = { start: 0, end: 1439 };
    }
  }
  windows = next;
}
function inService(nm) {
  const w = windows[nm];
  const m = kstMinutes();
  return w.start <= w.end ? m >= w.start && m <= w.end : m >= w.start || m <= w.end;
}

// ---- 노선 정류장 목록 (처음 한 번만, 구간 순번 → 정류장 연결용) ----
async function saveStationsOnce(r) {
  const file = `${DIR}/route_stations_${r.nm}.csv`;
  if (existsSync(file)) return;
  const items = await callApi('busRouteInfo/getStaionByRoute', { busRouteId: r.id });
  const cols = ['route_nm', 'route_id', 'seq', 'station', 'ars_id', 'station_nm', 'direction', 'gps_x', 'gps_y', 'section_id', 'full_sect_dist'];
  writeFileSync(file, cols.join(',') + '\n' + items.map((s) => [r.nm, r.id, s.seq, s.station, s.arsId,
    s.stationNm, s.direction, s.gpsX, s.gpsY, s.section, s.fullSectDist].map(cell).join(',')).join('\n') + '\n');
}

// ---- DB 저장 ----
// API 값은 모두 문자열이다. 빈 값은 NULL, 숫자 칸은 숫자, data_tm(예: 20261219212726)은 한국 시각으로 바꾼다
const NUM_COLS = new Set(['sta_ord', 'tra_time1', 'exps1', 'kals1', 'neus1', 'is_arrive1', 'is_last1',
  'tra_time2', 'exps2', 'kals2', 'neus2', 'sect_ord', 'sect_dist', 'full_sect_dist', 'stop_flag', 'is_run',
  'next_st_tm', 'gps_x', 'gps_y', 'congetion']);
function toDbRow(columns, values) {
  return Object.fromEntries(columns.map((c, i) => {
    const v = String(values[i] ?? '').trim();
    if (v === '') return [c, null];
    if (NUM_COLS.has(c)) return [c, Number.isFinite(Number(v)) ? Number(v) : null];
    if (c === 'data_tm') return [c, `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T${v.slice(8, 10)}:${v.slice(10, 12)}:${v.slice(12, 14)}+09:00`];
    return [c, v];
  }));
}
// CSV는 이미 저장했으므로 DB가 실패해도 데이터는 남는다. 실패하면 요약에만 표시한다
async function saveDb(table, columns, rows) {
  if (!sql || !rows.length) return '';
  try {
    await sql`INSERT INTO ${sql(table)} ${sql(rows.map((r) => toDbRow(columns, r)))}`;
    return '';
  } catch (e) {
    return ` DB실패(${e.message})`;
  }
}

// ---- 한 번 수집 (kind: 'arr' 도착 정보, 'pos' 위치 정보) ----
async function collect(kind) {
  await refreshWindows();
  const at = kstNow();
  const routes = kind === 'arr' ? ARR_ROUTES : POS_ROUTES;
  const summary = [];
  let ok = 0;
  let failed = 0;
  for (const r of routes) {
    if (!inService(r.nm)) { summary.push(`${r.nm} 운행 시간 아님`); continue; }
    try {
      await saveStationsOnce(r);
      if (kind === 'arr') {
        const arr = await callApi('arrive/getArrInfoByRouteAll', { busRouteId: r.id });
        const rows = arr.map((x) => [at, r.nm, r.id, x.staOrd, x.stId, x.arsId, x.stNm,
          x.vehId1, x.plainNo1, x.traTime1, x.exps1, x.kals1, x.neus1, x.isArrive1, x.isLast1, x.arrmsg1,
          x.vehId2, x.traTime2, x.exps2, x.kals2, x.neus2, x.mkTm]);
        appendCsv('bus_arrivals', ARR_COLS, rows);
        summary.push(`${r.nm} ${arr.length}곳${await saveDb('bus_arrivals', ARR_COLS, rows)}`);
      } else {
        const pos = await callApi('buspos/getBusPosByRtid', { busRouteId: r.id });
        const rows = pos.map((x) => [at, r.nm, r.id, x.vehId, x.plainNo, x.sectOrd,
          x.sectDist, x.fullSectDist, x.stopFlag, x.isrunyn, x.lastStnId, x.nextStId, x.nextStTm, x.dataTm,
          x.gpsX, x.gpsY, x.congetion]);
        appendCsv('bus_positions', POS_COLS, rows);
        summary.push(`${r.nm} ${pos.length}대${await saveDb('bus_positions', POS_COLS, rows)}`);
      }
      ok++;
    } catch (e) {
      // 한 노선이 실패해도 나머지 노선은 계속 수집한다
      summary.push(`${r.nm} 실패(${e.message})`);
      failed++;
    }
  }
  const text = summary.join(' | ');
  if (sql && ok + failed > 0) {
    try {
      await sql`INSERT INTO collect_runs (kind, collected_at, ok_routes, failed_routes, summary)
        VALUES (${kind}, ${at}, ${ok}, ${failed}, ${text})`;
    } catch (e) {
      summary.push(`수집 기록 DB실패(${e.message})`);
    }
  }
  const c = loadCalls();
  const op = kind === 'arr' ? 'getArrInfoByRouteAll' : 'getBusPosByRtid';
  console.log(`${at} ${kind === 'arr' ? '도착' : '위치'} | ${summary.join(' | ')} | 오늘 호출 ${c[op] ?? 0}`);
}

// ---- 따릉이 대여소 수집 (서울 열린데이터광장 bikeList) ----
const BIKE_COLS = ['collected_at', 'station_id', 'name', 'bikes', 'rack_tot', 'shared', 'lat', 'lon'];
async function collectBikes() {
  if (!SEOUL_KEY) return console.log(`${kstNow()} 따릉이 | .env.local에 SEOUL_OPEN_API_KEY가 없어 건너뜀`);
  const at = kstNow();
  const rows = [];
  // 한 번에 1,000곳까지만 주므로 1,000개씩 나눠 받는다
  for (let start = 1; ; start += 1000) {
    if (!canCall('bikeList')) throw new Error(`bikeList 오늘 한도(${DAILY_CAP}) 도달`);
    countCall('bikeList');
    const res = await fetch(`http://openapi.seoul.go.kr:8088/${SEOUL_KEY}/json/bikeList/${start}/${start + 999}/`,
      { signal: AbortSignal.timeout(20000) });
    const data = await res.json();
    const page = data.rentBikeStatus;
    if (!page) {
      if (data.RESULT?.CODE === 'INFO-200') break; // 더 받을 데이터 없음
      throw new Error(`bikeList 오류 ${data.RESULT?.CODE} ${data.RESULT?.MESSAGE}`);
    }
    rows.push(...page.row);
    if (page.row.length < 1000) break;
  }
  const csvRows = rows.map((x) => [at, x.stationId, x.stationName, x.parkingBikeTotCnt, x.rackTotCnt, x.shared,
    x.stationLatitude, x.stationLongitude]);
  appendCsv('bike_status', BIKE_COLS, csvRows);
  let dbNote = '';
  if (sql) {
    try {
      // 대여소마다 가장 최근 값 하나만 둔다 (지난 기록은 CSV에 남는다)
      const dbRows = rows.map((x) => ({
        station_id: x.stationId, name: x.stationName, lat: Number(x.stationLatitude), lon: Number(x.stationLongitude),
        rack_tot: Number(x.rackTotCnt), bikes: Number(x.parkingBikeTotCnt), shared: Number(x.shared), updated_at: at,
      }));
      await sql`INSERT INTO bike_stations ${sql(dbRows)}
        ON CONFLICT (station_id) DO UPDATE SET name = EXCLUDED.name, lat = EXCLUDED.lat, lon = EXCLUDED.lon,
          rack_tot = EXCLUDED.rack_tot, bikes = EXCLUDED.bikes, shared = EXCLUDED.shared, updated_at = EXCLUDED.updated_at`;
      await sql`INSERT INTO collect_runs (kind, collected_at, ok_routes, failed_routes, summary)
        VALUES ('bike', ${at}, ${rows.length}, 0, ${`대여소 ${rows.length}곳`})`;
    } catch (e) {
      dbNote = ` DB실패(${e.message})`;
    }
  }
  console.log(`${at} 따릉이 | 대여소 ${rows.length}곳${dbNote} | 오늘 호출 ${loadCalls().bikeList ?? 0}`);
}

const run = (kind) => (kind === 'bike' ? collectBikes() : collect(kind))
  .catch((e) => console.log(`${kstNow()} 수집 오류(${kind}): ${e.message}`));
await run('arr');
await run('pos');
await run('bike');
if (process.argv.includes('--once')) cleanup();
setInterval(() => run('arr'), ARR_INTERVAL_MS);
setInterval(() => run('pos'), POS_INTERVAL_MS);
setInterval(() => run('bike'), BIKE_INTERVAL_MS);
