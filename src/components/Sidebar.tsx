/**
 * @file Sidebar.tsx
 * @description SAFETY GUARDIANS 시스템의 고성능 왼쪽 세로 사이드바 컴포넌트입니다.
 *             반응형 모바일 서브패널(드롭 오버 레이어) 기능 및 데스크톱 접이식 압축뷰를 지원합니다.
 *             모든 상호작용 및 생명주기 제어에 상세 추적 로그를 기록합니다.
 */

import CompanyLogo from './branding/CompanyLogo';
import { useCompanyBranding } from '../config/useCompanyBranding';
import React, { useEffect, useState, useRef } from 'react';
import { ChevronLeft, ChevronDown, ChevronRight, LogOut, Cloud, Download, Star, LayoutDashboard, ClipboardCheck, NotebookPen, ShieldCheck, BarChart3, Settings2, Users, Folder } from 'lucide-react';
import { logFunctionCall, logEvent } from '../utils/logger';
import { CurrentUser } from '../types';
import { isUserAdmin } from '../utils/authHelper';

// Group only the menus already authorized by App. Never create new routes here.
const MENU_GROUPS = [
  { id: 'overview', label: '종합 현황', icon: LayoutDashboard, ids: ['MAP','DASHBOARD','EXECUTIVE_DASHBOARD','WORKPLACE_STATUS'] },
  { id: 'inspection', label: '점검 관리', icon: ClipboardCheck, ids: ['SCHEDULER','MONTHLY_CHECKLIST','SELF_INSPECTION','INPUT','LIST'] },
  { id: 'safety', label: '안전보건 업무관리', icon: NotebookPen, ids: ['SAFETY_DAILY_LOG'] },
  { id: 'improvement', label: '개선조치 관리', icon: ShieldCheck, ids: ['ACTION_PLAN','IMPROVEMENT_ACTIONS'] },
  { id: 'report', label: '보고서 및 통계', icon: BarChart3, ids: ['EXECUTIVE_QUARTERLY_REPORT','IMPROVEMENT_REPORT','RECURRING_ISSUES'] },
  { id: 'standards', label: '기준 및 문항 관리', icon: Settings2, ids: ['TEMPLATE','CHECKLIST_VERSION_MANAGER'] },
  { id: 'system', label: '시스템 관리', icon: Users, ids: ['USER_MANAGEMENT','COMPANY_SETTINGS','FIREBASE_MANAGEMENT','INTEGRITY_CENTER','STORAGE_MANAGEMENT'] },
];
// Top-level menus rendered above the groups (notices, safety calendar).
const TOP_MENU_IDS = ['NOTICE_MANAGEMENT', 'SAFETY_CALENDAR'];
const knownMenuIds = new Set([...TOP_MENU_IDS, ...MENU_GROUPS.flatMap(group => group.ids)]);
function groupForScreen(screen: string): string | null {
  return MENU_GROUPS.find(group => group.ids.includes(screen))?.id || (knownMenuIds.has(screen) ? null : 'other');
}
function loadSidebarPreference(key: string): { open: string | null; favorites: string[]; saved: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || 'null');
    if (raw && Array.isArray(raw.favorites)) return {
      open: typeof raw.open === 'string' ? raw.open : null,
      saved: true,
      favorites: [...new Set<string>(raw.favorites.filter((id: unknown) => typeof id === 'string'))].slice(0, 30)
    };
  } catch { /* Storage can be unavailable in installed PWA mode. */ }
  return {open: null, favorites: [], saved: false};
}

export interface NavigationMenu {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  adminOnly: boolean;
  badge?: number | string;
  isUrgent?: boolean;
  ariaLabel?: string;
  onClick: () => void;
}

interface SidebarProps {
  menus: NavigationMenu[];
  activeScreen: string;
  isNavCollapsed: boolean;
  setIsNavCollapsed: (val: boolean) => void;
  currentUser: CurrentUser | null;
  onAdminReauth: () => Promise<CurrentUser>;
  onLogout: () => void;
  user: any; // Firebase User for cloud status
  signInWithGoogle: () => Promise<any>;
  onOpenInstallPrompt?: () => void;
  isStandalone?: boolean;
}

/**
 * 시스템 통합 왼쪽 고정 세로 사이드바 컴포넌트입니다.
 * 
 * @param {SidebarProps} props - 사이드바 렌더링에 필요한 메뉴 목록, 접힘 상태 및 콜백 함수들
 * @returns {React.JSX.Element} 세련된 비주얼의 세로 사이드바 및 모바일 전용 오버레이 서브뷰
 */
