'use client';

import Script from 'next/script';
import { useEffect, useRef, useState } from 'react';

// 서버에서 계산한 선과 점을 받아 카카오 지도에 그린다 (지도 SDK는 브라우저에서만 동작)
export type MapLine = { path: [number, number][]; color: string; weight: number; opacity: number; dashed?: boolean };
export type MapPin = { lat: number; lon: number; label: string; color: string };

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
    kakao: { maps: KakaoMaps };
  }
}

export default function RouteMap({ lines, pins }: { lines: MapLine[]; pins: MapPin[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const key = process.env.NEXT_PUBLIC_KAKAO_JS_KEY;

  // 서버가 다시 그릴 때마다 배열은 새로 오므로, 내용(문자열)이 바뀔 때만 지도를 새로 만든다
  const sig = JSON.stringify([lines, pins]);
  useEffect(() => {
    const [lines, pins]: [MapLine[], MapPin[]] = JSON.parse(sig);
    const el = box.current;
    if (!ready || !el || !pins.length) return;
    const maps = window.kakao.maps;
    el.innerHTML = '';
    const map = new maps.Map(el, { center: new maps.LatLng(pins[0].lat, pins[0].lon), level: 5 });
    const bounds = new maps.LatLngBounds();
    for (const l of lines) {
      const path = l.path.map(([lat, lon]) => new maps.LatLng(lat, lon));
      path.forEach((p) => bounds.extend(p));
      new maps.Polyline({
        map,
        path,
        strokeWeight: l.weight,
        strokeColor: l.color,
        strokeOpacity: l.opacity,
        strokeStyle: l.dashed ? 'shortdash' : 'solid',
      });
    }
    for (const p of pins) {
      const position = new maps.LatLng(p.lat, p.lon);
      bounds.extend(position);
      // 글자는 textContent로 넣는다 (HTML 문자열로 넣지 않아 장소 이름에 태그가 있어도 실행되지 않음)
      const tag = document.createElement('div');
      tag.textContent = p.label;
      tag.className = 'rounded-full px-2 py-0.5 text-xs font-semibold text-white shadow';
      tag.style.background = p.color;
      new maps.CustomOverlay({ map, position, content: tag, yAnchor: 1.4 });
    }
    map.setBounds(bounds);
  }, [ready, sig]);

  if (!key) return <p className="text-sm text-gray-500">지도 키(NEXT_PUBLIC_KAKAO_JS_KEY)가 없어 지도를 표시하지 못했어요.</p>;
  return (
    <>
      {/* autoload=false: 스크립트를 받은 뒤 kakao.maps.load로 지도 기능을 불러온다 */}
      <Script
        src={`https://dapi.kakao.com/v2/maps/sdk.js?appkey=${key}&autoload=false`}
        onReady={() => window.kakao.maps.load(() => setReady(true))}
      />
      <div ref={box} className="h-80 w-full overflow-hidden rounded-lg border border-gray-200 bg-gray-50" />
    </>
  );
}
