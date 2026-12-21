import { cacheLife } from 'next/cache';
import { connection } from 'next/server';
import { busStopsBetween, findBusCandidates, stationsNear, type BikeStation, type BusCandidate } from './data';
import { getRoutePath, getStationArrivals, type StationArrival } from './bus-api';
import { distanceKm, getRoute, type LatLon, type Path, type Route } from './kakao';
import { getProfiles, type Profile } from './elevation';

// 임시 값: 버스 수집 데이터와 따릉이 대여이력 분석이 끝나면 실제 값으로 바꾼다
export const ASSUME = {
  detour: 1.3, // 카카오 경로를 못 받았을 때 직선거리 → 실제로 다니는 길 거리
  walkKmh: 4.5,
  bikeKmh: 13, // 따릉이 평지 속도
  bikeSlowKmh: 10, // 따릉이가 느린 경우 (지각 위험 계산용)
  bikeDockMin: 1, // 대여·반납에 드는 시간
  lowStock: 3, // 자전거가 이보다 적으면 걸어가는 사이 없어질 수 있다고 본다
  // (주말 수집 171회: 10분 뒤 0대가 된 비율 1대 5.1%, 2대 0.5%, 3대 이상 0.05% 이하. 평일 출퇴근은 월요일에 다시 확인)
  stationRadiusM: 700, // 출발지·도착지에서 따릉이 대여소를 찾는 거리
  stopRadiusM: 500, // 출발지·도착지에서 버스 정류장을 찾는 거리
  busKmh: 15, // 정차 시간을 포함한 버스 속도 (노선 고르는 점수, API 예측을 못 구했을 때 타는 시간)
  busCatchMin: 1, // 버스보다 이만큼 먼저 정류장에 닿아야 탈 수 있다고 본다 (도착 예측 오차가 1분 안팎)
  closeMin: 2, // 차이가 이 안이면 'N분 빨라요' 대신 '조금 빨라요'라고 한다 (속도·계수가 어림이라 1~2분 차이는 단정하지 않는다)
  hillGrade: 0.03, // 이보다 가파르면 지도에 오르막·내리막으로 칠한다
};

export type Spot = LatLon & { name: string };
export type Leg = { route: Route; prof: Profile; min: number };

// 고른 장소는 주소창에 '위도,경도,이름'으로 넣는다 (?from=37.556900,126.923800,홍대입구역)
export const encodeSpot = (s: Spot) => `${s.lat.toFixed(6)},${s.lon.toFixed(6)},${s.name}`;

// 주소창 값은 누구나 바꿀 수 있으니 숫자인지, 서울 안인지 확인하고 쓴다
export function parseSpot(v: string): Spot | null {
  const [lat, lon, ...name] = v.split(',');
  const s = { lat: Number(lat), lon: Number(lon), name: name.join(',').slice(0, 60) || '고른 곳' };
  const inSeoul = s.lat >= 37.41 && s.lat <= 37.72 && s.lon >= 126.76 && s.lon <= 127.19;
  return inSeoul ? s : null;
}

// 직선거리로 어림한 시간 (대여소·정류장을 고를 때만 쓰고, 고른 뒤에는 카카오 경로로 다시 잰다)
const walkEst = (a: LatLon, b: LatLon) => ((distanceKm(a, b) * ASSUME.detour) / ASSUME.walkKmh) * 60;
const rideEst = (a: LatLon, b: LatLon) => ((distanceKm(a, b) * ASSUME.detour) / ASSUME.bikeKmh) * 60;

// 기울기 g에 따라 평지보다 시간이 몇 배 걸리는지
// 걷기: 토블러 공식(걷는 속도 = 6·e^(-3.5·|g+0.05|))을 평지 속도로 나눈 값의 역수. 살짝 내리막(-5%)이 가장 빠르다
const walkFactor = (g: number) => Math.exp(3.5 * (Math.abs(g + 0.05) - 0.05));
// 자전거: 오르막 1%마다 15%씩 더 걸리고, 내리막은 최대 25%까지 빨라진다
// shortcut: 계수는 임시 값이다. 따릉이 대여이력에서 오르막·내리막 방향의 시간 차이를 분석한 뒤 맞춘다
const bikeFactor = (g: number) => (g > 0 ? 1 + 15 * g : 1 / Math.min(1.25, 1 - 5 * g));

