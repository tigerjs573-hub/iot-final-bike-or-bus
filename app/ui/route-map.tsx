'use client';

import Script from 'next/script';
import { useEffect, useRef, useState } from 'react';

// 서버에서 계산한 선과 점을 받아 카카오 지도에 그린다 (지도 SDK는 브라우저에서만 동작)
export type MapLine = { path: [number, number][]; color: string; weight: number; dashed?: boolean };
export type MapPin = { lat: number; lon: number; label: string; color: string; anchor?: [number, number] }; // anchor: 글자 상자의 [x, y] 기준점 (기본은 점 위)

// 이 화면에서 쓰는 카카오 지도 SDK 기능만 적은 타입
type LatLng = object;
type KakaoMaps = {
  load(cb: () => void): void;
  Map: new (el: HTMLElement, opts: { center: LatLng; level: number }) => { setBounds(b: object): void };
  LatLng: new (lat: number, lon: number) => LatLng;
  LatLngBounds: new () => { extend(p: LatLng): void };
  Polyline: new (opts: object) => object;
  CustomOverlay: new (opts: object) => object;
};
declare global {
  interface Window {
    kakao?: { maps: KakaoMaps }; // 지도 스크립트를 받기 전이나 못 받았으면 없다
  }
}

export default function RouteMap({ lines, pins }: { lines: MapLine[]; pins: MapPin[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const started = useRef(false);
  const key = process.env.NEXT_PUBLIC_KAKAO_JS_KEY;

  // 서버가 다시 그릴 때마다 배열은 새로 오므로, 내용(문자열)이 바뀔 때만 지도를 새로 만든다
  const sig = JSON.stringify([lines, pins]);
  useEffect(() => {
    const [lines, pins]: [MapLine[], MapPin[]] = JSON.parse(sig);
    const el = box.current;
    const maps = window.kakao?.maps;
    if (!ready || !el || !pins.length || !maps) return;
    el.innerHTML = '';
    const map = new maps.Map(el, { center: new maps.LatLng(pins[0].lat, pins[0].lon), level: 5 });
    const bounds = new maps.LatLngBounds();
    const paths = lines.map((l) => l.path.map(([lat, lon]) => new maps.LatLng(lat, lon)));
    paths.flat().forEach((p) => bounds.extend(p));
    // 흰 테두리를 먼저 모두 깔고 그 위에 색 선을 그린다. 철길·강·경계선이 많은 지도 바탕과 선이 섞여 보이지 않는다
    lines.forEach((l, i) => {
      new maps.Polyline({ map, path: paths[i], strokeWeight: l.weight + 4, strokeColor: '#ffffff', strokeOpacity: 1, strokeStyle: 'solid' });
    });
    lines.forEach((l, i) => {
      new maps.Polyline({
        map,
        path: paths[i],
        strokeWeight: l.weight,
        strokeColor: l.color,
        strokeOpacity: 1,
        strokeStyle: l.dashed ? 'shortdash' : 'solid',
      });
    });
    for (const p of pins) {
      const position = new maps.LatLng(p.lat, p.lon);
      bounds.extend(position);
      // 글자는 textContent로 넣는다 (HTML 문자열로 넣지 않아 글자가 태그로 해석될 일이 없음)
      const tag = document.createElement('div');
      tag.textContent = p.label;
      tag.className = 'rounded-full px-2 py-0.5 text-xs font-semibold text-white shadow';
      tag.style.background = p.color;
      const [xAnchor, yAnchor] = p.anchor ?? [0.5, 1.4];
      new maps.CustomOverlay({ map, position, content: tag, xAnchor, yAnchor });
    }
    map.setBounds(bounds);
  }, [ready, sig]);

  // 지도 기능은 한 번만 불러온다. next/script는 스크립트를 받는 중에 지도가 다시 그려지면 onReady 대신 onLoad만 부르고,
  // 스크립트를 못 받은 뒤 다시 그려지면 SDK가 없는데도 onLoad·onReady를 부른다 → 둘 다 걸고 SDK가 있는지 확인한다
  const init = () => {
    if (started.current) return;
    started.current = true;
    if (window.kakao?.maps) window.kakao.maps.load(() => setReady(true));
    else setFailed(true);
  };

  if (!key) return <p className="text-sm text-gray-500">지도 키(NEXT_PUBLIC_KAKAO_JS_KEY)가 없어 지도를 표시하지 못했어요.</p>;
  // 지도 스크립트를 못 받으면(네트워크, 등록 안 된 주소 등) 빈 상자 대신 안내한다
  if (failed) return <p className="text-sm text-gray-500">지도를 불러오지 못했어요. 아래 시간 비교는 그대로 볼 수 있어요.</p>;
  return (
    <>
      {/* autoload=false: 스크립트를 받은 뒤 kakao.maps.load로 지도 기능을 불러온다 */}
      <Script
        src={`https://dapi.kakao.com/v2/maps/sdk.js?appkey=${key}&autoload=false`}
        onLoad={init}
        onReady={init}
        onError={() => setFailed(true)}
      />
      <div ref={box} className="h-80 w-full overflow-hidden rounded-lg border border-gray-200 bg-gray-50" />
    </>
  );
}
