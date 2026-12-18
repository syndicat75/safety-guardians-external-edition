import React, { useState, useEffect } from "react";
import { SelfInspectionRecord, SelfInspectionAction } from "../../types";
import { SelfInspectionReportType } from "../../utils/selfInspectionPrintUtils";
import { getActions, getActionsForSite } from "../../utils/selfInspectionService";
import SelfInspectionPrintPage from "./SelfInspectionPrintPage";

interface SelfInspectionPrintPreviewProps {
  record: SelfInspectionRecord;
  onClose: () => void;
  initialReportType?: SelfInspectionReportType;
  autoPrint?: boolean;
  userSiteId?: string;
  isAdmin?: boolean;
}

export default function SelfInspectionPrintPreview({
  record,
  onClose,
  initialReportType = "full",
  autoPrint = false,
  userSiteId,
  isAdmin = true,
}: SelfInspectionPrintPreviewProps) {
  const [actions, setActions] = useState<SelfInspectionAction[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    loadRelatedData();
  }, [record.id]);

  const loadRelatedData = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const siteId = record.siteId || userSiteId || "";
      const fetchedActions = isAdmin ? await getActions() : await getActionsForSite(siteId);
      setActions(fetchedActions.filter(a => a.inspectionId === record.id));
    } catch (err: any) {
      console.warn("Failed to load actions for print preview:", err);
      // 단순 네트워크 warning 시 빈 배열 폴백
      setActions([]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <SelfInspectionPrintPage
      record={record}
      actions={actions}
      initialReportType={initialReportType}
      autoPrint={autoPrint}
      onClose={onClose}
      isLoading={loading}
      errorMessage={loadError}
    />
  );
}
