/**
 * @file NoticeTargetSelector.tsx
 * @description 공지사항 작성 시 전체, 권역, 선택 사업장, 사용자 역할 등 게시 대상을 정밀 지정하는 컴포넌트입니다.
 */

import React, { useState, useMemo } from 'react';
import { NoticeTargetType } from '../../types/notice';
import { Building, Search, CheckSquare, Square, Users, Globe, Shield } from 'lucide-react';
import { logFunctionCall, logEvent } from '../../utils/logger';

interface SiteItem {
  id: string;
  name: string;
  region?: string;
}

interface NoticeTargetSelectorProps {
  targetType: NoticeTargetType;
  onChangeTargetType: (type: NoticeTargetType) => void;
  targetRegionIds: string[];
  onChangeTargetRegionIds: (regions: string[]) => void;
  targetSiteIds: string[];
  onChangeTargetSiteIds: (siteIds: string[]) => void;
  targetRoleIds: string[];
  onChangeTargetRoleIds: (roles: string[]) => void;
  includeFutureSites: boolean;
  onChangeIncludeFutureSites: (val: boolean) => void;
  allSites: SiteItem[];
}

export const REGIONS_LIST = [
  { id: ' 수도권 ', name: '수도권 (서울/경기/인천)' },
  { id: ' 충청권 ', name: '충청권 (대전/세종/충남/충북)' },
  { id: ' 호남권 ', name: '호남권 (광주/전남/전북)' },
  { id: ' 영남권 ', name: '영남권 (부산/대구/울산/경남/경북)' },
  { id: ' 강원/제주 ', name: '강원/제주권' }
];

export const ROLES_LIST = [
  { id: 'site', label: '사업장 사용자' },
  { id: 'siteManager', label: '공장장 (안전보건총괄책임자)' },
  { id: 'safetyManager', label: '안전보건관리담당자' },
  { id: 'inspector', label: '점검 위원' },
  { id: 'viewer', label: '조회 전용' }
];

