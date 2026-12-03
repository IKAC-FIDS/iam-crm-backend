ALTER TABLE "customer_invitations"
  ADD COLUMN "emailDispatchStatus" TEXT NOT NULL DEFAULT 'NOT_SENT',
  ADD COLUMN "emailDispatchFailure" TEXT;
ALTER TABLE "customer_invitations" ADD CONSTRAINT "customer_invitation_dispatch_status_check"
  CHECK ("emailDispatchStatus" IN ('NOT_SENT', 'SENT', 'FAILED'));
