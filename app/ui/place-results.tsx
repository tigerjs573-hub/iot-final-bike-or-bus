import Link from 'next/link';
import { searchBikeStations } from '@/app/lib/data';
import { searchPlaces, type Place } from '@/app/lib/kakao';
import { encodeSpot } from '@/app/lib/compare';

// 주소 값(query, from, to) 중 하나만 바꾼 링크
function hrefWith(current: Record<string, string>, change: Record<string, string>) {
  const params = new URLSearchParams({ ...current, ...change });
  return `/?${params.toString()}`;
}

export default async function PlaceResults({ query, from, to }: { query: string; from: string; to: string }) {
  if (!query) return null;
  let places: Place[];
  let note = '';
  try {
    places = await searchPlaces(query);
  } catch {
    // 카카오 검색이 안 되면(키 없음, 한도 초과 등) 따릉이 대여소 이름으로 찾는다
    const stations = await searchBikeStations(query).catch(() => null);
    if (!stations) return <p className="mt-3 text-sm text-red-600">지금은 검색이 안 돼요. 잠시 뒤 다시 시도해 주세요.</p>;
    places = stations.map((s) => ({ name: `${s.name} 대여소`, address: `따릉이 자전거 ${s.bikes}대`, lat: s.lat, lon: s.lon }));
    note = '장소 검색이 잠시 안 돼서 따릉이 대여소 이름으로 찾았어요.';
  }
  const current = Object.fromEntries(Object.entries({ query, from, to }).filter(([, v]) => v));
  if (!places.length)
    return (
      <p className="mt-3 text-sm text-gray-500">
        {note ? `장소 검색이 잠시 안 되고, 따릉이 대여소 이름에도 "${query}"이(가) 없어요.` : `서울에서 "${query}"을(를) 찾지 못했어요.`}
      </p>
    );

  return (
    <>
      {note && <p className="mt-3 text-xs text-amber-700">{note}</p>}
      <ul className="mt-3 divide-y divide-gray-100 rounded-lg border border-gray-200">
        {places.map((p) => (
          <li key={`${p.name}-${p.lat}-${p.lon}`} className="flex items-center justify-between gap-2 px-4 py-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{p.name}</p>
              <p className="truncate text-xs text-gray-500">{p.address}</p>
            </div>
            <div className="flex shrink-0 gap-2">
              <Link
                href={hrefWith(current, { from: encodeSpot(p) })}
                className="rounded-md bg-emerald-600 px-3 py-1 text-sm text-white hover:bg-emerald-700"
              >
                출발
              </Link>
              <Link
                href={hrefWith(current, { to: encodeSpot(p) })}
                className="rounded-md bg-gray-800 px-3 py-1 text-sm text-white hover:bg-gray-900"
              >
                도착
              </Link>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
