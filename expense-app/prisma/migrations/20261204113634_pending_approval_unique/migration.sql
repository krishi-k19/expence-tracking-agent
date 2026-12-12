-- One pending approval request per (report, kind).
CREATE UNIQUE INDEX "approvalrequest_one_pending_per_report_kind"
  ON "ApprovalRequest"("reportId", "kind")
  WHERE "status" = 'PENDING';
