ALTER TABLE "refresh_sessions" ADD COLUMN "portalSessionId" TEXT;
CREATE INDEX "refresh_sessions_userId_audience_portalSessionId_revokedAt_idx"
  ON "refresh_sessions"("userId", "audience", "portalSessionId", "revokedAt");
-- Historical PORTAL sessions intentionally require a new login. INTERNAL sessions are unchanged.
