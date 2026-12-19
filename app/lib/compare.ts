import { findBusCandidates, nearbyBikeStations, type BikeStation, type BusCandidate } from './data';
import { getStationArrivals, type StationArrival } from './bus-api';

// 임시 값: 버스 수집 데이터와 따릉이 대여이력 분석이 끝나면 실제 값으로 바꾼다
export const ASSUME = {
  detour: 1.3, // 직선거리 → 실제로 다니는 길 거리
  walkKmh: 4.5,
  bikeKmh: 13, // 따릉이 보통 속도
  bikeSlowKmh: 10, // 따릉이가 느린 경우 (지각 위험 계산용)
  bikeDockMin: 1, // 대여·반납에 드는 시간
  lowStock: 5, // 자전거가 이보다 적으면 걸어가는 사이 없어질 수 있다고 본다
  altRadiusM: 1000, // 자전거가 없을 때 다른 대여소를 찾는 거리
  busKmh: 15, // 정차 시간을 포함한 버스 속도 (API 예측을 못 구했을 때만 사용)
};

// 두 지점 사이 직선거리 (km, 하버사인 공식)
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

const walkMin = (km: number) => ((km * ASSUME.detour) / ASSUME.walkKmh) * 60;

export type BikePlan = {
  startName: string; // 실제로 자전거를 빌리는 대여소
  startBikes: number;
  walkToMin: number; // 출발 대여소에 자전거가 없어 다른 대여소까지 걷는 시간
  rideMin: number;
  totalMin: number | null; // 1km 안에 자전거가 하나도 없으면 null
  slowTotalMin: number | null;
  risky: boolean; // 자전거가 1~4대라 도착 전에 없어질 수 있음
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
};

const rideMin = (s: BikeStation, to: BikeStation, kmh: number) =>
  ((distanceKm(s.lat, s.lon, to.lat, to.lon) * ASSUME.detour) / kmh) * 60;

// 11번 문서의 3단계 재고 규칙: 0대면 다른 대여소에서 다시 계산, 1~4대면 '늦으면'에 다른 대여소까지 걷는 경우를 넣음
// shortcut: 1~4대일 때 '3분 안에 없어질 확률 10% 이상' 판단 없이 항상 위험으로 본다. 따릉이 재고 기록 분석 뒤 확률로 바꾼다
function planBike(from: BikeStation, to: BikeStation, nearby: BikeStation[]): BikePlan {
  const viaAlt = nearby
    .filter((s) => s.station_id !== to.station_id)
    .map((s) => {
      const walk = walkMin(distanceKm(from.lat, from.lon, s.lat, s.lon));
      const ride = rideMin(s, to, ASSUME.bikeKmh);
      return { s, walk, ride, total: walk + ASSUME.bikeDockMin + ride };
    })
    .sort((x, y) => x.total - y.total)[0];

  if (from.bikes === 0) {
    if (!viaAlt) return { startName: from.name, startBikes: 0, walkToMin: 0, rideMin: 0, totalMin: null, slowTotalMin: null, risky: false };
    return {
      startName: viaAlt.s.name,
      startBikes: viaAlt.s.bikes,
      walkToMin: viaAlt.walk,
      rideMin: viaAlt.ride,
      totalMin: viaAlt.total,
      slowTotalMin: viaAlt.walk + ASSUME.bikeDockMin + rideMin(viaAlt.s, to, ASSUME.bikeSlowKmh),
      risky: false,
    };
  }
  const ride = rideMin(from, to, ASSUME.bikeKmh);
  const slow = rideMin(from, to, ASSUME.bikeSlowKmh) + ASSUME.bikeDockMin;
  const risky = from.bikes < ASSUME.lowStock;
  return {
    startName: from.name,
    startBikes: from.bikes,
    walkToMin: 0,
    rideMin: ride,
    totalMin: ride + ASSUME.bikeDockMin,
    slowTotalMin: risky && viaAlt ? Math.max(slow, viaAlt.total) : slow,
    risky,
  };
}

