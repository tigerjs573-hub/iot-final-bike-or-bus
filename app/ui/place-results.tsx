import Link from 'next/link';
import { searchBikeStations } from '@/app/lib/data';
import { searchPlaces, type Place } from '@/app/lib/kakao';
import { encodeSpot } from '@/app/lib/compare';

// 주소창 값: 고른 출발·도착(from, to)과 칸마다 치는 중인 검색어(fq, tq)
export type Params = { from: string; to: string; fq: string; tq: string };

// 출발(또는 도착) 칸 바로 밑에 뜨는 연관 장소 목록. 하나를 누르면 그 칸의 장소로 정하고 그 칸의 검색어는 지운다
export default async function PlaceResults({ field, current }: { field: 'from' | 'to'; current: Params }) {
  const q = field === 'from' ? 'fq' : 'tq';
  const query = current[q];
  if (!query) return null;
  let places: Place[];
  let note = '';
  try {
    places = await searchPlaces(query);
  } catch {
    // 카카오 검색이 안 되면(키 없음, 한도 초과 등) 따릉이 대여소 이름으로 찾는다
    const stations = await searchBikeStations(query).catch(() => null);
    if (!stations) return <p className="mt-1 text-sm text-red-600">지금은 검색이 안 돼요. 잠시 뒤 다시 시도해 주세요.</p>;
    places = stations.map((s) => ({ name: `${s.name} 대여소`, address: `따릉이 자전거 ${s.bikes}대`, lat: s.lat, lon: s.lon }));
    note = '장소 검색이 잠시 안 돼서 따릉이 대여소 이름으로 찾았어요.';
  }
  if (!places.length)
    return (
      <p className="mt-1 text-sm text-gray-500">
        {note ? `장소 검색이 잠시 안 되고, 따릉이 대여소 이름에도 "${query}"이(가) 없어요.` : `서울에서 "${query}"을(를) 찾지 못했어요.`}
      </p>
    );

  const hrefFor = (p: Place) =>
    `/?${new URLSearchParams(Object.entries({ ...current, [field]: encodeSpot(p), [q]: '' }).filter(([, v]) => v))}`;
  return (
    <>
      {note && <p className="mt-1 text-xs text-amber-700">{note}</p>}
      <ul className="mt-1 divide-y divide-gray-100 overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
        {places.map((p) => (
          <li key={`${p.name}-${p.lat}-${p.lon}`}>
            {/* replace: 치던 기록(?fq=)을 고른 결과로 바꾼다. 그래서 뒤로 가기 한 번이면 치기 전 화면(보던 비교)으로 돌아간다 */}
            <Link replace href={hrefFor(p)} className="block px-4 py-2 hover:bg-gray-50">
              <p className="truncate text-sm font-medium">{p.name}</p>
              <p className="truncate text-xs text-gray-500">{p.address}</p>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
