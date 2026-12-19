// 서울 버스 정류소 도착 정보 (공공데이터포털 서울특별시_정류소정보조회 getStationByUid)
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
  const key = decodeURIComponent(process.env.DATA_GO_KR_KEY ?? '');
  if (!key) throw new Error('DATA_GO_KR_KEY가 설정되지 않았어요');
  const qs = new URLSearchParams({ serviceKey: key, arsId, resultType: 'json' });
  // 이 API는 https가 안 되고 http만 된다
  const res = await fetch(`http://ws.bus.go.kr/api/rest/stationinfo/getStationByUid?${qs}`, {
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json();
  const code = data.msgHeader?.headerCd;
  if (code !== '0' && code !== '4') throw new Error(`버스 API 오류 ${code} ${data.msgHeader?.headerMsg}`);
  return data.msgBody?.itemList ?? [];
}