// 노선마다 걷기 + 타고 가기가 가장 짧은 정류장 쌍 하나만 남긴다
function bestPerRoute(cands: BusCandidate[], from: BikeStation, to: BikeStation, straightKm: number) {
  const best = new Map<string, BusCandidate & { walkTo: number; walkFrom: number; score: number }>();
  for (const c of cands) {
    const rideKm = c.ride_m / 1000;
    // 한 바퀴 돌아가는 경우처럼 직선거리보다 너무 먼 경로는 뺀다
    if (!(rideKm > 0) || rideKm > straightKm * 3) continue;
    const walkTo = walkMin(distanceKm(from.lat, from.lon, c.lat_a, c.lon_a));
    const walkFrom = walkMin(distanceKm(c.lat_b, c.lon_b, to.lat, to.lon));
    const score = walkTo + walkFrom + (rideKm / ASSUME.busKmh) * 60;
    const prev = best.get(c.route_id);
    if (!prev || score < prev.score) best.set(c.route_id, { ...c, walkTo, walkFrom, score });
  }
  return [...best.values()].sort((x, y) => x.score - y.score);
}

// 걸어서 정류장에 닿은 뒤 탈 수 있는 첫 버스 (이미 지나간 버스는 못 탄다)
function catchableBus(item: StationArrival | undefined, walkToMin: number) {
  if (!item || item.arrmsg1?.includes('운행종료')) return null;
  const walkSec = walkToMin * 60;
  const buses = [
    { veh: item.vehId1, sec: Number(item.traTime1) },
    { veh: item.vehId2, sec: Number(item.traTime2) },
  ];
  return buses.find((b) => b.veh && b.veh !== '0' && b.sec > 0 && b.sec >= walkSec) ?? null;
}

async function planBus(from: BikeStation, to: BikeStation, straightKm: number) {
  const routes = bestPerRoute(await findBusCandidates(from, to), from, to, straightKm).slice(0, 3);
  if (!routes.length) return { plans: [] as BusPlan[], error: null };

  // 같은 정류장은 한 번만 조회한다 (정류소 도착 정보는 하루 1,000번 한도)
  const arsIds = [...new Set(routes.flatMap((r) => [r.ars_a, r.ars_b]))];
  const results = await Promise.allSettled(arsIds.map((id) => getStationArrivals(id)));
  const arrivals = new Map(arsIds.map((id, i) => [id, results[i]]));
  const failed = results.find((r) => r.status === 'rejected');

  const plans = routes.map((r): BusPlan => {
    const at = (ars: string) => {
      const res = arrivals.get(ars);
      return res?.status === 'fulfilled' ? res.value.find((x) => x.rtNm === r.route_nm) : undefined;
    };
    const bus = catchableBus(at(r.ars_a), r.walkTo);
    // 같은 차량이 도착 정류장에 닿는 예측 시각에서 출발 정류장 예측 시각을 빼면 타고 가는 시간이 나온다
    let rideMin = (r.ride_m / 1000 / ASSUME.busKmh) * 60;
    let rideSource: BusPlan['rideSource'] = '거리÷속도';
    const atB = at(r.ars_b);
    if (bus && atB) {
      const secB = atB.vehId1 === bus.veh ? Number(atB.traTime1) : atB.vehId2 === bus.veh ? Number(atB.traTime2) : 0;
      if (secB > bus.sec) {
        rideMin = (secB - bus.sec) / 60;
        rideSource = 'API 예측';
      }
    }
    const waitMin = bus ? bus.sec / 60 - r.walkTo : null;
    return {
      route: r.route_nm,
      fromStop: r.nm_a,
      toStop: r.nm_b,
      stops: r.seq_b - r.seq_a,
      walkToMin: r.walkTo,
      waitMin,
      rideMin,
      rideSource,
      walkFromMin: r.walkFrom,
      totalMin: waitMin === null ? null : r.walkTo + waitMin + rideMin + r.walkFrom,
    };
  });
  // 지금 탈 수 있는 버스가 있는 노선부터, 빨리 도착하는 순서로
  plans.sort((x, y) => (x.totalMin ?? Infinity) - (y.totalMin ?? Infinity));
  return { plans, error: failed ? String((failed as PromiseRejectedResult).reason?.message ?? failed) : null };
}

export async function compareTrip(from: BikeStation, to: BikeStation) {
  const straightKm = distanceKm(from.lat, from.lon, to.lat, to.lon);
  const [bus, nearby] = await Promise.all([
    planBus(from, to, straightKm),
    from.bikes >= ASSUME.lowStock ? Promise.resolve([]) : nearbyBikeStations(from.lat, from.lon, from.station_id, ASSUME.altRadiusM),
  ]);
  return { straightKm, bike: planBike(from, to, nearby), bus };
}
