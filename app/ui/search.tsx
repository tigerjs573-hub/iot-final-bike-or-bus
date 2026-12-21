'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useDebouncedCallback } from 'use-debounce';

// 처음 칠 때(push) 떠난 주소. 출발·도착 두 칸이 같이 쓴다. 칸을 비워 이 주소로 돌아가면 새 기록 대신 뒤로 가기로 되돌린다
let origin: string | null = null;

// 출발 칸·도착 칸 하나. 입력을 멈추고 0.3초 뒤에 주소의 ?fq=(출발 검색어) 또는 ?tq=(도착 검색어)를 바꾸면
// 서버가 그 값으로 이 칸 바로 밑에 연관 장소 목록을 그린다
export default function Search({ field, label, placeholder }: { field: 'from' | 'to'; label: string; placeholder: string }) {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const { push, replace, back } = useRouter();
  const q = field === 'from' ? 'fq' : 'tq';
  const picked = searchParams.get(field); // 고른 장소 '위도,경도,이름'
  const name = picked?.split(',').slice(2).join(',') ?? '';
  const typed = searchParams.get(q);
  const box = useRef<HTMLInputElement>(null);
  const [pops, setPops] = useState(0); // 뒤로·앞으로 가기 횟수. 칸에서 나온 뒤 칸 글자를 다시 맞추는 신호
  const selfBack = useRef(false); // 이 칸이 부른 뒤로 가기인지. 그때는 칸에서 나가지 않는다
  const leaving = useRef(false); // 칸을 떠나며 보내는 검색인지. 그때는 뒤로 가기를 안 부른다 (같은 순간 누른 링크가 사라지지 않게)

  const handleSearch = useDebouncedCallback((term: string) => {
    const params = new URLSearchParams(searchParams);
    const t = term.trim(); // 공백만 치면 검색하지 않는다 (공백으로 찾으면 따릉이 대여소 이름 검색에서 아무 대여소나 걸린다)
    if (t) params.set(q, t);
    else params.delete(q);
    if (params.toString() === searchParams.toString()) return; // 바뀐 게 없으면 이동하지 않는다
    // 칸을 비워 치기 전 주소로 돌아가면, 같은 기록이 두 개 남지 않게 처음 칠 때 남긴 기록을 뒤로 가기로 되돌린다.
    // shortcut: 비우고 0.3초 안에 칸을 떠나거나 새로고침한 뒤 비우면 같은 기록이 하나 더 남는다(뒤로 가기를 한 번 더 눌러야 함), 기록을 직접 관리하려면 채점 뒤에
    if (!leaving.current && params.toString() === origin) {
      origin = null;
      selfBack.current = true;
      return back();
    }
    // 두 칸 모두 치는 중이 아닐 때(처음 칠 때)만 새 기록을 남겨(push) 뒤로 가기 한 번이면 치기 전 화면(보던 비교)으로 돌아가게 하고,
    // 이어 치는 글자와 다른 칸 글자는 그 기록만 바꾼다(replace).
    // scroll: false — 글자를 칠 때마다 페이지가 맨 위로 올라가지 않게 한다 (내려서 목록을 보던 중이어도 그대로)
    const typing = searchParams.has('fq') || searchParams.has('tq');
    if (!typing) origin = searchParams.toString();
    (typing ? replace : push)(`${pathname}?${params.toString()}`, { scroll: false });
  }, 300);
  // 장소가 바뀌면(바꾸기, 뒤로 가기 등) 아직 안 보낸 입력은 버린다. 안 그러면 옛 검색어가 다시 들어가 목록이 또 뜬다
  useEffect(() => () => handleSearch.cancel(), [picked, handleSearch]);
  // 뒤로·앞으로 가기를 하면 아직 안 보낸 입력을 버리고 칸에서 나온다. 그래야 그 입력이 다시 기록을 만들지 않고,
  // 아래 효과가 칸 글자를 돌아간 기록의 주소에 맞춘다 (칸에 머물러 있으면 치던 글자가 그대로 남는다).
  // 라우터가 화면을 먼저 바꿀 수도 있어서, 칸에서 나온 뒤 pops를 올려 아래 효과를 한 번 더 돌린다
  useEffect(() => {
    const onPop = () => {
      if (selfBack.current) {
        selfBack.current = false; // 칸을 비워서 부른 뒤로 가기: 칸에 그대로 머문다 (이어서 칠 수 있게)
        return;
      }
      handleSearch.cancel();
      box.current?.blur();
      setPops((n) => n + 1);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [handleSearch]);
  // 주소가 바뀌면(장소를 골랐거나, 처음부터, 뒤로·앞으로 가기) 칸 글자를 주소에 맞춘다: 치던 검색어가 있으면 그것, 없으면 고른 장소 이름(없으면 빈칸).
  // 칸에서 글자를 치는 중이면 건드리지 않는다
  useEffect(() => {
    if (box.current && document.activeElement !== box.current) box.current.value = typed ?? name;
  }, [searchParams, typed, name, pops]);

  return (
    <div className="flex items-center gap-3 rounded-lg border border-gray-300 bg-white px-4 focus-within:border-emerald-600">
      <label htmlFor={field} className={`shrink-0 text-sm font-semibold ${field === 'from' ? 'text-emerald-700' : 'text-gray-800'}`}>
        {label}
      </label>
      <input
        ref={box}
        id={field}
        className="block w-full min-w-0 py-3 text-base outline-none"
        placeholder={placeholder}
        autoComplete="off"
        onFocus={(e) => e.target.select()} // 고른 이름이 들어 있어도 누르면 전체 선택돼 바로 새로 칠 수 있다
        onChange={(e) => handleSearch(e.target.value)}
        // 칸을 떠날 때 기다리던 검색을 바로 보낸다. 그러면 목록을 0.3초 안에 눌러도 그 클릭이 나중 이동이라 이긴다.
        // 비워 두거나 공백만 남기고 떠나면 고른 장소 이름을 다시 보여 준다 (고른 장소는 지우지 않았으므로)
        onBlur={(e) => {
          leaving.current = true;
          handleSearch.flush();
          leaving.current = false;
          if (!e.target.value.trim()) e.target.value = name;
        }}
        defaultValue={typed ?? name}
      />
    </div>
  );
}
