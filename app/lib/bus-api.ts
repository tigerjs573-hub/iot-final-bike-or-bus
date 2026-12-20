// 서울 버스 API (공공데이터포털). 이 API는 https가 안 되고 http만 된다
async function busGet(path: string, params: Record<string, string>) {
  const key = decodeURIComponent(process.env.DATA_GO_KR_KEY ?? '');
  if (!key) throw new Error('DATA_GO_KR_KEY가 설정되지 않았어요');
  const qs = new URLSearchParams({ serviceKey: key, ...params, resultType: 'json' });
  const res = await fetch(`http://ws.bus.go.kr/api/rest/${path}?${qs}`, { signal: AbortSignal.timeout(8000) });
  const data = await res.json();
  const code = data.msgHeader?.headerCd;
  if (code !== '0' && code !== '4') throw new Error(`버스 API 오류 ${code} ${data.msgHeader?.headerMsg}`);
  return data.msgBody?.itemList ?? [];
}

// 정류소 도착 정보 (서울특별시_정류소정보조회 getStationByUid)
// 정류장 고유번호(ARS) 하나로 그 정류장에 서는 모든 노선의 다음 버스 두 대를 받는다
export type StationArrival = {
  rtNm: string;
  arrmsg1: string;
  vehId1: string;
  traTime1: string;
  vehId2: string;
  traTime2: string;
};

export async function getStationArrivals(arsId: string): Promise<StationArrival[]> {
  return busGet('stationinfo/getStationByUid', { arsId });
}

// 노선이 다니는 길의 좌표 (서울특별시_노선정보조회 getRoutePath). 지도에 버스 길을 도로 따라 그릴 때 쓴다
export async function getRoutePath(busRouteId: string): Promise<[number, number][]> {
  const items: { gpsX: string; gpsY: string }[] = await busGet('busRouteInfo/getRoutePath', { busRouteId });
  return items.map((p) => [Number(p.gpsY), Number(p.gpsX)]);
}
