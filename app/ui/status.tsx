import { connection } from 'next/server';
import { getLastCollected } from '@/app/lib/data';

// 웹 비교에 쓰는 건 따릉이 자전거 수뿐이고, 버스 도착·위치는 분석용으로 모으는 표본이다 (웹은 버스 실시간 API를 직접 부름)
const LABEL: Record<string, string> = { bike: '따릉이', arr: '분석용 버스 도착', pos: '버스 위치' };

// 맥에서 돌아가는 수집기가 마지막으로 데이터를 넣은 시각
export default async function Status() {
  await connection();
  let rows;
  try {
    rows = await getLastCollected();
  } catch {
    // DB가 잠깐 안 되어도 머리말 때문에 페이지 전체가 깨지지 않게 한다
    return <p className="text-xs text-gray-500">수집 상태를 불러오지 못했어요</p>;
  }
  return (
    <p className="text-xs text-gray-500">
      마지막 수집:{' '}
      {['bike', 'arr', 'pos']
        .map((kind) => {
          const row = rows.find((r) => r.kind === kind);
          return `${LABEL[kind]} ${row ? `${Math.max(0, Math.round(row.age_min))}분 전` : '없음'}`;
        })
        .join(' · ')}
    </p>
  );
}
