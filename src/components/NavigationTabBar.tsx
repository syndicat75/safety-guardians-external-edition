/**
 * @file NavigationTabBar.tsx
 * @description 통합 안전보건 시스템의 상단 대시보드 및 메뉴 접근을 제어하는 고도화 수평 탭바 컴포넌트입니다.
 *             PC 가로 휠 스크롤링, 좌우 스크롤 이송 화살표, 현재 활성화 메뉴 중심 자동 뷰 스크롤(scrollIntoView),
 *             그리고 대량 메뉴 접근을 돕는 "더보기(Dropdown)" 팝업을 반응형으로 완비 제공합니다.
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { ChevronLeft, ChevronRight, ChevronDown, Check } from 'lucide-react';
import { logFunctionCall, logEvent } from '../utils/logger';

interface NavigationMenu {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  adminOnly: boolean;
  onClick: () => void;
}

interface NavigationTabBarProps {
  menus: NavigationMenu[];
  activeScreen: string;
}

/**
 * 반응형 수평 스크롤 탭바 컴포넌트입니다.
 * 
 * @param {NavigationTabBarProps} props - 수평 메뉴 목록 및 활성 화면 바인딩 정보
 * @returns {React.JSX.Element} 향상된 스크롤 UX가 반영된 탑 탭 내비게이션 바
 */
