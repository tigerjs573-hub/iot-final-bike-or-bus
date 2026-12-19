// data/route_stations_all.csv(노선별 정류장 순서)를 Neon DB의 bus_route_stations 테이블에 올린다 (한 번만)
// 먼저 /seed로 테이블을 만들어 두어야 한다. 실행: node scripts/load-route-stations.mjs
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

process.loadEnvFile('.env.local');
const sql = postgres(process.env.POSTGRES_URL, { ssl: 'require' });

// 따옴표로 감싼 칸("a,b" 또는 "a""b")까지 읽는 CSV 한 줄 나누기
function splitCsvLine(line) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { cells.push(cur); cur = ''; }
    else cur += ch;
  }
  cells.push(cur);
  return cells;
}
console.assert(JSON.stringify(splitCsvLine('a,"b,c","d""e",')) === '["a","b,c","d\\"e",""]', 'CSV 나누기 점검 실패');

const [header, ...lines] = readFileSync('data/route_stations_all.csv', 'utf8').trim().split('\n');
const cols = splitCsvLine(header);
const num = (v) => (v.trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const rows = lines.map((line) => {
  const c = Object.fromEntries(splitCsvLine(line).map((v, i) => [cols[i], v]));
  return {
    route_id: c.route_id, route_nm: c.route_nm, route_type: c.route_type, seq: Number(c.seq),
    station: c.station, ars_id: c.ars_id.trim() || null, station_nm: c.station_nm, direction: c.direction,
    gps_x: num(c.gps_x), gps_y: num(c.gps_y), full_sect_dist: num(c.full_sect_dist),
  };
});

// 여러 번 실행해도 같은 행은 한 번만 들어가게 한다
for (let i = 0; i < rows.length; i += 2000) {
  await sql`INSERT INTO bus_route_stations ${sql(rows.slice(i, i + 2000))} ON CONFLICT (route_id, seq) DO NOTHING`;
}
const [{ n }] = await sql`SELECT count(*)::int AS n FROM bus_route_stations`;
console.log(`CSV ${rows.length}행 → DB bus_route_stations ${n}행`);
await sql.end();
