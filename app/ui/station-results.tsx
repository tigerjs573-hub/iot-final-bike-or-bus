import Link from 'next/link';
import { searchBikeStations } from '@/app/lib/data';

// 주소 값(query, from, to) 중 하나만 바꾼 링크
function hrefWith(current: Record<string, string>, change: Record<string, string>) {
  const params = new URLSearchParams({ ...current, ...change });
  return `/?${params.toString()}`;
}

export default async function StationResults({ query, from, to }: { query: string; from: string; to: string }) {
  if (!query) return null;
  const stations = await searchBikeStations(query);
  const current = Object.fromEntries(Object.entries({ query, from, to }).filter(([, v]) => v));
  if (!stations.length) return <p className="mt-3 text-sm text-gray-500">&quot;{query}&quot; 대여소를 찾지 못했어요.</p>;

  return (
    <ul className="mt-3 divide-y divide-gray-100 rounded-lg border border-gray-200">
      {stations.map((s) => (
        <li key={s.station_id} className="flex items-center justify-between gap-2 px-4 py-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{s.name}</p>
            <p className="text-xs text-gray-500">자전거 {s.bikes}대</p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Link
              href={hrefWith(current, { from: s.station_id })}
              className="rounded-md bg-emerald-600 px-3 py-1 text-sm text-white hover:bg-emerald-700"
            >
              출발
            </Link>
            <Link
              href={hrefWith(current, { to: s.station_id })}
              className="rounded-md bg-gray-800 px-3 py-1 text-sm text-white hover:bg-gray-900"
            >
              도착
            </Link>
          </div>
        </li>
      ))}
    </ul>
  );
}
