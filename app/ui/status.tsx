import { connection } from 'next/server';
import { getLastCollected } from '@/app/lib/data';

const LABEL: Record<string, string> = { bike: '따릉이', arr: '버스 도착', pos: '버스 위치' };

// 맥에서 돌아가는 수집기가 마지막으로 데이터를 넣은 시각
export default async function Status() {
  await connection();
  const rows = await getLastCollected();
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