// 경로 시간(분) = 카카오 거리 ÷ 평지 속도 × 기울기 보정 (조각 길이로 가중 평균)
function minutes(route: Route, prof: Profile, kmh: number, factor: (g: number) => number) {
  const km = prof.pieces.reduce((s, p) => s + p.km, 0);
  const f = km > 0 ? prof.pieces.reduce((s, p) => s + p.km * factor(p.grade), 0) / km : 1;
  return (route.distanceM / 1000 / kmh) * 60 * f;
}

// 빌리는 대여소와 반납하는 대여소 고르기
async function pickStations(from: Spot, to: Spot) {
  const R = ASSUME.stationRadiusM;
  const [nearA, nearB] = await Promise.all([stationsNear(from.lat, from.lon, R), stationsNear(to.lat, to.lon, R)]);
  const byDist = (p: LatLon) => (x: BikeStation, y: BikeStation) => distanceKm(p, x) - distanceKm(p, y);
  const nearest = [...nearA].sort(byDist(from))[0] ?? null; // 출발지에서 가장 가까운 대여소 (자전거가 없을 수도 있음)
  if (!nearB.length) return { start: null, end: null, nearest, altExtra: null, reason: `도착지 ${R}m 안에 따릉이 대여소가 없어요` };

  // 빌리는 곳과 반납하는 곳을 짝지어 '걷기 + 대여·반납 + 타기 + 걷기' 합이 가장 짧은 짝을 고른다
  // 빌리는 곳은 자전거가 있는 대여소만 (0대인 대여소는 빼고, 다른 대여소까지 걷는 시간을 넣는다)
  // shortcut: 반납 자리가 꽉 찼는지는 보지 않는다. 거치대 수 자료가 정확하지 않아서다
  const pairs = nearA
    .filter((s) => s.bikes > 0)
    .flatMap((s) =>
      nearB
        .filter((e) => e.station_id !== s.station_id)
        .map((e) => ({ s, e, total: walkEst(from, s) + ASSUME.bikeDockMin + rideEst(s, e) + walkEst(e, to) })),
    )
    .sort((a, b) => a.total - b.total);
  if (!pairs.length) {
    const reason = !nearA.length
      ? `출발지 ${R}m 안에 따릉이 대여소가 없어요`
      : nearA.some((s) => s.bikes > 0)
        ? '빌릴 대여소와 반납할 대여소가 같은 곳뿐이라 따릉이로 갈 수 없어요'
        : `출발지 ${R}m 안 대여소에 자전거가 없어요`;
    return { start: null, end: null, nearest, altExtra: null, reason };
  }
  const best = pairs[0];
  // 걸어가 보니 자전거가 없어졌을 때: 빈 대여소에서 다른 대여소까지 더 걸어가서 빌리는 경우 중 가장 빠른 것이 몇 분 더 걸리는지
  // (둘 다 직선거리 어림이라 빼기만 하면 기준이 같다. 그 차이를 카카오 경로로 잰 '늦으면' 시간에 더한다)
  const alts = pairs
    .filter((p) => p.s.station_id !== best.s.station_id)
    .map((p) => walkEst(from, best.s) + walkEst(best.s, p.s) + ASSUME.bikeDockMin + rideEst(p.s, p.e) + walkEst(p.e, to));
  return { start: best.s, end: best.e, nearest, altExtra: alts.length ? Math.min(...alts) - best.total : null, reason: '' };
}

export type BikeResult =
  | { ok: false; reason: string; nearest: BikeStation | null }
  | {
      ok: true;
      start: BikeStation;
      end: BikeStation;
      nearest: BikeStation | null;
      walkTo: Leg;
      ride: Leg;
      walkFrom: Leg;
      totalMin: number;
      slowTotalMin: number;
      risky: boolean; // 자전거가 lowStock보다 적어 도착 전에 없어질 수 있음
      altIncluded: boolean; // '늦으면' 시간에 다른 대여소까지 더 걷는 시간을 더했는지
    };

