// 카카오맵 REST API: 장소·주소 검색, 도보·자전거 경로
// REST API 키는 서버에서만 쓴다 (브라우저로 보내지 않음). 검색 결과는 DB에 저장하지 않는다 (카카오 이용 조건)
export type LatLon = { lat: number; lon: number };
export type Place = LatLon & { name: string; address: string };
export type Path = [number, number][]; // [위도, 경도] 목록
export type Route = { distanceM: number; path: Path; estimated: boolean }; // estimated: 카카오 실패로 직선거리로 대신함

// 서울 전체를 덮는 사각형 (왼쪽 아래 경도·위도, 오른쪽 위 경도·위도)
const SEOUL_RECT = '126.76,37.41,127.19,37.72';

async function kakaoGet(path: string, params: Record<string, string>) {
  const key = process.env.KAKAO_REST_API_KEY;
  if (!key) throw new Error('KAKAO_REST_API_KEY가 설정되지 않았어요');
  const res = await fetch(`https://dapi.kakao.com${path}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `KakaoAK ${key}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`카카오 API 오류 ${res.status}`);
  return res.json();
}

type KeywordDoc = { place_name: string; road_address_name: string; address_name: string; x: string; y: string };
type AddressDoc = { address_name: string; road_address: { address_name: string; building_name: string } | null; x: string; y: string };

// 장소 이름(키워드)으로 먼저 찾고, 서울 안 결과가 없으면 주소로 찾는다. 따릉이가 서울에만 있어서 서울만 남긴다
// (검색 사각형이 경기도 일부도 덮어서, 서울을 먼저 걸러야 키워드 결과가 모두 경기도일 때 주소 검색으로 넘어간다)
export async function searchPlaces(query: string): Promise<Place[]> {
  const inSeoul = (p: Place) => p.address.startsWith('서울');
  const kw = await kakaoGet('/v2/local/search/keyword.json', { query, size: '8', rect: SEOUL_RECT });
  let places: Place[] = (kw.documents as KeywordDoc[]).map((d) => ({
    name: d.place_name,
    address: d.road_address_name || d.address_name,
    lat: Number(d.y),
    lon: Number(d.x),
  })).filter(inSeoul);
  if (!places.length) {
    const ad = await kakaoGet('/v2/local/search/address.json', { query, size: '8' });
    places = (ad.documents as AddressDoc[]).map((d) => ({
      name: d.road_address?.building_name || d.road_address?.address_name || d.address_name,
      address: d.road_address?.address_name || d.address_name,
      lat: Number(d.y),
      lon: Number(d.x),
    })).filter(inSeoul);
  }
  return places;
}

// 두 지점 사이 직선거리 (km, 하버사인 공식)
export function distanceKm(a: LatLon, b: LatLon) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

type RouteRes = {
  status: string;
  route: { properties: { totalDistance: number }; legs: { steps: { path: { points: [number, number][] } }[] }[] };
};

// 도로를 따라가는 경로. 실패하면 직선 × 우회 배수로 대신한다 (화면에 '추정'으로 표시)
export async function getRoute(kind: 'walk' | 'bicycle', a: LatLon, b: LatLon, detour: number): Promise<Route> {
  const straight = { distanceM: distanceKm(a, b) * 1000 * detour, path: [[a.lat, a.lon], [b.lat, b.lon]] as Path };
  if (distanceKm(a, b) < 0.02) return { ...straight, estimated: false }; // 20m 안이면 걸을 길이 없다
  try {
    const d: RouteRes = await kakaoGet(`/v2/routing/${kind}`, {
      start_x: String(a.lon),
      start_y: String(a.lat),
      end_x: String(b.lon),
      end_y: String(b.lat),
    });
    // 카카오 좌표는 [경도, 위도] 순서라 [위도, 경도]로 뒤집는다
    const path = d.route.legs.flatMap((l) => l.steps.flatMap((s) => s.path.points.map(([x, y]) => [y, x] as [number, number])));
    if (!path.length) return { ...straight, estimated: d.status !== 'SAME_POINT' };
    return { distanceM: d.route.properties.totalDistance, path: [[a.lat, a.lon], ...path, [b.lat, b.lon]], estimated: false };
  } catch {
    return { ...straight, estimated: true };
  }
}
