import Link from 'next/link';
import { Suspense } from 'react';
import Search from '@/app/ui/search';
import PlaceResults, { type Params } from '@/app/ui/place-results';
import Comparison from '@/app/ui/comparison';
import Status from '@/app/ui/status';
import { encodeSpot, parseSpot, type Spot } from '@/app/lib/compare';

type SearchParams = PageProps<'/'>['searchParams'];
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '');
// 주소창에서 쓰는 값만 꺼낸다
async function read(searchParams: SearchParams): Promise<Params> {
  const sp = await searchParams;
  return { from: one(sp.from), to: one(sp.to), fq: one(sp.fq), tq: one(sp.tq) };
}

const FIELDS = [
  { field: 'from', label: '출발', placeholder: '장소나 주소 (예: 숙대입구역)' },
  { field: 'to', label: '도착', placeholder: '장소나 주소 (예: 남산도서관)' },
] as const;

// 처음 온 사람이 검색 없이 바로 눌러 보는 구간. 좌표는 서울시 따릉이 대여소 공공데이터 값이라
// 따릉이까지 걷는 시간은 0분으로 나온다 (버스 정류장까지는 실제로 걷는다)
const SOOKDAE = { lat: 37.544647, lon: 126.972343, name: '숙대입구역' };
const NAMSAN = { lat: 37.552406, lon: 126.982018, name: '남산도서관' };
const EXAMPLES: [string, Spot, Spot][] = [
  ['오르막', SOOKDAE, NAMSAN],
  ['내리막', NAMSAN, SOOKDAE],
  ['평지', { lat: 37.555496, lon: 126.93634, name: '신촌역' }, { lat: 37.557438, lon: 126.923821, name: '홍대입구역' }],
];

// 페이지는 주소 값을 기다리지 않고, 안쪽(Body)에서 기다린다. 머리말과 검색창은 먼저 보인다
export default function Page({ searchParams }: PageProps<'/'>) {
  return (
    <main className="mx-auto w-full max-w-2xl p-4 md:p-8">
      <header className="mb-6">
        <h1 className="text-3xl font-bold">따릉이냐 버스냐</h1>
        <p className="mt-1 text-gray-600">가까운 거리, 지금은 따릉이와 버스 중 뭐가 더 빠를까?</p>
        <div className="mt-2 h-4">
          <Suspense fallback={null}>
            <Status />
          </Suspense>
        </div>
      </header>
      {/* 출발 칸과 도착 칸을 따로 두고, 글자를 치면 그 칸 바로 밑에 연관 장소 목록이 뜬다 */}
      <div className="space-y-2">
        {FIELDS.map(({ field, label, placeholder }) => (
          <div key={field}>
            <Suspense fallback={<div className="h-12 rounded-lg bg-gray-100" />}>
              <Search field={field} label={label} placeholder={placeholder} />
            </Suspense>
            <Suspense fallback={null}>
              <Results field={field} searchParams={searchParams} />
            </Suspense>
          </div>
        ))}
      </div>
      <Suspense fallback={<p className="mt-4 text-sm text-gray-400">불러오는 중…</p>}>
        <Body searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

// 한 칸의 연관 장소 목록. 검색어가 바뀔 때마다(key) '찾는 중…'을 먼저 보여 준다
async function Results({ field, searchParams }: { field: 'from' | 'to'; searchParams: SearchParams }) {
  const current = await read(searchParams);
  return (
    <Suspense key={current[field === 'from' ? 'fq' : 'tq']} fallback={<p className="mt-1 text-sm text-gray-400">찾는 중…</p>}>
      <PlaceResults field={field} current={current} />
    </Suspense>
  );
}

async function Body({ searchParams }: { searchParams: SearchParams }) {
  const { from, to, fq, tq } = await read(searchParams);
  const a = parseSpot(from);
  const b = parseSpot(to);
  // 바꾸기는 고른 장소만 맞바꾸고, 치던 검색어는 버린다
  const swap = new URLSearchParams({ ...(to && { from: to }), ...(from && { to: from }) });
  return (
    <>
      {(a || b) && (
        <div className="mt-2 flex gap-3 text-xs text-gray-500">
          <Link href={`/?${swap.toString()}`} className="underline">
            출발↔도착 바꾸기
          </Link>
          <Link href="/" className="underline">
            처음부터
          </Link>
        </div>
      )}
      {a && b && (fq || tq) ? (
        // 비교가 떠 있는 채로 칸에 새로 치는 중이면 비교를 다시 계산하지 않는다
        // (안 그러면 글자를 칠 때마다 비교를 다시 그리느라 목록이 몇 초씩 늦게 뜨고 카카오·버스 호출도 쓴다)
        <p className="mt-6 text-sm text-gray-500">목록에서 장소를 고르면 다시 비교해요. 칸을 비우면 원래 비교로 돌아가요.</p>
      ) : a && b ? (
        <Suspense key={`${from}-${to}`} fallback={<ComparisonSkeleton />}>
          <Comparison from={a} to={b} />
        </Suspense>
      ) : (
        <div className="mt-6 text-sm text-gray-500">
          <p>출발 칸과 도착 칸에 장소나 주소를 쳐서 골라 주세요. 바로 해 보려면:</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {EXAMPLES.map(([tag, s, e]) => (
              <Link
                key={tag}
                href={`/?${new URLSearchParams({ from: encodeSpot(s), to: encodeSpot(e) })}`}
                className="rounded-full border border-gray-300 px-3 py-1 text-gray-700 hover:bg-gray-50"
              >
                {s.name} → {e.name} ({tag})
              </Link>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

function ComparisonSkeleton() {
  return (
    <div className="mt-6 space-y-4">
      <div className="h-8 w-2/3 animate-pulse rounded bg-gray-100" />
      <div className="h-28 animate-pulse rounded-lg bg-gray-100" />
      <div className="h-36 animate-pulse rounded-lg bg-gray-100" />
    </div>
  );
}