export type BusPlan = {
  route: string;
  fromStop: string;
  toStop: string;
  stops: number;
  walkToMin: number;
  waitMin: number | null; // 정류장에 도착해서 버스를 기다리는 시간 (실시간 정보가 없으면 null)
  rideMin: number;
  rideSource: 'API 예측' | '거리÷속도';
  walkFromMin: number;
  totalMin: number | null;
  walkRouted: boolean; // 걷는 시간을 카카오 경로로 쟀는지 (아니면 직선거리 어림)
  arrivalFailed: boolean; // 탈 정류장의 실시간 도착 정보를 못 받았는지
};

type BusOption = BusCandidate & {
  walkTo: number;
  walkFrom: number;
  score: number;
  arrA?: StationArrival;
  arrB?: StationArrival;
  arrFailed?: boolean;
};

// 노선마다 걷기 + 타고 가기가 가장 짧은 정류장 쌍 하나만 남긴다
function bestPerRoute(cands: BusCandidate[], from: LatLon, to: LatLon, straightKm: number) {
  const best = new Map<string, BusOption>();
  for (const c of cands) {
    const rideKm = c.ride_m / 1000;
    // 한 바퀴 돌아가는 경우처럼 직선거리보다 너무 먼 경로는 뺀다
    if (!(rideKm > 0) || rideKm > straightKm * 3) continue;
    const walkTo = walkEst(from, { lat: c.lat_a, lon: c.lon_a });
    const walkFrom = walkEst({ lat: c.lat_b, lon: c.lon_b }, to);
    const score = walkTo + walkFrom + (rideKm / ASSUME.busKmh) * 60;
    const prev = best.get(c.route_id);
    if (!prev || score < prev.score) best.set(c.route_id, { ...c, walkTo, walkFrom, score });
  }
  return [...best.values()].sort((x, y) => x.score - y.score);
}

// 버스 상태가 이러면 예측 시간이 멈춰 있거나(이미 지나간 차의 값, 새벽에 고정된 값) 쉬는 시간이 빠져 있어 믿을 수 없다
// 운행종료: 오늘 운행 끝, 회차대기: 종점에서 돌아 나오기 전 쉬는 중, 출발대기: 차고지에서 출발 전
const unusable = (msg: string | undefined) => /운행종료|회차대기|출발대기/.test(msg ?? '');

// 걸어서 정류장에 닿은 뒤 탈 수 있는 첫 버스 (이미 지나간 버스, 닿기 1분 안에 오는 버스는 못 탄다고 본다)
// 첫 번째 버스가 위 상태면 뒤따르는 두 번째 버스도 아직 출발 전이거나 쉬는 중이라 이 정류장 정보는 쓰지 않는다
// shortcut: 회차 지점에서 쉬는 버스도 회차대기 구간을 지난 정류장에서는 '17분후[8번째 전]' 같은 보통 글로 와서 다 거르지 못한다.
// 회차 지점 순번과 '[N번째 전]'을 비교하면 거를 수 있다(채점 뒤에 검토)
function catchableBus(item: StationArrival | undefined, walkToMin: number) {
  if (!item || unusable(item.arrmsg1)) return null;
  const walkSec = (walkToMin + ASSUME.busCatchMin) * 60;
  const buses = [{ veh: item.vehId1, sec: Number(item.traTime1) }];
  if (!unusable(item.arrmsg2)) buses.push({ veh: item.vehId2, sec: Number(item.traTime2) });
  return buses.find((b) => b.veh && b.veh !== '0' && b.sec > 0 && b.sec >= walkSec) ?? null;
}