export default function NoticeTargetSelector({
  targetType,
  onChangeTargetType,
  targetRegionIds,
  onChangeTargetRegionIds,
  targetSiteIds,
  onChangeTargetSiteIds,
  targetRoleIds,
  onChangeTargetRoleIds,
  includeFutureSites,
  onChangeIncludeFutureSites,
  allSites
}: NoticeTargetSelectorProps): React.JSX.Element {
  logFunctionCall('NoticeTargetSelector.Render', { targetType, selectedSitesCount: targetSiteIds.length });

  const [siteSearch, setSiteSearch] = useState('');

  const filteredSites = useMemo(() => {
    if (!siteSearch.trim()) return allSites;
    const queryStr = siteSearch.trim().toLowerCase();
    return allSites.filter(s => s.name.toLowerCase().includes(queryStr) || (s.region && s.region.toLowerCase().includes(queryStr)));
  }, [allSites, siteSearch]);

  const handleSelectAllSites = () => {
    logFunctionCall('NoticeTargetSelector.handleSelectAllSites');
    logEvent('NOTICE_TARGET_SELECT_ALL_SITES', 'Selected all sites for notice target');
    onChangeTargetSiteIds(allSites.map(s => s.id));
  };

  const handleClearAllSites = () => {
    logFunctionCall('NoticeTargetSelector.handleClearAllSites');
    onChangeTargetSiteIds([]);
  };

  const toggleSite = (siteId: string) => {
    logFunctionCall('NoticeTargetSelector.toggleSite', { siteId });
    if (targetSiteIds.includes(siteId)) {
      onChangeTargetSiteIds(targetSiteIds.filter(id => id !== siteId));
    } else {
      onChangeTargetSiteIds([...targetSiteIds, siteId]);
    }
  };

  const toggleRegion = (regionId: string) => {
    logFunctionCall('NoticeTargetSelector.toggleRegion', { regionId });
    if (targetRegionIds.includes(regionId)) {
      onChangeTargetRegionIds(targetRegionIds.filter(r => r !== regionId));
    } else {
      onChangeTargetRegionIds([...targetRegionIds, regionId]);
    }
  };

  const toggleRole = (roleId: string) => {
    logFunctionCall('NoticeTargetSelector.toggleRole', { roleId });
    if (targetRoleIds.includes(roleId)) {
      onChangeTargetRoleIds(targetRoleIds.filter(r => r !== roleId));
    } else {
      onChangeTargetRoleIds([...targetRoleIds, roleId]);
    }
  };

  return (
    <div className="space-y-4 bg-slate-50 p-4 rounded-2xl border border-slate-200">
      <div className="flex items-center justify-between">
        <label className="text-xs font-black text-slate-800 flex items-center gap-1.5">
          <Globe className="w-4 h-4 text-indigo-600" />
          <span>게시 대상 구분</span>
        </label>

        {targetType === 'all' && (
          <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
            전체 사업장 ({allSites.length}개소) 배포
          </span>
        )}
      </div>

      {/* 대상 유형선택 라디오버튼 타일 */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        <button
          type="button"
          onClick={() => onChangeTargetType('all')}
          className={`p-3 rounded-xl border text-left flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
            targetType === 'all'
              ? 'bg-indigo-600 text-white border-indigo-700 font-bold shadow-xs'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
          }`}
        >
          <Globe className="w-5 h-5 mb-0.5" />
          <span className="text-[12px]">전체 사업장</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeTargetType('region')}
          className={`p-3 rounded-xl border text-left flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
            targetType === 'region'
              ? 'bg-indigo-600 text-white border-indigo-700 font-bold shadow-xs'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
          }`}
        >
          <Building className="w-5 h-5 mb-0.5" />
          <span className="text-[12px]">특정 권역</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeTargetType('sites')}
          className={`p-3 rounded-xl border text-left flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
            targetType === 'sites'
              ? 'bg-indigo-600 text-white border-indigo-700 font-bold shadow-xs'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
          }`}
        >
          <CheckSquare className="w-5 h-5 mb-0.5" />
          <span className="text-[12px]">선택 사업장</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeTargetType('roles')}
          className={`p-3 rounded-xl border text-left flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
            targetType === 'roles'
              ? 'bg-indigo-600 text-white border-indigo-700 font-bold shadow-xs'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
          }`}
        >
          <Users className="w-5 h-5 mb-0.5" />
          <span className="text-[12px]">특정 역할</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeTargetType('admins')}
          className={`p-3 rounded-xl border text-left flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
            targetType === 'admins'
              ? 'bg-indigo-600 text-white border-indigo-700 font-bold shadow-xs'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
          }`}
        >
          <Shield className="w-5 h-5 mb-0.5" />
          <span className="text-[12px]">관리자 전용</span>
        </button>
      </div>

      {/* 권역 선택 옵션 */}
      {targetType === 'region' && (
        <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-2">
          <span className="text-[11px] font-bold text-slate-600 block">대상 권역을 체크하세요:</span>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {REGIONS_LIST.map(r => {
              const isSelected = targetRegionIds.includes(r.id);
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => toggleRegion(r.id)}
                  className={`flex items-center gap-2 p-2 rounded-lg border text-[11px] font-semibold text-left transition cursor-pointer ${
                    isSelected ? 'bg-indigo-50 border-indigo-300 text-indigo-900 font-bold' : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  {isSelected ? <CheckSquare className="w-4 h-4 text-indigo-600 shrink-0" /> : <Square className="w-4 h-4 text-slate-400 shrink-0" />}
                  <span>{r.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 사업장 다중 선택 옵션 */}
      {targetType === 'sites' && (
        <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-3">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={siteSearch}
                onChange={e => setSiteSearch(e.target.value)}
                placeholder="사업장 검색..."
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-indigo-500"
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleSelectAllSites}
                className="px-2.5 py-1 text-[11px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-lg transition cursor-pointer"
              >
                전체 선택 ({allSites.length})
              </button>
              <button
                type="button"
                onClick={handleClearAllSites}
                className="px-2.5 py-1 text-[11px] font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition cursor-pointer"
              >
                선택 해제
              </button>
            </div>
          </div>

          <div className="text-[11px] text-slate-500 font-bold flex items-center justify-between">
            <span>선택된 사업장: <strong className="text-indigo-600">{targetSiteIds.length}</strong>개소</span>
            {targetSiteIds.length > 0 && (
              <span className="truncate max-w-xs text-slate-400 font-medium">
                ({allSites.filter(s => targetSiteIds.includes(s.id)).map(s => s.name).join(', ')})
              </span>
            )}
          </div>

          <div className="max-h-48 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 gap-1.5 p-2 bg-slate-50 rounded-lg border border-slate-100 scrollbar-thin">
            {filteredSites.map(site => {
              const isSelected = targetSiteIds.includes(site.id);
              return (
                <button
                  key={site.id}
                  type="button"
                  onClick={() => toggleSite(site.id)}
                  className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] text-left transition cursor-pointer truncate ${
                    isSelected ? 'bg-indigo-600 text-white font-bold border-indigo-700' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {isSelected ? <CheckSquare className="w-3.5 h-3.5 shrink-0" /> : <Square className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                  <span className="truncate">{site.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 역할 선택 옵션 */}
      {targetType === 'roles' && (
        <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-2">
          <span className="text-[11px] font-bold text-slate-600 block">대상 사용자 역할을 선택하세요:</span>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {ROLES_LIST.map(r => {
              const isSelected = targetRoleIds.includes(r.id);
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => toggleRole(r.id)}
                  className={`flex items-center gap-2 p-2 rounded-lg border text-[11px] font-semibold text-left transition cursor-pointer ${
                    isSelected ? 'bg-indigo-50 border-indigo-300 text-indigo-900 font-bold' : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  {isSelected ? <CheckSquare className="w-4 h-4 text-indigo-600 shrink-0" /> : <Square className="w-4 h-4 text-slate-400 shrink-0" />}
                  <span>{r.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 향후 생성 사업장 자동 포함 옵션 */}
      {targetType === 'all' && (
        <label className="flex items-center gap-2 text-[11px] font-bold text-slate-600 cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={includeFutureSites}
            onChange={e => onChangeIncludeFutureSites(e.target.checked)}
            className="w-4 h-4 text-indigo-600 rounded-sm border-slate-300 focus:ring-indigo-500"
          />
          <span>향후 신규 등록되는 사업장에도 게시 중 공지에 자동 배포 포함하기</span>
        </label>
      )}
    </div>
  );
}
