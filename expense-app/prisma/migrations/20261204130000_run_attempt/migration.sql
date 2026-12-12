-- Worker attempt identity: each claim stamps the run with a fresh attemptId;
-- result posts must match it, so stale workers cannot record results for
-- attempts that were requeued or superseded.
ALTER TABLE "AutomationRun" ADD COLUMN "attemptId" TEXT;