// 걷는 시간이 정해지면 탈 수 있는 버스, 기다리는 시간, 타는 시간, 합계를 계산한다
function evalBus(o: BusOption, walkTo: number, walkFrom: number, walkRouted: boolean): BusPlan {
  // 회차 지점을 지나는 정류장 쌍은 findBusCandidates에서 뺐지만, 방향이 한 번도 안 바뀌는 노선(앱이 쓰는 노선 중 25개: 순환 23, 한쪽으로만 가는 출퇴근 2)도 있어서
  // 내릴 정류장이 '회차대기'면(사이에 종점이 있어 쉬었다 옴) 이 노선은 '지금 탈 수 있는 버스 정보 없음'으로 둔다
  const bus = /회차대기/.test(o.arrB?.arrmsg1 ?? '') ? null : catchableBus(o.arrA, walkTo);
  // 같은 차량이 도착 정류장에 닿는 예측 시각에서 출발 정류장 예측 시각을 빼면 타고 가는 시간이 나온다
  let rideMin = (o.ride_m / 1000 / ASSUME.busKmh) * 60;
  let rideSource: BusPlan['rideSource'] = '거리÷속도';
  const atB = o.arrB;
  if (bus && atB) {
    const secB = atB.vehId1 === bus.veh ? Number(atB.traTime1) : atB.vehId2 === bus.veh ? Number(atB.traTime2) : 0;
    if (secB > bus.sec) {
      rideMin = (secB - bus.sec) / 60;
      rideSource = 'API 예측';
    }
  }
  const waitMin = bus ? bus.sec / 60 - walkTo : null;
  return {
    route: o.route_nm,
    fromStop: o.nm_a,
    toStop: o.nm_b,
    stops: o.seq_b - o.seq_a,
    walkToMin: walkTo,
    waitMin,
    rideMin,
    rideSource,
    walkFromMin: walkFrom,
    totalMin: waitMin === null ? null : walkTo + waitMin + rideMin + walkFrom,
    walkRouted,
    arrivalFailed: o.arrFailed ?? false,
  };
}

// 노선 전체 길 좌표에서 탄 정류장~내린 정류장 사이만 잘라낸다
// 순환 노선은 같은 곳을 두 번 지나므로, 두 정류장 근처(150m)를 지나는 구간 중 가장 짧은 구간을 고른다
function clipPath(path: Path, a: LatLon, b: LatLon): Path | null {
  const near = (p: LatLon) => path.flatMap((q, i) => (distanceKm(p, { lat: q[0], lon: q[1] }) < 0.15 ? [i] : []));
  const bs = near(b);
  let best: [number, number] | null = null;
  for (const i of near(a)) {
    const j = bs.find((x) => x > i);
    if (j !== undefined && (!best || j - i < best[1] - best[0])) best = [i, j];
  }
  return best ? [[a.lat, a.lon], ...path.slice(best[0], best[1] + 1), [b.lat, b.lon]] : null;
}

// 두 곳 근처를 함께 지나는 노선 중 지금 탈 수 있는 노선 3개와 실시간 도착 정보
async function busOptions(from: LatLon, to: LatLon, straightKm: number, nowMs: number) {
  const routes = bestPerRoute(await findBusCandidates(from, to, ASSUME.stopRadiusM), from, to, straightKm);
  if (!routes.length) return { options: [] as BusOption[], error: null, allFailed: false };

  // 정류소 도착 정보는 하루 1,000번이라 정류장 6곳까지만 조회한다. 한 번 조회하면 그 정류장에 서는 모든 노선의 도착 정보가 오므로
  // 점수 순서로 노선을 보며 정류장을 모으고, 이미 모은 정류장끼리 다니는 노선은 추가 호출 없이 같이 본다
  // 새벽(0~3시)엔 심야버스(N…)를 앞에, 낮(6~22시)엔 뒤에 두고 모은다. 안 하면 지금 안 다니는 노선이 정류장 6곳을 먼저 채운다
  const hour = new Date(nowMs + 9 * 3600_000).getUTCHours(); // 한국 시각
  const late = (r: { route_nm: string }) => (/^N\d/.test(r.route_nm) ? (hour < 4 ? -1 : hour >= 6 && hour < 23 ? 1 : 0) : 0);
  const arsIds: string[] = [];
  for (const r of [...routes].sort((a, b) => late(a) - late(b))) {
    const add = [...new Set([r.ars_a, r.ars_b])].filter((id) => !arsIds.includes(id));
    if (arsIds.length + add.length <= 6) arsIds.push(...add);
  }
  const results = await Promise.allSettled(arsIds.map((id) => getStationArrivals(id)));
  const arrivals = new Map(arsIds.map((id, i) => [id, results[i]]));
  const failed = results.find((r) => r.status === 'rejected');
  // 순환·회차 노선은 같은 정류장을 두 번 지나서 같은 노선 항목이 두 개 온다 → 노선 ID와 정류장 순번으로 찾는다
  const at = (ars: string, routeId: string, seq: number) => {
    const res = arrivals.get(ars);
    return res?.status === 'fulfilled' ? res.value.find((x) => x.busRouteId === routeId && Number(x.staOrd) === seq) : undefined;
  };

  const looked: BusOption[] = routes
    .filter((r) => arsIds.includes(r.ars_a) && arsIds.includes(r.ars_b))
    .map((r) => ({
      ...r,
      arrA: at(r.ars_a, r.route_id, r.seq_a),
      arrB: at(r.ars_b, r.route_id, r.seq_b),
      arrFailed: arrivals.get(r.ars_a)?.status === 'rejected',
    }));
  // 지금 탈 수 있는 노선을 앞에 두고 3개만 남긴다. 새벽엔 운행이 끝난 낮 노선 대신 심야버스가, 낮엔 N버스 대신 다니는 노선이 남는다
  // (여기서는 걷는 시간을 직선거리로 어림하고, 남긴 3개는 뒤에서 카카오 경로로 다시 잰다)
  const est = (o: BusOption) => evalBus(o, o.walkTo, o.walkFrom, false).totalMin ?? Infinity;
  const options = looked.sort((x, y) => est(x) - est(y) || x.score - y.score).slice(0, 3);
  const error = failed ? String((failed as PromiseRejectedResult).reason?.message ?? failed) : null;
  return { options, error, allFailed: results.every((r) => r.status === 'rejected') };
}

