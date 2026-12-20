import postgres from 'postgres';

export const sql = postgres(process.env.POSTGRES_URL!, { ssl: 'require' });

export type BikeStation = {
  station_id: string;
  name: string;
  lat: number;
  lon: number;
  rack_tot: number;
  bikes: number;
  updated_at: Date;
  age_min: number; // 마지막 수집 뒤 지난 분
};

// 대여소 이름으로 찾기 (검색창)
export async function searchBikeStations(query: string) {
  return sql<BikeStation[]>`
    SELECT station_id, name, lat, lon, rack_tot, bikes, updated_at,
      extract(epoch FROM now() - updated_at)::float / 60 AS age_min
    FROM bike_stations
    WHERE name ILIKE ${'%' + query + '%'}
    ORDER BY name
    LIMIT 8
  `;
}

// 위도·경도 기준 약 m미터 사각형 (위도 1도 ≈ 111km, 서울에서 경도 1도 ≈ 88km)
function box(lat: number, lon: number, m: number) {
  return { lat1: lat - m / 111000, lat2: lat + m / 111000, lon1: lon - m / 88000, lon2: lon + m / 88000 };
}

// 한 지점 근처의 따릉이 대여소 전부 (자전거 0대인 곳 포함, 고르는 건 compare.ts에서)
export async function stationsNear(lat: number, lon: number, m: number) {
  const b = box(lat, lon, m);
  return sql<BikeStation[]>`
    SELECT station_id, name, lat, lon, rack_tot, bikes, updated_at,
      extract(epoch FROM now() - updated_at)::float / 60 AS age_min
    FROM bike_stations
    WHERE lat BETWEEN ${b.lat1} AND ${b.lat2} AND lon BETWEEN ${b.lon1} AND ${b.lon2}
  `;
}

// 버스가 타는 정류장부터 내리는 정류장까지 지나는 정류장 좌표 (지도에 버스 경로를 그릴 때)
export async function busStopsBetween(routeId: string, seqA: number, seqB: number) {
  return sql<{ lat: number; lon: number }[]>`
    SELECT gps_y AS lat, gps_x AS lon FROM bus_route_stations
    WHERE route_id = ${routeId} AND seq BETWEEN ${seqA} AND ${seqB} AND gps_y IS NOT NULL
    ORDER BY seq
  `;
}

export type BusCandidate = {
  route_id: string;
  route_nm: string;
  seq_a: number;
  ars_a: string;
  nm_a: string;
  lat_a: number;
  lon_a: number;
  seq_b: number;
  ars_b: string;
  nm_b: string;
  lat_b: number;
  lon_b: number;
  ride_m: number;
};

// 출발지 근처 정류장과 도착지 근처 정류장을 둘 다 지나는 노선 (같은 방향: 도착 정류장 순번이 더 큼)
export async function findBusCandidates(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number },
  m = 300,
) {
  const a = box(from.lat, from.lon, m);
  const b = box(to.lat, to.lon, m);
  return sql<BusCandidate[]>`
    WITH a AS (
      SELECT route_id, route_nm, seq, ars_id, station_nm, gps_x, gps_y FROM bus_route_stations
      WHERE gps_y BETWEEN ${a.lat1} AND ${a.lat2} AND gps_x BETWEEN ${a.lon1} AND ${a.lon2} AND ars_id IS NOT NULL
    ), b AS (
      SELECT route_id, seq, ars_id, station_nm, gps_x, gps_y FROM bus_route_stations
      WHERE gps_y BETWEEN ${b.lat1} AND ${b.lat2} AND gps_x BETWEEN ${b.lon1} AND ${b.lon2} AND ars_id IS NOT NULL
    )
    SELECT a.route_id, a.route_nm,
      a.seq AS seq_a, a.ars_id AS ars_a, a.station_nm AS nm_a, a.gps_y AS lat_a, a.gps_x AS lon_a,
      b.seq AS seq_b, b.ars_id AS ars_b, b.station_nm AS nm_b, b.gps_y AS lat_b, b.gps_x AS lon_b,
      (SELECT sum(s.full_sect_dist) FROM bus_route_stations s
        WHERE s.route_id = a.route_id AND s.seq > a.seq AND s.seq <= b.seq)::float AS ride_m
    FROM a JOIN b ON a.route_id = b.route_id AND b.seq > a.seq
  `;
}

// 종류별 마지막 수집 시각 (화면의 "마지막 수집 N분 전")
export async function getLastCollected() {
  return sql<{ kind: string; age_min: number }[]>`
    SELECT kind, extract(epoch FROM now() - max(collected_at))::float / 60 AS age_min
    FROM collect_runs GROUP BY kind
  `;
}
