# CP-001: invitation delivery contract

## Issuance endpoints

Internal prefix: `/api/companies/:companyId/portal-access` (permission `company-customer-user:manage`).
Portal prefix: `/api/portal/company` (`CUSTOMER_ADMIN`, active company from authenticated principal).

Under either prefix:

| Method | Path | Action |
|---|---|---|
| POST | `/invitations` | Issue a new 72-hour invitation, supersede prior outstanding invitations for this recipient, attempt email |
| POST | `/invitations/:invitationId/resend` | Replace a valid PENDING invitation and attempt email; preserve original expiration |
| POST | `/invitations/:invitationId/generate-link` | Replace a valid PENDING invitation, preserve original expiration, do not send email |
| DELETE | `/invitations/:invitationId` | Revoke an outstanding invitation |

POST responses remain standard API success envelopes with status 201 and `Cache-Control: no-store`. Payload (`IssuedInvitationDto`):

```
id, normalizedEmail, email (compatibility alias), role, createdAt, expiresAt,
status: PENDING | ACCEPTED | EXPIRED | REVOKED | SUPERSEDED,
emailDispatchStatus: NOT_SENT | SENT | FAILED,
emailDispatchFailure: sanitized string | null,
invitationUrl: sensitive URL available only on issuance
```

Overview (`GET` internal prefix or portal `/users`) returns only `InvitationMetadataDto` fields, never `email` alias, `invitationUrl` or token hashes. Lists include historical lifecycle states. Expired invitations must be explicitly reissued through POST `/invitations`; resend and generate-link reject them. Existing resend clients must use the current invitation ID returned by issuance.

SMTP accepted-recipient confirmation means SENT, not inbox delivery. SMTP errors or no recipient acceptance mean FAILED; invitation persistence is independent. Historical records default NOT_SENT because prior dispatch was not recorded. No retrospective claim is made about prior emails.

Company row locking serializes issuance and replacement; conditional invitation claims arbitrate concurrent acceptance/revocation. Replacement never accepts a caller-provided recipient/role and does not extend expiry. Audit records contain invitation/company identifiers and recipient fingerprints, never bearer URLs. HTTP request logging redacts tokens; response bodies are not logged by the existing interceptor. Invitation URLs are also registered as sensitive redaction keys. Initial HTML uses no-referrer before subresources load.

## Manual deployment (not executed)

1. Back up PostgreSQL and validate the backup per the existing operational procedure.
2. Deploy additive migration `20261203180000_customer_invitation_dispatch` before the new backend starts. Regenerate Prisma Client as part of the normal build; it was not regenerated during bounded validation.
3. Build/deploy backend, then frontend through the normal approved release process. Existing Compose API startup runs `prisma migrate deploy`.
4. Verify configured trusted `FRONTEND_URL`, SMTP failure/manual copying, replacement invalidation, expiration, and company/role isolation on staging.

Swagger response DTO metadata was updated directly. The generated canonical OpenAPI JSON is intentionally not regenerated: its repository generation pipeline requires a full application build, which CP-001 forbids. Regenerate in the normal release/contract pipeline.

No database migration, Docker execution, application build, commit, push or deployment was performed during this implementation. Live SMTP, database concurrency and browser clipboard behavior require manual verification.
