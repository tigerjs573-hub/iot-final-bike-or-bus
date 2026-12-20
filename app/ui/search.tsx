'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useDebouncedCallback } from 'use-debounce';

// 입력을 멈추고 0.3초 뒤에 주소의 ?query= 를 바꾼다. 결과 목록은 서버에서 그 값으로 다시 그린다
export default function Search({ placeholder }: { placeholder: string }) {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const { replace } = useRouter();

  const handleSearch = useDebouncedCallback((term: string) => {
    const params = new URLSearchParams(searchParams);
    if (term) params.set('query', term);
    else params.delete('query');
    replace(`${pathname}?${params.toString()}`);
  }, 300);

  return (
    <div className="relative">
      <label htmlFor="search" className="sr-only">
        장소·주소 검색
      </label>
      {/* 출발·도착이 바뀌면(처음부터, 바꾸기) 입력창을 새로 만들어 주소의 검색어와 맞춘다. 글자를 칠 때는 query만 바뀌어 그대로 둔다 */}
      <input
        key={`${searchParams.get('from')}|${searchParams.get('to')}`}
        id="search"
        className="block w-full rounded-lg border border-gray-300 px-4 py-3 text-base outline-none focus:border-emerald-600"
        placeholder={placeholder}
        onChange={(e) => handleSearch(e.target.value)}
        defaultValue={searchParams.get('query')?.toString()}
      />
    </div>
  );
}