// 출발지 → 도착지: '걷기-따릉이-걷기'와 '걷기-버스-걷기' 두 경로를 계산한다
export async function compareSpots(from: Spot, to: Spot, nowMs: number) {
  const straightKm = distanceKm(from, to);
  const [pick, bus] = await Promise.all([pickStations(from, to), busOptions(from, to, straightKm, nowMs)]);
  const d = ASSUME.detour;
  const opts = bus.options;
  // 버스 노선 3개 모두 정류장까지 걷는 길을 카카오로 잰다 (노선끼리 같은 기준으로 비교). 같은 정류장은 한 번만
  const toStops = [...new Map(opts.map((o) => [o.ars_a, { lat: o.lat_a, lon: o.lon_a }])).entries()];
  const fromStops = [...new Map(opts.map((o) => [o.ars_b, { lat: o.lat_b, lon: o.lon_b }])).entries()];

  // 카카오 경로를 한꺼번에 요청한다 (따릉이 걷기 2 + 자전거 1, 버스 걷기 2~6). 하루 무료 한도는 도보·자전거 각 1,000번
  // 노선 모양은 1등이 정해지기 전에 세 노선 모두 받아 둔다 (노선마다 하루 캐시)
  const [bWalkTo, bRide, bWalkFrom, uTo, uFrom, shapes] = await Promise.all([
    pick.start ? getRoute('walk', from, pick.start, d) : null,
    pick.start && pick.end ? getRoute('bicycle', pick.start, pick.end, d) : null,
    pick.start && pick.end ? getRoute('walk', pick.end, to, d) : null,
    Promise.all(toStops.map(([, p]) => getRoute('walk', from, p, d))),
    Promise.all(fromStops.map(([, p]) => getRoute('walk', p, to, d))),
    Promise.all(opts.map((o) => getRoutePath(o.route_id).catch(() => null))),
  ]);

  // 고도는 모든 경로를 한 번에 받는다
  const present = [bWalkTo, bRide, bWalkFrom, ...uTo, ...uFrom].filter((r): r is Route => r !== null);
  const profs = await getProfiles(present.map((r) => r.path));
  const leg = (r: Route, kmh: number, factor: (g: number) => number): Leg => {
    const prof = profs[present.indexOf(r)];
    return { route: r, prof, min: minutes(r, prof, kmh, factor) };
  };

  let bike: BikeResult = { ok: false, reason: pick.reason, nearest: pick.nearest };
  if (pick.start && pick.end && bWalkTo && bRide && bWalkFrom) {
    const walkTo = leg(bWalkTo, ASSUME.walkKmh, walkFactor);
    const ride = leg(bRide, ASSUME.bikeKmh, bikeFactor);
    const walkFrom = leg(bWalkFrom, ASSUME.walkKmh, walkFactor);
    const fixed = walkTo.min + ASSUME.bikeDockMin + walkFrom.min;
    const slow = fixed + minutes(ride.route, ride.prof, ASSUME.bikeSlowKmh, bikeFactor);
    const risky = pick.start.bikes < ASSUME.lowStock;
    const altIncluded = risky && pick.altExtra !== null;
    // 자전거가 1~2대면 걸어가는 사이 없어질 수 있다 → '늦으면'(천천히 탈 때)에 빈 대여소에서 다른 대여소까지 더 걷는 시간을 더한다
    // shortcut: 더 걷는 시간은 카카오 경로 대신 직선거리로 어림한다. '3분 안에 없어질 확률' 판단도 아직 없다
    bike = {
      ok: true,
      start: pick.start,
      end: pick.end,
      nearest: pick.nearest,
      walkTo,
      ride,
      walkFrom,
      totalMin: fixed + ride.min,
      slowTotalMin: slow + (altIncluded ? pick.altExtra! : 0),
      risky,
      altIncluded,
    };
  }

  // 버스: 노선마다 카카오로 잰 걷는 시간으로 계산해서, 지금 탈 수 있고 빨리 도착하는 노선이 앞에 오게 정렬한다
  const walkToLeg = new Map(toStops.map(([id], i) => [id, leg(uTo[i], ASSUME.walkKmh, walkFactor)]));
  const walkFromLeg = new Map(fromStops.map(([id], i) => [id, leg(uFrom[i], ASSUME.walkKmh, walkFactor)]));
  const ranked = opts
    .map((o, i) => {
      const [wTo, wFrom] = [walkToLeg.get(o.ars_a)!, walkFromLeg.get(o.ars_b)!];
      return { o, shape: shapes[i], wTo, wFrom, plan: evalBus(o, wTo.min, wFrom.min, !wTo.route.estimated && !wFrom.route.estimated) };
    })
    .sort((x, y) => (x.plan.totalMin ?? Infinity) - (y.plan.totalMin ?? Infinity));
  const top = ranked[0];

  // 지도에는 맨 위 노선을 그린다. 버스 길은 노선 좌표를 잘라 도로를 따라 그리고, 못 받으면 정류장끼리 직선으로 잇는다
  let busPath: Path = [];
  if (top) {
    const { o } = top;
    busPath =
      (top.shape && clipPath(top.shape, { lat: o.lat_a, lon: o.lon_a }, { lat: o.lat_b, lon: o.lon_b })) ||
      (await busStopsBetween(o.route_id, o.seq_a, o.seq_b).catch(() => [])).map((p): [number, number] => [p.lat, p.lon]);
  }

  return {
    straightKm,
    bike,
    bus: {
      plans: ranked.map((r) => r.plan),
      error: bus.error,
      allFailed: bus.allFailed,
      walkTo: top?.wTo ?? null,
      walkFrom: top?.wFrom ?? null,
      path: busPath,
    },
  };
}

