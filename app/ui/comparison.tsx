import { ASSUME, compareNow, type BusPlan, type Leg, type Spot } from '@/app/lib/compare';
import type { Piece } from '@/app/lib/elevation';
import RouteMap, { type MapLine, type MapPin } from '@/app/ui/route-map';

const m = (min: number) => `${Math.max(0, Math.round(min))}분`;

// 지도 색: 따릉이 길은 기울기에 따라 오르막 빨강, 평지 초록, 내리막 파랑. 버스는 자주색(하늘색은 지도의 철길·강과 섞여 바꿈)
// 걷는 길은 그 탈것의 색으로 된 점선. 네 색은 색약 구분과 밝은 지도 위 대비(3:1 이상)를 검사 도구로 확인했다
const COLOR = { up: '#dc2626', flat: '#059669', down: '#2563eb', bus: '#a21caf', pin: '#111827' };
const hillColor = (g: number) => (g >= ASSUME.hillGrade ? COLOR.up : g <= -ASSUME.hillGrade ? COLOR.down : COLOR.flat);

// 따릉이 길 조각의 지도 색. 앞뒤 조각과 거리로 가중 평균한 기울기로 정하고, 앞뒤 색이 같은데 혼자 다른 조각은 앞뒤 색을 따른다
// 90m 격자 고도 자료의 잡음으로 100m마다 색이 번갈아 바뀌어 보이는 것을 막는다 (시간 계산은 조각별 기울기를 그대로 쓴다)
function rideColors(pieces: Piece[]) {
  const colors = pieces.map((_, i) => {
    const near = pieces.slice(Math.max(0, i - 1), i + 2);
    const km = near.reduce((s, q) => s + q.km, 0);
    return hillColor(km > 0 ? near.reduce((s, q) => s + q.grade * q.km, 0) / km : 0);
  });
  return colors.map((c, i) => (i > 0 && colors[i - 1] === colors[i + 1] ? colors[i - 1] : c));
}
const hillText = (leg: Leg) =>
  leg.prof.ok ? `오르막 +${Math.round(leg.prof.ascentM)}m · 내리막 −${Math.round(leg.prof.descentM)}m` : '고도 정보를 못 받았어요';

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
    { label: '정류장까지 걷기', min: p.walkToMin, color: 'bg-fuchsia-200' },
    ...(p.waitMin === null ? [] : [{ label: '기다리기', min: p.waitMin, color: 'bg-amber-300' }]), // 탈 버스를 모르면 기다리는 칸을 뺀다
    { label: '타고 가기', min: p.rideMin, color: 'bg-fuchsia-600' },
    { label: '내려서 걷기', min: p.walkFromMin, color: 'bg-fuchsia-200' },
  ];
}

