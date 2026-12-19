import Link from 'next/link';
import { Suspense } from 'react';
import Search from '@/app/ui/search';
import StationResults from '@/app/ui/station-results';
import Comparison from '@/app/ui/comparison';
import Status from '@/app/ui/status';
import { getBikeStation } from '@/app/lib/data';

const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '');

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
      <Suspense fallback={<div className="h-12 rounded-lg bg-gray-100" />}>
        <Search placeholder="따릉이 대여소 이름으로 찾기 (예: 신촌역, 홍대입구)" />
      </Suspense>
      <Suspense fallback={<p className="mt-4 text-sm text-gray-400">불러오는 중…</p>}>
        <Body searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Body({ searchParams }: { searchParams: PageProps<'/'>['searchParams'] }) {
  const sp = await searchParams;
  const query = one(sp.query);
  const from = one(sp.from);
  const to = one(sp.to);
  return (
    <>
      <Picked from={from} to={to} query={query} />
      <Suspense key={query} fallback={<p className="mt-3 text-sm text-gray-400">찾는 중…</p>}>
        <StationResults query={query} from={from} to={to} />
      </Suspense>
      {from && to ? (
        <Suspense key={`${from}-${to}`} fallback={<ComparisonSkeleton />}>
          <Comparison fromId={from} toId={to} />
        </Suspense>
      ) : (
        <p className="mt-6 text-sm text-gray-500">대여소를 검색해서 출발과 도착을 골라 주세요.</p>
      )}
    </>
  );
}

// 고른 출발·도착 대여소와 바꾸기·지우기 링크
async function Picked({ from, to, query }: { from: string; to: string; query: string }) {
  const [a, b] = await Promise.all([from ? getBikeStation(from) : null, to ? getBikeStation(to) : null]);
  const swap = new URLSearchParams({ ...(query && { query }), ...(to && { from: to }), ...(from && { to: from }) });
  return (
    <div className="mt-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
      <span className="text-emerald-700">출발</span>
      <span className="truncate">{a?.name ?? '—'}</span>
      <span>도착</span>
      <span className="truncate">{b?.name ?? '—'}</span>
      {(a || b) && (
        <div className="col-span-2 mt-1 flex gap-3 text-xs text-gray-500">
          <Link href={`/?${swap.toString()}`} className="underline">
            출발↔도착 바꾸기
          </Link>
          <Link href="/" className="underline">
            처음부터
          </Link>
        </div>
      )}
    </div>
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