// 같은 출발·도착은 같은 30초 구간(slot) 안에서 계산 결과를 다시 쓴다. 검색창에 글자를 칠 때마다 페이지가 다시 그려져도
// 카카오(도보·자전거 하루 각 1,000번)와 버스 도착 정보(하루 1,000번) 한도를 쓰지 않게 하려는 것
// slot을 캐시 키에 넣어 버스 도착 시간이 30초보다 오래 묵지 않게 한다. 시각(새벽·낮 구분)도 slot에서 얻는다
// shortcut: 서버 메모리 캐시라 인스턴스가 바뀌면 다시 계산한다. 사용자가 많아지면 'use cache: remote'로 바꾼다
async function compareSpotsCached(from: Spot, to: Spot, slot: number) {
  'use cache';
  cacheLife({ stale: 30, revalidate: 30, expire: 60 });
  return compareSpots(from, to, slot * 30_000);
}

// 화면에서 부르는 함수: 지금 시각으로 30초 구간 번호를 만들어 캐시된 계산을 부른다
// 지금 시각은 요청마다 달라야 하므로 connection()으로 요청 시점에 계산한다고 알린 뒤 읽는다
export async function compareNow(from: Spot, to: Spot) {
  await connection();
  return compareSpotsCached(from, to, Math.floor(Date.now() / 30_000));
}