export default async function Comparison({ from, to }: { from: Spot; to: Spot }) {
  if (from.lat === to.lat && from.lon === to.lon) return <p className="mt-6 text-sm text-gray-600">출발과 도착이 같은 곳이에요.</p>;

  // DB 등 외부 자료가 실패해도 페이지 전체가 깨지지 않고 이 부분만 안내한다
  let result;
  try {
    result = await compareNow(from, to);
  } catch {
    return <p className="mt-6 text-sm text-red-600">지금은 비교를 계산하지 못했어요. 잠시 뒤 다시 시도해 주세요.</p>;
  }
  const { straightKm, bike, bus } = result;
  // plans는 탈 수 있는 노선이 앞에 오게 정렬돼 있다
  const best = bus.plans.find((p) => p.totalMin !== null);
  const bikeTotal = bike.ok ? bike.totalMin : null;
  const busTotal = best?.totalMin ?? null;
  // 실시간 버스 정보를 못 받아서 탈 버스를 모르는 경우 ('탈 버스가 없다'와 구분한다)
  const busUnknown = busTotal === null && bus.plans.some((p) => p.arrivalFailed);
  const scale = Math.max(bike.ok ? bike.slowTotalMin : 0, ...bus.plans.map((p) => p.totalMin ?? p.walkToMin + p.rideMin + p.walkFromMin));

  let verdict = '';
  if (bikeTotal === null && busTotal === null)
    verdict = busUnknown ? '실시간 버스 정보를 못 받았고, 따릉이도 탈 수 없어요' : '지금은 따릉이도 버스도 찾지 못했어요';
  else if (bikeTotal === null) verdict = `따릉이를 탈 수 없어요. 버스(${best!.route})를 추천해요`;
  else if (busTotal === null)
    verdict = busUnknown
      ? `실시간 버스 정보를 못 받아 버스와 비교하지 못했어요. 따릉이는 ${m(bikeTotal)} 걸려요`
      : `지금 탈 수 있는 버스를 찾지 못했어요. 따릉이는 ${m(bikeTotal)} 걸려요`; // 버스가 쉬는 중이라 시간을 모를 때도 있어 비교 없이 추천하지 않는다
  else {
    // 카드에 보이는 반올림한 분끼리 빼야 '32분 vs 30분인데 1분 빨라요' 같은 어긋남이 없다
    const gap = Math.round(bikeTotal) - Math.round(busTotal);
    const winner = gap < 0 ? '따릉이가' : `버스(${best!.route})가`;
    if (gap === 0) verdict = '따릉이와 버스가 거의 같아요';
    else if (Math.abs(gap) <= ASSUME.closeMin) verdict = `지금은 ${winner} 조금 빨라요 (${m(Math.abs(gap))} 차이)`;
    else verdict = `지금은 ${winner} ${m(Math.abs(gap))} 빨라요`;
  }
  // 결론 문장과 같은 기준(반올림한 분)으로 이기는 쪽을 정한다
  const bikeWins = bikeTotal !== null && (busTotal === null || Math.round(bikeTotal) <= Math.round(busTotal));
  // 지도에서는 이기는 쪽만 굵게 그린다. '거의 같아요'나 버스 정보를 모를 때 둘 다 굵게 하면
  // 나중에 그린 버스 선이 같은 도로의 따릉이 선을 덮어 버린다 (거의 같으면 따릉이 쪽을 굵게)
  const bikeBold = bikeWins;
  const busBold = !bikeWins;
  // 탈 수 있는 버스가 없으면 지도에 버스 길을 그리지 않는다 (정보를 못 받았을 때는 노선 위치라도 보여 준다)
  const showBus = busTotal !== null || busUnknown;

  // 지도: 이기는 쪽은 굵게 먼저 깔고, 지는 쪽은 가늘게 그 위에 그린다. 두 길이 같은 도로를 지나도 굵은 선 가운데로 가는 선이 보여 둘 다 보인다
  const bikeLines: MapLine[] = [];
  const busLines: MapLine[] = [];
  const pins: MapPin[] = [
    { lat: from.lat, lon: from.lon, label: '출발', color: COLOR.pin },
    { lat: to.lat, lon: to.lon, label: '도착', color: COLOR.pin },
  ];
  const look = (win: boolean) => ({ weight: win ? 8 : 4 });
  const walkLine = (list: MapLine[], leg: Leg | null, color: string, win: boolean) =>
    leg && list.push({ path: leg.route.path, color, dashed: true, weight: win ? 5 : 4 });
  if (bike.ok) {
    walkLine(bikeLines, bike.walkTo, COLOR.flat, bikeBold);
    walkLine(bikeLines, bike.walkFrom, COLOR.flat, bikeBold);
    // 색이 같은 조각이 이어지면 선 하나로 합친다 (조각끼리는 끝점을 같이 쓰므로 앞 점 하나는 뺀다)
    const pieces = bike.ride.prof.pieces;
    const colors = rideColors(pieces);
    pieces.forEach((piece, i) => {
      const last = bikeLines[bikeLines.length - 1];
      if (i > 0 && last.color === colors[i]) last.path = [...last.path, ...piece.path.slice(1)];
      else bikeLines.push({ path: piece.path, color: colors[i], ...look(bikeBold) });
    });
    // 핀 글자가 겹치지 않게 출발·도착은 점 위, 따릉이는 점 오른쪽, 버스는 점 아래에 단다
    pins.push(
      { lat: bike.start.lat, lon: bike.start.lon, label: '대여', color: COLOR.flat, anchor: [-0.1, 0.5] },
      { lat: bike.end.lat, lon: bike.end.lon, label: '반납', color: COLOR.flat, anchor: [-0.1, 0.5] },
    );
  }
  // 지도의 버스 길·걷는 길은 카드 맨 위 노선 것이다
  if (showBus) {
    walkLine(busLines, bus.walkTo, COLOR.bus, busBold);
    walkLine(busLines, bus.walkFrom, COLOR.bus, busBold);
  }
  if (showBus && bus.path.length) {
    busLines.push({ path: bus.path, color: COLOR.bus, ...look(busBold) });
    const [first, last] = [bus.path[0], bus.path[bus.path.length - 1]];
    pins.push(
      { lat: first[0], lon: first[1], label: '승차', color: COLOR.bus, anchor: [0.5, -0.4] },
      { lat: last[0], lon: last[1], label: '하차', color: COLOR.bus, anchor: [0.5, -0.4] },
    );
  }
  const lines = bikeWins ? [...bikeLines, ...busLines] : [...busLines, ...bikeLines];
  const estimated = [bike.ok && bike.walkTo, bike.ok && bike.ride, bike.ok && bike.walkFrom, bus.walkTo, bus.walkFrom].some(
    (l) => l && l.route.estimated,
  );

  return (
    <section className="mt-6 space-y-4">
      <div>
        <p className="text-sm text-gray-500">
          {from.name} → {to.name} · 직선 {straightKm.toFixed(1)}km
        </p>
        <h2 className="mt-1 text-2xl font-bold">{verdict}</h2>
        {bike.ok && bike.start.age_min > 20 && (
          <p className="mt-1 text-xs text-amber-700">
            따릉이 자전거 수가 {Math.round(bike.start.age_min)}분 전 값이라 지금과 다를 수 있어요.
          </p>
        )}
        {straightKm > 5 && <p className="mt-1 text-xs text-amber-700">이 서비스는 1~4km 정도의 가까운 거리를 위해 만들었어요.</p>}
      </div>

      <div>
        <RouteMap lines={lines} pins={pins} />
        <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-gray-600">
          {/* 글자는 읽기 쉽게 회색으로 두고, 앞의 선 모양에만 색을 입힌다 */}
          {(
            [
              [COLOR.flat, '━', '따릉이 평지'],
              [COLOR.up, '━', '오르막'],
              [COLOR.down, '━', '내리막'],
              [COLOR.bus, '━', '버스'],
              ['#4b5563', '┅', '점선은 걷는 길'],
            ] as const
          ).map(([color, mark, text]) => (
            <span key={text}>
              <span style={{ color }}>{mark}</span> {text}
            </span>
          ))}
        </div>
        {estimated && <p className="mt-1 text-xs text-amber-700">카카오 경로를 못 받은 구간은 직선거리 × {ASSUME.detour}로 어림했어요.</p>}
      </div>

      <div className="rounded-lg border border-gray-200 p-4">
        <div className="flex items-baseline justify-between">
          <h3 className="font-semibold text-emerald-700">따릉이</h3>
          <p className="text-xl font-bold">
            {bike.ok ? (
              <>
                {m(bike.totalMin)} <span className="text-sm font-normal text-gray-500">(늦으면 {m(bike.slowTotalMin)})</span>
              </>
            ) : (
              '–'
            )}
          </p>
        </div>
        {bike.ok ? (
          <>
            <div className="mt-3">
              <Bar
                scale={scale}
                segments={[
                  { label: '대여소까지 걷기', min: bike.walkTo.min, color: 'bg-emerald-100' },
                  { label: '대여·반납', min: ASSUME.bikeDockMin, color: 'bg-emerald-200' },
                  { label: '타고 가기', min: bike.ride.min, color: 'bg-emerald-600' },
                  { label: '내려서 걷기', min: bike.walkFrom.min, color: 'bg-emerald-100' },
                ]}
              />
            </div>
            <p className="mt-2 text-sm text-gray-600">
              {bike.start.name}에서 빌려(자전거 {bike.start.bikes}대, {Math.round(bike.start.age_min)}분 전 기준) {bike.end.name}에 반납 ·
              타는 길 {(bike.ride.route.distanceM / 1000).toFixed(1)}km
            </p>
            <p className="mt-1 text-sm text-gray-600">타는 길 {hillText(bike.ride)} (지도 색으로 표시)</p>
            {bike.nearest && bike.nearest.bikes === 0 && bike.nearest.station_id !== bike.start.station_id && (
              <p className="mt-1 text-sm text-red-600">
                가장 가까운 대여소({bike.nearest.name})에 자전거가 없어서 {bike.start.name}까지 걸어가는 걸로 계산했어요.
              </p>
            )}
            {bike.risky && (
              <p className="mt-1 text-sm text-amber-700">
                자전거가 {bike.start.bikes}대뿐이라 걸어가는 사이 없어질 수 있어요.
                {bike.altIncluded ? ' \'늦으면\' 시간에 다른 대여소까지 더 걷는 시간을 더했어요.' : ' 근처에 자전거가 있는 다른 대여소가 없어요.'}
              </p>
            )}
          </>
        ) : (
          <p className="mt-2 text-sm text-gray-600">{bike.reason}</p>
        )}
      </div>

      <div className="rounded-lg border border-gray-200 p-4">
        <div className="flex items-baseline justify-between">
          <h3 className="font-semibold text-fuchsia-700">버스{bus.plans[0] ? ` ${bus.plans[0].route}` : ''}</h3>
          <p className="text-xl font-bold">{busTotal === null ? '–' : m(busTotal)}</p>
        </div>
        {bus.plans.length === 0 && (
          <p className="mt-2 text-sm text-gray-600">두 곳 근처({ASSUME.stopRadiusM}m)를 회차 없이 함께 지나는 서울 버스가 없어요.</p>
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
              {!p.walkRouted && ' · 걷는 시간은 직선거리로 어림'}
              {p.waitMin === null && ' · 지금 탈 수 있는 버스 정보 없음'}
            </p>
          </div>
        ))}
        {bus.walkTo && bus.walkFrom && (
          <p className="mt-2 text-xs text-gray-500">
            걷는 길 {hillText(bus.walkTo)} (정류장까지) / {hillText(bus.walkFrom)} (내려서)
          </p>
        )}
        {bus.error && (
          <p className="mt-2 text-xs text-red-600">
            실시간 버스 정보를 {bus.allFailed ? '' : '일부 '}못 불러왔어요. 버스 정보 서버가 잠시 응답하지 않아요.
          </p>
        )}
      </div>

      <p className="text-xs text-gray-400">
        계산 방법: 길과 거리는 카카오맵 도보·자전거 경로, 고도는 Open-Meteo. 평지 속도 걷기 {ASSUME.walkKmh}km/h, 따릉이{' '}
        {ASSUME.bikeKmh}km/h(늦으면 {ASSUME.bikeSlowKmh}km/h)에 기울기만큼 느리거나 빠르게 고쳤어요. 버스는 실시간 도착 예측(없으면{' '}
        {ASSUME.busKmh}km/h). 속도와 기울기 계수는 수집 데이터 분석 뒤 실제 값으로 바꿀 예정이에요.
      </p>
    </section>
  );
}