export default function Sidebar({
  menus,
  activeScreen,
  isNavCollapsed,
  setIsNavCollapsed,
  currentUser,
  onAdminReauth,
  onLogout,
  user,
  signInWithGoogle,
  onOpenInstallPrompt,
  isStandalone
}: SidebarProps): React.JSX.Element {
  const branding = useCompanyBranding();
  logFunctionCall('Sidebar.Render', { activeScreen, isNavCollapsed, totalMenus: menus.length });

  // 관리자 여부 판정 (사업장 사용자는 관리자 전용 메뉴 완전 제외)
  const isAdmin = isUserAdmin(currentUser);
  const visibleMenus = menus.filter(m => !m.adminOnly || isAdmin);
  const preferenceKey = 'sg_sidebar_v1:' + encodeURIComponent(String(currentUser?.id || 'guest')) + ':' +
    encodeURIComponent(String(currentUser?.activeMembershipSiteId || currentUser?.siteId || currentUser?.siteName || 'all'));
  const [preference, setPreference] = useState(() => loadSidebarPreference(preferenceKey));
  const [openGroup, setOpenGroup] = useState<string | null>(() => preference.saved ? preference.open : groupForScreen(activeScreen));
  const previousScreen = useRef(activeScreen);
  // App remounts this sidebar when the authenticated account/workplace changes.
  useEffect(() => {
    if (previousScreen.current === activeScreen) return;
    previousScreen.current = activeScreen;
    const group = groupForScreen(activeScreen);
    if (group) setOpenGroup(group);
  }, [activeScreen]);
  useEffect(() => {
    try { localStorage.setItem(preferenceKey, JSON.stringify({open: openGroup, favorites: preference.favorites})); }
    catch { /* Keep session-only preferences on quota/storage failures. */ }
  }, [preferenceKey, openGroup, preference.favorites]);
  const toggleFavorite = (id: string) => {
    if (!visibleMenus.some(menu => menu.id === id)) return;
    setPreference(old => ({...old, favorites: old.favorites.includes(id) ? old.favorites.filter(x => x !== id) : [...old.favorites, id].slice(0,30)}));
  };
  const byId = new Map(visibleMenus.map(menu => [menu.id, menu]));
  const groupedMenus = MENU_GROUPS.map(group => ({...group, items: group.ids.map(id => byId.get(id)).filter((m): m is NavigationMenu => !!m)}));
  const otherMenus = visibleMenus.filter(menu => !knownMenuIds.has(menu.id));
  const groups = [...groupedMenus, {id:'other', label:'기타 업무', icon:Folder, ids:otherMenus.map(m=>m.id), items:otherMenus}].filter(group=>group.items.length > 0);
  const favorites = preference.favorites.map(id=>byId.get(id)).filter((m): m is NavigationMenu => !!m);
  const topMenus = TOP_MENU_IDS.map(id => byId.get(id)).filter((m): m is NavigationMenu => !!m);
  const positiveBadge = (menu: NavigationMenu) => Number(menu.badge) > 0;
  const badgeLabel = (menu: NavigationMenu) => menu.ariaLabel || (positiveBadge(menu) ? menu.label + (menu.id === 'MONTHLY_CHECKLIST' ? ' 올해 내 결재 대기 ' : menu.id === 'IMPROVEMENT_ACTIONS' ? ' 미완료 ' : ' 처리 대상 ') + menu.badge + '건' : menu.label);


  /**
   * @function handleMenuClick
   * @description 메뉴 항목 클릭 시 상태 로그를 추적하고, 모바일 뷰인 경우 사이드바를 자동으로 접습니다.
   * @param {NavigationMenu} menu - 선택된 메뉴 객체
   */
  const handleMenuClick = (menu: NavigationMenu) => {
    logFunctionCall('Sidebar.handleMenuClick', { menuId: menu.id });
    
    // 비관리자가 관리자 전용 메뉴 클릭 시 원천 차단
    if (menu.adminOnly && !isAdmin) {
      logEvent('SECURITY_UNAUTHORIZED', `Blocked unauthorized click on menu: ${menu.label}`);
      return;
    }

    logEvent('SIDEBAR_MENU_CLICK', `Clicked menu: ${menu.label}`);
    menu.onClick();
    
    // 모바일 환경(창 크기 1024px 미만)이면 메뉴 클릭 시 사이드바를 닫아 본문 가독성을 확보합니다.
    if (window.innerWidth < 1024) {
      setIsNavCollapsed(true);
    }
  };

  /**
   * @function handleReauth
   * @description 사이드바에서 구글 관리자 재인증을 중앙화된 helper를 통해 처리합니다.
   */
  const handleReauth = async () => {
    logFunctionCall('Sidebar.handleReauth');
    try {
      await onAdminReauth();
      logEvent('SIDEBAR_REAUTH_SUCCESS', 'Sidebar reauth completed successfully.');
    } catch (e: any) {
      console.error('Sidebar reauth failed:', e);
      if (e?.message === 'GOOGLE_REAUTH_REQUIRES_TOP_LEVEL') {
        alert("Google 관리자 인증은 운영 주소의 최상위 창에서 진행해야 합니다.\n운영주소를 새 탭으로 열어 다시 인증해주세요.");
      } else if (e?.message === 'ADMIN_FIREBASE_ACCOUNT_MISMATCH') {
        alert("선택된 Google 계정이 사용자관리에 등록된 관리자 Google 계정과 일치하지 않습니다.\n올바른 계정으로 인증해 주세요.");
      } else if (e?.message && e.message.includes('선택한 Google 계정이')) {
        alert(e.message);
      } else if (e?.message && (
        e.message.includes('EXPECTED_APP_ACCOUNT_NOT_FOUND') ||
        e.message.includes('STALE_APP_SESSION_ACCOUNT_MISSING') ||
        e.message.includes('REMOTE_ADMIN_ACCOUNT_NOT_FOUND')
      )) {
        alert(`현재 로그인 세션에 해당하는 사용자관리 계정을 찾을 수 없습니다.\n\n삭제 또는 변경된 계정:\n${currentUser?.id || 'unknown'}\n\n기존 세션을 종료합니다.\n새로운 사용자 ID로 다시 로그인해주세요.`);
      } else {
        alert(`인증에 실패했습니다: ${e?.message || e}`);
      }
    }
  };

  return (
    <>
      {/* [모바일 가림막 백드롭] 모바일에서 사이드바가 열려있을 때(isNavCollapsed가 false일 때) 나타나는 반투명 검은 배경 */}
      {!isNavCollapsed && (
        <div 
          className="fixed inset-0 bg-slate-950/45 backdrop-blur-xs z-40 lg:hidden transition-opacity duration-300"
          onClick={() => {
            logFunctionCall('Sidebar.backdropClick');
            setIsNavCollapsed(true);
          }}
          id="sidebar-mobile-backdrop"
        />
      )}

      {/* [메인 사이드바 컨테이너] - Premium Light Sidebar */}
      <aside
        id="sidebar-root-aside"
        className={`fixed top-0 bottom-0 left-0 z-50 bg-white text-slate-700 border-r border-slate-200 flex flex-col transition-all duration-300 ease-in-out ${
          isNavCollapsed 
            ? 'w-0 -translate-x-full lg:w-[76px] lg:translate-x-0' 
            : 'w-[260px] translate-x-0'
        }`}
      >
        {/* [1] 최상단 브랜드 로고 영역 */}
        <div className="h-16 border-b border-slate-100 flex items-center justify-between px-4 shrink-0 overflow-hidden">
          <div 
            onClick={() => {
              logFunctionCall('Sidebar.brandClick');
              // 기본 화면 이동 대응
              const defaultMenu = visibleMenus[0];
              if (defaultMenu) {
                handleMenuClick(defaultMenu);
              }
            }}
            className="flex items-center gap-2.5 cursor-pointer select-none py-1 group focus:outline-none min-w-0"
          >
            <CompanyLogo className="h-7 w-auto max-w-[56px]" />
            {!isNavCollapsed && (
              <div className="flex flex-col text-left min-w-0">
                <span className="text-[14px] font-black text-slate-900 uppercase tracking-tight leading-none truncate">
                  {branding.systemName}
                </span>
                <span className="text-[8px] text-slate-500 font-extrabold tracking-normal mt-1 leading-none truncate">
                  {branding.companyName || '안전보건 점검 자동화'}
                </span>
              </div>
            )}
          </div>

          {/* 데스크톱 접기 단추 (사이드바 내부) - Expanded 상태일 때만 보임 */}
          {!isNavCollapsed && (
            <button
              type="button"
              onClick={() => {
                logFunctionCall('Sidebar.toggleCollapse');
                setIsNavCollapsed(true);
              }}
              className="hidden lg:flex p-1.5 hover:bg-slate-100 text-slate-500 hover:text-slate-800 rounded-lg transition cursor-pointer"
              title="사이드바 접기"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* [2] 사용자 핵심 정보 카드 (상단 배치) */}
        {currentUser && !isNavCollapsed && (
          <div className="p-4 bg-slate-50 border-b border-slate-150 shrink-0">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-full bg-indigo-600 text-white flex items-center justify-center text-[13px] font-black uppercase shrink-0 shadow-sm select-none">
                {currentUser.id.charAt(0).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0 text-left">
                <div className="flex items-center gap-1.5">
                  <span className="text-[12px] font-black text-slate-800 leading-tight truncate" title={currentUser.id}>
                    {currentUser.id}
                  </span>
                  <span className="text-[8px] font-extrabold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 border border-indigo-200 shrink-0 leading-none">
                    {currentUser.role === 'admin' ? '원격관리' : '현장'}
                  </span>
                </div>
                <span className="text-[10px] text-slate-500 font-medium block truncate mt-0.5">
                  {currentUser.role === 'admin' ? '전국 종합 권한' : currentUser.siteName}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* [3] 권한별 그룹 메뉴 / 즐겨찾기 */}
        <nav aria-label="주 메뉴" className="flex-1 overflow-y-auto py-3 px-2 space-y-1 scrollbar-thin scrollbar-thumb-slate-200 scrollbar-track-transparent">
          {(() => {
            const renderItem = (menu: NavigationMenu, nested = false) => {
              const active = activeScreen === menu.id;
              const starred = preference.favorites.includes(menu.id);
              const IconComp = menu.icon;
              return (
                <div key={menu.id} className={`flex items-center rounded-xl min-w-0 ${active ? 'bg-indigo-600 text-white shadow-sm' : 'hover:bg-indigo-50/60 text-slate-600'} ${nested && !isNavCollapsed ? 'ml-3' : ''}`}>
                  <button type="button" onClick={() => handleMenuClick(menu)} aria-label={badgeLabel(menu)} aria-current={active ? 'page' : undefined}
                    title={badgeLabel(menu)}
                    className={`flex flex-1 min-w-0 items-center gap-2.5 rounded-xl py-2.5 ${isNavCollapsed ? 'justify-center px-1' : 'px-2.5 text-left'} focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-400 cursor-pointer`}>
                    <span className="relative shrink-0">
                      <IconComp className={`${nested ? 'w-4 h-4' : 'w-5 h-5'} ${active ? 'text-white' : menu.id === 'INPUT' ? 'text-emerald-500' : 'text-slate-400'}`} />
                      {isNavCollapsed && (positiveBadge(menu) || menu.isUrgent) && <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-rose-500 ring-2 ring-white"/>}
                    </span>
                    {!isNavCollapsed && <>
                      <span className="flex-1 min-w-0 text-[12px] font-semibold leading-snug break-keep">{menu.label}</span>
                      {menu.isUrgent && <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0"/>}
                      {positiveBadge(menu) && <span className={`shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${active ? 'bg-white text-indigo-700' : 'bg-rose-500 text-white'}`}>{menu.badge}</span>}
                    </>}
                  </button>
                  {!isNavCollapsed && <button type="button" aria-label={menu.label + (starred ? ' 즐겨찾기 해제' : ' 즐겨찾기 추가')} aria-pressed={starred}
                    title={starred ? '즐겨찾기 해제' : '즐겨찾기 추가'} onClick={() => toggleFavorite(menu.id)}
                    className={`p-1.5 mr-1 rounded-lg shrink-0 focus-visible:outline focus-visible:outline-2 ${active ? 'text-white/80 hover:bg-white/20' : starred ? 'text-amber-500' : 'text-slate-300 hover:text-amber-500'}`}>
                    <Star className={`w-3.5 h-3.5 ${starred ? 'fill-current' : ''}`}/>
                  </button>}
                </div>
              );
            };
            return <>
              {topMenus.map(menu => <React.Fragment key={menu.id}>{renderItem(menu)}</React.Fragment>)}
              {!isNavCollapsed && <div className="pt-2 pb-1">
                <div className="flex items-center gap-2 px-2.5 py-1.5 text-[10px] font-extrabold text-slate-500">
                  <Star className="w-3.5 h-3.5 text-amber-500"/> 즐겨찾기
                </div>
                {favorites.length ? favorites.map(menu => renderItem(menu, true)) :
                  <p className="px-3 py-1 text-[10px] text-slate-400 leading-relaxed">메뉴 옆 별을 눌러 추가하세요.</p>}
              </div>}
              {isNavCollapsed && favorites.length > 0 && <div className="border-y border-slate-100 py-1 space-y-1">{favorites.map(menu => renderItem(menu))}</div>}
              {groups.map(group => {
                const active = group.items.some(menu => menu.id === activeScreen);
                const open = openGroup === group.id;
                const GroupIcon = group.icon;
                const pending = group.items.some(menu=>positiveBadge(menu) || menu.isUrgent);
                return <section key={group.id} className="border-t border-slate-100 pt-1">
                  <button type="button" aria-expanded={!isNavCollapsed && open} title={group.label}
                    aria-label={group.label + (pending ? ' · 처리 대상 있음' : '')}
                    onClick={() => {
                      if (isNavCollapsed) { setOpenGroup(group.id); setIsNavCollapsed(false); }
                      else setOpenGroup(open ? null : group.id);
                    }}
                    className={`w-full flex items-center gap-2.5 rounded-xl py-2.5 px-2.5 text-left transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-400 ${isNavCollapsed ? 'justify-center' : ''} ${active ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700 hover:bg-slate-50'}`}>
                    <span className="relative shrink-0">
                      <GroupIcon className={`w-5 h-5 ${active ? 'text-indigo-600' : 'text-slate-500'}`}/>
                      {pending && <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-rose-500 ring-1 ring-white"/>}
                    </span>
                    {!isNavCollapsed && <>
                      <span className="flex-1 min-w-0 text-[12px] font-extrabold leading-snug break-keep">{group.label}</span>
                      {open ? <ChevronDown className="w-4 h-4 shrink-0 text-slate-400"/> : <ChevronRight className="w-4 h-4 shrink-0 text-slate-400"/>}
                    </>}
                  </button>
                  {!isNavCollapsed && open && <div className="ml-3 pl-1 border-l border-indigo-100 space-y-0.5 mt-0.5 mb-1">{group.items.map(menu => renderItem(menu, true))}</div>}
                </section>;
              })}
            </>;
          })()}
        </nav>

        {/* [4] 최하단 푸터 상태바 & 로그아웃 단추 */}
        <div className="p-3 border-t border-slate-100 shrink-0 space-y-2 bg-slate-50/50">
          
          {/* 클라우드 동기화 캡슐 (사이드바 내부 간편 노출) */}
          {!isNavCollapsed ? (
            <div className={`px-3 py-2 rounded-xl border flex flex-col gap-1.5 ${currentUser?.cloudAuthStatus === 'reauth_required' ? 'bg-rose-50 border-rose-200' : 'bg-slate-50 border-slate-150'}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Cloud className={`w-4 h-4 shrink-0 ${currentUser?.cloudAuthStatus === 'reauth_required' ? 'text-rose-500 animate-bounce' : user ? 'text-emerald-500 animate-pulse' : 'text-amber-500'}`} />
                  <span className={`text-[10px] font-bold truncate ${currentUser?.cloudAuthStatus === 'reauth_required' ? 'text-rose-600' : 'text-slate-600'}`}>
                    {currentUser?.cloudAuthStatus === 'reauth_required' ? '구글 재인증 필요' : user ? '클라우드 동조 작동 중' : '클라우드 연동 끊김'}
                  </span>
                </div>
                {(currentUser?.cloudAuthStatus === 'reauth_required' || !user) && (
                  <button
                    type="button"
                    onClick={async () => {
                      logFunctionCall('Sidebar.syncClick');
                      if (currentUser?.cloudAuthStatus === 'reauth_required') {
                        await handleReauth();
                      } else {
                        try {
                          await signInWithGoogle();
                        } catch (e: any) {
                          if (e?.message === 'GOOGLE_REAUTH_REQUIRES_TOP_LEVEL') {
                            alert("Google 관리자 인증은 운영 주소의 최상위 창에서 진행해야 합니다.\n운영주소를 새 탭으로 열어 다시 인증해주세요.");
                          } else {
                            alert("Google 로그인 실패. 위쪽의 [새 탭에서 열기 (Open in New Tab)]를 눌러 아이프레임 샌드박스를 풀고 진행해 주세요.");
                          }
                        }
                      }
                    }}
                    className={`text-[9px] font-black underline cursor-pointer shrink-0 ${currentUser?.cloudAuthStatus === 'reauth_required' ? 'text-rose-500 hover:text-rose-600' : 'text-amber-500 hover:text-amber-600'}`}
                  >
                    동기화
                  </button>
                )}
              </div>
              {currentUser?.cloudAuthStatus === 'reauth_required' && (
                <p className="text-[9px] text-rose-500 font-semibold leading-tight text-left">
                  관리자 조작을 위해 구글 계정으로 다시 로그인해 주세요.
                </p>
              )}
            </div>
          ) : (
            <div className="flex justify-center py-1">
              <Cloud 
                className={`w-5 h-5 cursor-pointer ${currentUser?.cloudAuthStatus === 'reauth_required' ? 'text-rose-500 animate-bounce' : user ? 'text-emerald-500' : 'text-amber-500'}`} 
                onClick={async () => {
                  logEvent('SIDEBAR_CLOUD_ICON_CLICK', 'Cloud state icon clicked');
                  if (currentUser?.cloudAuthStatus === 'reauth_required') {
                    await handleReauth();
                  } else {
                    signInWithGoogle().catch((e: any) => {
                      if (e?.message === 'GOOGLE_REAUTH_REQUIRES_TOP_LEVEL') {
                        alert("Google 관리자 인증은 운영 주소의 최상위 창에서 진행해야 합니다.\n운영주소를 새 탭으로 열어 다시 인증해주세요.");
                      }
                    });
                  }
                }}
                title={currentUser?.cloudAuthStatus === 'reauth_required' ? '구글 재인증 필요 (클릭하여 동기화)' : user ? '클라우드 동조 중' : '구글 동기화 하려면 클릭'}
              />
            </div>
          )}

          {/* PWA 앱 설치 버튼 (사용자 메뉴 내 수동 설치 지원) */}
          {onOpenInstallPrompt && (
            <button
              type="button"
              id="sidebar-install-app-btn"
              onClick={() => {
                logFunctionCall('Sidebar.onOpenInstallPrompt');
                onOpenInstallPrompt();
              }}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl text-slate-600 hover:text-indigo-600 hover:bg-indigo-50/70 transition-all duration-150 cursor-pointer focus:outline-none group relative`}
              title={isNavCollapsed ? (isStandalone ? '앱 설치됨' : '앱 설치') : ''}
            >
              <Download className="w-5 h-5 shrink-0 text-slate-400 group-hover:text-indigo-600" />
              {!isNavCollapsed ? (
                <div className="flex items-center justify-between flex-1 min-w-0">
                  <span className="text-[12px] font-bold text-left truncate">앱 설치</span>
                  {isStandalone ? (
                    <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700">설치됨</span>
                  ) : (
                    <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700">PWA</span>
                  )}
                </div>
              ) : (
                <div className="absolute left-full ml-3 px-2.5 py-1.5 bg-slate-900 text-white text-[11px] font-bold rounded-lg shadow-xl opacity-0 translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all pointer-events-none whitespace-nowrap z-[999]">
                  {isStandalone ? '앱 설치됨' : '앱 설치'}
                </div>
              )}
            </button>
          )}

          {/* 로그아웃 버튼 */}
          {currentUser && (
            <button
              type="button"
              onClick={() => {
                logFunctionCall('Sidebar.onLogoutClick');
                onLogout();
              }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-slate-500 hover:text-rose-600 hover:bg-rose-50/50 transition-all duration-150 cursor-pointer focus:outline-none group relative`}
              title={isNavCollapsed ? '로그아웃' : ''}
            >
              <LogOut className="w-5 h-5 shrink-0 text-slate-400 group-hover:text-rose-500" />
              {!isNavCollapsed ? (
                <span className="text-[12px] font-bold text-left truncate">로그아웃</span>
              ) : (
                <div className="absolute left-full ml-3 px-2.5 py-1.5 bg-rose-900 text-rose-100 text-[11px] font-bold rounded-lg shadow-xl opacity-0 translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all pointer-events-none whitespace-nowrap z-[999]">
                  로그아웃
                </div>
              )}
            </button>
          )}

        </div>
      </aside>
    </>
  );
}
