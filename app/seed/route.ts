import postgres from 'postgres';
import { connection } from 'next/server';

const sql = postgres(process.env.POSTGRES_URL!, { ssl: 'require' });

// 버스 도착 정보: 정류장마다 다음 버스 두 대의 남은 시간 (API 예측 채점용)
async function createBusArrivals() {
  await sql`
    CREATE TABLE IF NOT EXISTS bus_arrivals (
      collected_at TIMESTAMPTZ NOT NULL,
      route_nm TEXT NOT NULL,
      route_id TEXT NOT NULL,
      sta_ord INT,
      st_id TEXT,
      ars_id TEXT,
      st_nm TEXT,
      veh_id1 TEXT,
      plain_no1 TEXT,
      tra_time1 INT,
      exps1 INT,
      kals1 INT,
      neus1 INT,
      is_arrive1 INT,
      is_last1 INT,
      arrmsg1 TEXT,
      veh_id2 TEXT,
      tra_time2 INT,
      exps2 INT,
      kals2 INT,
      neus2 INT,
      mk_tm TEXT
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS bus_arrivals_route_time ON bus_arrivals (route_nm, collected_at)`;
}

// 버스 위치 정보: 버스마다 구간 순번·구간 안 거리·GPS (시간대별 속도 계산용)
async function createBusPositions() {
  await sql`
    CREATE TABLE IF NOT EXISTS bus_positions (
      collected_at TIMESTAMPTZ NOT NULL,
      route_nm TEXT NOT NULL,
      route_id TEXT NOT NULL,
      veh_id TEXT,
      plain_no TEXT,
      sect_ord INT,
      sect_dist REAL,
      full_sect_dist REAL,
      stop_flag INT,
      is_run INT,
      last_st_id TEXT,
      next_st_id TEXT,
      next_st_tm INT,
      data_tm TIMESTAMPTZ,
      gps_x DOUBLE PRECISION,
      gps_y DOUBLE PRECISION,
      congetion INT
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS bus_positions_route_time ON bus_positions (route_nm, collected_at)`;
}

// 수집 기록: 화면에 "마지막 수집 N분 전"을 보여 주는 데 쓴다
async function createCollectRuns() {
  await sql`
    CREATE TABLE IF NOT EXISTS collect_runs (
      id SERIAL PRIMARY KEY,
      kind TEXT NOT NULL,
      collected_at TIMESTAMPTZ NOT NULL,
      ok_routes INT NOT NULL,
      failed_routes INT NOT NULL,
      summary TEXT
    );
  `;
}

// 따릉이 대여소: 대여소마다 가장 최근 자전거 수 (수집기가 5분마다 덮어쓴다)
async function createBikeStations() {
  await sql`
    CREATE TABLE IF NOT EXISTS bike_stations (
      station_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      lat DOUBLE PRECISION NOT NULL,
      lon DOUBLE PRECISION NOT NULL,
      rack_tot INT,
      bikes INT,
      shared INT,
      updated_at TIMESTAMPTZ NOT NULL
    );
  `;
}

// 버스 노선별 정류장 순서: 출발 정류장에서 탄 버스가 도착 정류장에 서는지 판단하는 데 쓴다
async function createBusRouteStations() {
  await sql`
    CREATE TABLE IF NOT EXISTS bus_route_stations (
      route_id TEXT NOT NULL,
      route_nm TEXT NOT NULL,
      route_type TEXT,
      seq INT NOT NULL,
      station TEXT,
      ars_id TEXT,
      station_nm TEXT,
      direction TEXT,
      gps_x DOUBLE PRECISION,
      gps_y DOUBLE PRECISION,
      full_sect_dist REAL,
      PRIMARY KEY (route_id, seq)
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS bus_route_stations_pos ON bus_route_stations (gps_y, gps_x)`;
}

export async function GET() {
  // 빌드할 때 미리 실행되지 않고, 주소에 접속했을 때만 실행되게 한다
  await connection();
  try {
    await createBusArrivals();
    await createBusPositions();
    await createCollectRuns();
    await createBikeStations();
    await createBusRouteStations();
    return Response.json({ message: 'Tables created successfully' });
  } catch (error) {
    // 자세한 오류는 서버 기록에만 남긴다. 배포 사이트 화면에 DB 주소 같은 내부 정보가 보이지 않게
    console.error(error);
    return Response.json({ error: '테이블을 만들지 못했어요' }, { status: 500 });
  }
}