export default function NavigationTabBar({
  menus,
  activeScreen
}: NavigationTabBarProps): React.JSX.Element {
  logFunctionCall('NavigationTabBar.Render', { activeScreen, totalMenus: menus.length });

  const containerRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState<boolean>(false);
  const [canScrollRight, setCanScrollRight] = useState<boolean>(false);
  const [isDropdownOpen, setIsDropdownOpen] = useState<boolean>(false);
  const [visibleMenuIds, setVisibleMenuIds] = useState<Record<string, boolean>>({});

  // --- 스크롤 상태 및 메뉴 가시성 검측 갱신 ---
  /**
   * 스크롤 컨테이너의 현재 이송 거리와 전체 가용 너비를 검측하여 좌/우 화살표 버튼의 활성화(노출) 여부를 갱신합니다.
   * 또한 화면(컨테이너) 내에 표시되고 있는 탭 목록을 트래킹하여 "더보기" 메뉴에 중복 노출되지 않도록 제어합니다.
   */
  const updateScrollAndVisibility = useCallback(() => {
    logFunctionCall('NavigationTabBar.updateScrollAndVisibility');
    const container = containerRef.current;
    if (container) {
      const { scrollLeft, scrollWidth, clientWidth } = container;
      // 브라우저 둥글림 보정을 위해 수치 유격(1px) 부여
      setCanScrollLeft(scrollLeft > 1);
      setCanScrollRight(scrollLeft + clientWidth < scrollWidth - 1);

      const containerRect = container.getBoundingClientRect();
      const visibilityMap: Record<string, boolean> = {};

      menus.forEach((menu) => {
        const element = document.getElementById(`nav-screen-${menu.id.toLowerCase()}`);
        if (element) {
          const rect = element.getBoundingClientRect();
          // 메뉴 항목의 가로 정중앙선이 탭바 컨테이너 가로 시야 영역 내에 있는지 검증
          const elementCenter = rect.left + rect.width / 2;
          const isVisible = elementCenter >= containerRect.left && elementCenter <= containerRect.right;
          visibilityMap[menu.id] = isVisible;
        } else {
          visibilityMap[menu.id] = true;
        }
      });

      setVisibleMenuIds(visibilityMap);
    }
  }, [menus]);

  // --- 스크롤 완료 이벤트 리스너 연계 ---
  useEffect(() => {
    logFunctionCall('NavigationTabBar.ScrollInitEffect');
    const container = containerRef.current;
    if (!container) return;

    updateScrollAndVisibility();

    const onScroll = () => {
      updateScrollAndVisibility();
    };

    // 스크롤 이벤트 감지 등록
    container.addEventListener('scroll', onScroll, { passive: true });

    // 브라우저 뷰포트 크기 변동에 따른 재갱신 바인딩
    const resizeObserver = new ResizeObserver(() => {
      updateScrollAndVisibility();
    });
    resizeObserver.observe(container);

    // 마운트 직후 레이아웃 정비를 위해 추가 타이머 기포팅
    const initTimer = setTimeout(updateScrollAndVisibility, 350);

    return () => {
      container.removeEventListener('scroll', onScroll);
      resizeObserver.disconnect();
      clearTimeout(initTimer);
    };
  }, [updateScrollAndVisibility, menus]);

  // --- 현재 선택된 탭 중심으로 자동 스크롤(scrollIntoView) 구현 ---
  useEffect(() => {
    logFunctionCall('NavigationTabBar.ActiveTabChangeEffect', { activeScreen });
    if (!activeScreen) return;

    // 활성 화면에 맵핑되는 버튼 요소를 동적 쿼리하여 위치 강제 보정
    const timer = setTimeout(() => {
      const activeElement = document.getElementById(`nav-screen-${activeScreen.toLowerCase()}`);
      if (activeElement) {
        logEvent('NAV_SCROLL_FOCUS', `Auto focus tab: ${activeScreen}`);
        activeElement.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
          inline: 'center'
        });
        
        // 스크롤 포커스 완료 후 최신 노출 상태 갱신
        setTimeout(updateScrollAndVisibility, 300);
      }
    }, 150); // DOM 렌더 타임 유격 반영

    return () => clearTimeout(timer);
  }, [activeScreen, updateScrollAndVisibility]);

  // --- 좌우 이동 화살표 액션 핸들러 ---
  /**
   * 클릭 시 지정된 픽셀 폭(240px)만큼 수평 축으로 부드러운 스크롤 이송을 시행합니다.
   * 
   * @param {'LEFT' | 'RIGHT'} direction - 이송할 방향
   */
  const handleScrollStep = (direction: 'LEFT' | 'RIGHT') => {
    logFunctionCall('NavigationTabBar.handleScrollStep', { direction });
    const container = containerRef.current;
    if (!container) return;

    const scrollAmount = 240;
    const targetLeft = direction === 'LEFT'
      ? container.scrollLeft - scrollAmount
      : container.scrollLeft + scrollAmount;

    container.scrollTo({
      left: targetLeft,
      behavior: 'smooth'
    });

    logEvent('NAV_TAB_CHEVRON_CLICK', `Scrolled navigation tab ${direction}`);
  };

  // --- PC 마우스 휠 이벤트 가로 횡형 이송 변환 ---
  /**
   * 마우스 휠 세로 입력을 가로 스크롤 이동량으로 변전시켜 이식합니다.
   * 
   * @param {React.WheelEvent<HTMLDivElement>} e - 수신된 리액트 마우스 휠 이벤트
   */
  const handleWheelScroll = (e: React.WheelEvent<HTMLDivElement>) => {
    logFunctionCall('NavigationTabBar.handleWheelScroll', { deltaY: e.deltaY });
    const container = containerRef.current;
    if (!container) return;

    // 만약 현재 컨테이너가 가로 스크롤링이 불가능한 구조라면, 전체 페이지 세로 스크롤로 폴백 위임
    const isScrollable = container.scrollWidth > container.clientWidth;
    if (!isScrollable) return;

    const isScrollingLeft = e.deltaY < 0;
    const isAtStart = container.scrollLeft <= 0;
    const isAtEnd = container.scrollLeft + container.clientWidth >= container.scrollWidth - 1;

    // 가로 스크롤의 양 극단에 도달하여 더 갈 곳이 없는 경우 전체 페이지 세로 스크롤을 유지시키기 위해,
    // 스크롤 가용 범위 내에 있을 때만 preventDefault 처리를 수행합니다.
    if ((isScrollingLeft && !isAtStart) || (!isScrollingLeft && !isAtEnd)) {
      e.preventDefault();
      container.scrollLeft += e.deltaY * 0.85; // 다소 감쇠된 세련된 이동비 반영
    }
  };

  // --- 드롭다운 외부 클릭 감지 차단판 ---
  useEffect(() => {
    logFunctionCall('NavigationTabBar.DropdownBlurEffect');
    if (!isDropdownOpen) return;

    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('#nav-more-dropdown-trigger') && !target.closest('#nav-more-dropdown-panel')) {
        setIsDropdownOpen(false);
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isDropdownOpen]);

  return (
    <div className="w-full border-t border-slate-200 bg-white relative select-none" id="navigation-tab-bar-root">
      
      {/* 바깥 컨테이너 내에서 스크롤 버튼과 탭바 정렬 */}
      <div className="w-full max-w-7xl mx-auto px-1 md:px-4 h-11 md:h-12 flex items-center relative overflow-visible">
        
        {/* [1] 좌측 이동 화살표 단추 */}
        <button
          type="button"
          disabled={!canScrollLeft}
          onClick={() => handleScrollStep('LEFT')}
          className={`h-full px-1.5 md:px-2 flex items-center justify-center transition-all focus:outline-none border-r border-slate-100 shrink-0 ${
            canScrollLeft 
              ? 'text-indigo-600 hover:bg-slate-50 opacity-100 cursor-pointer' 
              : 'text-slate-300 opacity-35 cursor-not-allowed'
          }`}
          title="왼쪽으로 이동"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        {/* [2] 메인 탭바 스크롤 컨테이너 */}
        <div
          ref={containerRef}
          onWheel={handleWheelScroll}
          className="flex-1 h-full overflow-x-auto flex items-center whitespace-nowrap scrollbar-thin scrollbar-track-slate-50 scrollbar-thumb-slate-300 overscroll-behavior-x-contain"
          style={{ WebkitOverflowScrolling: 'touch' }}
        >
          <div className="flex h-full items-center divide-x divide-slate-150">
            {menus.map((menu, idx) => {
              const isActive = activeScreen === menu.id;
              const IconComp = menu.icon;

              return (
                <button
                  key={menu.id}
                  id={`nav-screen-${menu.id.toLowerCase()}`}
                  type="button"
                  onClick={() => {
                    logEvent('NAV_TAB_CLICK', `Clicked menu item: ${menu.id}`);
                    menu.onClick();
                  }}
                  className={`flex-1 min-w-[125px] md:min-w-[145px] h-full flex flex-row items-center justify-center gap-2.5 transition-all duration-150 cursor-pointer px-4 focus:outline-none ${
                    isActive
                      ? 'bg-indigo-600 text-white font-bold shadow-inner'
                      : 'text-slate-600 hover:text-indigo-950 hover:bg-slate-50/80'
                  }`}
                >
                  <IconComp className={`w-[18px] h-[18px] md:w-[20px] md:h-[20px] shrink-0 ${isActive ? 'text-white' : menu.id === 'INPUT' ? 'text-emerald-600' : 'text-slate-400'}`} />
                  <span className="text-[13px] md:text-[14.5px] font-semibold leading-none text-center tracking-tight">
                    {menu.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* [3] 우측 이동 화살표 단추 */}
        <button
          type="button"
          disabled={!canScrollRight}
          onClick={() => handleScrollStep('RIGHT')}
          className={`h-full px-1.5 md:px-2 flex items-center justify-center transition-all focus:outline-none border-l border-slate-100 shrink-0 ${
            canScrollRight 
              ? 'text-indigo-600 hover:bg-slate-50 opacity-100 cursor-pointer' 
              : 'text-slate-300 opacity-35 cursor-not-allowed'
          }`}
          title="오른쪽으로 이동"
        >
          <ChevronRight className="w-4 h-4" />
        </button>

        {/* [4] 더보기 드롭다운 포탈 (메뉴 다발 대응 보너스 UX) */}
        {(() => {
          const hiddenMenus = menus.filter(menu => !visibleMenuIds[menu.id]);
          if (hiddenMenus.length === 0) return null;

          return (
            <div className="relative h-full shrink-0 flex items-center overflow-visible border-l border-slate-150">
              <button
                id="nav-more-dropdown-trigger"
                type="button"
                onClick={() => {
                  logFunctionCall('NavigationTabBar.toggleDropdown');
                  setIsDropdownOpen(prev => !prev);
                }}
                className={`h-full px-4.5 flex items-center justify-center gap-1.5 hover:bg-slate-50 cursor-pointer text-slate-600 transition-colors focus:outline-none ${
                  isDropdownOpen ? 'bg-indigo-50/50 text-indigo-700 font-extrabold' : ''
                }`}
                title="더 많은 전체 메뉴 확인"
              >
                <span className="text-[13px] md:text-[14px] font-semibold tracking-tight shrink-0">더보기</span>
                <ChevronDown className={`w-[16px] h-[16px] transition-transform duration-200 ${isDropdownOpen ? 'rotate-180 text-indigo-600' : ''}`} />
              </button>

              {/* 드롭다운 서브패널 (포탈) */}
              {isDropdownOpen && (
                <div
                  id="nav-more-dropdown-panel"
                  className="absolute right-0 top-full mt-1.5 w-52 bg-white/95 backdrop-blur-md border border-slate-200 rounded-xl shadow-2xl z-[9999] py-1.5 divide-y divide-slate-100 animate-fade-in"
                >
                  <div className="py-1">
                    {hiddenMenus.map((menu) => {
                      const isActive = activeScreen === menu.id;
                      const IconComp = menu.icon;

                      return (
                        <button
                          key={menu.id}
                          type="button"
                          onClick={() => {
                            logEvent('NAV_DROPDOWN_CLICK', `Clicked dropdown item: ${menu.id}`);
                            menu.onClick();
                            setIsDropdownOpen(false);
                          }}
                          className={`w-full text-left px-4 py-2.5 flex items-center justify-between gap-3 transition-colors cursor-pointer text-[13px] md:text-[14px] ${
                            isActive 
                              ? 'bg-indigo-50 text-indigo-700 font-bold' 
                              : 'text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <IconComp className={`w-[16px] h-[16px] shrink-0 ${isActive ? 'text-indigo-600' : 'text-slate-400'}`} />
                            <span className="truncate leading-none font-semibold">{menu.label}</span>
                          </div>
                          {isActive && <Check className="w-[16px] h-[16px] text-indigo-600 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })()}

      </div>

    </div>
  );
}
