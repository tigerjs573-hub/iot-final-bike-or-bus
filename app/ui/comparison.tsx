import { getBikeStation } from '@/app/lib/data';
import { ASSUME, compareTrip, type BusPlan } from '@/app/lib/compare';

const m = (min: number) => `${Math.max(0, Math.round(min))}분`;

type Segment = { label: string; min: number; color: string };

// 걸린 시간을 구간별 막대로 (차트 라이브러리 없이 div 너비로 그린다)
function Bar({ segments, scale }: { segments: Segment[]; scale: number }) {
  return (
    <div>
      <div className="flex h-6 w-full overflow-hidden rounded bg-gray-100">
        {segments.map((s) => (
          <div
            key={s.label}
            className={s.color}
            style={{ width: `${(Math.max(0, s.min) / scale) * 100}%` }}
            title={`${s.label} ${m(s.min)}`}
          />
        ))}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-gray-600">
        {segments.map((s) => (
          <span key={s.label} className="flex items-center gap-1">
            <span className={`inline-block h-2 w-2 rounded-sm ${s.color}`} />
            {s.label} {m(s.min)}
          </span>
        ))}
      </div>
    </div>
  );
}

function busSegments(p: BusPlan): Segment[] {
  return [
    { label: '정류장까지 걷기', min: p.walkToMin, color: 'bg-sky-200' },
    { label: '기다리기', min: p.waitMin ?? 0, color: 'bg-amber-300' },
    { label: '타고 가기', min: p.rideMin, color: 'bg-sky-600' },
    { label: '내려서 걷기', min: p.walkFromMin, color: 'bg-sky-200' },
  ];
}

