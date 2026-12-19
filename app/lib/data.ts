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

export async function getBikeStation(id: string) {
  const [station] = await sql<BikeStation[]>`
    SELECT station_id, name, lat, lon, rack_tot, bikes, updated_at,
      extract(epoch FROM now() - updated_at)::float / 60 AS age_min
    FROM bike_stations
    WHERE station_id = ${id}
  `;
  return station;
}

// 위도·경도 기준 약 m미터 사각형 (위도 1도 ≈ 111km, 서울에서 경도 1도 ≈ 88km)
function box(lat: number, lon: number, m: number) {
  return { lat1: lat - m / 111000, lat2: lat + m / 111000, lon1: lon - m / 88000, lon2: lon + m / 88000 };
}

// 출발 대여소에 자전거가 없을 때 가까운 다른 대여소 (자전거 있는 곳)
export async function nearbyBikeStations(lat: number, lon: number, excludeId: string, m = 500) {
  const b = box(lat, lon, m);
  return sql<BikeStation[]>`
    SELECT station_id, name, lat, lon, rack_tot, bikes, updated_at,
      extract(epoch FROM now() - updated_at)::float / 60 AS age_min
    FROM bike_stations
    WHERE lat BETWEEN ${b.lat1} AND ${b.lat2} AND lon BETWEEN ${b.lon1} AND ${b.lon2}
      AND bikes > 0 AND station_id <> ${excludeId}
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
