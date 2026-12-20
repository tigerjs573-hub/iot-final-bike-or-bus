// 경로의 오르막·내리막: 경로를 일정 간격으로 잘라 조각마다 시작·끝 고도를 재고 기울기를 구한다
// 고도는 Open-Meteo Elevation API (키 필요 없음, 한 번에 100곳까지, 약 90m 해상도 지형 자료)
import { distanceKm, type Path } from './kakao';

export type Piece = { path: Path; km: number; grade: number }; // grade: 기울기 (0.05 = 100m 가서 5m 오름)
export type Profile = { pieces: Piece[]; ascentM: number; descentM: number; ok: boolean }; // ok: 고도를 받았는지

const distM = (a: [number, number], b: [number, number]) => distanceKm({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] }) * 1000;

// 경로를 stepM 미터마다 잘라 조각 목록으로 만든다. 자르는 곳은 선분 위에서 비율로 찾는다
function cut(path: Path, stepM: number): Path[] {
  const out: Path[] = [];
  let cur: Path = [path[0]];
  let left = stepM; // 이번 조각을 채우려면 남은 거리
  for (let i = 1; i < path.length; i++) {
    let a = path[i - 1];
    const b = path[i];
    let d = distM(a, b);
    while (d > 0 && d >= left) {
      const t = left / d;
      const mid: [number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      cur.push(mid);
      out.push(cur);
      cur = [mid];
      a = mid;
      d -= left;
      left = stepM;
    }
    left -= d;
    cur.push(b);
  }
  // 남은 꼬리가 5m보다 짧으면 앞 조각에 붙인다
  if (out.length && stepM - left < 5) out[out.length - 1].push(...cur.slice(1));
  else out.push(cur);
  return out;
}

const flat = (path: Path): Profile => ({ pieces: [{ path, km: 0, grade: 0 }], ascentM: 0, descentM: 0, ok: false });

// 여러 경로의 고도를 한 번의 요청으로 받는다 (Open-Meteo는 한 번에 100곳까지)
// 경로마다 '길이÷간격' 조각에 시작점과 남은 꼬리 조각이 하나씩 더 생기므로 경로당 2곳씩 빼고 간격을 정한다
export async function getProfiles(paths: Path[]): Promise<Profile[]> {
  const lengths = paths.map((p) => p.slice(1).reduce((s, q, i) => s + distM(p[i], q), 0));
  const stepM = Math.max(50, lengths.reduce((s, x) => s + x, 0) / (100 - 2 * paths.length));
  const cuts = paths.map((p) => cut(p, stepM));
  const samples = cuts.flatMap((cs) => [cs[0][0], ...cs.map((c) => c[c.length - 1])]);

  let elev: number[];
  try {
    if (samples.length > 100) throw new Error('고도를 잴 곳이 100곳을 넘어요');
    const qs = new URLSearchParams({
      latitude: samples.map((s) => s[0].toFixed(5)).join(','),
      longitude: samples.map((s) => s[1].toFixed(5)).join(','),
    });
    const res = await fetch(`https://api.open-meteo.com/v1/elevation?${qs}`, { signal: AbortSignal.timeout(4000) });
    elev = (await res.json()).elevation;
    if (!Array.isArray(elev) || elev.length !== samples.length) throw new Error('고도 개수가 맞지 않아요');
  } catch {
    return paths.map(flat);
  }

  let k = 0;
  return cuts.map((cs) => {
    let z0 = elev[k++];
    let ascentM = 0;
    let descentM = 0;
    const pieces = cs.map((path) => {
      const z1 = elev[k++];
      const km = path.slice(1).reduce((s, q, i) => s + distM(path[i], q), 0) / 1000;
      const dz = z1 - z0;
      z0 = z1;
      if (dz > 0) ascentM += dz;
      else descentM -= dz;
      // 짧은 조각은 고도 오차가 기울기를 부풀리므로 0으로 보고, 나머지도 ±15%에서 자른다
      const grade = km < 0.02 ? 0 : Math.max(-0.15, Math.min(0.15, dz / (km * 1000)));
      return { path, km, grade };
    });
    return { pieces, ascentM, descentM, ok: true };
  });
}