export default async function Comparison({ fromId, toId }: { fromId: string; toId: string }) {
  const [from, to] = await Promise.all([getBikeStation(fromId), getBikeStation(toId)]);
  if (!from || !to) return <p className="mt-6 text-sm text-red-600">대여소를 찾을 수 없어요. 다시 골라 주세요.</p>;
  if (from.station_id === to.station_id) return <p className="mt-6 text-sm text-gray-600">출발과 도착이 같은 대여소예요.</p>;

  const { straightKm, bike, bus } = await compareTrip(from, to);
  const best = bus.plans.find((p) => p.totalMin !== null);
  const bikeTotal = bike.totalMin;
  const busTotal = best?.totalMin ?? null;
  const scale = Math.max(bike.slowTotalMin ?? 0, busTotal ?? 0, ...bus.plans.map((p) => p.walkToMin + p.rideMin + p.walkFromMin));
  const bikeAgeMin = Math.round(from.age_min);

  let verdict = '';
  if (bikeTotal === null && busTotal === null) verdict = '지금은 따릉이도 버스도 찾지 못했어요';
  else if (bikeTotal === null) verdict = `근처 1km 안에 자전거가 없어요. 버스(${best!.route})를 추천해요`;
  else if (busTotal === null) verdict = '지금 탈 수 있는 버스를 찾지 못했어요. 따릉이를 추천해요';
  else if (Math.abs(bikeTotal - busTotal) < 1) verdict = '따릉이와 버스가 거의 같아요';
  else verdict = bikeTotal < busTotal
    ? `지금은 따릉이가 ${m(busTotal - bikeTotal)} 빨라요`
    : `지금은 버스(${best!.route})가 ${m(bikeTotal - busTotal)} 빨라요`;

  return (
    <section className="mt-6 space-y-4">
      <div>
        <p className="text-sm text-gray-500">
          {from.name} → {to.name} · 직선 {straightKm.toFixed(1)}km
        </p>
        <h2 className="mt-1 text-2xl font-bold">{verdict}</h2>
        {straightKm > 5 && <p className="mt-1 text-xs text-amber-700">이 서비스는 1~4km 정도의 가까운 거리를 위해 만들었어요.</p>}
      </div>

      <div className="rounded-lg border border-gray-200 p-4">
        <div className="flex items-baseline justify-between">
          <h3 className="font-semibold text-emerald-700">따릉이</h3>
          <p className="text-xl font-bold">
            {bikeTotal === null || bike.slowTotalMin === null ? (
              '–'
            ) : (
              <>
                {m(bikeTotal)} <span className="text-sm font-normal text-gray-500">(늦으면 {m(bike.slowTotalMin)})</span>
              </>
            )}
          </p>
        </div>
        <div className="mt-3">
          <Bar
            scale={scale}
            segments={[
              ...(bike.walkToMin > 0 ? [{ label: '다른 대여소까지 걷기', min: bike.walkToMin, color: 'bg-emerald-100' }] : []),
              { label: '대여·반납', min: ASSUME.bikeDockMin, color: 'bg-emerald-200' },
              { label: '타고 가기', min: bike.rideMin, color: 'bg-emerald-600' },
            ]}
          />
        </div>
        <p className={`mt-2 text-sm ${from.bikes === 0 ? 'text-red-600' : 'text-gray-600'}`}>
          출발 대여소 자전거 {from.bikes}대 ({bikeAgeMin}분 전 기준)
        </p>
        {bike.walkToMin > 0 && (
          <p className="mt-1 text-sm text-gray-600">
            그래서 {bike.startName}(자전거 {bike.startBikes}대)까지 걸어가서 타는 시간으로 계산했어요.
          </p>
        )}
        {bikeTotal === null && <p className="mt-1 text-sm text-gray-600">1km 안에 자전거가 있는 대여소가 없어요.</p>}
        {bike.risky && (
          <p className="mt-1 text-sm text-amber-700">
            자전거가 {bike.startBikes}대뿐이라 걸어가는 사이 없어질 수 있어요. &apos;늦으면&apos; 시간에 다른 대여소까지 걷는 경우를 넣었어요.
          </p>
        )}
      </div>

      <div className="rounded-lg border border-gray-200 p-4">
        <div className="flex items-baseline justify-between">
          <h3 className="font-semibold text-sky-700">버스{bus.plans[0] ? ` ${bus.plans[0].route}` : ''}</h3>
          <p className="text-xl font-bold">{busTotal === null ? '–' : m(busTotal)}</p>
        </div>
        {bus.plans.length === 0 && (
          <p className="mt-2 text-sm text-gray-600">두 곳 근처(300m)를 함께 지나는 서울 버스가 없어요.</p>
        )}
        {bus.plans.map((p, i) => (
          <div key={p.route} className={i === 0 ? 'mt-3' : 'mt-4 border-t border-gray-100 pt-3'}>
            {i > 0 && (
              <p className="mb-1 text-sm font-medium">
                {p.route} {p.totalMin === null ? '' : m(p.totalMin)}
              </p>
            )}
            <Bar scale={scale} segments={busSegments(p)} />
            <p className="mt-1 text-xs text-gray-500">
              {p.fromStop} → {p.toStop} · {p.stops}정거장 · 타는 시간은 {p.rideSource}
              {p.waitMin === null && ' · 지금 탈 수 있는 버스 정보 없음'}
            </p>
          </div>
        ))}
        {bus.error && <p className="mt-2 text-xs text-red-600">실시간 버스 정보를 일부 못 불러왔어요: {bus.error}</p>}
      </div>

      <p className="text-xs text-gray-400">
        계산에 쓴 임시 값: 길 우회 {ASSUME.detour}배, 걷기 {ASSUME.walkKmh}km/h, 따릉이 {ASSUME.bikeKmh}km/h(늦으면{' '}
        {ASSUME.bikeSlowKmh}km/h), 버스 {ASSUME.busKmh}km/h(API 예측이 없을 때). 수집 데이터 분석 뒤 실제 값으로 바꿀 예정이에요.
      </p>
    </section>
  );
}
